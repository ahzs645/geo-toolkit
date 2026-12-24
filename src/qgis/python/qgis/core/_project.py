"""The project, its layer tree, writing layers to files, and what the page is told when any of them change."""
import csv
import io
import json
import os

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QObject, pyqtSignal
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsCoordinateTransformContext
from ._data import QgsFeature, QgsFields, _short, _text
from ._enums import DATE, DATETIME, DOUBLE, INT, LONG, STRING, TIME, Named, Qgis, QgsWkbTypes
from ._geometry import QgsGeometry, QgsRectangle
from ._layers import QgsFeatureSink, QgsVectorLayer

# Layer tree


class QgsLayerTreeNode(QObject):
    addedChildren = pyqtSignal(object, int, int)
    willAddChildren = pyqtSignal(object, int, int)
    removedChildren = pyqtSignal(object, int, int)
    willRemoveChildren = pyqtSignal(object, int, int)
    visibilityChanged = pyqtSignal(object)
    expandedChanged = pyqtSignal(object, bool)
    nameChanged = pyqtSignal(object, str)
    customPropertyChanged = pyqtSignal(object, str)

    def __init__(self, checked=True):
        super().__init__(None)
        self._up, self._kids, self._checked, self._open, self._props = None, [], checked, True, {}

    def nodeType(self):
        return QgsLayerTreeNode.NodeType(0 if isinstance(self, QgsLayerTreeGroup) else 1)

    def parent(self):
        return self._up

    def children(self):
        return list(self._kids)

    def itemVisibilityChecked(self):
        return self._checked

    def setItemVisibilityChecked(self, v):
        if self._checked != bool(v):
            self._checked = bool(v)
            self._tell('visibilityChanged', self)

    def setItemVisibilityCheckedRecursive(self, v):
        self.setItemVisibilityChecked(v)
        for k in self._kids:
            k.setItemVisibilityCheckedRecursive(v)

    def setItemVisibilityCheckedParentRecursive(self, v):
        self.setItemVisibilityChecked(v)
        if self._up is not None:
            self._up.setItemVisibilityCheckedParentRecursive(v)

    def isItemVisibilityCheckedRecursive(self):
        return self._checked and all(k.isItemVisibilityCheckedRecursive() for k in self._kids)

    def isVisible(self):
        return self._checked and (self._up is None or self._up.isVisible())

    def isExpanded(self):
        return self._open

    def setExpanded(self, v):
        self._open = v
        self._tell('expandedChanged', self, v)

    def customProperty(self, k, default=None):
        return self._props.get(k, default)

    def setCustomProperty(self, k, v):
        self._props[k] = v
        self._tell('customPropertyChanged', self, k)

    def removeCustomProperty(self, k):
        self._props.pop(k, None)

    def customProperties(self):
        return list(self._props)

    def depth(self):
        return 0 if self._up is None else self._up.depth() + 1

    def layerOrder(self):
        return [n.layer() for n in self._walk() if isinstance(n, QgsLayerTreeLayer) and n.layer() is not None]

    def checkedLayers(self):
        return [n.layer() for n in self._walk() if isinstance(n, QgsLayerTreeLayer) and n.layer() is not None and n.isVisible()]

    def _walk(self):
        yield self
        for k in self._kids:
            yield from k._walk()

    def _tell(self, what, *a):
        n = self
        while n is not None:
            getattr(n, what).emit(*a)
            last, n = n, n._up
        if getattr(last, '_project', None) is not None:
            last._project._note(None, 'tree')


scoped(QgsLayerTreeNode, 'NodeType', NodeGroup=0, NodeLayer=1)


class QgsLayerTreeLayer(QgsLayerTreeNode):
    def __init__(self, layer, name='', *_):
        super().__init__()
        self._layer = layer if not isinstance(layer, str) else None
        self._layer_id, self._name = layer if isinstance(layer, str) else layer.id(), name

    def layer(self):
        return self._layer or QgsProject.instance().mapLayer(self._layer_id)

    def layerId(self):
        return self._layer_id

    def name(self):
        lay = self.layer()
        return self.customProperty('cached_name') or (lay.name() if lay is not None else self._name)

    def setName(self, v):
        if self.layer() is not None:
            self.layer().setName(v)
        self._name = v
        self._tell('nameChanged', self, v)

    setUseLayerName = lambda self, *_: None  # noqa: E731

    def clone(self):
        c = QgsLayerTreeLayer(self._layer or self._layer_id, self._name)
        c._checked, c._open, c._props = self._checked, self._open, dict(self._props)
        return c


