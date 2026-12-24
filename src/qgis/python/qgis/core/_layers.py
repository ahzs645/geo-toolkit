"""Map layers: the common base, vector layers with their edit sessions, rasters and the lighter kinds."""
import json
import math
import re
import uuid

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QObject, pyqtSignal
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform
from ._data import (QgsDefaultValue, QgsFeature, QgsFeatureIterator, QgsFeatureRequest, QgsField, QgsFields, _deliver, _filtered,
                    _open, _sort_key, _Store)
from ._enums import Named, Qgis, QgsWkbTypes
from ._geometry import QgsGeometry, QgsRectangle


class QgsLayerMetadata(Named):
    _start = dict(identifier='', title='', abstract='', type='', language='', keywords=None, categories=None, contacts=None, links=None,
                  history=None, licenses=None, rights=None, encoding='', crs=None, parentIdentifier='')

    def addHistoryItem(self, text):
        self._v['history'] = (self._v['history'] or []) + [text]


class QgsError(Checked):
    def __init__(self, text=''):
        self._t = text

    def message(self, *_):
        return self._t

    summary = message

    def isEmpty(self):
        return not self._t


class QgsMapLayerStyleManager(QObject):
    def __init__(self, layer=None):
        super().__init__(layer)
        self._now, self._all = 'default', ['default']

    def currentStyle(self):
        return self._now

    def styles(self):
        return self._all

    def addStyleFromLayer(self, name):
        self._all.append(name)
        return True

    def setCurrentStyle(self, name):
        self._now = name
        return name in self._all


class QgsMapLayer(QObject):
    nameChanged = pyqtSignal()
    repaintRequested = pyqtSignal(bool)
    styleChanged = pyqtSignal()
    legendChanged = pyqtSignal()
    crsChanged = pyqtSignal()
    dataChanged = pyqtSignal()
    willBeDeleted = pyqtSignal()
    configChanged = pyqtSignal()
    metadataChanged = pyqtSignal()
    dataSourceChanged = pyqtSignal()
    rendererChanged = pyqtSignal()
    opacityChanged = pyqtSignal(float)
    customPropertyChanged = pyqtSignal(str)
    editingStarted = pyqtSignal()
    editingStopped = pyqtSignal()
    layerModified = pyqtSignal()
    flagsChanged = pyqtSignal()
    recalculateExtents = pyqtSignal()
    beforeResolveReferences = pyqtSignal(object)
    _kind = Qgis.LayerType.Plugin

    def __init__(self, name='', source='', provider=''):
        super().__init__(None)
        self._name, self._source, self._provider_name = name, source, provider
        self._id = re.sub(r'\W', '_', name or 'layer') + '_' + str(uuid.uuid4()).replace('-', '_')
        self._crs, self._ok, self._props, self._opacity = QgsCoordinateReferenceSystem(), False, {}, 1.0
        self._title = self._abstract = self._error_text = ''
        self._meta, self._flags, self._scales = QgsLayerMetadata(), 7, (0.0, 0.0, False)
        self._styles, self._project = QgsMapLayerStyleManager(self), None

    def id(self):
        return self._id

    def setId(self, i):
        self._id = i
        return True

    def name(self):
        return self._name

    def setName(self, v):
        if v != self._name:
            self._name = v
            self.nameChanged.emit()
            self._touch('name')

    def type(self):
        return self._kind

    def source(self):
        return self._source

    def publicSource(self, *_):
        return self._source

    def decodedSource(self, source, *_):
        return source

    def providerType(self):
        return self._provider_name

    def dataProvider(self):
        return None

    def isValid(self):
        return self._ok

    def isSpatial(self):
        return True

    def isTemporary(self):
        return self._provider_name == 'memory' or self._source.split('|')[0].startswith(('/tmp', 'blob:'))

    def isEditable(self):
        return False

    def isInScaleRange(self, scale):
        lo, hi, on = self._scales
        return not on or (not lo or scale <= lo) and (not hi or scale >= hi)

    def crs(self):
        return self._crs

    def setCrs(self, crs, emitSignal=True):
        self._crs = QgsCoordinateReferenceSystem(crs)
        self.crsChanged.emit()
        self._touch('data')

    def extent(self):
        return QgsRectangle()

    def wgs84Extent(self, *_):
        return QgsCoordinateTransform(self.crs(), QgsCoordinateReferenceSystem(4326)).transformBoundingBox(self.extent())

    def title(self):
        return self._title

    def setTitle(self, v):
        self._title = v

    def abstract(self):
        return self._abstract

    def setAbstract(self, v):
        self._abstract = v

    def _kept(name):  # noqa: N805
        return (lambda self: self.__dict__.get('_x_' + name, '')), (lambda self, v: self.__dict__.__setitem__('_x_' + name, v))

    shortName, setShortName = _kept('shortName')
    attribution, setAttribution = _kept('attribution')
    keywordList, setKeywordList = _kept('keywordList')
    dataUrl, setDataUrl = _kept('dataUrl')
    legendUrl, setLegendUrl = _kept('legendUrl')
    refreshOnNotifyMessage, setRefreshOnNotifyMessage = _kept('notify')
    originalXmlProperties, setOriginalXmlProperties = _kept('xml')
    del _kept

    def metadata(self):
        return self._meta

    def setMetadata(self, m):
        self._meta = m

    def htmlMetadata(self):
        return f'<h1>{self._name}</h1><p>{self._source}</p>'

    def error(self):
        return QgsError(self._error_text)

    def flags(self):
        return QgsMapLayer.LayerFlag(self._flags)

    def setFlags(self, f):
        self._flags = int(f)
        self.flagsChanged.emit()

    def readOnly(self):
        return False

    def customProperty(self, key, default=None):
        return self._props.get(key, default)

    def setCustomProperty(self, key, value):
        self._props[key] = value
        self.customPropertyChanged.emit(key)

    def removeCustomProperty(self, key):
        self._props.pop(key, None)

    def customPropertyKeys(self):
        return list(self._props)

    def customProperties(self):
        return QgsObjectCustomProperties(self._props)

    def setCustomProperties(self, p):
        self._props = dict(p._p if hasattr(p, '_p') else p)

    def opacity(self):
        return self._opacity

    def setOpacity(self, v):
        self._opacity = v
        self.opacityChanged.emit(v)
        self._touch('style')

    def minimumScale(self):
        return self._scales[0]

    def maximumScale(self):
        return self._scales[1]

    def hasScaleBasedVisibility(self):
        return self._scales[2]

    def setMinimumScale(self, v):
        self._scales = v, self._scales[1], self._scales[2]
        self._touch('style')

    def setMaximumScale(self, v):
        self._scales = self._scales[0], v, self._scales[2]
        self._touch('style')

    def setScaleBasedVisibility(self, v):
        self._scales = *self._scales[:2], bool(v)
        self._touch('style')

    def styleManager(self):
        return self._styles

    def blendMode(self):
        return self.__dict__.get('_blend', 0)

    def setBlendMode(self, v):
        self._blend = v

    def triggerRepaint(self, deferredUpdate=False):
        self.repaintRequested.emit(deferredUpdate)
        self._touch('style')

    repaint = triggerRepaint

    def emitStyleChanged(self):
        self.styleChanged.emit()
        self._touch('style')

    def reload(self):
        self.dataChanged.emit()
        self._touch('data')

    def setAutoRefreshEnabled(self, *_):
        pass

    setAutoRefreshInterval = setAutoRefreshMode = setAutoRefreshEnabled

    def hasAutoRefreshEnabled(self):
        return False

    def project(self):
        return self._project

    def undoStack(self):
        from ..PyQt.QtWidgets import QUndoStack

        if self.__dict__.get('_undo') is None:
            self._undo = QUndoStack(self)
        return self._undo

    def loadNamedStyle(self, path, *_):
        from ._style import read_qml

        try:
            with open(path, encoding='utf-8') as f:
                text = f.read()
        except OSError as e:
            return str(e), False
        ok = read_qml(self, text)
        self.emitStyleChanged()
        return '' if ok else 'The style uses a renderer that is not available in the browser yet', ok

    def saveNamedStyle(self, path, *_):
        from ._style import write_qml

        with open(path, 'w', encoding='utf-8') as f:
            f.write(write_qml(self))
        return 'Created default style file as ' + path, True

    def importNamedStyle(self, doc, *_):
        from ._style import read_qml

        return read_qml(self, doc.toString()), ''

    def exportNamedStyle(self, doc, *_):
        from ._style import write_qml

        doc.setContent(write_qml(self))

    def loadDefaultStyle(self):
        return '', False

    def styleURI(self):
        return self._source.split('|')[0].rsplit('.', 1)[0] + '.qml'

    def _touch(self, what):
        """Tells the page that a layer it shows has changed."""
        p = self._project
        if p is not None:
            p._note(self, what)

    def _version(self):
        return 0

    def clone(self):
        c = type(self).__new__(type(self))
        QgsMapLayer.__init__(c, self._name, self._source, self._provider_name)
        keep = {k: v for k, v in self.__dict__.items() if k in (
            '_crs', '_ok', '_opacity', '_title', '_abstract', '_scales', '_flags', '_store', '_fields', '_wkb', '_provider', '_renderer',
            '_labels', '_labels_on', '_subset', '_edit', '_joins', '_expr', '_meta', '_grid', '_info')}
        c.__dict__.update(keep)
        c._props = dict(self._props)
        c._start_clone(self)
        return c

    def _start_clone(self, other):
        pass

    @staticmethod
    def formatLayerName(name):
        return name.replace('_', ' ')

    def __eq__(self, o):
        return self is o

    __hash__ = object.__hash__

    def __repr__(self):
        return f"<{type(self).__name__}: '{self._name}' ({self._provider_name})>" if self._ok else f'<{type(self).__name__}: (invalid)>'