class QgsLayerTreeGroup(QgsLayerTreeNode):
    def __init__(self, name='', checked=True):
        super().__init__(checked)
        self._name = name

    def name(self):
        return self._name

    def setName(self, v):
        self._name = v
        self._tell('nameChanged', self, v)

    def insertChildNodes(self, i, nodes):
        i = len(self._kids) if i < 0 or i > len(self._kids) else i
        self._kids[i:i] = nodes
        for n in nodes:
            n._up = self
        self._tell('addedChildren', self, i, i + len(nodes) - 1)

    def insertChildNode(self, i, node):
        self.insertChildNodes(i, [node])

    def addChildNode(self, node):
        self.insertChildNodes(-1, [node])

    def insertGroup(self, i, name):
        g = QgsLayerTreeGroup(name)
        self.insertChildNode(i, g)
        return g

    def addGroup(self, name):
        return self.insertGroup(-1, name)

    def insertLayer(self, i, layer):
        n = QgsLayerTreeLayer(layer)
        self.insertChildNode(i, n)
        return n

    def addLayer(self, layer):
        return self.insertLayer(-1, layer)

    def removeChildren(self, i, n):
        gone = self._kids[i:i + n]
        del self._kids[i:i + n]
        for g in gone:
            g._up = None
        self._tell('removedChildren', self, i, i + len(gone) - 1)

    def removeChildNode(self, node):
        if node in self._kids:
            self.removeChildren(self._kids.index(node), 1)

    def removeAllChildren(self):
        self.removeChildren(0, len(self._kids))

    def removeLayer(self, layer):
        n = next((k for k in self._kids if isinstance(k, QgsLayerTreeLayer) and k.layerId() == layer.id()), None)
        if n is not None:
            self.removeChildNode(n)

    def removeChildrenGroupWithoutLayers(self):
        for k in list(self._kids):
            if isinstance(k, QgsLayerTreeGroup):
                k.removeChildrenGroupWithoutLayers()
                if not k._kids:
                    self.removeChildNode(k)

    def findLayer(self, layer):
        i = layer if isinstance(layer, str) else layer.id()
        return next((n for n in self._walk() if isinstance(n, QgsLayerTreeLayer) and n._layer_id == i), None)

    def findLayers(self):
        return [n for n in self._walk() if isinstance(n, QgsLayerTreeLayer)]

    def findLayerIds(self):
        return [n._layer_id for n in self.findLayers()]

    def findGroup(self, name):
        return next((n for n in self._walk() if n is not self and isinstance(n, QgsLayerTreeGroup) and n._name == name), None)

    def findGroups(self, recursive=False):
        return [n for n in (self._walk() if recursive else self._kids) if n is not self and isinstance(n, QgsLayerTreeGroup)]

    def isMutuallyExclusive(self):
        return False

    def setIsMutuallyExclusive(self, *_):
        pass

    def clone(self):
        c = QgsLayerTreeGroup(self._name, self._checked)
        c._open, c._props = self._open, dict(self._props)
        c.insertChildNodes(0, [k.clone() for k in self._kids])
        return c


class QgsLayerTree(QgsLayerTreeGroup):
    layerOrderChanged = pyqtSignal()
    customLayerOrderChanged = pyqtSignal()
    hasCustomLayerOrderChanged = pyqtSignal(bool)
    _custom, _own = (), False

    @staticmethod
    def isGroup(n):
        return isinstance(n, QgsLayerTreeGroup)

    @staticmethod
    def isLayer(n):
        return isinstance(n, QgsLayerTreeLayer)

    @staticmethod
    def toGroup(n):
        return n

    toLayer = toGroup

    def customLayerOrder(self):
        return list(self._custom)

    def setCustomLayerOrder(self, layers):
        self._custom = [QgsProject.instance().mapLayer(x) if isinstance(x, str) else x for x in layers]
        self._tell_order()

    def hasCustomLayerOrder(self):
        return self._own

    def setHasCustomLayerOrder(self, v):
        self._own = v
        self._tell_order()

    def _tell_order(self):
        self.customLayerOrderChanged.emit()
        if getattr(self, '_project', None) is not None:
            self._project._note(None, 'tree')

    def layerOrder(self):
        return list(self._custom) if self._own else super().layerOrder()

    def clear(self):
        self.removeAllChildren()


class QgsLayerTreeModel(QObject):
    def __init__(self, root, parent=None):
        super().__init__(parent)
        self._root = root

    def rootGroup(self):
        return self._root

    def setFlag(self, *_):
        pass

    setFlags = setLegendFilterByMap = setAutoCollapseLegendNodes = setFlag


class QgsLayerTreeUtils:
    @staticmethod
    def countMapLayerInTree(tree, layer):
        return sum(n.layerId() == layer.id() for n in tree.findLayers())


class QgsLayerTreeRegistryBridge(QObject):
    """Where newly added layers go in the tree."""

    def __init__(self, root):
        super().__init__(None)
        self._root, self._at = root, None

    def setLayerInsertionPoint(self, *a):
        p = a[0]
        self._at = (a[0], a[1]) if len(a) == 2 else (p.group, p.position)

    def setEnabled(self, *_):
        pass

    def place(self, layers):
        g, i = self._at or (self._root, 0)
        for k, lay in enumerate(layers):
            g.insertLayer(i + k, lay)


class QgsRelation(Named):
    _start = dict(id='', name='', referencedLayerId='', referencingLayerId='')

    def addFieldPair(self, *a):
        self._v.setdefault('pairs', []).append(a)

    def isValid(self):
        return bool(self._v['referencedLayerId'] and self._v['referencingLayerId'])

    def generateId(self):
        import uuid

        self._v['id'] = uuid.uuid4().hex

    def fieldPairs(self):
        return dict(self._v.get('pairs', []))

    def referencedLayer(self):
        return QgsProject.instance().mapLayer(self._v['referencedLayerId'])

    def referencingLayer(self):
        return QgsProject.instance().mapLayer(self._v['referencingLayerId'])

    def getRelatedFeatures(self, f):
        from ._data import QgsFeatureRequest
        from ._expression import QgsExpression

        test = ' AND '.join(QgsExpression.createFieldEqualityExpression(a, f[b]) for a, b in self.fieldPairs().items())
        return self.referencingLayer().getFeatures(QgsFeatureRequest(test))


class QgsRelationManager(QObject):
    relationsLoaded = pyqtSignal()
    changed = pyqtSignal()

    def __init__(self):
        super().__init__(None)
        self._all = {}

    def relations(self):
        return dict(self._all)

    def relation(self, i):
        return self._all.get(i, QgsRelation())

    def addRelation(self, r):
        if r.isValid():
            self._all[r.id()] = r

    def removeRelation(self, r):
        self._all.pop(r if isinstance(r, str) else r.id(), None)

    def setRelations(self, r):
        self._all = {x.id(): x for x in r}

    def referencedRelations(self, layer=None):
        return [r for r in self._all.values() if layer is None or r.referencedLayerId() == layer.id()]

    def referencingRelations(self, layer=None, *_):
        return [r for r in self._all.values() if layer is None or r.referencingLayerId() == layer.id()]


class _Empty(QObject):
    """Managers of things this layer doesn't have (print layouts, reports...): there are none."""

    layoutAdded, layoutAboutToBeRemoved, layoutRemoved, layoutRenamed = pyqtSignal(str), pyqtSignal(str), pyqtSignal(str), pyqtSignal(object, str)

    def __init__(self, what):
        super().__init__(None)
        self._what = what

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        if name.endswith(('s', 'ByName')) and not name.startswith(('add', 'remove', 'set')):
            return lambda *_: [] if name.endswith('s') else None
        return _host.absent(f'{self._what}.{name}')


class QgsMapThemeCollection(QObject):
    mapThemesChanged = pyqtSignal()
    mapThemeChanged = pyqtSignal(str)

    class MapThemeRecord(Checked):
        def __init__(self, ids=()):
            self._ids = list(ids)

        def layerRecords(self):
            return self._ids

    def __init__(self, project=None):
        super().__init__(None)
        self._all, self._p = {}, project

    def mapThemes(self):
        return sorted(self._all)

    def hasMapTheme(self, name):
        return name in self._all

    def insert(self, name, record):
        self._all[name] = record

    update = insert

    def removeMapTheme(self, name):
        self._all.pop(name, None)

    def mapThemeVisibleLayers(self, name):
        return [x for x in map(QgsProject.instance().mapLayer, self._all[name]._ids if name in self._all else []) if x]

    def mapThemeVisibleLayerIds(self, name):
        return self._all[name]._ids if name in self._all else []

    @staticmethod
    def createThemeFromCurrentState(root, model):
        return QgsMapThemeCollection.MapThemeRecord([x.id() for x in root.checkedLayers()])

    def applyTheme(self, name, root, model):
        for n in root.findLayers():
            n.setItemVisibilityChecked(n.layerId() in self._all[name]._ids)


# The project


class QgsMapLayerStore(QObject):
    layersAdded = pyqtSignal(object)
    layerWasAdded = pyqtSignal(object)
    layersWillBeRemoved = pyqtSignal(object)
    layersRemoved = pyqtSignal(object)
    layerWillBeRemoved = pyqtSignal(object)
    layerRemoved = pyqtSignal(str)
    allLayersRemoved = pyqtSignal()

    def __init__(self, parent=None):
        super().__init__(parent)
        self._layers = {}

    def mapLayers(self, validOnly=False):
        return {k: v for k, v in self._layers.items() if not validOnly or v.isValid()}

    def validMapLayers(self):
        return self.mapLayers(True)

    def mapLayer(self, i):
        return self._layers.get(i if isinstance(i, str) else getattr(i, 'id', lambda: '')())

    def mapLayersByName(self, name):
        return [x for x in self._layers.values() if x.name() == name]

    def mapLayersByShortName(self, name):
        return [x for x in self._layers.values() if name in (x.shortName(), x.name())]

    def count(self):
        return len(self._layers)

    def validCount(self):
        return len(self.mapLayers(True))

    def layers(self, *_):
        return list(self._layers.values())

    def addMapLayers(self, layers, *_):
        new = [x for x in layers if x is not None and x.isValid() and x.id() not in self._layers]
        for x in new:
            self._layers[x.id()] = x
            self.layerWasAdded.emit(x)
        if new:
            self.layersAdded.emit(new)
        return new

    def addMapLayer(self, layer, *a):
        return next(iter(self.addMapLayers([layer], *a)), None)

    def removeMapLayers(self, ids):
        ids = [i if isinstance(i, str) else i.id() for i in ids if i is not None]
        ids = [i for i in ids if i in self._layers]
        if not ids:
            return
        self.layersWillBeRemoved.emit(ids)
        for i in ids:
            self.layerWillBeRemoved.emit(i)
            lay = self._layers.pop(i)
            lay.willBeDeleted.emit()
            lay._project = None
            self.layerRemoved.emit(i)
        self.layersRemoved.emit(ids)

    def removeMapLayer(self, i):
        self.removeMapLayers([i])

    def removeAllMapLayers(self):
        self.removeMapLayers(list(self._layers))
        self.allLayersRemoved.emit()

    def takeMapLayer(self, layer):
        return self._layers.pop(layer.id(), None)