scoped(QgsMapLayer, 'LayerFlag', Identifiable=1, Removable=2, Searchable=4, Private=8, flag=True)
QgsMapLayer.LayerFlags = QgsMapLayer.LayerFlag
QgsMapLayer.LayerType = Qgis.LayerType
for _n, _v in dict(VectorLayer=0, RasterLayer=1, PluginLayer=2, MeshLayer=3, VectorTileLayer=4, AnnotationLayer=5, PointCloudLayer=6,
                   GroupLayer=7).items():
    setattr(QgsMapLayer, _n, Qgis.LayerType(_v))
scoped(QgsMapLayer, 'StyleCategory', LayerConfiguration=1, Symbology=2, Symbology3D=4, Labeling=8, Fields=16, Forms=32, Actions=64, MapTips=128,
       Diagrams=256, AttributeTable=512, Rendering=1024, CustomProperties=2048, AllStyleCategories=4095, flag=True)


class QgsObjectCustomProperties(Checked):
    def __init__(self, p=None):
        self._p = dict(p or {})

    def keys(self):
        return list(self._p)

    def value(self, k, default=None):
        return self._p.get(k, default)

    def setValue(self, k, v):
        self._p[k] = v

    def remove(self, k):
        self._p.pop(k, None)

    def contains(self, k):
        return k in self._p


class QgsDataProvider(QObject):
    dataChanged = pyqtSignal()
    fullExtentCalculated = pyqtSignal()
    notify = pyqtSignal(str)

    class ProviderOptions:
        def __init__(self, *_):
            self.transformContext, self.driverName, self.layerName = None, '', ''


# Vector layers


class _Source:
    """What a feature source offers whichever store is behind it."""

    def getFeature(self, i):
        return next(iter(self.getFeatures(QgsFeatureRequest(i))), QgsFeature())

    def hasFeatures(self):
        return Qgis.FeatureAvailability.FeaturesAvailable if self.featureCount() else Qgis.FeatureAvailability.NoFeaturesAvailable

    def sourceName(self):
        return self.name()

    def sourceCrs(self):
        return self.crs()

    def sourceExtent(self):
        return self.extent()

    def hasSpatialIndex(self):
        return Qgis.SpatialIndexPresence.Present

    def allFeatureIds(self):
        return {f.id() for f in self.getFeatures(QgsFeatureRequest().setFlags(1).setNoAttributes())}

    def uniqueValues(self, i, limit=-1):
        out = set()
        for f in self.getFeatures(QgsFeatureRequest().setFlags(1).setSubsetOfAttributes([i])):
            v = f._a[i] if 0 <= i < len(f._a) else NULL
            out.add(v if not isinstance(v, (list, dict)) else json.dumps(v))
            if 0 <= limit <= len(out):
                break
        return out

    def _values(self, i):
        return [f._a[i] for f in self.getFeatures(QgsFeatureRequest().setFlags(1).setSubsetOfAttributes([i])) if 0 <= i < len(
            f._a) and f._a[i] != NULL]

    def minimumValue(self, i):
        return min(self._values(i), key=_sort_key, default=NULL)

    def maximumValue(self, i):
        return max(self._values(i), key=_sort_key, default=NULL)

    def minimumAndMaximumValue(self, i):
        return self.minimumValue(i), self.maximumValue(i)

    def materialize(self, request, feedback=None):
        kind = QgsWkbTypes.displayString(self.wkbType())
        out = QgsVectorLayer(kind if self.wkbType() != 100 else 'None', self.sourceName(), 'memory')
        out._crs = out._store.crs = request._crs or self.sourceCrs()
        out._store.add_fields(self.fields())
        out.updateFields()
        out._store.add(self.getFeatures(request), True)
        return out


class QgsFeatureSource(_Source):
    pass


class QgsFeatureSink:
    def addFeatures(self, fs, *_):
        return all([self.addFeature(f) for f in fs])

    def finalize(self):
        pass

    def flushBuffer(self):
        return True

    def lastError(self):
        return ''


scoped(QgsFeatureSink, 'Flag', FastInsert=2, RollBackOnErrors=4, flag=True)
QgsFeatureSink.Flags = QgsFeatureSink.Flag
scoped(QgsFeatureSink, 'SinkFlag', OverwriteExisting=2, RegeneratePrimaryKey=1, flag=True)
QgsFeatureSource.SpatialIndexPresence = Qgis.SpatialIndexPresence


class QgsVectorDataProvider(_Source, QgsDataProvider):
    def __init__(self, layer):
        super().__init__(None)
        self._store, self._of, self._encoding, self._errors = layer._store, layer, 'UTF-8', []

    def name(self):
        return self._of._provider_name

    def description(self):
        return self.name() + ' provider'

    def storageType(self):
        return {'memory': 'Memory storage', 'delimitedtext': 'Delimited text file'}.get(self.name(), {
            '.geojson': 'GeoJSON', '.json': 'GeoJSON', '.shp': 'ESRI Shapefile', '.gpkg': 'GPKG', '.kml': 'KML'}.get(re.sub(
                r'^.*(\.\w+)(\|.*)?$', r'\1', self._of._source).lower(), self.name()))

    def isValid(self):
        return True

    def dataSourceUri(self, *_):
        return self._of._source

    def uri(self):
        from ._misc import QgsDataSourceUri

        return QgsDataSourceUri(self._of._source)

    def crs(self):
        return self._store.crs

    def wkbType(self):
        return self._store.wkb

    def fields(self):
        return QgsFields(self._store.fields)

    def fieldNameIndex(self, name):
        return self._store.fields.lookupField(name)

    fieldNameMap = lambda self: {f._name: i for i, f in enumerate(self._store.fields)}  # noqa: E731

    def attributeIndexes(self):
        return list(range(len(self._store.fields)))

    def pkAttributeIndexes(self):
        return []

    def featureCount(self):
        if self._of._subset:
            return sum(1 for _ in self.getFeatures(QgsFeatureRequest().setFlags(1)))
        return self._store.count()

    def extent(self):
        return self._store.extent()

    def updateExtents(self):
        self._store.changed()

    def getFeatures(self, request=None, *_):
        q = _as_request(request)
        s = self._store

        def make():
            rows = s.pick(q)
            if self._of._subset:
                rows = _filtered(rows, QgsFeatureRequest(self._of._subset), s.fields, s.crs)
            return _deliver(_filtered(rows, q, s.fields, s.crs), q, QgsFields(s.fields), s.crs)

        return QgsFeatureIterator(make)

    def addFeatures(self, features, *_):
        self._store.error = ''
        ok, made = self._store.add(features, strict=self._of._provider_name == 'memory')
        if self._store.error:
            self._errors.append(self._store.error)
        out = []
        for f, r in zip(features, made) if isinstance(features, (list, tuple)) else ():
            f._id = r._id
        for r in made:
            out.append(QgsFeature(r))
        self._after('data')
        return ok, out

    def addFeature(self, f, *_):
        ok, _made = self.addFeatures([f])
        return ok

    def deleteFeatures(self, ids):
        rows = self._store.rows
        ok = all([rows.pop(i, None) is not None for i in ids])
        self._store.changed()
        self._after('data')
        return ok

    def truncate(self):
        self._store.rows.clear()
        self._store.changed()
        self._after('data')
        return True

    def changeAttributeValues(self, changes):
        ok = True
        for fid, values in changes.items():
            r = self._store.rows.get(fid)
            if r is None:
                ok = False
                continue
            for i, v in values.items():
                if 0 <= i < len(self._store.fields):
                    r._a[i] = self._store.fields[i]._fit(v)[1]
        self._store.version += 1
        self._after('data')
        return ok

    def changeGeometryValues(self, changes):
        for fid, g in changes.items():
            if fid in self._store.rows:
                self._store.rows[fid]._g = QgsGeometry(g) if g is not None and not g.isNull() else None
        self._store.changed()
        self._after('data')
        return True

    def changeFeatures(self, values, shapes):
        return self.changeAttributeValues(values) and self.changeGeometryValues(shapes)

    def addAttributes(self, fields):
        ok = self._store.add_fields(fields)
        self._after('data')
        return ok

    def deleteAttributes(self, ids):
        return self._store.drop_fields(ids)

    def renameAttributes(self, names):
        for i, n in names.items():
            self._store.fields.rename(i, n)
        return True

    def _after(self, what):
        self.dataChanged.emit()
        self._of._changed(what)

    def createSpatialIndex(self):
        return True

    def createAttributeIndex(self, *_):
        return True

    def capabilitiesString(self):
        return ('Add Features, Delete Features, Change Attribute Values, Add Attributes, Delete Attributes, Rename Attributes, '
                'Create Spatial Index, Fast Access to Features at ID, Change Geometries')

    def subsetString(self):
        return self._of._subset

    def setSubsetString(self, text, *_):
        return self._of.setSubsetString(text)

    def supportsSubsetString(self):
        return True

    def encoding(self):
        return self._encoding

    def setEncoding(self, v):
        self._encoding = v

    def nativeTypes(self):
        out = []
        for name, kind, t in (('Whole Number (integer)', 'integer', 2), ('Whole Number (integer 64 bit)', 'int8', 4),
                              ('Decimal Number (real)', 'double', 6), ('Text (string)', 'string', 10), ('Date', 'date', 14),
                              ('Time', 'time', 15), ('Date & Time', 'datetime', 16), ('Boolean', 'bool', 1)):
            n = QgsVectorDataProvider.NativeType()
            n.mTypeDesc, n.mTypeName, n.mType, n.mMinLen, n.mMaxLen, n.mMinPrec, n.mMaxPrec, n.mSubType = name, kind, t, 0, 255, 0, 15, 0
            out.append(n)
        return out

    class NativeType:
        pass

    def supportedType(self, field):
        return True

    def defaultValue(self, i):
        return NULL

    def defaultValueClause(self, i):
        return ''

    def fieldConstraints(self, i):
        return 0

    def doesStrictFeatureTypeCheck(self):
        return True

    def isSaveAndLoadStyleToDatabaseSupported(self):
        return False

    def errors(self):
        return self._errors

    def hasErrors(self):
        return bool(self._errors)

    def clearErrors(self):
        self._errors = []

    def error(self):
        return QgsError(self._errors[-1] if self._errors else '')

    def lastError(self):
        return self._errors[-1] if self._errors else ''

    def forceReload(self):
        self._of._changed('data')

    reloadData = forceReload

    def enterUpdateMode(self):
        return True

    leaveUpdateMode = enterUpdateMode

    def transaction(self):
        return None

    def geometryColumnName(self):
        return ''

    def setTransformContext(self, *_):
        pass


scoped(QgsVectorDataProvider, 'Capability', NoCapabilities=0, AddFeatures=1, DeleteFeatures=2, ChangeAttributeValues=4, AddAttributes=8,
       DeleteAttributes=16, CreateSpatialIndex=64, SelectAtId=128, ChangeGeometries=256, SelectEncoding=8192, CreateAttributeIndex=4096,
       SimplifyGeometries=16384, FastTruncate=1 << 20, TransactionSupport=1 << 17, CircularGeometries=1 << 18, RenameAttributes=1 << 16,
       ReadLayerMetadata=1 << 22, flag=True)
QgsVectorDataProvider.capabilities = lambda self: QgsVectorDataProvider.Capability(
    1 | 2 | 4 | 8 | 16 | 64 | 128 | 256 | 1 << 16 | 1 << 20)
QgsVectorDataProvider.EditingCapabilities = QgsVectorDataProvider.Capability(1 | 2 | 4 | 8 | 16 | 256 | 1 << 16)


def _as_request(q):
    return q if isinstance(q, QgsFeatureRequest) else QgsFeatureRequest() if q is None else QgsFeatureRequest(q)


class _Step:
    """One change to a layer being edited: the rows it touched as they were before (None: not there), and the columns."""

    def __init__(self, layer):
        self.layer, self.rows, self.fields = layer, {}, None

    def id(self):
        return -1

    def text(self):
        return ''

    def isObsolete(self):
        return False

    def undo(self):
        self._swap()

    redo = undo

    def _swap(self):
        layer = self.layer
        e = layer._edit
        now = {i: e._rows.get(i) for i in self.rows if i is not None}
        for i, r in self.rows.items():
            if r is not None:
                e._rows[i] = r
            else:
                e._rows.pop(i, None)
        if any(r is None for r in now.values()):  # rows that come back go where they were
            e._rows = {i: e._rows[i] for i in sorted(e._rows, key=lambda i: (i < 0, abs(i)))}
        if self.fields:
            e.fields, self.fields = self.fields, e.fields
            for i, r in e._rows.items():
                if layer._store.rows.get(i) is not r:
                    r._f = e.fields
            layer.updateFields()
        was, self.rows = self.rows, now
        e.changed()
        stack = layer.undoStack()
        e.touched = stack.index() != stack.cleanIndex()
        for i, new in was.items():
            old = now.get(i)
            if new is None and old is not None:
                layer.featureDeleted.emit(i)
                layer.modifySelection([], [i])
            elif old is None and new is not None:
                layer.featureAdded.emit(i)
            elif new is not None and not self.fields:
                if new._g is not old._g:
                    layer.geometryChanged.emit(i, new.geometry())
                for k, v in enumerate(new._a):
                    if v != old._a[k]:
                        layer.attributeValueChanged.emit(i, k, v)
        layer.layerModified.emit()
        layer._changed('data')


class QgsVectorLayerEditBuffer(QObject):
    def __init__(self, layer):
        super().__init__(layer)
        self._l = layer

    def _split(self):
        old, new = self._l._store.rows, self._l._edit.rows
        return old, new

    def isModified(self):
        return self._l.isModified()

    def addedFeatures(self):
        old, new = self._split()
        return {i: QgsFeature(f) for i, f in new.items() if i not in old}

    def deletedFeatureIds(self):
        old, new = self._split()
        return [i for i in old if i not in new]

    def changedAttributeValues(self):
        old, new = self._split()
        out = {}
        for i, f in new.items():
            if i in old and old[i] is not f:
                d = {k: v for k, v in enumerate(f._a) if k >= len(old[i]._a) or v != old[i]._a[k]}
                if d:
                    out[i] = d
        return out

    def changedGeometries(self):
        old, new = self._split()
        return {i: f.geometry() for i, f in new.items() if i in old and old[i]._g is not f._g}

    def addedAttributes(self):
        n = self._l._store.fields.names()
        return [f for f in self._l._edit.fields if f._name not in n]

    def deletedAttributeIds(self):
        n = self._l._edit.fields.names()
        return [i for i, f in enumerate(self._l._store.fields) if f._name not in n]