class QgsProject(QgsMapLayerStore):
    legendLayersAdded = pyqtSignal(object)
    readProject = pyqtSignal(object)
    writeProject = pyqtSignal(object)
    readProjectWithContext = pyqtSignal(object, object)
    projectSaved = pyqtSignal()
    cleared = pyqtSignal()
    removeAll = pyqtSignal()
    aboutToBeCleared = pyqtSignal()
    crsChanged = pyqtSignal()
    ellipsoidChanged = pyqtSignal(str)
    dirtySet = pyqtSignal()
    isDirtyChanged = pyqtSignal(bool)
    homePathChanged = pyqtSignal()
    fileNameChanged = pyqtSignal()
    titleChanged = pyqtSignal()
    customVariablesChanged = pyqtSignal()
    metadataChanged = pyqtSignal()
    transformContextChanged = pyqtSignal()
    snappingConfigChanged = pyqtSignal(object)
    labelingEngineSettingsChanged = pyqtSignal()
    distanceUnitsChanged = pyqtSignal()
    areaUnitsChanged = pyqtSignal()
    layerLoaded = pyqtSignal(int, int)
    layerLoading = pyqtSignal()
    transactionModeChanged = pyqtSignal()
    _one = None

    def __init__(self, *_):
        super().__init__(None)
        self._root = QgsLayerTree()
        self._root._project = self
        self._bridge = QgsLayerTreeRegistryBridge(self._root)
        self._crs, self._ellipsoid = QgsCoordinateReferenceSystem(), 'NONE'
        self._file = self._title = self._home = ''
        self._vars, self._entries, self._dirty = {}, {}, False
        self._distance, self._area = Qgis.DistanceUnit.Meters, Qgis.AreaUnit.SquareMeters
        self._relations, self._themes, self._layouts = QgsRelationManager(), QgsMapThemeCollection(self), _Empty('QgsLayoutManager')
        self._context, self._waiting, self._changes = QgsCoordinateTransformContext(), False, {}

    @staticmethod
    def instance():
        if QgsProject._one is None:
            QgsProject._one = QgsProject()
        return QgsProject._one

    @staticmethod
    def setInstance(p):
        QgsProject._one = p

    def layerTreeRoot(self):
        return self._root

    def layerTreeRegistryBridge(self):
        return self._bridge

    def relationManager(self):
        return self._relations

    def layoutManager(self):
        return self._layouts

    def mapThemeCollection(self):
        return self._themes

    def annotationManager(self):
        return _Empty('QgsAnnotationManager')

    def bookmarkManager(self):
        return _Empty('QgsBookmarkManager')

    def mainAnnotationLayer(self):
        from ._layers import QgsAnnotationLayer

        return self.__dict__.setdefault('_notes', QgsAnnotationLayer('Annotations'))

    def addMapLayers(self, layers, addToLegend=True, takeOwnership=True):
        new = super().addMapLayers(layers)
        if self.__dict__.get('_follow') and new and new[0].crs().isValid() and len(self._layers) == len(new):
            self.setCrs(new[0].crs(), True)  # the desktop's setting: the first layer decides the map's system
        for x in new:
            x._project = self
            self._note(x, 'added')
        if addToLegend and new:
            self._bridge.place(new)
            self.legendLayersAdded.emit(new)
        if new:
            self.setDirty()
        return new

    def removeMapLayers(self, ids):
        ids = [i if isinstance(i, str) else i.id() for i in ids if i is not None]
        gone = [i for i in ids if i in self._layers]
        super().removeMapLayers(gone)
        for i in gone:
            n = self._root.findLayer(i)
            while n is not None:
                n._up.removeChildNode(n)
                n = self._root.findLayer(i)
            self._note(i, 'removed')
        if gone:
            self.setDirty()

    def layersByName(self, name):
        return self.mapLayersByName(name)

    # What the page hears: changes are gathered and sent together once Python is idle

    def _note(self, layer, what):
        key = layer if isinstance(layer, str) else layer.id() if layer is not None else ''
        self._changes.setdefault(key, set()).add(what)
        if not self._waiting and _host.bridge is not None and self is QgsProject._one:
            self._waiting = True
            _host.later(0, self._send)

    def _send(self):
        self._waiting = False
        changes, self._changes = self._changes, {}
        show = getattr(_host.bridge, 'layers', None)
        if not show:
            return
        out = []
        for key, what in changes.items():
            if key and 'removed' in what and key not in self._layers:
                out.append({'id': key, 'removed': True})
            elif key in self._layers:
                out.append(self._described(self._layers[key], what))
        order = [{'id': x.id(), 'visible': bool(n and n.isVisible())} for x in self._root.layerOrder() for n in [self._root.findLayer(x)]]
        show(json.dumps({'layers': out, 'order': order}))

    def _described(self, lay, what):
        """One layer as the page draws it: its rows as GeoJSON in longitude and latitude, and its look."""
        from ._style import look

        d = {'id': lay.id(), 'name': lay.name(), 'kind': lay.type().name.lower(), 'opacity': lay.opacity(), 'source': lay.source(),
             'provider': lay.providerType()}
        new = 'added' in what
        ours = getattr(_host.bridge, 'drawnByPage', None)
        hidden = bool(ours and ours(lay.source()))  # the application draws this one itself
        if lay._scales[2]:
            d['scales'] = lay._scales[:2]
        if not hidden and (new or 'style' in what or 'data' in what):
            d['style'] = look(lay)
        if isinstance(lay, QgsVectorLayer):
            if not hidden and (new or 'data' in what) and lay.isSpatial():
                d['data'] = json.loads(lay._as_json(QgsCoordinateReferenceSystem(4326) if lay.crs().isValid() else None))
            d['selected'] = lay.selectedFeatureIds()
        elif not hidden and getattr(lay, '_info', None):
            d['raster'] = {k: v for k, v in lay._info.items() if k not in ('values',)}
            d['raster']['extent4326'] = _corners(lay)
        return d

    # Properties

    def crs(self):
        return self._crs

    def setCrs(self, crs, adjustEllipsoid=False):
        self._follow = False
        self._crs = QgsCoordinateReferenceSystem(crs)
        if adjustEllipsoid and self._crs.isValid():
            self.setEllipsoid(self._crs.ellipsoidAcronym())
        self.crsChanged.emit()

    def ellipsoid(self):
        return self._ellipsoid if self._crs.isValid() else 'NONE'

    def setEllipsoid(self, e):
        self._ellipsoid = e
        self.ellipsoidChanged.emit(e)

    def transformContext(self):
        return self._context

    def setTransformContext(self, c):
        self._context = c

    def distanceUnits(self):
        return self._distance

    def setDistanceUnits(self, u):
        self._distance = u

    def areaUnits(self):
        return self._area

    def setAreaUnits(self, u):
        self._area = u

    def title(self):
        return self._title

    def setTitle(self, v):
        self._title = v
        self.titleChanged.emit()

    def fileName(self):
        return self._file

    absoluteFilePath = fileName

    def setFileName(self, v):
        self._file = v
        self.fileNameChanged.emit()

    def baseName(self):
        return os.path.splitext(os.path.basename(self._file))[0]

    def fileInfo(self):
        from ..PyQt.QtCore import QFileInfo

        return QFileInfo(self._file)

    def homePath(self):
        return self._home or os.path.dirname(self._file)

    absolutePath = homePath

    def setPresetHomePath(self, v):
        self._home = v

    def presetHomePath(self):
        return self._home

    def readPath(self, p):
        return p if os.path.isabs(p) or not self.homePath() else os.path.normpath(os.path.join(self.homePath(), p))

    def writePath(self, p, *_):
        return p

    def isDirty(self):
        return self._dirty

    def setDirty(self, v=True):
        self._dirty = v
        if v:
            self.dirtySet.emit()
        self.isDirtyChanged.emit(v)

    def lastModified(self):
        from ..PyQt.QtCore import QDateTime

        return QDateTime()

    def clear(self):
        self.aboutToBeCleared.emit()
        self.removeAll.emit()
        self.removeAllMapLayers()
        self._root.removeAllChildren()
        self._entries, self._vars, self._file, self._title = {}, {}, '', ''
        self.cleared.emit()
        self._dirty = False

    def read(self, *_):
        _host.absent('QgsProject.read', 'project files are not read in the browser')

    def write(self, *_):
        _host.absent('QgsProject.write', 'project files are not written in the browser')

    def error(self):
        return ''

    def setBadLayerHandler(self, handler):
        self._bad = handler

    def customVariables(self):
        return dict(self._vars)

    def setCustomVariables(self, v):
        self._vars = dict(v)
        self.customVariablesChanged.emit()

    def metadata(self):
        from ._layers import QgsLayerMetadata

        return self.__dict__.setdefault('_meta', QgsLayerMetadata())

    def setMetadata(self, m):
        self._meta = m

    def snappingConfig(self):
        from ._misc import QgsSnappingConfig

        return self.__dict__.setdefault('_snap', QgsSnappingConfig(self))

    def setSnappingConfig(self, c):
        self._snap = c
        self.snappingConfigChanged.emit(c)

    def topologicalEditing(self):
        return False

    def setTopologicalEditing(self, *_):
        pass

    setAvoidIntersectionsMode = setAvoidIntersectionsLayers = setAutoTransaction = setEvaluateDefaultValues = setTopologicalEditing
    setLabelingEngineSettings = setBackgroundColor = setSelectionColor = setFlag = setFlags = setTransactionMode = setTopologicalEditing

    def viewSettings(self):
        return self.__dict__.setdefault('_views', QgsProjectViewSettings())

    def timeSettings(self):
        return Named()

    def displaySettings(self):
        return Named()

    def styleSettings(self):
        return Named()

    def colorScheme(self):
        return None

    def selectionColor(self):
        from ..PyQt.QtGui import QColor

        return QColor(255, 255, 0)

    def backgroundColor(self):
        from ..PyQt.QtGui import QColor

        return QColor(255, 255, 255)

    def createExpressionContext(self):
        from ._expression import QgsExpressionContext, QgsExpressionContextUtils

        return QgsExpressionContext([QgsExpressionContextUtils.globalScope(), QgsExpressionContextUtils.projectScope(self)])

    # Entries plugins keep in the project

    def writeEntry(self, scope, key, value):
        self._entries[scope, key.strip('/')] = value
        self.setDirty()
        return True

    writeEntryBool = writeEntryDouble = writeEntry

    def _entry(self, scope, key, default, fit):
        v = self._entries.get((scope, key.strip('/')))
        try:
            return (fit(v), True) if v is not None else (default, False)
        except (TypeError, ValueError):
            return default, False

    def readEntry(self, scope, key, default=''):
        return self._entry(scope, key, default, str)

    def readNumEntry(self, scope, key, default=0):
        return self._entry(scope, key, default, int)

    def readDoubleEntry(self, scope, key, default=0.0):
        return self._entry(scope, key, default, float)

    def readBoolEntry(self, scope, key, default=False):
        return self._entry(scope, key, default, lambda v: v if isinstance(v, bool) else str(v).lower() in ('true', '1'))

    def readListEntry(self, scope, key, default=()):
        return self._entry(scope, key, list(default), list)

    def removeEntry(self, scope, key):
        k = key.strip('/')
        for at in [a for a in self._entries if a[0] == scope and (not k or a[1] == k or a[1].startswith(k + '/'))]:
            del self._entries[at]
        return True

    def entryList(self, scope, key):
        k = key.strip('/') + '/' if key.strip('/') else ''
        return [a[1][len(k):] for a in self._entries if a[0] == scope and a[1].startswith(k) and '/' not in a[1][len(k):]]

    def subkeyList(self, scope, key):
        k = key.strip('/') + '/' if key.strip('/') else ''
        return sorted({a[1][len(k):].split('/')[0] for a in self._entries if a[0] == scope and a[1].startswith(k) and '/' in a[1][len(k):]})