class QgsVectorLayer(_Source, QgsMapLayer):
    selectionChanged = pyqtSignal(object, object, bool)
    featureAdded = pyqtSignal(object)
    featureDeleted = pyqtSignal(object)
    featuresDeleted = pyqtSignal(object)
    attributeValueChanged = pyqtSignal(object, int, object)
    geometryChanged = pyqtSignal(object, object)
    attributeAdded = pyqtSignal(int)
    attributeDeleted = pyqtSignal(int)
    updatedFields = pyqtSignal()
    beforeCommitChanges = pyqtSignal(bool)
    afterCommitChanges = pyqtSignal()
    beforeRollBack = pyqtSignal()
    afterRollBack = pyqtSignal()
    beforeEditingStarted = pyqtSignal()
    allowCommitChanged = pyqtSignal()
    committedFeaturesAdded = pyqtSignal(str, object)
    committedFeaturesRemoved = pyqtSignal(str, object)
    committedAttributeValuesChanges = pyqtSignal(str, object)
    committedGeometriesChanges = pyqtSignal(str, object)
    committedAttributesAdded = pyqtSignal(str, object)
    committedAttributesDeleted = pyqtSignal(str, object)
    editCommandStarted = pyqtSignal(str)
    editCommandEnded = pyqtSignal()
    editCommandDestroyed = pyqtSignal()
    labelingFontNotFound = pyqtSignal(object, str)
    displayExpressionChanged = pyqtSignal()
    mapTipTemplateChanged = pyqtSignal()
    subsetStringChanged = pyqtSignal()
    readOnlyChanged = pyqtSignal()
    symbolFeatureCountMapChanged = pyqtSignal()
    supportsEditingChanged = pyqtSignal()
    raiseError = pyqtSignal(str)
    _kind = Qgis.LayerType.Vector

    class LayerOptions:
        def __init__(self, *a, **k):
            self.loadDefaultStyle, self.readExtentFromXml, self.skipCrsValidation = True, False, False
            self.transformContext, self.fallbackCrs, self.fallbackWkbType, self.loadAllStoredStyles = None, None, 0, False
            self.forceReadOnly = False

    class DeleteContext:
        def __init__(self, *_):
            pass

    def __init__(self, path='', baseName='', providerLib='', options=None):
        path = str(path)
        if not providerLib and path:
            providerLib = 'memory' if re.match(r'(?i)(multi)?(point|line(string)?|polygon|none|nogeometry)', path) and '/' not in path.split(
                '?')[0] else 'ogr'
        super().__init__(baseName, path, providerLib)
        self._selected, self._fields, self._edit, self._subset, self._joins, self._expr = [], QgsFields(), None, '', [], []
        self._read_only, self._renderer, self._labels, self._labels_on = False, None, None, False
        self._display, self._tip, self._provider, self._store = '', '', None, None
        self._aliases, self._macros = {}, []
        if path or providerLib == 'memory':
            self._load(path, providerLib)
        if providerLib == 'memory' and self._ok and 'uid=' not in path:  # so that two layers never share a source
            self._source += f"{'&' if '?' in path else '?'}uid={{{uuid.uuid4()}}}"

    def _load(self, path, provider):
        try:
            store = _open(path, provider)
        except _host.NotInBrowser:
            raise
        except Exception as e:  # a file that can't be read makes an invalid layer, as in QGIS
            self._error_text = str(e)
            store = None
        self._store = store
        self._ok = store is not None
        if store is None:
            self._store = _Store(100)
        self._crs = self._store.crs
        self._provider = QgsVectorDataProvider(self) if self._ok else None
        self.updateFields()
        if '|' in path:
            m = re.search(r'\|subset=(.*)$', path)
            if m:
                self._subset = m[1]

    @staticmethod
    def _of_store(store, name, source='', provider='ogr'):
        lay = QgsVectorLayer('', name, provider)
        lay._source = source
        lay._store, lay._ok, lay._crs = store, True, store.crs
        lay._provider = QgsVectorDataProvider(lay)
        lay.updateFields()
        return lay

    def _start_clone(self, other):
        self._selected, self._edit = list(other._selected), None
        self._provider = QgsVectorDataProvider(self) if self._ok else None
        self._fields = QgsFields(other._fields)
        self._renderer = other._renderer.clone() if other._renderer else None
        self._labels = other._labels.clone() if other._labels else None
        self._read_only, self._display, self._tip, self._aliases, self._macros = other._read_only, other._display, other._tip, {}, []

    def setDataSource(self, source, name, provider, options=None, *_):
        self._source, self._name, self._provider_name = source, name or self._name, provider
        self._load(source, provider)
        self.dataSourceChanged.emit()
        self._touch('data')

    def isSpatial(self):
        return self.wkbType() != 100

    def dataProvider(self):
        return self._provider

    def _version(self):
        s = self._edit or self._store
        return id(s), s.version

    def _now(self):
        return self._edit if self._edit is not None else self._store

    # Fields

    def fields(self):
        return self._fields

    def attributeList(self):
        return list(range(len(self._fields)))

    def primaryKeyAttributes(self):
        return []

    def updateFields(self):
        old = {f._name: f for f in self._fields}
        out = QgsFields()
        for f in self._now().fields:
            f = QgsField(f)
            if f._name in old:
                o = old[f._name]
                f._alias, f._default, f._widget, f._limits = o._alias or f._alias, o._default, o._widget, o._limits
            out.append(f)
        for j in self._joins:
            other = j.joinLayer()
            if other is None:
                continue
            want = j.joinFieldNamesSubset()
            pre = j.prefix() if j._v['prefix'] is not None else other.name() + '_'
            for f in other.fields():
                if f._name != j.joinFieldName() and (not want or f._name in want):
                    g = QgsField(f)
                    g._name = pre + f._name
                    out.append(g, QgsFields.FieldOrigin.OriginJoin)
        for i, (_, f) in enumerate(self._expr):
            out.append(f, QgsFields.FieldOrigin.OriginExpression, i)
        self._fields = out
        self.updatedFields.emit()

    def _extra(self):
        return bool(self._expr or self._joins)

    def _full(self, rows):
        """Rows with joined and worked-out columns added."""
        from ._expression import QgsExpression, QgsExpressionContext, QgsExpressionContextUtils

        lookups = []
        for j in self._joins:
            other = j.joinLayer()
            if other is None:
                continue
            key = other.fields().lookupField(j.joinFieldName())
            want = j.joinFieldNamesSubset()
            take = [i for i, f in enumerate(other.fields()) if i != key and (not want or f._name in want)]
            table = {}
            for f in other.getFeatures(QgsFeatureRequest().setFlags(1)):
                table.setdefault(f._a[key], [f._a[i] for i in take])
            lookups.append((self._now().fields.lookupField(j.targetFieldName()), table, len(take)))
        work = [(QgsExpression(x), f) for x, f in self._expr]
        ctx = None
        if work:
            ctx = QgsExpressionContext(QgsExpressionContextUtils.globalProjectLayerScopes(self))
            ctx.setFields(self._fields)
        for r in rows:
            f = QgsFeature.__new__(QgsFeature)
            f._ok, f._id, f._f, f._g, f._a = True, r._id, self._fields, r._g, list(r._a)
            for at, table, n in lookups:
                f._a += table.get(r._a[at], [NULL] * n) if at >= 0 else [NULL] * n
            for x, fd in work:
                ctx.setFeature(f)
                f._a.append(fd._fit(x.evaluate(ctx))[1])
            yield f

    def addExpressionField(self, x, field):
        self._expr.append((x, QgsField(field)))
        self.updateFields()
        return len(self._fields) - 1

    def removeExpressionField(self, i):
        del self._expr[self._fields.fieldOriginIndex(i)]
        self.updateFields()

    def expressionField(self, i):
        return self._expr[self._fields.fieldOriginIndex(i)][0]

    def updateExpressionField(self, i, x):
        n = self._fields.fieldOriginIndex(i)
        self._expr[n] = (x, self._expr[n][1])

    def addJoin(self, info):
        self._joins.append(info)
        self.updateFields()
        return True

    def removeJoin(self, layerId):
        n = len(self._joins)
        self._joins = [j for j in self._joins if j.joinLayerId() != layerId]
        self.updateFields()
        return n != len(self._joins)

    def vectorJoins(self):
        return list(self._joins)

    def attributeAlias(self, i):
        return self._fields[i].alias() if self._fields.exists(i) else ''

    def setFieldAlias(self, i, alias):
        self._fields[i].setAlias(alias)
        self.updatedFields.emit()

    def removeFieldAlias(self, i):
        self.setFieldAlias(i, '')

    def attributeAliases(self):
        return {f._name: f._alias for f in self._fields}

    def attributeDisplayName(self, i):
        return self._fields[i].displayName() if self._fields.exists(i) else ''

    def editorWidgetSetup(self, i):
        return self._fields[i].editorWidgetSetup()

    def setEditorWidgetSetup(self, i, s):
        self._fields[i].setEditorWidgetSetup(s)

    def defaultValueDefinition(self, i):
        return self._fields[i].defaultValueDefinition() if self._fields.exists(i) else QgsDefaultValue()

    def setDefaultValueDefinition(self, i, d):
        self._fields[i].setDefaultValueDefinition(d)

    def defaultValue(self, i, feature=None, context=None):
        from ._expression import QgsExpression

        d = self.defaultValueDefinition(i)
        return QgsExpression(d.expression()).evaluate(context or feature) if d else NULL

    def setFieldConstraint(self, i, c, *_):
        self._fields[i].constraints().setConstraint(c)

    def fieldConstraints(self, i):
        return self._fields[i].constraints().constraints()

    def setConstraintExpression(self, i, x, text=''):
        self._fields[i].constraints().setConstraintExpression(x)

    def displayField(self):
        x = self.displayExpression()
        m = re.fullmatch(r'"(.*)"', x)
        return m[1] if m else ''

    def displayExpression(self):
        if self._display:
            return self._display
        names = self._fields.names()
        best = next((n for w in ('name', 'title', 'heritage', 'desc', 'id') for n in names if w in n.lower()), names[0] if names else '')
        return f'"{best}"' if best else ''

    def setDisplayExpression(self, x):
        self._display = x

    def mapTipTemplate(self):
        return self._tip

    def setMapTipTemplate(self, t):
        self._tip = t

    def setMapTipsEnabled(self, *_):
        pass

    def attributeTableConfig(self):
        return self.__dict__.setdefault('_table', QgsAttributeTableConfig())

    def setAttributeTableConfig(self, c):
        self._table = c

    def editFormConfig(self):
        return self.__dict__.setdefault('_form', QgsEditFormConfig())

    def setEditFormConfig(self, c):
        self._form = c

    def actions(self):
        return self.__dict__.setdefault('_actions', QgsActionManager(self))

    # Features

    def wkbType(self):
        return self._store.wkb

    def geometryType(self):
        return QgsWkbTypes.geometryType(self._store.wkb)

    def featureCount(self, *legend):
        if legend:
            return -1
        if self._edit is not None:
            return len(self._edit.rows)
        return self._provider.featureCount() if self._provider else 0

    def extent(self):
        return self._now().extent() if not self._subset else self._bounds()

    def _bounds(self):
        r = QgsRectangle()
        for f in self.getFeatures():
            if f.hasGeometry():
                r.combineExtentWith(f._g.boundingBox())
        return r

    def updateExtents(self, *_):
        self._now().changed()

    def getFeatures(self, request=None):
        q = _as_request(request)
        if not self._ok:
            return QgsFeatureIterator()

        def make():
            s = self._now()
            if self._extra():
                plain = QgsFeatureRequest(q)
                plain._x, plain._order, plain._limit = None, [], -1
                rows = self._full(s.pick(plain))
            else:
                rows = s.pick(q)
            if self._subset:
                rows = _filtered(rows, QgsFeatureRequest(self._subset), self._fields, self._crs)
            if q._x is not None and q._ctx is None:
                q._ctx = self.createExpressionContext()
            return _deliver(_filtered(rows, q, self._fields, self._crs), q, self._fields, self._crs)

        return QgsFeatureIterator(make)

    def getGeometry(self, i):
        return self.getFeature(i).geometry()

    def createExpressionContext(self):
        from ._expression import QgsExpressionContext, QgsExpressionContextUtils

        c = QgsExpressionContext(QgsExpressionContextUtils.globalProjectLayerScopes(self))
        c.setFields(self._fields)
        return c

    def createExpressionContextScope(self):
        from ._expression import QgsExpressionContextUtils

        return QgsExpressionContextUtils.layerScope(self)

    def aggregate(self, how, field, params=None, context=None, *_):
        from ._expression import _FUNCTIONS, QgsExpression, _gathered, _State  # noqa: F401

        x = QgsExpression(field if not self._fields.lookupField(field) >= 0 else QgsExpression.quotedColumnRef(field))
        name = {0: 'count', 1: 'count_distinct', 2: 'count_missing', 3: 'min', 4: 'max', 5: 'sum', 6: 'mean', 7: 'median', 8: 'stdev',
                9: 'stdevsample', 10: 'range', 11: 'minority', 12: 'majority', 13: 'q1', 14: 'q3', 15: 'iqr', 18: 'concatenate',
                19: 'collect', 20: 'array_agg', 21: 'concatenate_unique'}[int(how)]
        try:
            return _gathered(_State(self.createExpressionContext(), x), self, x._node, None, name, None, getattr(params, 'delimiter', '')), True
        except Exception:
            return NULL, False

    def dataComment(self):
        return ''

    def storageType(self):
        return self._provider.storageType() if self._provider else ''

    def capabilitiesString(self):
        return self._provider.capabilitiesString() if self._provider else ''

    def subsetString(self):
        return self._subset

    def setSubsetString(self, text):
        from ._expression import QgsExpression

        if self._edit is not None or text and QgsExpression(text).hasParserError():
            return False
        self._subset = text or ''
        self.subsetStringChanged.emit()
        self._changed('data')
        return True

    # Selection

    def selectedFeatureIds(self):
        return list(self._selected)

    def selectedFeatureCount(self):
        return len(self._selected)

    def selectedFeatures(self, request=None):
        return list(self.getSelectedFeatures(request))

    def getSelectedFeatures(self, request=None):
        q = QgsFeatureRequest(_as_request(request))
        q.setFilterFids(self._selected)
        return self.getFeatures(q)

    def _select(self, ids, replaced):
        new = list(dict.fromkeys(ids))
        old, now = set(self._selected), set(new)
        self._selected = new
        if old != now:
            self.selectionChanged.emit(list(now - old), list(old - now), replaced)
            self._touch('selection')

    def selectByIds(self, ids, behavior=0):
        ids, how = list(ids), int(behavior)
        have = self._selected
        self._select(ids if how == 0 else have + ids if how == 1 else [i for i in have if i in set(ids)] if how == 2 else [
            i for i in have if i not in set(ids)], how == 0)

    def select(self, what, behavior=None):
        if isinstance(what, QgsRectangle):
            self.selectByRect(what, behavior or 0)
        else:
            self.selectByIds(what if isinstance(what, (list, tuple, set)) else [what], 1)

    def deselect(self, ids):
        self.selectByIds(ids if isinstance(ids, (list, tuple, set)) else [ids], 3)

    def selectByRect(self, r, behavior=0):
        self.selectByIds([f.id() for f in self.getFeatures(QgsFeatureRequest(r).setFlags(4).setNoAttributes())], behavior)

    def selectByExpression(self, x, behavior=0, *_):
        self.selectByIds([f.id() for f in self.getFeatures(QgsFeatureRequest(x))], behavior)

    def selectAll(self):
        self._select(self.allFeatureIds(), True)

    def invertSelection(self):
        had = set(self._selected)
        self._select([i for i in self.allFeatureIds() if i not in had], True)

    def modifySelection(self, add, drop):
        drop = set(drop)
        self._select([i for i in [*self._selected, *add] if i not in drop], False)

    def removeSelection(self):
        self._select([], True)

    def boundingBoxOfSelected(self):
        r = QgsRectangle()
        for f in self.getSelectedFeatures():
            if f.hasGeometry():
                r.combineExtentWith(f._g.boundingBox())
        return r

    # Editing: a session works on its own copy of the rows (sharing those it doesn't change) until it is saved

    def supportsEditing(self):
        return self._ok and not self._read_only

    def isReadOnly(self):
        return self._read_only

    readOnly = isReadOnly

    def setReadOnly(self, v=True):
        if self._edit is not None and v:
            return False
        self._read_only = v
        return True

    def isEditable(self):
        return self._edit is not None

    def startEditing(self):
        if not self.supportsEditing() or self._edit is not None:
            return False
        self.beforeEditingStarted.emit()
        s = self._store
        self._edit = e = _Store(s.wkb, s.crs, QgsFields(s.fields))
        e._rows, e.next, e.touched, e._tree, e._extent = dict(s.rows), s.next, False, s._tree, s._extent
        self._new_id = -2
        self._step = None
        self.undoStack().clear()
        self.editingStarted.emit()
        return True

    def editBuffer(self):
        return QgsVectorLayerEditBuffer(self) if self._edit is not None else None

    def isModified(self):
        return self._edit is not None and self._edit.touched

    def _note(self, fid):
        """Keeps a row as it is before this step changes it. Whether it still had to be kept."""
        if self._step is None:
            self._step = _Step(self)
        rows = self._step.rows
        if fid in rows:
            return False
        rows[fid] = self._edit._rows.get(fid)
        return True

    def _own(self, fid):
        """A row this step may change."""
        e = self._edit
        old = r = e._rows.get(fid)
        if r is not None and self._note(fid):
            r = e._rows[fid] = QgsFeature(old)
            r._f, r._g = e.fields, old._g  # a changed shape is always a new one
        return r

    def _own_all(self):
        """The same for the whole table, whose columns are about to change."""
        for i in list(self._edit._rows):
            self._own(i)
        self._note(None)
        self._step.fields = self._step.fields or QgsFields(self._edit.fields)

    def _modified(self, shape=True):
        if shape:
            self._edit.changed()
        else:
            self._edit.version += 1
        if self._step is not None:
            step, self._step = self._step, None
            self.undoStack()._add(step)
        self._edit.touched = True
        self.layerModified.emit()
        self._changed('data')

    def addFeature(self, f, *_):
        if self._edit is None:
            return False
        r = QgsFeature(f)
        n = len(self._edit.fields)
        r._ok, r._f, r._a = True, self._edit.fields, (list(r._a) + [NULL] * n)[:n]
        r._id = self._new_id
        self._new_id -= 1
        if r._g is not None and not r._g.isNull() and self.wkbType() not in (0, 100):
            kind = QgsWkbTypes.geometryType(self.wkbType())
            if int(r._g.type()) != int(kind):
                return False
        self._note(r._id)
        self._edit._rows[r._id] = r
        f._id = r._id
        self._modified()
        self.featureAdded.emit(r._id)
        return True

    def addFeatures(self, fs, *_):
        return all([self.addFeature(f) for f in fs])

    def updateFeature(self, f, skipDefaultValues=False):
        if self._edit is None:
            return False
        r = self._own(f.id())
        if r is None:
            return False
        r._a = (list(f._a) + [NULL] * len(self._edit.fields))[:len(self._edit.fields)]
        if f._g is None or r._g is None or not f._g.equals(r._g):
            r._g = QgsGeometry(f._g) if f._g is not None else None
        self._modified()
        return True

    def deleteFeature(self, fid, context=None):
        return self.deleteFeatures([fid])

    def deleteFeatures(self, ids, context=None):
        if self._edit is None:
            return False
        ids = [ids] if isinstance(ids, int) else list(ids)
        gone = [i for i in dict.fromkeys(ids) if i in self._edit._rows]
        for i in gone:
            self._note(i)
            del self._edit._rows[i]
        if gone:
            self._modified()
            for i in gone:
                self.featureDeleted.emit(i)
            self.featuresDeleted.emit(gone)
            self.modifySelection([], gone)
        return len(gone) == len(ids)

    def deleteSelectedFeatures(self, *_):
        n = len(self._selected)
        return self.deleteFeatures(list(self._selected)), n

    def changeAttributeValue(self, fid, field, value, oldValue=None, skipDefaultValues=False, *_):
        r = self._own(fid) if self._edit is not None else None
        if r is None or not 0 <= field < len(self._edit.fields):
            return False
        ok, value = self._edit.fields[field]._fit(value)
        if not ok:
            return False
        r._a[field] = value
        self._modified(False)
        self.attributeValueChanged.emit(fid, field, value)
        return True

    def changeAttributeValues(self, fid, values, old=None, *_):
        return all([self.changeAttributeValue(fid, i, v) for i, v in values.items()])

    def changeGeometry(self, fid, g, *_):
        r = self._own(fid) if self._edit is not None else None
        if r is None:
            return False
        r._g = QgsGeometry(g)
        self._modified()
        self.geometryChanged.emit(fid, r.geometry())
        return True

    def _reshape(self, fid, how, *a):
        r = self._own(fid) if self._edit is not None else None
        if r is None or r._g is None:
            return False
        g = r.geometry()
        ok = getattr(g, how)(*a)
        return ok is not False and self.changeGeometry(fid, g)

    def moveVertex(self, x, y, fid, i):
        return self._reshape(fid, 'moveVertex', x, y, i)

    def insertVertex(self, x, y, fid, i):
        return self._reshape(fid, 'insertVertex', x, y, i)

    def deleteVertex(self, fid, i):
        return Qgis.VectorEditResult.Success if self._reshape(fid, 'deleteVertex', i) else Qgis.VectorEditResult.EditFailed

    def translateFeature(self, fid, dx, dy):
        return Qgis.GeometryOperationResult.Success if self._reshape(fid, 'translate', dx, dy) else (
            Qgis.GeometryOperationResult.InvalidBaseGeometry)

    def splitFeatures(self, line, topological=False):
        if self._edit is None:
            return Qgis.GeometryOperationResult.LayerNotEditable
        did = False
        for f in list(self.getSelectedFeatures() if self._selected else self.getFeatures()):
            g = f.geometry()
            code, parts, _ = g.splitGeometry(line, topological)
            if int(code) == 0:
                did = True
                self.changeGeometry(f.id(), g)
                for p in parts:
                    n = QgsFeature(f)
                    n.setGeometry(p)
                    self.addFeature(n)
        return Qgis.GeometryOperationResult.Success if did else Qgis.GeometryOperationResult.NothingHappened

    def addAttribute(self, field):
        if self._edit is None or not field.name():
            return False
        self._own_all()
        ok = self._edit.add_fields([field])
        if not ok:
            self._step = None
        if ok:
            self._modified(False)
            self.updateFields()
            self.attributeAdded.emit(self._fields.indexFromName(field.name()))
        return ok

    def deleteAttribute(self, i):
        return self.deleteAttributes([i])

    def deleteAttributes(self, ids):
        if self._edit is None:
            return False
        self._own_all()
        self._edit.drop_fields(ids)
        self._modified(False)
        self.updateFields()
        for i in sorted(ids, reverse=True):
            self.attributeDeleted.emit(i)
        return True

    def renameAttribute(self, i, name):
        if self._edit is None or name in self._edit.fields:
            return False
        self._own_all()
        self._edit.fields.rename(i, name)
        self._modified(False)
        self.updateFields()
        return True

    def commitChanges(self, stopEditing=True):
        if self._edit is None:
            return False
        self.beforeCommitChanges.emit(stopEditing)
        e, s = self._edit, self._store
        for i in [i for i in e._rows if i < 0]:
            r = e._rows.pop(i)
            r._id = s.next
            s.next += 1
            e._rows[r._id] = r
        for r in e._rows.values():
            r._f = e.fields
            r._a = [fd._fit(v)[1] for fd, v in zip(e.fields, r._a)] if e.touched else r._a
        s._rows, s.fields = e._rows, e.fields
        s.changed()
        self._selected = [i for i in self._selected if i in s._rows]
        touched, self._edit = e.touched, None
        self.undoStack().clear()
        self.updateFields()
        self.afterCommitChanges.emit()
        self.editingStopped.emit()
        if touched:
            self._provider.dataChanged.emit()
            self._changed('data')
            self._save()
        if not stopEditing:
            self.startEditing()
        return True

    def _save(self):
        """Edits to a layer read from a file or from the page go back where they came from."""
        path = self._source.split('|')[0].split('?')[0]
        if self._provider_name == 'memory':
            return
        if path.lower().endswith(('.geojson', '.json', '.csv')) and self._provider_name in ('ogr', 'delimitedtext'):
            from ._project import QgsVectorFileWriter

            QgsVectorFileWriter._write(self, path.removeprefix('file://'), 'CSV' if path.lower().endswith('.csv') else 'GeoJSON')
        elif path.lower().endswith(('.gpkg', '.shp', '.dbf')) and self._provider_name == 'ogr':
            from ._project import QgsVectorFileWriter

            shp = path.lower().endswith(('.shp', '.dbf'))
            QgsVectorFileWriter._write(self, path, 'ESRI Shapefile' if shp else 'GPKG', getattr(self._store, 'table', ''), 1)
        elif _host.bridge is not None and getattr(_host.bridge, 'saveLayer', None):
            _host.bridge.saveLayer(self._source, self._provider_name, self._as_json())

    def commitErrors(self):
        return []

    allowCommit = lambda self: True  # noqa: E731

    def rollBack(self, deleteBuffer=True):
        if self._edit is None:
            return False
        self.beforeRollBack.emit()
        self._edit = None
        self.undoStack().clear()
        self._selected = [i for i in self._selected if i in self._store.rows]
        self.updateFields()
        self.afterRollBack.emit()
        self.editingStopped.emit()
        self._changed('data')
        return True

    def beginEditCommand(self, text):
        if self._edit is None:
            return
        self.undoStack().beginMacro(text)
        self.editCommandStarted.emit(text)

    def endEditCommand(self):
        self.undoStack().endMacro()
        self.editCommandEnded.emit()

    def destroyEditCommand(self):
        stack = self.undoStack()
        if self._edit is not None and stack._open:
            stack.endMacro()
            stack.command(stack.index() - 1).setObsolete(True)
            stack.undo()
        self.editCommandDestroyed.emit()

    def _changed(self, what):
        self.dataChanged.emit()
        self._touch(what)

    # Drawing

    def renderer(self):
        if self._renderer is None and self._ok and self.isSpatial():
            from ._style import QgsSingleSymbolRenderer, QgsSymbol

            self._renderer = QgsSingleSymbolRenderer(QgsSymbol.defaultSymbol(self.geometryType()))
        return self._renderer

    def setRenderer(self, r):
        self._renderer = r
        self.rendererChanged.emit()
        self.styleChanged.emit()
        self._touch('style')

    def featureBlendMode(self):
        return self.__dict__.get('_fblend', 0)

    def setFeatureBlendMode(self, v):
        self._fblend = v

    def labeling(self):
        return self._labels

    def setLabeling(self, v):
        self._labels = v
        self._touch('style')

    def labelsEnabled(self):
        return self._labels_on

    def setLabelsEnabled(self, v):
        self._labels_on = v
        self._touch('style')

    def auxiliaryLayer(self):
        return None

    def diagramRenderer(self):
        return None

    def countSymbolFeatures(self, *_):
        return None

    def setSimplifyMethod(self, *_):
        pass

    def temporalProperties(self):
        return Named()

    def geometryOptions(self):
        return Named()

    def accept(self, *_):
        return True

    def setProviderEncoding(self, v):
        pass

    def _as_json(self, crs=None):
        """The rows as GeoJSON for the page, in the wanted projection; `id` is the feature's own."""
        from ._data import _text
        from ._enums import DATE, DATETIME, TIME

        q = QgsFeatureRequest()
        if crs is not None:
            q.setDestinationCrs(crs)
        dated = [i for i, f in enumerate(self._fields) if f._type in (DATE, TIME, DATETIME)]
        names, out = self._fields.names(), []
        for f in self.getFeatures(q):
            a = [None if v == NULL else v for v in f._a]
            for i in dated:
                a[i] = None if a[i] is None else _text(a[i])
            g = f._g.asJson() if f._g is not None and not f._g.isNull() else 'null'
            out.append(f'{{"type":"Feature","id":{f._id},"geometry":{g},"properties":{json.dumps(dict(zip(names, a)), default=str)}}}')
        return '{"type":"FeatureCollection","features":[' + ','.join(out) + ']}'


scoped(QgsVectorLayer, 'SelectBehavior', _='SetSelection AddToSelection IntersectSelection RemoveFromSelection')
QgsVectorLayer.EditResult = Qgis.VectorEditResult


class QgsAttributeTableConfig(Named):
    _start = dict(actionWidgetVisible=False, sortExpression='', sortOrder=0, columns=None)

    def columns(self):
        return self._v['columns'] or []

    def update(self, fields):
        self._v['columns'] = [QgsAttributeTableConfig.ColumnConfig(f.name()) for f in fields]

    class ColumnConfig:
        def __init__(self, name=''):
            self.name, self.hidden, self.width, self.type = name, False, -1, 0


class QgsEditFormConfig(Named):
    _start = dict(uiForm='', layout=0, suppress=0, initFunction='', initCode='', initCodeSource=0)

    def setReadOnly(self, *_):
        pass

    def readOnly(self, *_):
        return False


scoped(QgsEditFormConfig, 'FeatureFormSuppress', _='SuppressDefault SuppressOn SuppressOff')
scoped(QgsEditFormConfig, 'EditorLayout', _='GeneratedLayout TabLayout UiFileLayout')


class QgsAction(Checked):
    def __init__(self, *a):
        self._a = a


class QgsActionManager(Checked):
    def __init__(self, layer=None):
        self._list = []

    def addAction(self, *a):
        self._list.append(a[0] if len(a) == 1 else QgsAction(*a))

    def actions(self, *_):
        return self._list

    def clearActions(self):
        self._list = []