def _corners(lay):
    try:
        r = lay.extent()
        ct = QgsCoordinateTransform(lay.crs(), QgsCoordinateReferenceSystem(4326))
        return ct._many([(r.xMinimum(), r.yMaximum()), (r.xMaximum(), r.yMaximum()), (r.xMaximum(), r.yMinimum()),
                         (r.xMinimum(), r.yMinimum())])
    except Exception:
        return None


class QgsProjectViewSettings(Named):
    _start = dict(defaultViewExtent=None, presetFullExtent=None, useProjectScales=False, mapScales=None)

    def fullExtent(self):
        r = QgsRectangle()
        p = QgsProject.instance()
        for x in p.layers():
            if x.isValid() and x.isSpatial() and x.extent().isFinite() and not x.extent().isNull():
                r.combineExtentWith(QgsCoordinateTransform(x.crs(), p.crs()).transformBoundingBox(x.extent()))
        return r


class QgsReferencedRectangle(QgsRectangle):
    def __init__(self, r=None, crs=None):
        super().__init__(r) if r is not None else super().__init__()
        self._ref = QgsCoordinateReferenceSystem(crs)

    def crs(self):
        return self._ref


# Writing


_DRIVERS = {'GeoJSON': ('GeoJSON', '.geojson'), 'GPKG': ('GeoPackage', '.gpkg'), 'ESRI Shapefile': ('ESRI Shapefile', '.shp'),
            'CSV': ('Comma Separated Value [CSV]', '.csv'), 'KML': ('Keyhole Markup Language [KML]', '.kml'),
            'GeoJSONSeq': ('GeoJSON - Newline Delimited', '.geojsonl'), 'DXF': ('AutoCAD DXF', '.dxf'), 'GPX': ('GPS eXchange Format [GPX]', '.gpx')}


class QgsVectorFileWriter(QgsFeatureSink):
    class SaveVectorOptions:
        def __init__(self):
            self.driverName, self.layerName, self.fileEncoding, self.actionOnExistingFile = 'GPKG', '', 'UTF-8', 0
            self.datasourceOptions, self.layerOptions, self.attributes, self.attributesExportNames = [], [], [], []
            self.skipAttributeCreation, self.onlySelectedFeatures, self.ct = False, False, None
            self.overrideGeometryType, self.forceMulti, self.includeZ, self.filterExtent = 0, False, False, None
            self.symbologyExport, self.symbologyScale, self.fieldValueConverter, self.feedback = 0, 1.0, None, None
            self.saveMetadata, self.layerMetadata, self.includeConstraints, self.setFieldDomains = False, None, False, True
            self.fieldNameSource = 0

    class FieldValueConverter:
        def fieldDefinition(self, f):
            return f

        def convert(self, i, v):
            return v

    def __init__(self, path='', encoding='UTF-8', fields=None, wkb=0, crs=None, driver='GPKG', *_, **__):
        self._path, self._driver, self._err, self._text = path, driver, 0, ''
        self._layer = _held(path, fields, wkb, crs)
        self._open = True

    @staticmethod
    def create(path, fields, wkb, crs, context, options, *_):
        w = QgsVectorFileWriter(path, 'UTF-8', fields, wkb, crs, options.driverName)
        w._name, w._mode = options.layerName, int(options.actionOnExistingFile)
        if options.driverName not in _DRIVERS:
            w._err, w._text = 1, f'OGR driver for \'{options.driverName}\' not found (OGR error: )'
        return w

    def addFeature(self, f, *_):
        ok, _made = self._layer._store.add([f])
        return ok

    def addFeatures(self, fs, *_):
        ok, _made = self._layer._store.add(fs)
        return ok

    def hasError(self):
        return QgsVectorFileWriter.WriterError(self._err)

    def errorMessage(self):
        return self._text

    lastError = errorMessage

    def driver(self):
        return self._driver

    def flushBuffer(self):
        """Puts the rows in the file. Also happens when the writer is let go, as in QGIS (`del writer`)."""
        if self.__dict__.get('_open') and self._path and not self._err:
            self._open = False
            self._write(self._layer, self._path, self._driver, getattr(self, '_name', ''), getattr(self, '_mode', 0))
        return True

    finalize = flushBuffer

    def __del__(self):
        try:
            self.flushBuffer()
        except Exception:
            _host.report()

    @staticmethod
    def _write(layer, path, driver, name='', mode=0):
        """A layer's rows into a file. The page builds the formats that aren't text."""
        folder = os.path.dirname(path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        if driver in ('GeoJSON', 'GeoJSONSeq'):
            crs = layer.crs()
            geo = crs.isValid() and crs.authid() != 'EPSG:4326' and not crs.authid().startswith('OGC')
            text = layer._as_json()
            if driver == 'GeoJSONSeq':
                text = '\n'.join(json.dumps(f) for f in json.loads(layer._as_json(QgsCoordinateReferenceSystem(4326)))['features'])
            else:
                head = {'type': 'FeatureCollection', 'name': name or os.path.splitext(os.path.basename(path))[0], 'crs': {
                    'type': 'name', 'properties': {'name': f'urn:ogc:def:crs:{crs.authid().replace(":", "::")}' if geo else
                                                   'urn:ogc:def:crs:OGC:1.3:CRS84'}}}
                rows = json.loads(text)['features']
                for r in rows:
                    r.pop('id', None)
                text = json.dumps({**head, 'features': rows}, ensure_ascii=False)
            data = text.encode()
        elif driver == 'CSV':
            data = _csv(layer).encode()
        elif driver == 'KML':
            data = _kml(layer, name or os.path.splitext(os.path.basename(path))[0]).encode()
        elif driver == 'GPKG':
            from ._files import write_gpkg

            write_gpkg(layer, path, name or os.path.splitext(os.path.basename(path))[0], mode)
            _wrote(path)
            return
        elif driver == 'ESRI Shapefile':
            from ._files import write_shp

            write_shp(layer, path, 1)
            for ext in ('.shp', '.shx', '.dbf', '.prj', '.cpg'):
                if os.path.exists(os.path.splitext(path)[0] + ext):
                    _wrote(os.path.splitext(path)[0] + ext)
            return
        else:
            make = getattr(_host.bridge, 'writeLayer', None) if _host.bridge is not None else None
            if not make:
                _host.absent(f'QgsVectorFileWriter({driver!r})', 'no writer for this format is connected')
            meta = {'driver': driver, 'path': path, 'name': name or os.path.splitext(os.path.basename(path))[0], 'mode': mode,
                    'crs': layer.crs().authid(), 'definition': layer.crs().toProj(), 'wkt': layer.crs().toWkt(),
                    'geometry': QgsWkbTypes.displayString(layer.wkbType()), 'fields': [
                        {'name': f.name(), 'type': {INT: 'integer', LONG: 'integer64', DOUBLE: 'double', DATE: 'date', TIME: 'time',
                                                    DATETIME: 'datetime', 1: 'boolean'}.get(f.type(), 'string'), 'length': f.length(),
                         'precision': f.precision()} for f in layer.fields()]}
            old = None
            if os.path.exists(path):
                from pyodide.ffi import to_js

                with open(path, 'rb') as f:
                    old = to_js(f.read())
            files = make(json.dumps(meta), layer._as_json(), old)
            if hasattr(files, 'then'):
                files = _host.wait_for(files)
            for n, content in files.to_py().items():
                with open(os.path.join(folder, n), 'wb') as f:
                    f.write(bytes(content))
                _wrote(os.path.join(folder, n))
            return
        with open(path, 'wb') as f:
            f.write(data)
        _wrote(path)

    @staticmethod
    def _save(layer, path, options, ct=None):
        path = str(path)
        ext = _DRIVERS.get(options.driverName, ('', ''))[1]
        if options.driverName not in _DRIVERS:
            return 1, f"OGR driver for '{options.driverName}' not found (OGR error: )", '', ''
        if ext and not path.lower().endswith((ext, '.json') if ext == '.geojson' else ext):
            path += ext
        if not layer.isValid():
            return 5, 'Invalid layer', '', ''
        fields, take = QgsFields(), []
        for i, f in enumerate(layer.fields()):
            if (not options.attributes or i in options.attributes) and not options.skipAttributeCreation:
                fields.append(f)
                take.append(i)
        ct = options.ct or ct
        crs = ct.destinationCrs() if ct is not None and ct.isValid() else layer.crs()
        wkb = options.overrideGeometryType or layer.wkbType()
        out = _held(path, fields, QgsWkbTypes.multiType(wkb) if options.forceMulti else wkb, crs)
        n, rows = 0, layer.getSelectedFeatures() if options.onlySelectedFeatures else layer.getFeatures()
        extent = QgsGeometry.fromRect(options.filterExtent) if options.filterExtent is not None and not options.filterExtent.isNull() else None
        keep = []
        for f in rows:
            g = f.geometry()
            if extent is not None and not g.intersects(extent):
                continue
            if ct is not None and not g.isNull():
                g.transform(ct)
            r = QgsFeature(fields)
            r.setAttributes([options.fieldValueConverter.convert(i, f._a[i]) if options.fieldValueConverter else f._a[i] for i in take])
            if not g.isNull():
                r.setGeometry(g)
            keep.append(r)
            n += 1
        out._store.add(keep)
        try:
            QgsVectorFileWriter._write(out, path, options.driverName, options.layerName, int(options.actionOnExistingFile))
        except _host.NotInBrowser:
            raise
        except OSError as e:
            return 2, str(e), '', ''
        return 0, '', path, options.layerName or os.path.splitext(os.path.basename(path))[0]

    @staticmethod
    def writeAsVectorFormatV3(layer, path, context, options, *_):
        code, *more = QgsVectorFileWriter._save(layer, path, options)
        return QgsVectorFileWriter.WriterError(code), *more

    @staticmethod
    def writeAsVectorFormatV2(layer, path, context, options, *_):
        code, text, a, b = QgsVectorFileWriter._save(layer, path, options)
        return QgsVectorFileWriter.WriterError(code), text

    @staticmethod
    def writeAsVectorFormat(layer, path, options='UTF-8', dest=None, driverName='GPKG', onlySelected=False, *_, **more):
        if not isinstance(options, str):
            code, text, *_ = QgsVectorFileWriter._save(layer, path, options)
        else:
            o = QgsVectorFileWriter.SaveVectorOptions()
            o.driverName, o.onlySelectedFeatures = more.get('driverName', driverName), more.get('onlySelected', onlySelected)
            o.attributes = more.get('attributes', [])
            ct = dest if isinstance(dest, QgsCoordinateTransform) else QgsCoordinateTransform(layer.crs(), dest) if dest is not None and \
                dest.isValid() else None
            code, text, *_ = QgsVectorFileWriter._save(layer, path, o, ct)
        return QgsVectorFileWriter.WriterError(code), text

    @staticmethod
    def supportedFiltersAndFormats(*_):
        out = []
        for key, (name, ext) in _DRIVERS.items():
            d = Checked()
            d.filterString, d.driverName, d.globs = f'{name} (*{ext} *{ext.upper()})', key, ['*' + ext]
            out.append(d)
        return out

    @staticmethod
    def ogrDriverList(*_):
        out = []
        for key, (name, _ext) in _DRIVERS.items():
            d = Checked()
            d.longName, d.driverName = name, key
            out.append(d)
        return out

    @staticmethod
    def supportedFormatExtensions(*_):
        return [ext[1:] for _, ext in _DRIVERS.values()]

    @staticmethod
    def driverForExtension(ext):
        return next((k for k, (_, e) in _DRIVERS.items() if e == '.' + ext.lower().lstrip('.')), {'json': 'GeoJSON'}.get(ext.lower(), ''))

    @staticmethod
    def filterForDriver(driver):
        name, ext = _DRIVERS.get(driver, ('', ''))
        return f'{name} (*{ext} *{ext.upper()})' if name else ''

    @staticmethod
    def fileFilterString(*_):
        return ';;'.join(QgsVectorFileWriter.filterForDriver(d) for d in _DRIVERS)

    @staticmethod
    def defaultDatasetOptions(*_):
        return []

    defaultLayerOptions = defaultDatasetOptions

    @staticmethod
    def supportsFeatureStyles(*_):
        return False

    @staticmethod
    def deleteShapeFile(path):
        for e in ('.shp', '.shx', '.dbf', '.prj', '.cpg', '.qix'):
            p = os.path.splitext(path)[0] + e
            if os.path.exists(p):
                os.remove(p)
        return True


scoped(QgsVectorFileWriter, 'WriterError', NoError=0, ErrDriverNotFound=1, ErrCreateDataSource=2, ErrCreateLayer=3, ErrAttributeTypeUnsupported=4,
       ErrAttributeCreationFailed=5, ErrProjection=6, ErrFeatureWriteFailed=7, ErrInvalidLayer=8, ErrSavingMetadata=9, Canceled=10)
scoped(QgsVectorFileWriter, 'ActionOnExistingFile', _='CreateOrOverwriteFile CreateOrOverwriteLayer AppendToLayerNoNewFields '
                                                      'AppendToLayerAddFields')
scoped(QgsVectorFileWriter, 'SymbologyExport', NoSymbology=0, FeatureSymbology=1, SymbolLayerSymbology=2)
scoped(QgsVectorFileWriter, 'FieldNameSource', Original=0, PreferAlias=1)
scoped(QgsVectorFileWriter, 'VectorFormatOption', SortRecommended=1, SkipNonSpatialFormats=2, flag=True)


def _held(path, fields, wkb, crs):
    lay = QgsVectorLayer('None', os.path.splitext(os.path.basename(path))[0], 'memory')
    lay._store.wkb = QgsWkbTypes.Type(int(wkb))
    lay._crs = lay._store.crs = QgsCoordinateReferenceSystem(crs)
    lay._store.add_fields(fields or [])
    lay.updateFields()
    return lay


def _wrote(path):
    """A finished file: the page offers it if the user chose its name in a save dialog."""
    if _host.bridge is not None and getattr(_host.bridge, 'wroteFile', None):
        from pyodide.ffi import to_js

        with open(path, 'rb') as f:
            _host.bridge.wroteFile(path, to_js(f.read()))


def _csv(layer):
    out = io.StringIO()
    w = csv.writer(out, lineterminator='\n')
    w.writerow(layer.fields().names())
    for f in layer.getFeatures():
        w.writerow(['' if v == NULL else _text(v) if not isinstance(v, float) else _short(v) for v in f._a])
    return out.getvalue()


def _kml(layer, name):
    from xml.sax.saxutils import escape

    def coords(pts):
        return ' '.join(','.join(repr(float(c)) for c in p[:3]) for p in pts)

    def shape(g):
        k, c = g['type'], g.get('coordinates')
        if k == 'Point':
            return f'<Point><coordinates>{coords([c])}</coordinates></Point>'
        if k == 'LineString':
            return f'<LineString><coordinates>{coords(c)}</coordinates></LineString>'
        if k == 'Polygon':
            return '<Polygon>' + ''.join(f'<{w}BoundaryIs><LinearRing><coordinates>{coords(r)}</coordinates></LinearRing></{w}BoundaryIs>'
                                         for r, w in zip(c, ['outer'] + ['inner'] * len(c))) + '</Polygon>'
        parts = g.get('geometries') or [{'type': k[5:], 'coordinates': x} for x in c]
        return '<MultiGeometry>' + ''.join(map(shape, parts)) + '</MultiGeometry>'

    data = json.loads(layer._as_json(QgsCoordinateReferenceSystem(4326)))
    kinds = {f.name(): {INT: 'int', LONG: 'int', DOUBLE: 'float', STRING: 'string'}.get(f.type(), 'string') for f in layer.fields()}
    rows = []
    for f in data['features']:
        p = f['properties']
        title = next((p[k] for k in p if k.lower() == 'name' and p[k] is not None), None)
        rows.append('<Placemark>' + (f'<name>{escape(str(title))}</name>' if title is not None else '') + '<ExtendedData><SchemaData '
                    'schemaUrl="#fields">' + ''.join(f'<SimpleData name="{escape(k)}">{escape(_short(v) if not isinstance(v, str) else v)}'
                                                     '</SimpleData>' for k, v in p.items() if v is not None) +
                    '</SchemaData></ExtendedData>' + (shape(f['geometry']) if f['geometry'] else '') + '</Placemark>')
    return ('<?xml version="1.0" encoding="utf-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document id="root_doc"><Schema name="fields" '
            'id="fields">' + ''.join(f'<SimpleField name="{escape(k)}" type="{t}"/>' for k, t in kinds.items()) +
            f'</Schema><Folder><name>{escape(name)}</name>' + ''.join(rows) + '</Folder></Document></kml>\n')


__all__ = ['QgsLayerTree', 'QgsLayerTreeGroup', 'QgsLayerTreeLayer', 'QgsLayerTreeNode', 'QgsLayerTreeModel', 'QgsLayerTreeUtils',
           'QgsLayerTreeRegistryBridge', 'QgsRelation', 'QgsRelationManager', 'QgsMapThemeCollection', 'QgsMapLayerStore', 'QgsProject',
           'QgsProjectViewSettings', 'QgsReferencedRectangle', 'QgsVectorFileWriter']