class QgsVectorLayerJoinInfo(Named):
    _start = dict(joinFieldName='', targetFieldName='', prefix=None, usingMemoryCache=True, joinFieldNamesSubset=None, joinLayer=None,
                  dynamicFormEnabled=False, editable=False, upsertOnEdit=False, cascadedDelete=False)

    def setJoinLayerId(self, i):
        self._v['id'] = i

    def joinLayerId(self):
        return self._v['joinLayer'].id() if self._v['joinLayer'] is not None else self._v.get('id', '')

    def joinLayer(self):
        from ._project import QgsProject

        return self._v['joinLayer'] or QgsProject.instance().mapLayer(self._v.get('id', ''))

    def prefix(self):
        return self._v['prefix'] or ''

    def isValid(self):
        return self.joinLayer() is not None


class QgsVectorLayerUtils:
    @staticmethod
    def createFeature(layer, geometry=None, attributes=None, context=None):
        f = QgsFeature(layer.fields())
        if geometry is not None:
            f.setGeometry(geometry)
        for i in range(len(layer.fields())):
            if attributes and i in attributes:
                f[i] = attributes[i]
            elif layer.defaultValueDefinition(i).isValid():
                f[i] = layer.defaultValue(i, f, context)
        f.setValid(True)
        return f

    @staticmethod
    def getValues(layer, x, selectedOnly=False, feedback=None):
        from ._expression import QgsExpression

        i = layer.fields().lookupField(x)
        fs = layer.getSelectedFeatures() if selectedOnly else layer.getFeatures()
        if i >= 0:
            return [f._a[i] for f in fs], True
        e, ctx, out = QgsExpression(x), layer.createExpressionContext(), []
        if e.hasParserError():
            return [], False
        for f in fs:
            ctx.setFeature(f)
            out.append(e.evaluate(ctx))
        return out, True

    @staticmethod
    def getDoubleValues(layer, x, selectedOnly=False, nullCount=None, feedback=None):
        v, ok = QgsVectorLayerUtils.getValues(layer, x, selectedOnly)
        return [float(n) for n in v if n != NULL], ok

    @staticmethod
    def makeFeatureCompatible(f, layer, *_):
        f = QgsFeature(f)
        f._a = [fd._fit(f[fd._name] if f.fieldNameIndex(fd._name) >= 0 else NULL)[1] for fd in layer.fields()] if len(f.fields()) else (
            f._a + [NULL] * len(layer.fields()))[:len(layer.fields())]
        f._f = layer.fields()
        return [f]

    @staticmethod
    def valueExists(layer, i, value, ignore=()):
        return any(f._a[i] == value and f.id() not in ignore for f in layer.getFeatures())

    @staticmethod
    def createUniqueValue(layer, i, seed=None):
        f = layer.fields()[i]
        if f.isNumeric():
            m = layer.maximumValue(i)
            return (m if m != NULL else 0) + 1
        have, n = layer.uniqueValues(i), 1
        while f'{seed or ""}_{n}' in have:
            n += 1
        return f'{seed or ""}_{n}'

    @staticmethod
    def attributeHasConstraints(layer, i):
        return False

    @staticmethod
    def getFeatureDisplayString(layer, f):
        from ._expression import QgsExpression

        return str(QgsExpression(layer.displayExpression()).evaluate(f))


class QgsVectorLayerFeatureSource(_Source):
    def __init__(self, layer):
        self._l = layer.clone()

    def getFeatures(self, request=None):
        return self._l.getFeatures(request)

    def fields(self):
        return self._l.fields()

    def crs(self):
        return self._l.crs()

    def id(self):
        return self._l.id()


class QgsVectorLayerSelectedFeatureSource(_Source):
    def __init__(self, layer):
        self._l = layer

    def getFeatures(self, request=None):
        return self._l.getSelectedFeatures(request)

    def featureCount(self):
        return self._l.selectedFeatureCount()

    def extent(self):
        return self._l.boundingBoxOfSelected()

    def __getattr__(self, name):
        if name in ('fields', 'crs', 'wkbType', 'name'):
            return getattr(self._l, name)
        raise AttributeError(name)


class edit:  # noqa: N801
    """`with edit(layer):` commits at the end, or rolls back when something was raised."""

    def __init__(self, layer):
        self.layer = layer

    def __enter__(self):
        if not self.layer.startEditing():
            raise QgsEditError('Layer could not be opened for editing')
        return self.layer

    def __exit__(self, kind, value, tb):
        if kind is None:
            if not self.layer.commitChanges():
                raise QgsEditError(self.layer.commitErrors())
            return True
        self.layer.rollBack()
        return False


class QgsEditError(Exception):
    pass


# Rasters


_BYTES = {1: 'B', 2: 'H', 3: 'h', 4: 'I', 5: 'i', 6: 'f', 7: 'd', 14: 'b'}
_KINDS = {'uint8': 1, 'byte': 1, 'uint16': 2, 'int16': 3, 'uint32': 4, 'int32': 5, 'float32': 6, 'float64': 7, 'int8': 14}


class QgsRasterBlock(Checked):
    def __init__(self, kind=0, w=0, h=0, values=None, nodata=None):
        self._t, self._w, self._h, self._nodata = int(kind), w, h, nodata
        self._v = values if values is not None else [0] * (w * h)

    def width(self):
        return self._w

    def height(self):
        return self._h

    def isEmpty(self):
        return not self._w or not self._h

    def isValid(self):
        return True

    def dataType(self):
        return Qgis.DataType(self._t)

    def value(self, row, col=None):
        i = row if col is None else row * self._w + col
        return float(self._v[i]) if 0 <= i < len(self._v) else math.nan

    def setValue(self, row, col, v=None):
        if v is None:
            self._v[row] = col
        else:
            self._v[row * self._w + col] = v
        return True

    def isNoData(self, row, col=None):
        v = self.value(row, col)
        return math.isnan(v) or self._nodata is not None and v == self._nodata

    def valueAndNoData(self, row, col):
        return self.value(row, col), self.isNoData(row, col)

    def setIsNoData(self, *a):
        if a:
            self.setValue(*a, self._nodata if self._nodata is not None else math.nan)
        else:
            self._v = [self._nodata if self._nodata is not None else math.nan] * (self._w * self._h)
        return True

    def hasNoDataValue(self):
        return self._nodata is not None

    def hasNoData(self):
        return any(self.isNoData(i) for i in range(len(self._v)))

    def noDataValue(self):
        return self._nodata if self._nodata is not None else math.nan

    def setNoDataValue(self, v):
        self._nodata = v

    def data(self):
        from array import array

        from ..PyQt.QtCore import QByteArray

        return QByteArray(array(_BYTES.get(self._t, 'f'), self._v if self._t in (6, 7) else [int(v) for v in self._v]).tobytes())

    def setData(self, data, offset=0):
        from array import array

        a = array(_BYTES.get(self._t, 'f'))
        a.frombytes(bytes(data))
        self._v = list(a)

    def as_numpy(self, use_masking=True):
        import numpy as np

        a = np.asarray(self._v).reshape(self._h, self._w)
        return np.ma.masked_array(a, mask=a == self._nodata) if use_masking and self._nodata is not None else a


class QgsRasterBandStats(Checked):
    def __init__(self, band=1):
        self.bandNumber, self.minimumValue, self.maximumValue, self.mean, self.stdDev, self.sum, self.range = band, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0
        self.elementCount, self.sumOfSquares, self.width, self.height, self.statsGathered = 0, 0.0, 0, 0, 1023


scoped(QgsRasterBandStats, 'Stats', NoStatistic=0, Min=1, Max=2, Range=4, Sum=8, Mean=16, StdDev=32, SumOfSquares=64, All=1023, flag=True)


class QgsRasterIdentifyResult(Checked):
    def __init__(self, r=None):
        self._r = r

    def isValid(self):
        return self._r is not None

    def results(self):
        return self._r or {}

    def format(self):
        return QgsRaster.IdentifyFormat.IdentifyFormatValue


class QgsRaster:
    pass


scoped(QgsRaster, 'IdentifyFormat', IdentifyFormatUndefined=0, IdentifyFormatValue=1, IdentifyFormatText=2, IdentifyFormatHtml=4,
       IdentifyFormatFeature=8)
scoped(QgsRaster, 'ColorInterpretation', UndefinedColor=0, GrayIndex=1, PaletteIndex=2, RedBand=3, GreenBand=4, BlueBand=5, AlphaBand=6)


def picked(count, start, cell, first, step, wanted):
    """Which of a raster's `count` rows (or columns) each of `wanted` steps takes, -1 past its ends. Finer or as fine: the one under the middle.
    Coarser: QGIS first thins the cells it needs to about that size, then takes the one under the middle of those."""
    a, b = max(0, math.floor((first - start) / cell + 1e-9)), min(count - 1, math.floor((first + step * wanted - start) / cell + 1e-9))
    n = b - a + 1
    if n < 1:
        return [-1] * wanted
    kept = max(1, math.floor(n * cell / step + 0.5)) if step > cell * (1 + 1e-9) else n
    out = []
    for i in range(wanted):
        k = math.floor((first + (i + 0.5) * step - start - a * cell) / (n * cell / kept) + 1e-9)
        at = a + math.floor((k + 0.5) * n / kept + 1e-9) if 0 <= k < kept else -1
        out.append(at if 0 <= at < count else -1)
    return out


class QgsRasterDataProvider(QgsDataProvider):
    """A raster's numbers. The page hands over windows of a band; the last ones used are kept."""

    def __init__(self, layer, info):
        super().__init__(None)
        self._of, self._i, self._kept = layer, info, {}
        self._off = [set() for _ in info.get('bands', [])]

    def name(self):
        return self._of._provider_name

    def isValid(self):
        return True

    def crs(self):
        return self._of._crs

    def extent(self):
        return QgsRectangle(*self._i['extent'])

    def xSize(self):
        return self._i['width']

    def ySize(self):
        return self._i['height']

    def bandCount(self):
        return len(self._i['bands'])

    def dataType(self, band):
        return Qgis.DataType(_KINDS.get(self._i['bands'][band - 1].get('type', 'float32').lower(), 6))

    sourceDataType = dataType

    def dataTypeSize(self, band):
        return {1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 8, 14: 1}[int(self.dataType(band))]

    def generateBandName(self, band):
        return f'Band {band:0{len(str(self.bandCount()))}d}'

    def displayBandName(self, band):
        n = self._i['bands'][band - 1].get('name')
        return self.generateBandName(band) + (f': {n}' if n else '')

    def bandDescription(self, band):
        return self._i['bands'][band - 1].get('name') or ''

    def bandScale(self, band):
        return self._i['bands'][band - 1].get('scale', 1.0)

    def bandOffset(self, band):
        return self._i['bands'][band - 1].get('offset', 0.0)

    def colorInterpretation(self, band):
        return QgsRaster.ColorInterpretation.GrayIndex

    def dataSourceUri(self, *_):
        return self._of._source

    def sourceNoDataValue(self, band):
        v = self._i['bands'][band - 1].get('nodata')
        return float(v) if v is not None else math.nan

    def sourceHasNoDataValue(self, band):
        return self._i['bands'][band - 1].get('nodata') is not None

    def setNoDataValue(self, band, v):
        self._i['bands'][band - 1]['nodata'] = v
        return True

    def useSourceNoDataValue(self, band):
        return band not in self.__dict__.setdefault('_ignore', set())

    def setUseSourceNoDataValue(self, band, on):
        (self.__dict__.setdefault('_ignore', set()).discard if on else self.__dict__.setdefault('_ignore', set()).add)(band)

    def userNoDataValues(self, band):
        return []

    def capabilities(self):
        return 0

    def _tile(self, band, x, y):
        """The kept window (256 cells a side) that holds a cell."""
        key = band, x >> 8, y >> 8
        if key not in self._kept:
            x0, y0 = key[1] << 8, key[2] << 8
            w, h = min(256, self.xSize() - x0), min(256, self.ySize() - y0)
            self._kept[key] = (w, self._read(band, x0, y0, w, h))
            if len(self._kept) > 1024:
                self._kept.pop(next(iter(self._kept)))
        return self._kept[key]

    def _read(self, band, x0, y0, w, h):
        if 'values' in self._i:
            v, n = self._i['values'][band - 1], self.xSize()
            return [v[(y0 + r) * n + c] for r in range(h) for c in range(x0, x0 + w)]
        got = _host.bridge.readRaster(self._i['key'], band, x0, y0, w, h)
        if hasattr(got, 'then'):
            got = _host.wait_for(got)
        got = got.to_py() if hasattr(got, 'to_py') else got
        return got.tolist() if hasattr(got, 'tolist') else list(got)

    def _cell(self, band, x, y):
        w, v = self._tile(band, x, y)
        v = float(v[(y & 255) * w + (x & 255)])
        nd = self._i['bands'][band - 1].get('nodata')
        if math.isnan(v) or nd is not None and v == nd and self.useSourceNoDataValue(band):
            return None
        return v

    def _where(self, p):
        e = self._i['extent']
        if not (e[0] <= p.x() <= e[2] and e[1] <= p.y() <= e[3]):
            return None
        w, h = self.xSize(), self.ySize()
        x, y = math.floor((p.x() - e[0]) / ((e[2] - e[0]) / w)), math.floor((e[3] - p.y()) / ((e[3] - e[1]) / h))
        return (x, y) if x < w and y < h else None

    def sample(self, p, band=1, *_):
        at = self._where(p)
        v = self._cell(band, *at) if at and 0 < band <= self.bandCount() else None
        return (v * self.bandScale(band) + self.bandOffset(band), True) if v is not None else (math.nan, False)

    def identify(self, p, format=1, *_):  # noqa: A002
        at = self._where(p)
        return QgsRasterIdentifyResult({b: self._cell(b, *at) if at else None for b in range(1, self.bandCount() + 1)} if at else {})

    def block(self, band, extent, width, height, feedback=None):
        e, w, h = self._i['extent'], self.xSize(), self.ySize()
        px, py = (e[2] - e[0]) / w, (e[3] - e[1]) / h
        nd = self._i['bands'][band - 1].get('nodata')
        kind = int(self.dataType(band))
        blank = nd if nd is not None else math.nan
        dx, dy = extent.width() / width, extent.height() / height
        x0, y0 = (extent.xMinimum() - e[0]) / px, (e[3] - extent.yMaximum()) / py
        if abs(dx - px) < px * 1e-6 and abs(dy - py) < py * 1e-6 and abs(x0 - round(x0)) < 1e-3 and abs(y0 - round(y0)) < 1e-3:
            c0, r0 = round(x0), round(y0)
            if c0 >= 0 and r0 >= 0 and c0 + width <= w and r0 + height <= h:
                return QgsRasterBlock(kind, width, height, self._read(band, c0, r0, width, height), nd)
        cols, rows, out = picked(w, 0, px, extent.xMinimum() - e[0], dx, width), picked(h, 0, py, e[3] - extent.yMaximum(), dy, height), []
        for y in rows:
            for x in cols:
                v = self._cell(band, x, y) if x >= 0 and y >= 0 else None
                out.append(blank if v is None else v)
        return QgsRasterBlock(kind, width, height, out, nd if nd is not None else None)

    def bandStatistics(self, band=1, stats=1023, extent=None, sampleSize=0, feedback=None):
        s = QgsRasterBandStats(band)
        n, mean, m2, lo, hi, total = 0, 0.0, 0.0, math.inf, -math.inf, 0.0
        w, h = self.xSize(), self.ySize()
        e = self._i['extent']
        c0, r0, c1, r1 = 0, 0, w, h
        if extent is not None and not extent.isNull() and not extent.isEmpty():
            px, py = (e[2] - e[0]) / w, (e[3] - e[1]) / h
            c0, c1 = max(0, math.floor((extent.xMinimum() - e[0]) / px)), min(w, math.ceil((extent.xMaximum() - e[0]) / px))
            r0, r1 = max(0, math.floor((e[3] - extent.yMaximum()) / py)), min(h, math.ceil((e[3] - extent.yMinimum()) / py))
        skip = max(1, int(math.sqrt((c1 - c0) * (r1 - r0) / sampleSize))) if sampleSize else 1
        for r in range(r0, r1, skip):
            for c in range(c0, c1, skip):
                v = self._cell(band, c, r)
                if v is not None:
                    n += 1
                    d = v - mean
                    mean += d / n
                    m2 += d * (v - mean)
                    total += v
                    lo, hi = min(lo, v), max(hi, v)
        s.elementCount, s.width, s.height = n, c1 - c0, r1 - r0
        if n:
            s.minimumValue, s.maximumValue, s.range, s.mean, s.sum = lo, hi, hi - lo, mean, total
            s.sumOfSquares, s.stdDev = m2, math.sqrt(m2 / (n - 1)) if n > 1 else 0.0
        return s

    def cumulativeCut(self, band, lower, upper, *_):
        v = sorted(x for r in range(self.ySize()) for c in range(self.xSize()) if (x := self._cell(band, c, r)) is not None)
        return (v[int(lower * (len(v) - 1))], v[int(upper * (len(v) - 1))]) if v else (math.nan, math.nan)

    def clone(self):
        return self

    def setInput(self, *_):
        return True

    def setZoomedInResamplingMethod(self, *_):
        return True

    setZoomedOutResamplingMethod = setMaxOversampling = enableProviderResampling = setEditable = setZoomedInResamplingMethod


def _file(name):
    from .._raster import file_path

    return file_path(name)


class QgsRasterLayer(QgsMapLayer):
    _kind = Qgis.LayerType.Raster
    subsetStringChanged = pyqtSignal()

    class LayerOptions:
        def __init__(self, *_, **__):
            self.loadDefaultStyle, self.skipCrsValidation, self.transformContext = True, False, None

    def __init__(self, uri='', baseName='', providerType='gdal', options=None):
        super().__init__(baseName, str(uri), providerType)
        self._info, self._provider, self._renderer = None, None, None
        if uri:
            self._load()

    def _load(self):
        src = self._source
        if self._provider_name == 'wms' and 'type=xyz' in src:
            self._ok, self._crs = True, QgsCoordinateReferenceSystem(3857)
            self._info = dict(extent=(-20037508.342789244, -20037508.342789244, 20037508.342789244, 20037508.342789244), width=0, height=0,
                              bands=[{}], tiles=src)
        elif _host.bridge is not None and getattr(_host.bridge, 'openRaster', None):
            import os

            data = None
            if os.path.isfile(_file(src)):
                from pyodide.ffi import to_js

                with open(_file(src), 'rb') as f:
                    data = to_js(f.read())
            got = _host.bridge.openRaster(src, self._provider_name, data)
            if hasattr(got, 'then'):
                got = _host.wait_for(got)
            if got:
                self._info = json.loads(got)
                for b in self._info['bands']:
                    b['nodata'] = float(b['nodata']) if b.get('nodata') is not None else None
                self._crs, self._ok = QgsCoordinateReferenceSystem(self._info.get('crs') or None), True
        if self._ok:
            self._provider = QgsRasterDataProvider(self, self._info)

    @staticmethod
    def _of_values(name, crs, extent, width, height, bands, nodata=None):
        lay = QgsRasterLayer('', name)
        lay._info = dict(extent=tuple(extent), width=width, height=height, values=bands, bands=[
            dict(type='float32', nodata=nodata) for _ in bands])
        lay._crs, lay._ok = QgsCoordinateReferenceSystem(crs), True
        lay._provider = QgsRasterDataProvider(lay, lay._info)
        return lay

    def _start_clone(self, other):
        self._provider = QgsRasterDataProvider(self, self._info) if self._ok else None

    def dataProvider(self):
        return self._provider

    def extent(self):
        return QgsRectangle(*self._info['extent']) if self._ok else QgsRectangle()

    def width(self):
        return self._info['width'] if self._ok else 0

    def height(self):
        return self._info['height'] if self._ok else 0

    def bandCount(self):
        return len(self._info['bands']) if self._ok else 0

    def bandName(self, band):
        return self._provider.displayBandName(band)

    def rasterUnitsPerPixelX(self):
        return self.extent().width() / self.width() if self.width() else 1.0

    def rasterUnitsPerPixelY(self):
        return self.extent().height() / self.height() if self.height() else 1.0

    def rasterType(self):
        return Qgis.RasterLayerType.GrayOrUndefined if self.bandCount() == 1 else Qgis.RasterLayerType.MultiBand

    def renderer(self):
        if self._renderer is None and self._ok:
            from ._style import QgsMultiBandColorRenderer, QgsSingleBandGrayRenderer

            self._renderer = QgsMultiBandColorRenderer(self._provider, 1, 2, 3) if self.bandCount() >= 3 else (
                QgsSingleBandGrayRenderer(self._provider, 1))
        return self._renderer

    def setRenderer(self, r):
        self._renderer = r
        self.rendererChanged.emit()
        self._touch('style')

    def _filter(self, kind):
        from ._style import QgsRasterFilter

        return self.__dict__.setdefault('_filters', {}).setdefault(kind, QgsRasterFilter(self))

    def brightnessFilter(self):
        return self._filter('brightness')

    def hueSaturationFilter(self):
        return self._filter('hue')

    def resampleFilter(self):
        return self._filter('resample')

    def setContrastEnhancement(self, *_):
        pass

    def setDefaultContrastEnhancement(self):
        pass

    def pipe(self):
        return self._filter('pipe')

    @staticmethod
    def isValidRasterFileName(name, *_):
        return name.lower().endswith(('.tif', '.tiff', '.asc', '.img', '.vrt', '.jp2', '.png', '.jpg'))


QgsRasterLayer.LayerType = Qgis.RasterLayerType
QgsRasterLayer.GrayOrUndefined = Qgis.RasterLayerType.GrayOrUndefined
QgsRasterLayer.MultiBand = Qgis.RasterLayerType.MultiBand


class _Shown(QgsMapLayer):
    """Layers the page draws from their address alone."""

    def __init__(self, path='', baseName='', *_):
        super().__init__(baseName, str(path), type(self).__name__)
        self._ok, self._crs = bool(path), QgsCoordinateReferenceSystem(3857)


class QgsVectorTileLayer(_Shown):
    _kind = Qgis.LayerType.VectorTile


class QgsMeshLayer(_Shown):
    _kind = Qgis.LayerType.Mesh


class QgsPointCloudLayer(_Shown):
    _kind = Qgis.LayerType.PointCloud


class QgsPluginLayer(QgsMapLayer):
    def __init__(self, layerType='', layerName=''):
        super().__init__(layerName, '', layerType)

    def pluginLayerType(self):
        return self._provider_name


class QgsPluginLayerType:
    def __init__(self, name):
        self._name = name

    def name(self):
        return self._name

    def createLayer(self, uri=''):
        return None

    def showLayerProperties(self, layer):
        return False


class QgsAnnotationLayer(QgsMapLayer):
    _kind = Qgis.LayerType.Annotation

    class LayerOptions:
        def __init__(self, *_):
            pass

    def __init__(self, name='', options=None):
        super().__init__(name, '', 'annotation')
        self._ok, self._items = True, {}

    def addItem(self, item):
        k = uuid.uuid4().hex
        self._items[k] = item
        return k

    def items(self):
        return dict(self._items)

    def clear(self):
        self._items = {}


class QgsGroupLayer(QgsMapLayer):
    _kind = Qgis.LayerType.Group


__all__ = [n for n in dir() if n.startswith('Qgs') and n not in ('QgsWkbTypes', 'QgsGeometry', 'QgsPointXY', 'QgsRectangle', 'QgsFeature',
           'QgsFeatureIterator', 'QgsFeatureRequest', 'QgsField', 'QgsFields', 'QgsDefaultValue', 'QgsCoordinateReferenceSystem',
                                                               'QgsCoordinateTransform')] + ['edit']
