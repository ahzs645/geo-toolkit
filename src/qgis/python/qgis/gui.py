"""qgis.gui for the browser: the map canvas over the page's own map, map tools, rubber bands, and QGIS's extra widgets."""
import json
import math

from . import _dom, _host
from ._enums import complete, scoped
from .PyQt.QtCore import NULL, QAbstractItemModel, QModelIndex, QObject, QPointF, QRectF, QSize, Qt, pyqtSignal
from .PyQt.QtGui import QBrush, QColor, QCursor, QFont, QIcon, QMouseEvent, QPainter, QPainterPath, QPen, QPolygonF
from .PyQt.QtWidgets import (QAction, QCheckBox, QColorDialog, QComboBox, QDateTimeEdit, QDialog, QDialogButtonBox, QDockWidget, QDoubleSpinBox,
                             QFileDialog, QFontComboBox, QFrame, QGraphicsItem, QGraphicsScene, QGridLayout, QGroupBox, QHBoxLayout, QLabel,
                             QLineEdit, QMenu, QPlainTextEdit, QProgressBar, QPushButton, QScrollArea, QSlider, QSpinBox, QTextEdit,
                             QStackedWidget, QToolButton, QTreeView, QVBoxLayout, QWidget)
from .core import (Qgis, QgsAbstractGeocoderLocatorFilter, QgsApplication, QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsCsException, QgsExpression, QgsExpressionContext,
                   QgsFeature, QgsFeatureRequest, QgsFieldProxyModel, QgsGeometry, QgsLayerTreeGroup, QgsLayerTreeLayer,
                   QgsMapLayer, QgsMapLayerProxyModel, QgsMapSettings, QgsMapToPixel, QgsPointXY, QgsProject, QgsProperty, QgsRectangle,
                   QgsRenderContext, QgsTextFormat, QgsVectorLayer, QgsWkbTypes)
from .core._enums import Named
from .core._style import _drawn

_WEB = 6378137.0 * math.pi  # half the width of the web map, in its metres


# The view: the page draws in Web Mercator whatever the project's system is, so every place goes through it


class _PageMapToPixel(QgsMapToPixel):
    """Between the project's coordinates and the page map's pixels."""

    def __init__(self, view, crs):
        self._view = view
        w, h = view['width'], view['height']
        super().__init__(view['unit'], view['x'], view['y'], w, h, -view.get('bearing', 0.0))
        self._ct = QgsCoordinateTransform(crs, QgsCoordinateReferenceSystem('EPSG:3857')) if crs.isValid() and crs.authid() != 'EPSG:3857' else None

    def _many(self, points):
        """Map places to pixels, all at once."""
        pts = self._ct._many(points, 0) if self._ct is not None and points else points
        c, s = self._turn()
        u, x0, y0, w, h = self._u, self._x, self._y, self._w / 2, self._h / 2
        return [(w + (p[0] - x0) / u * c + (p[1] - y0) / u * s, h + (p[0] - x0) / u * s - (p[1] - y0) / u * c) for p in pts]

    def transform(self, *p):
        x, y = (p[0].x(), p[0].y()) if len(p) == 1 else p
        return QgsPointXY(*self._many([(x, y)])[0])

    def toMapCoordinates(self, *p):
        q = QgsMapToPixel.toMapCoordinates(self, *p)
        return self._ct.transform(q, QgsCoordinateTransform.ReverseTransform) if self._ct is not None else q

    toMapCoordinatesF = toMapPoint = toMapCoordinates

    def mapUnitsPerPixel(self):
        if self._ct is None:
            return self._u
        a, b = self.toMapCoordinates(self._w / 2 - 50, self._h / 2), self.toMapCoordinates(self._w / 2 + 50, self._h / 2)
        return math.hypot(a.x() - b.x(), a.y() - b.y()) / 100


class QgsMapCanvas(QWidget):
    extentsChanged = pyqtSignal()
    scaleChanged = pyqtSignal(float)
    rotationChanged = pyqtSignal(float)
    scaleLockChanged = pyqtSignal(bool)
    magnificationChanged = pyqtSignal(float)
    canvasColorChanged = pyqtSignal()
    xyCoordinates = pyqtSignal(object)
    renderStarting = pyqtSignal()
    renderComplete = pyqtSignal(object)
    mapCanvasRefreshed = pyqtSignal()
    mapRefreshCanceled = pyqtSignal()
    layersChanged = pyqtSignal()
    keyPressed = pyqtSignal(object)
    keyReleased = pyqtSignal(object)
    mapToolSet = pyqtSignal(object, object)
    selectionChanged = pyqtSignal(object)
    destinationCrsChanged = pyqtSignal()
    currentLayerChanged = pyqtSignal(object)
    layerStyleOverridesChanged = pyqtSignal()
    themeChanged = pyqtSignal(str)
    messageEmitted = pyqtSignal(str, str, int)
    renderErrorOccurred = pyqtSignal(str, object)
    zoomLastStatusChanged = pyqtSignal(bool)
    zoomNextStatusChanged = pyqtSignal(bool)
    temporalRangeChanged = pyqtSignal()
    transformContextChanged = pyqtSignal()
    contextMenuAboutToShow = pyqtSignal(object, object)
    tapAndHoldGestureOccurred = pyqtSignal(object, object)
    panDistanceBearingChanged = pyqtSignal(float, int, float)
    _class, _hint = 'qt-widget qt-mapcanvas', (7, 7)

    def __init__(self, parent=None, *_, main=False):
        self._main, self._tool, self._mine, self._scene, self._layer = main, None, None, QGraphicsScene(), None
        self._view, self._map = {'x': 0.0, 'y': 0.0, 'unit': 1000.0, 'width': 600, 'height': 400, 'bearing': 0.0}, None
        self._crs, self._list, self._freeze, self._pan, self._history = QgsCoordinateReferenceSystem(), [], False, None, [[], []]
        self._m2p = self._bg = None
        super().__init__(parent)
        self._scene._views.append(self)
        self._tracking = True
        self._make_canvas()
        for m in ('mousePressEvent', 'mouseMoveEvent', 'mouseReleaseEvent', 'mouseDoubleClickEvent', 'wheelEvent', 'keyPressEvent', 'keyReleaseEvent'):
            self._listen_for(m)
        self._let_through()
        if _dom.real() and getattr(_host.bridge, 'openMap', None):
            from pyodide.ffi import create_proxy

            self._map = _host.bridge.openMap(self.el, main, create_proxy(self._told))
            self._view.update(json.loads(self._map.view()))
        if main:
            p = QgsProject.instance()
            self._crs = QgsCoordinateReferenceSystem(p.crs())
            p.crsChanged.connect(lambda: self.setDestinationCrs(p.crs()))

    # What the page's map tells

    def _told(self, kind, text):
        """`view` while it moves, `done` when it stops, `pointer` when the mouse is over it and no tool here takes it."""
        try:
            if kind == 'pointer':
                self.xyCoordinates.emit(self._to_map(*json.loads(text)))
                return
            old = self._view
            self._view, self._m2p = {**old, **json.loads(text)}, None
            self.repaint()
            if kind == 'done' and self._view != self.__dict__.get('_settled'):
                before, self._settled = self.__dict__.get('_settled'), dict(self._view)
                if before and not self.__dict__.get('_stepping'):
                    self._history = [(self._history[0] + [before])[-100:], []]
                self._stepping = False
                self.extentsChanged.emit()
                if not before or before['unit'] != self._view['unit']:
                    self.scaleChanged.emit(self.scale())
                if before and before.get('bearing') != self._view.get('bearing'):
                    self.rotationChanged.emit(self.rotation())
                self.mapCanvasRefreshed.emit()
                self.renderComplete.emit(None)
        except Exception:
            _host.report()

    def _look(self, **change):
        """Moves the map."""
        v = {**self._view, **change}
        if self._map is not None:
            self._map.setView(json.dumps(v))
            got = json.loads(self._map.view())
            if any(got[k] != self._view.get(k) for k in got):
                self._told('done', json.dumps(got))
        else:
            self._told('done', json.dumps(v))

    # Coordinates

    def getCoordinateTransform(self):
        if self._m2p is None:
            self._m2p = _PageMapToPixel(self._view, self._crs)
        return self._m2p

    mapToPixel = getCoordinateTransform

    def _to_map(self, x, y):
        return self.getCoordinateTransform().toMapCoordinates(x, y)

    def _to_web(self):
        return QgsCoordinateTransform(self._crs, QgsCoordinateReferenceSystem('EPSG:3857'))

    def mapUnitsPerPixel(self):
        return self.getCoordinateTransform().mapUnitsPerPixel()

    def extent(self):
        asked = self.__dict__.get('_asked')
        if asked and asked[1] == self._view and asked[2] == self._crs:
            return QgsRectangle(asked[0])
        t, w, h = self.getCoordinateTransform(), self._view['width'], self._view['height']
        try:
            pts = [t.toMapCoordinates(x, y) for x, y in ((0, 0), (w / 2, 0), (w, 0), (w, h / 2), (w, h), (w / 2, h), (0, h), (0, h / 2))]
        except QgsCsException:
            return QgsRectangle()
        return QgsRectangle(min(p.x() for p in pts), min(p.y() for p in pts), max(p.x() for p in pts), max(p.y() for p in pts))

    def projectExtent(self):
        return QgsProject.instance().viewSettings().fullExtent()

    fullExtent = projectExtent

    def setExtent(self, r, magnified=False):
        if r is None or r.isEmpty() and not (r.width() or r.height()):
            if r is not None and not r.isNull():
                self.setCenter(r.center())
            return
        b = self._to_web().transformBoundingBox(r) if self._crs.isValid() else r
        w, h = max(self._view['width'], 1), max(self._view['height'], 1)
        self._look(x=b.center().x(), y=b.center().y(), unit=max(b.width() / w, b.height() / h, 1e-4))
        # The page's map is turned a little against the project's grid. Until it moves, its extent is the one asked for, widened to its shape.
        if not self._view.get('bearing') and abs(self._view['x'] - b.center().x()) < self._view['unit']:
            k, c = max(r.width() / w, r.height() / h), r.center()
            self._asked = QgsRectangle(c.x() - k * w / 2, c.y() - k * h / 2, c.x() + k * w / 2, c.y() + k * h / 2), dict(self._view), self._crs

    def setReferencedExtent(self, r):
        self.setExtent(QgsCoordinateTransform(r.crs(), self._crs).transformBoundingBox(r))

    def center(self):
        return self._to_map(self._view['width'] / 2, self._view['height'] / 2)

    def setCenter(self, p):
        q = self._to_web().transform(QgsPointXY(p)) if self._crs.isValid() else p
        self._look(x=q.x(), y=q.y())

    def scale(self):
        lat = math.atan(math.sinh(self._view['y'] / 6378137.0))
        return self._view['unit'] * math.cos(lat) * 96 / 0.0254

    def zoomScale(self, scale, *_):
        self._look(unit=self._view['unit'] * scale / self.scale())

    def zoomByFactor(self, k, center=None, *_):
        self.zoomWithCenter(*(self.getCoordinateTransform().transform(center).x(), self.getCoordinateTransform().transform(center).y()) if center else (
            self._view['width'] / 2, self._view['height'] / 2), k < 1, k if k < 1 else 1 / k)

    def zoomWithCenter(self, x, y, zoomIn, k=0.5):
        k = k if zoomIn else 1 / k
        v = self._view
        q = QgsMapToPixel.toMapCoordinates(self.getCoordinateTransform(), x, y)
        self._look(x=q.x() + (v['x'] - q.x()) * k, y=q.y() + (v['y'] - q.y()) * k, unit=v['unit'] * k)

    def zoomIn(self):
        self.zoomByFactor(0.5)

    def zoomOut(self):
        self.zoomByFactor(2)

    def zoomToFullExtent(self):
        r = self.fullExtent()
        if not r.isNull():
            r.scale(1.05)
            self.setExtent(r)

    zoomToProjectExtent = zoomToFullExtent

    def zoomToPreviousExtent(self):
        self._step(0)

    def zoomToNextExtent(self):
        self._step(1)

    def _step(self, way):
        if self._history[way]:
            v = self._history[way].pop()
            self._history[1 - way].append(dict(self._view))
            self._stepping = True
            self._look(**{k: v[k] for k in ('x', 'y', 'unit')})

    def clearExtentHistory(self):
        self._history = [[], []]

    def _box_of(self, layer, ids=None):
        r = QgsRectangle()
        for f in layer.getFeatures(QgsFeatureRequest().setFilterFids(list(ids))) if ids is not None else layer.getSelectedFeatures():
            if f.hasGeometry():
                r.combineExtentWith(f.geometry().boundingBox())
        return None if r.isNull() else self._map_box(layer, r)

    def _map_box(self, layer, r):
        return QgsCoordinateTransform(layer.crs(), self._crs).transformBoundingBox(r)

    def _go_box(self, r):
        if r is None:
            return
        if r.width() or r.height():
            r.scale(1.1)
            self.setExtent(r)
        else:
            self.setCenter(r.center())
            if self.scale() > 25000:
                self.zoomScale(5000)

    def zoomToSelected(self, layer=None):
        layer = layer or self._layer
        if isinstance(layer, QgsVectorLayer) and layer.selectedFeatureCount():
            self._go_box(self._box_of(layer))

    def panToSelected(self, layer=None):
        layer = layer or self._layer
        r = self._box_of(layer) if isinstance(layer, QgsVectorLayer) and layer.selectedFeatureCount() else None
        if r is not None:
            self.setCenter(r.center())

    def zoomToFeatureIds(self, layer, ids):
        self._go_box(self._box_of(layer, ids))

    def panToFeatureIds(self, layer, ids, *_):
        r = self._box_of(layer, ids)
        if r is not None:
            self.setCenter(r.center())

    def zoomToFeatureExtent(self, r):
        self._go_box(QgsRectangle(r))

    def flashFeatureIds(self, layer, ids, *a, **kw):
        self.flashGeometries([f.geometry() for f in layer.getFeatures(QgsFeatureRequest().setFilterFids(list(ids)))], layer.crs())

    def flashGeometries(self, geometries, crs=None, startColor=None, endColor=None, flashes=3, duration=500):
        bands = []
        for g in geometries:
            b = QgsRubberBand(self, g.type())
            g = QgsGeometry(g)
            if crs is not None and crs.isValid():
                g.transform(QgsCoordinateTransform(crs, self._crs))
            b.setToGeometry(g)
            b.setColor(QColor(startColor) if startColor else QColor(255, 0, 0, 255))
            b.setWidth(3)
            bands.append(b)

        def step(n):
            for b in bands:
                b.setVisible(n % 2 == 1)
            if n:
                _host.later(duration // 2, lambda: step(n - 1))
            else:
                for b in bands:
                    self._scene.removeItem(b)

        step(flashes * 2 - 1)

    # Layers and settings

    def _shown(self):
        return [x for x in QgsProject.instance().layerTreeRoot().layerOrder() if (n := QgsProject.instance().layerTreeRoot().findLayer(x)) and n.isVisible()]

    def layers(self, *_):
        return self._shown() if self._main and not self._list else list(self._list)

    def setLayers(self, layers):
        self._list = list(layers)
        if self._map is not None and not self._main:
            self._map.show(json.dumps([x.id() for x in self._list]))
        self.layersChanged.emit()

    def layer(self, i):
        return self.layers()[i] if isinstance(i, int) else next((x for x in self.layers() if x.id() == i), None)

    def layerCount(self):
        return len(self.layers())

    def currentLayer(self):
        return self._layer

    def setCurrentLayer(self, x):
        if x is not self._layer:
            self._layer = x
            self.currentLayerChanged.emit(x)

    def project(self):
        return QgsProject.instance()

    def destinationCrs(self):
        return self._crs

    def setDestinationCrs(self, c):
        if c != self._crs:
            self._crs, self._m2p = QgsCoordinateReferenceSystem(c), None
            self.destinationCrsChanged.emit()
            self._scene_moved()

    def mapUnits(self):
        return self._crs.mapUnits()

    def mapSettings(self):
        m = _PageSettings(self)
        m.setLayers(self.layers())
        m.setDestinationCrs(self._crs)
        m.setExtent(self.extent())
        m.setOutputSize(QSize(int(self._view['width']), int(self._view['height'])))
        m.setRotation(self.rotation())
        m.setBackgroundColor(self.canvasColor())
        return m

    def rotation(self):
        return (-self._view.get('bearing', 0.0)) % 360

    def setRotation(self, d):
        self._look(bearing=-d)

    def width(self):
        return int(self._view['width'])

    def height(self):
        return int(self._view['height'])

    def size(self):
        return QSize(self.width(), self.height())

    def canvasColor(self):
        return QColor(self._bg) if self._bg else QColor(255, 255, 255)

    def setCanvasColor(self, c):
        self._bg = QColor(c)
        if not self._main:
            _dom.style(self.el, background=self._bg.css())

    def magnificationFactor(self):
        return 1.0

    def freeze(self, on=True):
        self._freeze = on

    def isFrozen(self):
        return self._freeze

    def isDrawing(self):
        return False

    def refresh(self):
        self.update()
        for x in self.layers():
            x._touch('style') if x.__dict__.get('_project') is None else None
        _host.later(0, lambda: (self.mapCanvasRefreshed.emit(), self.renderComplete.emit(None)))

    refreshAllLayers = redrawAllLayers = refresh

    def _quiet(self, *_):
        pass

    enableAntiAliasing = setWheelFactor = stopRendering = clearCache = setCachingEnabled = setParallelRenderingEnabled = setRenderFlag = _quiet
    enableMapTileRendering = setSnappingUtils = setSegmentationTolerance = setMapUpdateInterval = setMagnificationFactor = setCustomDropHandlers = _quiet
    setPreviewJobsEnabled = setPreviewModeEnabled = setTheme = setTemporalController = setTemporalRange = setScaleLocked = setAnnotationsVisible = _quiet
    waitWhileRendering = setMapSettingsFlags = setProject = setExpressionContextScope = setCursorIfAllowed = saveAsImage = _quiet

    def renderFlag(self):
        return True

    antiAliasingEnabled = isCachingEnabled = isParallelRenderingEnabled = renderFlag

    def scaleLocked(self):
        return False

    def theme(self):
        return ''

    def createExpressionContext(self):
        return QgsProject.instance().createExpressionContext()

    def snappingUtils(self):
        return QgsMapCanvasSnappingUtils(self)

    def temporalRange(self):
        from .core import QgsDateTimeRange

        return QgsDateTimeRange()

    def temporalController(self):
        return None

    def cadDockWidget(self):
        return None

    def selectionColor(self):
        return QColor(255, 255, 0)

    setSelectionColor = _quiet

    def mouseLastXY(self):
        return self.__dict__.get('_last', QPointF(0, 0)).toPoint()

    def scene(self):
        return self._scene

    def viewport(self):
        return self

    def annotationItems(self):
        return []

    # Tools and events

    def mapTool(self):
        return self._tool

    def setMapTool(self, tool, clean=False):
        old = self._tool
        if tool is old or tool is None:
            if tool is None:
                self.unsetMapTool(old)
            return
        if old is not None:
            old.deactivate()
        self._tool = tool
        tool.activate()
        self._let_through()
        self.mapToolSet.emit(tool, old)
        self.setFocus()

    def unsetMapTool(self, tool):
        if tool is None or tool is not self._tool:
            return
        self._tool = None
        tool.deactivate()
        self._let_through()
        self.mapToolSet.emit(None, tool)
        self.setCursor(Qt.CursorShape.ArrowCursor)

    def _let_through(self):
        """The page's own map answers the mouse unless a tool from Python is active."""
        mine = self._tool is not None and not isinstance(self._tool, QgsMapToolPan)
        if mine != self._mine:
            self._mine = mine
            _dom.style(self.el, pointer_events='auto' if mine else 'none')

    def _event(self, e):
        m = QgsMapMouseEvent(self, e)
        self._last = m.position()
        return m

    def mousePressEvent(self, e):
        m = self._event(e)
        if e.button() == Qt.MouseButton.MiddleButton:
            self._pan = m.position(), dict(self._view)
        elif self._tool is not None:
            self._tool.canvasPressEvent(m)

    def mouseMoveEvent(self, e):
        m = self._event(e)
        if self._pan:
            at, v = self._pan
            d = m.position()
            a, b = QgsMapToPixel.toMapCoordinates(self.getCoordinateTransform(), at.x(), at.y()), QgsMapToPixel.toMapCoordinates(
                self.getCoordinateTransform(), d.x(), d.y())
            self._pan = d, v
            self._look(x=self._view['x'] + a.x() - b.x(), y=self._view['y'] + a.y() - b.y())
            return
        if self._tool is not None:
            self._tool.canvasMoveEvent(m)
        self.xyCoordinates.emit(m.originalMapPoint())

    def mouseReleaseEvent(self, e):
        m = self._event(e)
        if self._pan and e.button() == Qt.MouseButton.MiddleButton:
            self._pan = None
        elif self._tool is not None:
            self._tool.canvasReleaseEvent(m)

    def mouseDoubleClickEvent(self, e):
        if self._tool is not None:
            self._tool.canvasDoubleClickEvent(self._event(e))

    def wheelEvent(self, e):
        if self._tool is not None:
            self._tool.wheelEvent(e)
            if e.isAccepted():
                return
        k = 2 ** (-e.angleDelta().y() / 240)
        self.zoomWithCenter(e.position().x(), e.position().y(), k < 1, k if k < 1 else 1 / k)
        e.accept()

    def keyPressEvent(self, e):
        e.ignore()
        if self._tool is not None:
            self._tool.keyPressEvent(e)
        self.keyPressed.emit(e)

    def keyReleaseEvent(self, e):
        e.ignore()
        if self._tool is not None:
            self._tool.keyReleaseEvent(e)
        self.keyReleased.emit(e)

    # Drawing what tools put over the map

    def _scene_moved(self):
        for i in self._scene._items:
            if isinstance(i, QgsMapCanvasItem):
                i.updatePosition()
        self.update()

    def repaint(self, *_):
        self._painting = False
        if self._gone or not (self._scene._items or self.__dict__.get('_drew')):
            return
        self._drew = bool(self._scene._items)
        p = QPainter(self)
        for i in sorted(self._scene._items, key=lambda i: i._z):
            if isinstance(i, QgsMapCanvasItem):
                i.updatePosition()
            i._render(p)
        p.end()

    def grab(self, *_):
        make = getattr(self._map, 'picture', None) if self._map is not None else None
        from .PyQt.QtGui import QPixmap

        if not make:
            return QPixmap()
        p = QPixmap()
        p.loadFromData(bytes(_host.wait_for(make()).to_py()))
        return p


class _PageSettings(QgsMapSettings):
    """The settings of the canvas; its pixels are the page map's."""

    def __init__(self, canvas):
        super().__init__()
        self._canvas = canvas

    def scale(self):
        return self._canvas.scale()

    def mapUnitsPerPixel(self):
        return self._canvas.mapUnitsPerPixel()

    def mapToPixel(self):
        return self._canvas.getCoordinateTransform()

    def visibleExtent(self):
        return self._canvas.extent()


class QgsMapMouseEvent(QMouseEvent):
    def __init__(self, canvas, e, *a):
        if isinstance(e, QMouseEvent):
            super().__init__(e.type(), e.position(), e.button(), e.buttons(), e._mods, e.globalPosition())
        else:
            super().__init__(e, *a)
        self._canvas, self._map_at = canvas, None

    def originalMapPoint(self):
        return self._canvas._to_map(self._p.x(), self._p.y())

    def mapPoint(self):
        return self._map_at or self.originalMapPoint()

    def setMapPoint(self, p):
        self._map_at = p

    def snapPoint(self, *_):
        return self.mapPoint()

    def pixelPoint(self):
        return self.pos()

    def originalPixelPoint(self):
        return self.pos()

    def isSnapped(self):
        return False

    def mapPointMatch(self):
        return QgsPointLocator.Match()


class QgsPointLocator(QObject):
    class Match:
        def isValid(self):
            return False

        hasVertex = hasEdge = hasArea = hasCentroid = hasMiddleSegment = isValid

        def point(self, *_):
            return QgsPointXY()

        def layer(self):
            return None

        def featureId(self):
            return 0


class QgsMapCanvasSnappingUtils(QObject):
    """Snapping to layers' vertices isn't done here: every place is as it was clicked."""

    def __init__(self, canvas=None):
        super().__init__(None)

    def snapToMap(self, *_):
        return QgsPointLocator.Match()

    def config(self):
        return QgsProject.instance().snappingConfig()

    def setConfig(self, c):
        QgsProject.instance().setSnappingConfig(c)


class QgsSnapIndicator:
    def __init__(self, canvas):
        self._m = QgsPointLocator.Match()

    def setMatch(self, m):
        self._m = m

    def match(self):
        return self._m

    def setVisible(self, *_):
        pass


# Tools


class QgsMapTool(QObject):
    messageEmitted = pyqtSignal(str, int)
    messageDiscarded = pyqtSignal()
    activated = pyqtSignal()
    deactivated = pyqtSignal()
    reactivated = pyqtSignal()

    def __init__(self, canvas, **kw):
        self.__dict__['_canvas'] = canvas
        super().__init__(None, **kw)
        self._canvas, self._cursor, self._action, self._button, self._tool_name = canvas, None, None, None, ''

    def canvas(self):
        return self._canvas

    def flags(self):
        return QgsMapTool.Flag(0)

    def activate(self):
        if self._cursor is not None:
            self._canvas.setCursor(self._cursor)
        for a in (self._action, self._button):
            if a is not None:
                a.setChecked(True)
        self.activated.emit()

    def deactivate(self):
        for a in (self._action, self._button):
            if a is not None:
                a.setChecked(False)
        self.deactivated.emit()

    def reactivate(self):
        self.reactivated.emit()

    def clean(self):
        pass

    def isActive(self):
        return self._canvas.mapTool() is self

    def setCursor(self, c):
        self._cursor = QCursor(c)
        if self.isActive():
            self._canvas.setCursor(self._cursor)

    def cursor(self):
        return self._cursor or QCursor()

    def setAction(self, a):
        self._action = a

    def action(self):
        return self._action

    def setButton(self, b):
        self._button = b

    def button(self):
        return self._button

    def setToolName(self, n):
        self._tool_name = n

    def toolName(self):
        return self._tool_name

    def canvasPressEvent(self, e):
        pass

    def canvasMoveEvent(self, e):
        pass

    def canvasReleaseEvent(self, e):
        pass

    def canvasDoubleClickEvent(self, e):
        pass

    def wheelEvent(self, e):
        e.ignore()

    def keyPressEvent(self, e):
        pass

    def keyReleaseEvent(self, e):
        pass

    def gestureEvent(self, *_):
        return False

    def isTransient(self):
        return bool(int(self.flags()) & 2)

    def isEditTool(self):
        return bool(int(self.flags()) & 4)

    def parentTool(self):
        return None

    def toMapCoordinates(self, *a):
        return self._canvas._to_map(a[0].x(), a[0].y()) if len(a) == 1 else self._canvas.mapSettings().layerToMapCoordinates(*a)

    def toLayerCoordinates(self, layer, p):
        if not isinstance(p, (QgsPointXY, QgsRectangle)):
            p = self.toMapCoordinates(p)
        return self._canvas.mapSettings().mapToLayerCoordinates(layer, p) if isinstance(p, QgsPointXY) else (
            self._canvas.mapSettings().outputExtentToLayerExtent(layer, p))

    def toCanvasCoordinates(self, p):
        return self._canvas.getCoordinateTransform().transform(p).toQPointF().toPoint()

    @staticmethod
    def searchRadiusMM():
        return 2.0

    @staticmethod
    def searchRadiusMU(at):
        t = at.getCoordinateTransform() if isinstance(at, QgsMapCanvas) else at.mapToPixel() if isinstance(at, QgsRenderContext) else at
        return 2.0 * 96 / 25.4 * t.mapUnitsPerPixel()


scoped(QgsMapTool, 'Flag', Transient=2, EditTool=4, AllowZoomRect=8, ShowContextMenu=16, flag=True)


class QgsMapToolEmitPoint(QgsMapTool):
    canvasClicked = pyqtSignal(object, object)

    def canvasPressEvent(self, e):
        self.canvasClicked.emit(self.toMapCoordinates(e.pos()), e.button())


class QgsMapToolEdit(QgsMapTool):
    """The base of plugins' editing tools."""

    def currentVectorLayer(self):
        return self._canvas.currentLayer()

    @staticmethod
    def digitizingFillColor():
        return QColor(254, 178, 76, 63)

    @staticmethod
    def digitizingStrokeColor():
        return QColor(254, 58, 29, 178)

    @staticmethod
    def digitizingStrokeWidth():
        return 1

    def createRubberBand(self, kind=2, alternativeBand=False):
        band = QgsRubberBand(self._canvas, kind)
        band.setColor(QColor(255, 0, 0, 120 if alternativeBand else 200))
        band.setWidth(1)
        return band

    createGeometryRubberBand = createRubberBand

    def notifyNotVectorLayer(self):
        self.messageEmitted.emit('No active vector layer', 1)

    def notifyNotEditableLayer(self):
        self.messageEmitted.emit('Layer not editable', 1)

    def flags(self):
        return QgsMapTool.Flag.EditTool


class QgsMapToolAdvancedDigitizing(QgsMapToolEdit):
    """An editing tool whose events are called `cadCanvas…`. There is no panel to type distances and angles into."""

    def __init__(self, canvas, cadDockWidget=None, **kw):
        super().__init__(canvas, **kw)
        self._cad = cadDockWidget

    def cadDockWidget(self):
        return self._cad

    def _nothing(self, *_):
        pass

    setAdvancedDigitizingAllowed = setAutoSnapEnabled = setUseSnappingIndicator = setLayer = _nothing
    cadCanvasPressEvent = cadCanvasMoveEvent = cadCanvasReleaseEvent = _nothing

    def isAdvancedDigitizingAllowed(self):
        return False

    isAutoSnapEnabled = useSnappingIndicator = isAdvancedDigitizingAllowed

    def canvasPressEvent(self, e):
        self.cadCanvasPressEvent(e)

    def canvasMoveEvent(self, e):
        self.cadCanvasMoveEvent(e)

    def canvasReleaseEvent(self, e):
        self.cadCanvasReleaseEvent(e)


class QgsMapToolCapture(QgsMapToolAdvancedDigitizing):
    """Draws a point, a line or an area: a click adds a corner, a right click ends it, Backspace takes one back."""

    def __init__(self, canvas, cadDockWidget=None, mode=0, **kw):
        super().__init__(canvas, cadDockWidget, **kw)
        self._as, self._at, self._drawn, self._loose = mode, [], None, None

    def mode(self):
        return self._as

    def capabilities(self):
        return QgsMapToolCapture.Capability(0)

    def size(self):
        return len(self._at)

    def points(self):
        return [QgsPointXY(p) for p in self._at]

    pointsZM = points

    def isCapturing(self):
        return bool(self._at)

    def startCapturing(self):
        pass

    def addVertex(self, p, *_):
        self._at.append(QgsPointXY(p))
        self._show()
        return 0

    def undo(self, *_):
        if self._at:
            self._at.pop()
            self._show()

    def closePolygon(self):
        if len(self._at) > 2:
            self._at.append(QgsPointXY(self._at[0]))

    def stopCapturing(self):
        self._at = []
        self._show()

    clean = stopCapturing

    def deactivate(self):
        self.stopCapturing()
        super().deactivate()

    def _show(self, more=None):
        area = self._as == QgsMapToolCapture.CaptureMode.CapturePolygon
        if self._drawn is None:
            self._drawn = self.createRubberBand(2 if area else 1)
        self._drawn.reset(2 if area else 1)
        for p in self._at + ([more] if more is not None and self._at else []):
            self._drawn.addPoint(p)

    def cadCanvasMoveEvent(self, e):
        if self._at:
            self._show(e.mapPoint())

    def cadCanvasReleaseEvent(self, e):
        M = QgsMapToolCapture.CaptureMode
        if e.button() == Qt.MouseButton.LeftButton:
            if self._as == M.CapturePoint:
                g = QgsGeometry.fromPointXY(e.mapPoint())
                self.geometryCaptured(g)
                self.pointCaptured(g.constGet())
            else:
                self.addVertex(e.mapPoint())
        elif e.button() == Qt.MouseButton.RightButton:
            at = self._at
            self.stopCapturing()
            if len(at) >= (3 if self._as == M.CapturePolygon else 2):
                g = QgsGeometry.fromPolygonXY([at + at[:1]]) if self._as == M.CapturePolygon else QgsGeometry.fromPolylineXY(at)
                self.geometryCaptured(g)
                (self.polygonCaptured if self._as == M.CapturePolygon else self.lineCaptured)(g.constGet())
            else:
                self._stopped()

    def keyPressEvent(self, e):
        if e.key() in (Qt.Key.Key_Backspace, Qt.Key.Key_Delete):
            self.undo()
            e.accept()
        elif e.key() == Qt.Key.Key_Escape:
            self.stopCapturing()
            self._stopped()

    def _stopped(self):
        pass

    def geometryCaptured(self, geometry):
        pass

    pointCaptured = lineCaptured = polygonCaptured = geometryCaptured


scoped(QgsMapToolCapture, 'CaptureMode', CaptureNone=0, CapturePoint=1, CaptureLine=2, CapturePolygon=3)
scoped(QgsMapToolCapture, 'Capability', NoCapabilities=0, SupportsCurves=1, ValidateGeometries=2, flag=True)


class QgsMapToolDigitizeFeature(QgsMapToolCapture):
    digitizingCompleted = pyqtSignal(object)
    digitizingCanceled, digitizingFinished = pyqtSignal(), pyqtSignal()

    def __init__(self, canvas, cadDockWidget=None, mode=0):
        super().__init__(canvas, cadDockWidget, mode)
        self._into = None

    def setLayer(self, layer):
        self._into = layer

    def activate(self):
        layer = self._into or self._canvas.currentLayer()
        if not int(self._as) and layer is not None and hasattr(layer, 'geometryType'):
            self._as = QgsMapToolCapture.CaptureMode(int(layer.geometryType()) + 1)
        super().activate()

    def geometryCaptured(self, geometry):
        layer = self._into or self._canvas.currentLayer()
        f = QgsFeature(layer.fields()) if layer is not None and hasattr(layer, 'fields') else QgsFeature()
        if layer is not None:
            geometry.transform(QgsCoordinateTransform(self._canvas.mapSettings().destinationCrs(), layer.crs(), QgsProject.instance()))
        f.setGeometry(geometry)
        self.digitizingCompleted.emit(f)
        self.digitizingFinished.emit()

    def _stopped(self):
        self.digitizingCanceled.emit()
        self.digitizingFinished.emit()

    def deactivate(self):
        super().deactivate()
        self.digitizingFinished.emit()


class QgsMapToolPan(QgsMapTool):
    """Left to the page's own map."""


class _BoxTool(QgsMapTool):
    """Drags a rectangle."""

    _start = _band = None

    def canvasPressEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton:
            self._start = e.position()
            self._band = QgsRubberBand(self._canvas, QgsWkbTypes.GeometryType.PolygonGeometry)
            self._band.setColor(QColor(0, 0, 255, 63))

    def canvasMoveEvent(self, e):
        if self._start is not None:
            self._band.setToCanvasRectangle(QRectF(self._start, e.position()).normalized())

    def canvasReleaseEvent(self, e):
        a, b = self._start, e.position()
        self._clear()
        if a is not None:
            self._boxed(QRectF(a, b).normalized(), e)

    def _clear(self):
        if self._band is not None:
            self._canvas.scene().removeItem(self._band)
        self._start = self._band = None

    def deactivate(self):
        self._clear()
        super().deactivate()

    def _map_box(self, r):
        a, b = self._canvas._to_map(r.left(), r.top()), self._canvas._to_map(r.right(), r.bottom())
        return QgsRectangle(a, b)


class QgsMapToolZoom(_BoxTool):
    def __init__(self, canvas, zoomOut=False):
        super().__init__(canvas)
        self._out = zoomOut

    def _boxed(self, r, e):
        out = self._out != bool(e.modifiers() & Qt.KeyboardModifier.AltModifier)
        if r.width() < 5 or r.height() < 5 or out:
            self._canvas.zoomWithCenter(e.position().x(), e.position().y(), not out)
        else:
            self._canvas.setExtent(self._map_box(r))


class QgsMapToolExtent(_BoxTool):
    extentChanged = pyqtSignal(object)
    _extent = None

    def _boxed(self, r, e):
        self._extent = self._map_box(r)
        self.extentChanged.emit(self._extent)

    def extent(self):
        return self._extent or QgsRectangle()

    def clearRubberBand(self):
        self._clear()

    def setRatio(self, *_):
        pass


class QgsMapToolIdentify(QgsMapTool):
    changedRasterResults = pyqtSignal(object)

    class IdentifyResult:
        def __init__(self, layer=None, feature=None, attributes=None, label=''):
            self.mLayer, self.mFeature, self.mDerivedAttributes, self.mLabel, self.mAttributes, self.mFields = (
                layer, feature, {}, label, attributes or {}, feature.fields() if feature else None)

    def identify(self, x, y, *a):
        layers = next((v for v in a if isinstance(v, (list, tuple))), None)
        how = next((int(v) for v in a if not isinstance(v, (list, tuple))), 0)
        layers = layers if layers else [self._canvas.currentLayer()] if how in (0, 1) and self._canvas.currentLayer() else self._canvas.layers()
        at = x if isinstance(x, QgsGeometry) else None
        r = self.searchRadiusMU(self._canvas)
        p = None if at else self._canvas._to_map(x, y)
        out = []
        for lay in layers:
            if isinstance(lay, QgsVectorLayer) and lay.isSpatial():
                box = at.boundingBox() if at else QgsRectangle(p.x() - r, p.y() - r, p.x() + r, p.y() + r)
                box = self.toLayerCoordinates(lay, box)
                g = QgsGeometry.fromRect(box) if at is None else at
                for f in lay.getFeatures(QgsFeatureRequest().setFilterRect(box).setFlags(Qgis.FeatureRequestFlag.ExactIntersect)):
                    if f.geometry().intersects(g):
                        out.append(self.IdentifyResult(lay, f))
            elif getattr(lay, 'dataProvider', None) and hasattr(lay, 'bandCount') and p is not None:
                got = lay.dataProvider().identify(self.toLayerCoordinates(lay, p), 1)
                if got.isValid():
                    out.append(self.IdentifyResult(lay, None, {f'Band {b}': '' if v is None else str(v) for b, v in got.results().items()}, lay.name()))
            if out and how == 1:
                break
        return out


scoped(QgsMapToolIdentify, 'IdentifyMode', DefaultQgsSetting=-1, ActiveLayer=0, TopDownStopAtFirst=1, TopDownAll=2, LayerSelection=3)
scoped(QgsMapToolIdentify, 'Type', VectorLayer=1, RasterLayer=2, AllLayers=7, flag=True)
QgsMapToolIdentify.LayerType = QgsMapToolIdentify.Type


class QgsMapToolIdentifyFeature(QgsMapToolIdentify):
    featureIdentified = pyqtSignal(object)

    def __init__(self, canvas, layer=None):
        super().__init__(canvas)
        self._layer = layer

    def setLayer(self, layer):
        self._layer = layer

    def canvasReleaseEvent(self, e):
        got = self.identify(e.x(), e.y(), [self._layer] if self._layer else [])
        if got:
            self.featureIdentified.emit(got[0].mFeature)


# Things drawn over the map


class QgsMapCanvasItem(QGraphicsItem):
    def __init__(self, canvas):
        super().__init__(None)
        self.mMapCanvas, self._rect = canvas, QgsRectangle()
        canvas.scene().addItem(self)

    def toCanvasCoordinates(self, p):
        q = self.mMapCanvas.getCoordinateTransform().transform(p)
        return QPointF(q.x(), q.y())

    def toMapCoordinates(self, p):
        return self.mMapCanvas._to_map(p.x(), p.y())

    def rect(self):
        return self._rect

    def setRect(self, r, *_):
        self._rect = QgsRectangle(r)
        self.update()

    def updatePosition(self):
        pass

    def updateCanvas(self):
        self.update()


class _Icon:
    """The small marks of rubber bands and vertex markers."""

    @staticmethod
    def draw(p, kind, x, y, size, colour, fill, width):
        s = (size - 1) / 2
        p.setPen(QPen(colour, width) if width else QPen(Qt.PenStyle.NoPen))
        p.setBrush(QBrush(fill) if fill is not None else QBrush(Qt.BrushStyle.NoBrush))
        if kind == 'cross':
            p.drawLine(QPointF(x - s, y), QPointF(x + s, y))
            p.drawLine(QPointF(x, y - s), QPointF(x, y + s))
        elif kind == 'x':
            p.drawLine(QPointF(x - s, y - s), QPointF(x + s, y + s))
            p.drawLine(QPointF(x - s, y + s), QPointF(x + s, y - s))
        elif kind == 'box':
            p.drawRect(QRectF(x - s, y - s, 2 * s, 2 * s))
        elif kind == 'circle':
            p.drawEllipse(QRectF(x - s, y - s, 2 * s, 2 * s))
        elif kind == 'triangle':
            p.drawPolygon(QPolygonF([QPointF(x - s, y + s), QPointF(x, y - s), QPointF(x + s, y + s)]))
        elif kind == 'rhombus':
            p.drawPolygon(QPolygonF([QPointF(x, y - s), QPointF(x - s, y), QPointF(x, y + s), QPointF(x + s, y)]))


class QgsVertexMarker(QgsMapCanvasItem):
    ICON_NONE, ICON_CROSS, ICON_X, ICON_BOX, ICON_CIRCLE, ICON_DOUBLE_TRIANGLE, ICON_TRIANGLE, ICON_RHOMBUS, ICON_INVERTED_TRIANGLE = range(9)

    class IconType:
        ICON_NONE, ICON_CROSS, ICON_X, ICON_BOX, ICON_CIRCLE, ICON_DOUBLE_TRIANGLE, ICON_TRIANGLE, ICON_RHOMBUS, ICON_INVERTED_TRIANGLE = range(9)

    def __init__(self, canvas):
        super().__init__(canvas)
        self._at, self._kind, self._px, self._colour, self._fill, self._w = QgsPointXY(), 2, 10, QColor(255, 0, 0), QColor(0, 0, 0, 0), 1

    @property
    def _pos(self):
        """Its centre on the canvas, so that items attached to it go where it goes."""
        return self.toCanvasCoordinates(self._at)

    @_pos.setter
    def _pos(self, _):
        pass

    def setCenter(self, p):
        self._at = QgsPointXY(p)
        self.update()

    def center(self):
        return QgsPointXY(self._at)

    def setIconType(self, k):
        self._kind = int(k)
        self.update()

    def setIconSize(self, n):
        self._px = n
        self.update()

    def setPenWidth(self, n):
        self._w = n
        self.update()

    def setColor(self, c):
        self._colour = QColor(c)
        self.update()

    def color(self):
        return self._colour

    def setFillColor(self, c):
        self._fill = QColor(c)
        self.update()

    def fillColor(self):
        return self._fill

    def boundingRect(self):
        s = (self._px + self._w) / 2
        return QRectF(-s, -s, 2 * s, 2 * s)

    def paint(self, p, *_):
        kind = ('', 'cross', 'x', 'box', 'circle', 'triangle', 'triangle', 'rhombus', 'triangle')[self._kind]
        _Icon.draw(p, kind, 0, 0, self._px, self._colour, self._fill if self._fill.alpha() else None, self._w)


class QgsRubberBand(QgsMapCanvasItem):
    ICON_NONE, ICON_CROSS, ICON_X, ICON_BOX, ICON_CIRCLE, ICON_FULL_BOX, ICON_DIAMOND, ICON_FULL_DIAMOND, ICON_SVG = range(9)

    class IconType:
        ICON_NONE, ICON_CROSS, ICON_X, ICON_BOX, ICON_CIRCLE, ICON_FULL_BOX, ICON_DIAMOND, ICON_FULL_DIAMOND, ICON_SVG = range(9)

    def __init__(self, canvas, kind=1):
        super().__init__(canvas)
        kind = {True: 2, False: 1}[kind] if isinstance(kind, bool) else kind
        self._type, self._parts, self._icon, self._px, self._moved = int(kind), [], 4, 5, (0.0, 0.0)
        self._line, self._fill, self._w, self._second = QColor(255, 0, 0, 255), QColor(255, 0, 0, 63), 1, QColor()
        self._style, self._pattern, self._visible = Qt.PenStyle.SolidLine, Qt.BrushStyle.SolidPattern, True

    def reset(self, kind=1):
        self._parts, self._type = [], int(2 if kind is True else 1 if kind is False else kind)
        self._moved = 0.0, 0.0
        self.update()

    def _part(self, i, ring=0):
        while len(self._parts) <= i:
            self._parts.append([[]])
        while len(self._parts[i]) <= ring:
            self._parts[i].append([])
        return self._parts[i][ring]

    def addPoint(self, p, doUpdate=True, geometryIndex=0, ringIndex=0):
        i = geometryIndex if geometryIndex >= 0 else max(len(self._parts) - 1, 0)
        if i > len(self._parts):
            return
        pts, at = self._part(i, ringIndex), (p.x(), p.y())
        if self._type == 0:
            pts.append(at)
        elif not pts:
            pts += [at, at]  # the second one follows the mouse
        elif len(pts) == 2 and pts[0] == pts[1]:
            pts[1] = at
        else:
            pts.append(at)
        if doUpdate:
            self.updatePosition()
            self.update()
            self._visible = self._vis = True

    def closePoints(self, doUpdate=True, geometryIndex=0, ringIndex=0):
        pts = self._part(geometryIndex, ringIndex)
        if pts and pts[0] != pts[-1]:
            pts.append(pts[0])
        self.update()

    def movePoint(self, *a):
        i, p, part, ring = (a + (0, 0))[:4] if isinstance(a[0], int) else (None, a[0], a[1] if len(a) > 1 else 0, a[2] if len(a) > 2 else 0)
        pts = self._part(part, ring)
        if pts and (i is None or -len(pts) <= i < len(pts)):
            pts[-1 if i is None else i] = p.x(), p.y()
            self.update()

    def removePoint(self, i=0, doUpdate=True, geometryIndex=0, ringIndex=0):
        pts = self._part(geometryIndex, ringIndex)
        if pts and -len(pts) <= i < len(pts):
            del pts[i]
        self.update()

    def removeLastPoint(self, geometryIndex=0, doUpdate=True, ringIndex=0):
        self.removePoint(-1, doUpdate, geometryIndex, ringIndex)

    def setToGeometry(self, g, where=None):
        self._parts, self._moved = [], (0.0, 0.0)
        if g is None or g.isNull():
            self.reset(self._type)
            return
        if where is None or isinstance(where, QgsVectorLayer) is False and not isinstance(where, QgsCoordinateReferenceSystem):
            self._type = int(g.type()) if int(g.type()) < 3 else self._type
        else:
            self._type = int(g.type())
        self.addGeometry(g, where)

    def addGeometry(self, g, where=None, *_):
        g = QgsGeometry(g)
        crs = where.crs() if isinstance(where, QgsMapLayer) else where if isinstance(where, QgsCoordinateReferenceSystem) else None
        if crs is not None and crs.isValid():
            g.transform(QgsCoordinateTransform(crs, self.mMapCanvas.destinationCrs()))
        if g.isNull():
            return
        kind = int(g.type())
        xy = lambda pts: [(p.x(), p.y()) for p in pts]  # noqa: E731
        if kind == 0:
            pts = g.asMultiPoint() if g.isMultipart() else [g.asPoint()]
            self._parts += [[xy([p])] for p in pts]
        elif kind == 1:
            self._parts += [[xy(x)] for x in (g.asMultiPolyline() if g.isMultipart() else [g.asPolyline()])]
        elif kind == 2:
            self._parts += [[xy(r) for r in poly] for poly in (g.asMultiPolygon() if g.isMultipart() else [g.asPolygon()])]
        self._visible = self._vis = True
        self.update()

    def setToCanvasRectangle(self, r):
        t = self.mMapCanvas._to_map
        self._type = 2
        self._parts = [[[(p.x(), p.y()) for p in (t(r.left(), r.top()), t(r.right(), r.top()), t(r.right(), r.bottom()), t(r.left(), r.bottom()))]]]
        self.update()

    def copyPointsFrom(self, other):
        self._type, self._parts = other._type, [[list(r) for r in p] for p in other._parts]
        self.update()

    def asGeometry(self):
        dx, dy = self._moved
        at = lambda r: [QgsPointXY(x + dx, y + dy) for x, y in r]  # noqa: E731
        parts = [p for p in self._parts if p and p[0]]
        if self._type == 0:
            return QgsGeometry.fromMultiPointXY([q for p in parts for r in p for q in at(r)])
        if self._type == 1:
            return QgsGeometry.fromPolylineXY(at(parts[0][0])) if len(parts) == 1 else QgsGeometry.fromMultiPolylineXY([at(p[0]) for p in parts])
        rings = [[at(r) for r in p] for p in parts]
        return QgsGeometry.fromPolygonXY(rings[0]) if len(rings) == 1 else QgsGeometry.fromMultiPolygonXY(rings)

    def numberOfVertices(self):
        return sum(len(r) for p in self._parts for r in p)

    def size(self):
        return len(self._parts)

    def partSize(self, i):
        return sum(len(r) for r in self._parts[i]) if i < len(self._parts) else 0

    def getPoint(self, i, j=0, ring=0):
        try:
            return QgsPointXY(*self._parts[i][ring][j])
        except IndexError:
            return None

    def setTranslationOffset(self, dx, dy):
        self._moved = dx, dy
        self.update()

    def translationOffset(self):
        return self._moved

    def setColor(self, c):
        self.setStrokeColor(c)
        f = QColor(c)
        f.setAlphaF(f.alphaF() * 63 / 255) if f.alpha() == 255 else None
        self.setFillColor(f)

    def setStrokeColor(self, c):
        self._line = QColor(c)
        self.update()

    def setFillColor(self, c):
        self._fill = QColor(c)
        self.update()

    def strokeColor(self):
        return self._line

    def fillColor(self):
        return self._fill

    def setSecondaryStrokeColor(self, c):
        self._second = QColor(c)
        self.update()

    def secondaryStrokeColor(self):
        return self._second

    def setWidth(self, w):
        self._w = w
        self.update()

    def width(self):
        return self._w

    def setLineStyle(self, s):
        self._style = s
        self.update()

    def setBrushStyle(self, s):
        self._pattern = s
        self.update()

    def setIcon(self, k):
        self._icon = int(k)
        self.update()

    def icon(self):
        return self._icon

    def setSvgIcon(self, path, offset=None):
        self._icon = 3
        self.update()

    def setIconSize(self, n):
        self._px = n
        self.update()

    def iconSize(self):
        return self._px

    def setSymbol(self, s):
        self._symbol = s
        self.update()

    def symbol(self):
        return self.__dict__.get('_symbol')

    def paint(self, p, *_):
        flat = [(x + self._moved[0], y + self._moved[1]) for part in self._parts for r in part for x, y in r]
        if not flat:
            return
        pts = self.mMapCanvas.getCoordinateTransform()._many(flat)
        if self.symbol() is not None and getattr(_host.bridge, 'paintSymbol', None):
            pts, parts = iter(pts), []
            for part in self._parts:
                parts.append([[next(pts) for _ in r] for r in part])
            _host.bridge.paintSymbol(p._ctx, json.dumps({'steps': _drawn(self._symbol), 'kind': int(self._type), 'parts': parts}))
            return
        path, n, shapes = QPainterPath(), 0, []
        for part in self._parts:
            for r in part:
                line, n = pts[n:n + len(r)], n + len(r)
                if not line:
                    continue
                shapes.append(line)
                if self._type:
                    path.moveTo(*line[0])
                    for x, y in line[1:]:
                        path.lineTo(x, y)
                    if self._type == 2:
                        path.closeSubpath()
        if self._type:
            p.setBrush(QBrush(self._fill, self._pattern) if self._type == 2 else QBrush(Qt.BrushStyle.NoBrush))
            if self._second.isValid():
                p.setPen(QPen(self._second, self._w + 2))
                p.drawPath(path)
            p.setPen(QPen(self._line, self._w, self._style))
            p.drawPath(path)
        else:
            kind = ('', 'cross', 'x', 'box', 'circle', 'box', 'rhombus', 'rhombus', 'box')[self._icon]
            for line in shapes:
                for x, y in line:
                    _Icon.draw(p, kind, x, y, self._px, self._line, self._line if self._icon in (5, 7) else None, self._w)


class QgsHighlight(QgsRubberBand):
    def __init__(self, canvas, what, layer=None):
        g = what.geometry() if isinstance(what, QgsFeature) else what
        super().__init__(canvas, g.type())
        self.setToGeometry(g, layer)

    def setBuffer(self, *_):
        pass

    setMinWidth = setBuffer


class QgsMapCanvasAnnotationItem(QgsMapCanvasItem):
    pass


# The message bar


class QgsMessageBarItem(QWidget):
    _class = 'qt-widget qt-message'

    def __init__(self, *a):
        texts = [v for v in a if isinstance(v, str)]
        super().__init__(next((v for v in reversed(a) if isinstance(v, QWidget) and v is not a[0]), None))
        nums = [v for v in a if isinstance(v, int) and not isinstance(v, bool)]
        self._heading, self._words = (texts + ['', ''])[:2] if len(texts) > 1 else ('', texts[0] if texts else '')
        self._level, self._time = Qgis.MessageLevel(int(nums[0])) if nums else Qgis.MessageLevel.Info, int(nums[1]) if len(nums) > 1 else 0
        lay = QHBoxLayout(self)
        self._label = QLabel()
        self._label.setWordWrap(True)
        lay.addWidget(self._label, 1)
        self._inner = None
        for w in a:
            if isinstance(w, QWidget) and w is a[0]:
                self.setWidget(w)
        self._say()

    def _say(self):
        from html import escape

        rich = '<' in self._words and '>' in self._words
        t = (f'<b>{escape(self._heading)}:</b> ' if self._heading else '') + (self._words if rich else escape(self._words))
        self._label.setText(t)
        self.el.setAttribute('data-icon', ('information', 'warning', 'critical', 'success', 'information')[int(self._level)])

    def setText(self, t):
        self._words = t
        self._say()
        return self

    def text(self):
        return self._words

    def setTitle(self, t):
        self._heading = t
        self._say()
        return self

    def title(self):
        return self._heading

    def setLevel(self, n):
        self._level = Qgis.MessageLevel(int(n))
        self._say()
        return self

    def level(self):
        return self._level

    def setWidget(self, w):
        self._inner = w
        QWidget.layout(self).addWidget(w)
        return self

    def widget(self):
        return self._inner

    def setIcon(self, *_):
        return self

    def setDuration(self, n):
        self._time = n
        return self

    def duration(self):
        return self._time

    def messageBar(self):
        return self.__dict__.get('_bar')

    def dismiss(self):
        if self.__dict__.get('_bar'):
            self._bar.popWidget(self)


class QgsMessageBar(QFrame):
    currentItemChanged = pyqtSignal(object)
    widgetAdded = pyqtSignal(object)
    widgetRemoved = pyqtSignal(object)
    INFO, WARNING, CRITICAL, SUCCESS = Qgis.MessageLevel.Info, Qgis.MessageLevel.Warning, Qgis.MessageLevel.Critical, Qgis.MessageLevel.Success
    _class, _hint = 'qt-widget qt-messages', (7, 0)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._items = []

    @staticmethod
    def createMessage(*a):
        return QgsMessageBarItem(*a)

    @staticmethod
    def defaultMessageTimeout(level=0):
        return 0 if int(level) in (1, 2) else 5

    def pushMessage(self, *a, **kw):
        texts = [v for v in a if isinstance(v, str)]
        nums = [v for v in a if not isinstance(v, str)]
        if 'title' in kw:
            texts.insert(0, kw['title'])
        if 'text' in kw:
            texts.append(kw['text'])
        level = kw.get('level', nums[0] if nums else 0)
        time = kw.get('duration', nums[1] if len(nums) > 1 else -1)
        item = QgsMessageBarItem(*texts[:2], int(level), int(time))
        if len(texts) > 2 or 'showMore' in kw:
            more = kw.get('showMore', texts[-1])
            b = QToolButton()
            b.setText('Show more')
            b.clicked.connect(lambda *_: QgsMessageViewer._show(texts[0], more))
            item.setWidget(b)
        return self.pushItem(item)

    def pushInfo(self, title, text):
        return self.pushMessage(title, text, 0)

    def pushWarning(self, title, text):
        return self.pushMessage(title, text, 1)

    def pushCritical(self, title, text):
        return self.pushMessage(title, text, 2)

    def pushSuccess(self, title, text):
        return self.pushMessage(title, text, 3)

    def pushItem(self, item):
        item._bar = self
        self._items.append(item)
        close = _dom.make('button', 'qt-button', '×', aria_label='Close message', type='button')
        close.setAttribute('data-flat', '')
        _dom.listen(close, 'click', lambda e: self.popWidget(item))
        item.el.append(close)
        item._in_layout = item._shown_once = True
        if self.el.childNodes.length if _dom.real() else self.el.childNodes:
            self.el.insertBefore(item.el, self.el.firstChild if _dom.real() else self.el.childNodes[0])
        else:
            self.el.append(item.el)
        item._settle()
        self.widgetAdded.emit(item)
        self.currentItemChanged.emit(item)
        t = self.defaultMessageTimeout(item._level) if item._time < 0 else item._time
        if t > 0:
            _host.later(t * 1000, lambda: self.popWidget(item))
        return item

    def pushWidget(self, w, level=0, duration=0):
        item = w if isinstance(w, QgsMessageBarItem) else QgsMessageBarItem(w)
        item.setLevel(level)
        item._time = duration
        return self.pushItem(item)

    def popWidget(self, item=None):
        item = item or self.currentItem()
        if item not in self._items:
            return False
        self._items.remove(item)
        item.el.remove()
        self.widgetRemoved.emit(item)
        return True

    def clearWidgets(self):
        for i in list(self._items):
            self.popWidget(i)
        return True

    def currentItem(self):
        return self._items[-1] if self._items else None

    def items(self):
        return list(self._items)


class QgsMessageViewer(QDialog):
    def __init__(self, parent=None, *_):
        super().__init__(parent)
        self.resize(500, 350)
        lay = QVBoxLayout(self)
        self._box = QTextEdit()
        self._box.setReadOnly(True)
        lay.addWidget(self._box)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Close)
        b.rejected.connect(self.reject)
        lay.addWidget(b)

    def setTitle(self, t):
        self.setWindowTitle(t)

    def setMessageAsHtml(self, t):
        self._box.setHtml(t)

    def setMessageAsPlainText(self, t):
        self._box.setPlainText(t)

    setMessage = setMessageAsPlainText

    def appendMessage(self, t):
        self._box.append(t)

    def showMessage(self, blocking=True):
        self.exec() if blocking else self.show()

    @staticmethod
    def _show(title, text):
        v = QgsMessageViewer()
        v.setTitle(title)
        (v.setMessageAsHtml if '<' in text else v.setMessageAsPlainText)(text)
        v.show()


# Pickers


class _ModelCombo(QComboBox):
    """A combo box over a filtered model; the choice is kept when the model changes."""

    def _follow(self, model):
        self._m, self._kept = model, None
        for s in ('modelReset', 'layoutChanged', 'rowsInserted', 'rowsRemoved'):
            sig = getattr(model, s, None)
            if sig is not None:
                sig.connect(self._again)
        self._again()

    def _again(self, *_):
        m, now = self._m, self._kept
        old = self.blockSignals(True)
        QComboBox.clear(self)
        for r in range(m.rowCount()):
            i = m.index(r, 0)
            self.addItem(m.data(i, 1) or QIcon(), m.data(i, 0) or '', self._key(i))
        at = next((r for r in range(m.rowCount()) if now is not None and self._key(m.index(r, 0)) == now), -1)
        if at < 0 and m.rowCount() and not (now is not None and self.__dict__.get('_strict')):
            at = 0
        self.setCurrentIndex(at)
        self.blockSignals(old)
        self._changed()

    def _changed(self, *_):
        i = self.currentIndex()
        key = self.itemData(i) if i >= 0 else None
        if key != self._kept or not self.__dict__.get('_told'):
            self._told, self._kept = True, key
            self._say()


class QgsMapLayerComboBox(_ModelCombo):
    layerChanged = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._proxy = QgsMapLayerProxyModel(self)
        self._follow(self._proxy)
        self.currentIndexChanged.connect(self._changed)

    def _key(self, i):
        return self._proxy.data(i, 256)

    def _say(self):
        self.layerChanged.emit(self.currentLayer())

    def currentLayer(self):
        return QgsProject.instance().mapLayer(self._kept) if self._kept else None

    def layer(self, i):
        return QgsProject.instance().mapLayer(self.itemData(i)) if 0 <= i < self.count() else None

    def setLayer(self, layer):
        self.setCurrentIndex(self.findData(layer.id() if layer is not None else '') if layer is not None or self.findData('') >= 0 else -1)

    def setFilters(self, f):
        self._proxy.setFilters(f)
        self._again()

    def filters(self):
        return self._proxy.filters()

    def setExceptedLayerList(self, layers):
        self._proxy.setExceptedLayerList(layers)
        self._again()

    def exceptedLayerList(self):
        return self._proxy.exceptedLayerList()

    def setAllowEmptyLayer(self, on, text='', *_):
        self._proxy.sourceLayerModel().setAllowEmptyLayer(on, text)
        self._again()

    def allowEmptyLayer(self):
        return bool(self._proxy.sourceLayerModel()._empty)

    def setAdditionalItems(self, items):
        self._proxy.sourceLayerModel().setAdditionalItems(items)
        self._again()

    def setProject(self, *_):
        pass

    setShowCrs = setExcludedProviders = setAdditionalLayers = setProject


class QgsFieldComboBox(_ModelCombo):
    fieldChanged = pyqtSignal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._proxy = QgsFieldProxyModel(self)
        self._follow(self._proxy)
        self.currentIndexChanged.connect(self._changed)

    def _key(self, i):
        return self._proxy.data(i, 256)

    def _say(self):
        self.fieldChanged.emit(self.currentField())

    def setLayer(self, layer):
        self._kept = None
        self._proxy.sourceFieldModel().setLayer(layer)
        self._again()

    def layer(self):
        return self._proxy.sourceFieldModel().layer()

    def setFields(self, fields):
        self._proxy.sourceFieldModel().setFields(fields)
        self._again()

    def fields(self):
        return self._proxy.sourceFieldModel().fields()

    def setFilters(self, f):
        self._proxy.setFilters(f)
        self._again()

    def filters(self):
        return self._proxy.filters()

    def setAllowEmptyFieldName(self, on):
        self._proxy.sourceFieldModel().setAllowEmptyFieldName(on)
        self._again()

    def allowEmptyFieldName(self):
        return bool(self._proxy.sourceFieldModel()._empty)

    def currentField(self):
        return self._kept or ''

    def setField(self, name):
        self.setCurrentIndex(self.findData(name) if self.findData(name) >= 0 else -1)


class QgsFieldExpressionWidget(QWidget):
    """A field or an expression: a text box with the fields as suggestions."""

    fieldChanged = pyqtSignal([str], [str, bool])
    allowEvalErrorsChanged = pyqtSignal(bool)
    allowEmptyFieldNameChanged = pyqtSignal(bool)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._l, self._f = None, 0xffff
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        self._box = QComboBox()
        self._box.setEditable(True)
        self._box.currentTextChanged.connect(lambda t: self.fieldChanged.emit(self.currentText()))
        b = QToolButton()
        b.setText('ε')
        b.setToolTip('Expression dialog')
        b.clicked.connect(self._dialog)
        lay.addWidget(self._box, 1)
        lay.addWidget(b)
        self._title, self._empty, self._button = 'Expression', False, b

    def _dialog(self, *_):
        d = QgsExpressionBuilderDialog(self._l, self.expression(), self)
        d.setWindowTitle(self._title)
        d.accepted.connect(lambda: self.setExpression(d.expressionText()))
        d.show()

    def setLayer(self, layer):
        self._l = layer if isinstance(layer, QgsVectorLayer) else None
        self._again()

    def _again(self):
        now, m = self._box.currentText(), QgsFieldProxyModel()
        m.sourceFieldModel().setLayer(self._l)
        m.setFilters(self._f)
        old = self._box.blockSignals(True)
        self._box.clear()
        self._box.addItems([''] * self._empty + [m.data(m.index(r, 0), 256) for r in range(m.rowCount())])
        self._box.setCurrentText(now if now and self._l and (self._l.fields().lookupField(now) >= 0 or not now.isidentifier()) else self._box.itemText(0))
        self._box.blockSignals(old)

    def layer(self):
        return self._l

    def setFilters(self, f):
        self._f = int(f)
        self._again()

    def setAllowEmptyFieldName(self, on):
        self._empty = on
        self._again()

    def allowEmptyFieldName(self):
        return self._empty

    def currentText(self):
        return self._box.currentText()

    def expression(self):
        t = self._box.currentText()
        return QgsExpression.quotedColumnRef(t) if self.isField() else t

    asExpression = expression

    def currentField(self, *_):
        t = self._box.currentText()
        return t, not self.isField(), self.isValidExpression()

    def isField(self):
        t = self._box.currentText().strip('"')
        return bool(self._l) and self._l.fields().lookupField(t) >= 0

    def isExpression(self):
        return not self.isField()

    def isValidExpression(self, *_):
        return self.isField() or not QgsExpression(self._box.currentText()).hasParserError()

    def setField(self, t):
        self._box.setCurrentText((t or '').strip('"') if self._l and self._l.fields().lookupField((t or '').strip('"')) >= 0 else t or '')

    setExpression = setField

    def setExpressionDialogTitle(self, t):
        self._title = t

    def expressionDialogTitle(self):
        return self._title

    def _quiet(self, *_):
        pass

    setGeomCalculator = registerExpressionContextGenerator = appendScope = setExpectedOutputFormat = setLeftHandButtonStyle = setButtonVisible = _quiet
    setCustomPreviewGenerator = setAllowEvalErrors = setRowHeight = _quiet


class QgsExpressionLineEdit(QgsFieldExpressionWidget):
    expressionChanged = pyqtSignal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._box.currentTextChanged.connect(self.expressionChanged.emit)

    def setMultiLine(self, *_):
        pass


class QgsExpressionBuilderDialog(QDialog):
    def __init__(self, layer=None, startText='', parent=None, key='generic', context=None):
        super().__init__(parent)
        self.setWindowTitle('Expression Builder')
        self.resize(560, 420)
        self._l, self._c = layer, context
        lay = QVBoxLayout(self)
        self._box = QPlainTextEdit(startText)
        self._box.setPlaceholderText('"field" * 2')
        lay.addWidget(self._box, 1)
        row = QHBoxLayout()
        self._fields, self._names = QComboBox(), QComboBox()
        self._fields.addItems(['Insert a field…'] + (layer.fields().names() if layer is not None else []))
        self._names.addItems(['Insert a function…'] + sorted({f.name() for f in QgsExpression.Functions()}))
        self._fields.activated.connect(lambda i: self._put(self._fields, i, QgsExpression.quotedColumnRef))
        self._names.activated.connect(lambda i: self._put(self._names, i, lambda n: n + '()'))
        row.addWidget(self._fields)
        row.addWidget(self._names)
        lay.addLayout(row)
        self._out = QLabel()
        self._out.setWordWrap(True)
        lay.addWidget(self._out)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        b.accepted.connect(self.accept)
        b.rejected.connect(self.reject)
        lay.addWidget(b)
        self._ok = b.button(QDialogButtonBox.StandardButton.Ok)
        self._box.textChanged.connect(self._try)
        self._try()

    def _put(self, box, i, how):
        if i > 0:
            self._box.insertPlainText(how(box.itemText(i)))
            box.setCurrentIndex(0)

    def _try(self):
        t = self._box.toPlainText()
        x = QgsExpression(t)
        self._ok.setEnabled(bool(t) and not x.hasParserError())
        if x.hasParserError():
            self._out.setText('Expression is invalid: ' + x.parserErrorString() if t else '')
            return
        c = self._c or (self._l.createExpressionContext() if self._l is not None else QgsExpressionContext())
        if self._l is not None:
            f = next(iter(self._l.getFeatures(QgsFeatureRequest().setLimit(1))), None)
            if f is not None:
                c.setFeature(f)
        v = x.evaluate(c)
        self._out.setText('Error: ' + x.evalErrorString() if x.hasEvalError() else 'Preview: ' + QgsExpression.formatPreviewString(v))

    def expressionText(self):
        return self._box.toPlainText()

    def setExpressionText(self, t):
        self._box.setPlainText(t)

    def expressionBuilder(self):
        return self

    def setExpressionContext(self, c):
        self._c = c

    setGeomCalculator = setExpectedOutputFormat = setAllowEvalErrors = lambda self, *_: None


class QgsFileWidget(QWidget):
    fileChanged = pyqtSignal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._mode, self._filter, self._title, self._root = 0, '', '', ''
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        self._box = QgsFilterLineEdit()
        self._box.textChanged.connect(self.fileChanged.emit)
        self._button = QToolButton()
        self._button.setText('…')
        self._button.setToolTip('Browse')
        self._button.clicked.connect(self._ask)
        lay.addWidget(self._box, 1)
        lay.addWidget(self._button)

    def _ask(self, *_):
        root, title = self._box.text() or self._root, self._title or ('Select a directory' if self._mode == 1 else 'Select a file')
        if self._mode == 0:
            got = QFileDialog.getOpenFileName(self, title, root, self._filter)[0]
        elif self._mode == 1:
            got = QFileDialog.getExistingDirectory(self, title, root)
        elif self._mode == 2:
            names = QFileDialog.getOpenFileNames(self, title, root, self._filter)[0]
            got = ' '.join(f'"{n}"' for n in names) if len(names) > 1 else ''.join(names)
        else:
            got = QFileDialog.getSaveFileName(self, title, root, self._filter)[0]
        if got:
            self.setFilePath(got)

    def filePath(self):
        return self._box.text()

    def setFilePath(self, p):
        self._box.setText(p or '')

    @staticmethod
    def splitFilePaths(t):
        import re

        return [a or b for a, b in re.findall(r'"([^"]+)"|(\S+)', t)] if '"' in t else [t] if t else []

    def setStorageMode(self, m):
        self._mode = int(m)

    def storageMode(self):
        return self._mode

    def setFilter(self, f):
        self._filter = f

    def filter(self):  # noqa: A003
        return self._filter

    def setDialogTitle(self, t):
        self._title = t

    def dialogTitle(self):
        return self._title

    def setDefaultRoot(self, p):
        self._root = p

    def defaultRoot(self):
        return self._root

    def lineEdit(self):
        return self._box

    def setReadOnly(self, v):
        self._box.setReadOnly(v)
        self._button.setEnabled(not v)

    def setFileWidgetButtonVisible(self, v):
        self._button.setVisible(v)

    def _quiet(self, *_):
        pass

    setRelativeStorage = setFullUrl = setUseLink = setConfirmOverwrite = setOptions = setSelectedFilter = _quiet


scoped(QgsFileWidget, 'StorageMode', _='GetFile GetDirectory GetMultipleFiles SaveFile')
scoped(QgsFileWidget, 'RelativeStorage', _='Absolute RelativeProject RelativeDefaultPath')


class QgsFilterLineEdit(QLineEdit):
    cleared = pyqtSignal()
    valueChanged = pyqtSignal(str)
    _null = ''

    def __init__(self, *a):
        super().__init__(*[v for v in a if isinstance(v, (QWidget,))][:1])
        self._null = next((v for v in a if isinstance(v, str)), '')
        self.textChanged.connect(self.valueChanged.emit)

    def setNullValue(self, v):
        self._null = v

    def nullValue(self):
        return self._null

    def value(self):
        return '' if self.isNull() else self.text()

    def setValue(self, v):
        self.setText(self._null if v is None or v == NULL else str(v))

    def isNull(self):
        return self.text() == self._null

    def clearValue(self):
        self.setText(self._null)
        self.cleared.emit()

    def showClearButton(self):
        return True

    def _quiet(self, *_):
        pass

    setShowClearButton = setShowSearchIcon = setClearMode = setDefaultValue = setSelectOnFocus = setShowSpinner = setHighlighted = _quiet


scoped(QgsFilterLineEdit, 'ClearMode', _='ClearToNull ClearToDefault')
QgsPasswordLineEdit = type('QgsPasswordLineEdit', (QgsFilterLineEdit,), {
    '__init__': lambda self, *a: (QgsFilterLineEdit.__init__(self, *a), self.setEchoMode(QLineEdit.EchoMode.Password))[0]})
QgsHighlightableLineEdit = QgsFilterLineEdit


class _Clearing:
    """What QGIS adds to spin boxes."""

    _clear = None

    def setClearValue(self, v, *_):
        self._clear = v

    def clearValue(self):
        return self.minimum() if self._clear is None else self._clear

    def clear(self):
        self.setValue(self.clearValue())

    def setClearValueMode(self, *_):
        pass

    setShowClearButton = setExpressionsEnabled = setLineEditAlignment = setClearValueMode

    def showClearButton(self):
        return True


class QgsSpinBox(_Clearing, QSpinBox):
    MinimumValue, MaximumValue, CustomValue = range(3)


class QgsDoubleSpinBox(_Clearing, QDoubleSpinBox):
    MinimumValue, MaximumValue, CustomValue = range(3)


class QgsCheckableComboBox(QToolButton):
    checkedItemsChanged = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._rows, self._sep, self._default = [], ',', ''
        self._list = QMenu(self)
        self.setMenu(self._list)
        self.setPopupMode(QToolButton.ToolButtonPopupMode.InstantPopup)

    def addItem(self, *a):
        text = next(v for v in a if isinstance(v, str))
        after = a[[*map(lambda v: v is text, a)].index(True) + 1:]
        self.addItemWithCheckState(text, 0, after[0] if after else None)

    def addItemWithCheckState(self, text, state, data=None):
        x = QAction(text, self)
        x.setCheckable(True)
        x.setChecked(int(getattr(state, 'value', state)) == 2)
        x.toggled.connect(lambda *_: self._say())
        self._rows.append((x, data))
        self._list.addAction(x)
        self._say()

    def addItems(self, texts):
        for t in texts:
            self.addItem(t)

    def clear(self):
        self._rows = []
        self._list.clear()
        self._say()

    def count(self):
        return len(self._rows)

    def _say(self):
        self.setText(self._sep.join(self.checkedItems()) or self._default or ' ')
        self.checkedItemsChanged.emit(self.checkedItems())

    def checkedItems(self):
        return [x.text() for x, _ in self._rows if x.isChecked()]

    def checkedItemsData(self):
        return [d for x, d in self._rows if x.isChecked()]

    def setCheckedItems(self, texts):
        for x, _ in self._rows:
            x.setChecked(x.text() in texts)

    def itemText(self, i):
        return self._rows[i][0].text()

    def itemData(self, i, *_):
        return self._rows[i][1]

    def findText(self, t, *_):
        return next((i for i, (x, _) in enumerate(self._rows) if x.text() == t), -1)

    def findData(self, d, *_):
        return next((i for i, (_, v) in enumerate(self._rows) if v == d), -1)

    def itemCheckState(self, i):
        return Qt.CheckState.Checked if self._rows[i][0].isChecked() else Qt.CheckState.Unchecked

    def setItemCheckState(self, i, s):
        self._rows[i][0].setChecked(int(getattr(s, 'value', s)) == 2)

    def toggleItemCheckState(self, i):
        self._rows[i][0].toggle()

    def selectAllOptions(self):
        for x, _ in self._rows:
            x.setChecked(True)

    def deselectAllOptions(self):
        for x, _ in self._rows:
            x.setChecked(False)

    def setSeparator(self, s):
        self._sep = s

    def setDefaultText(self, t):
        self._default = t
        self._say()

    def currentText(self):
        return self.text()


class QgsColorButton(QPushButton):
    colorChanged = pyqtSignal(QColor)
    colorClicked = pyqtSignal(QColor)
    cleared = pyqtSignal()
    unlinked = pyqtSignal()

    def __init__(self, parent=None, cdt='', *_):
        super().__init__(parent)
        self._c, self._default, self._alpha, self._title = QColor(0, 0, 0), QColor(), False, cdt or 'Select Color'
        self.clicked.connect(self._ask)
        self._say()

    def _ask(self, *_):
        self.colorClicked.emit(self._c)
        c = QColorDialog.getColor(self._c, self, self._title)
        if c.isValid():
            self.setColor(c)

    def _say(self):
        _dom.style(self.el, background=self._c.css() if self._c.isValid() else 'none', min_width='48px', min_height='20px')
        self.el.setAttribute('aria-label', f'{self._title}: {self._c.name()}')

    def color(self):
        return QColor(self._c)

    def setColor(self, c):
        c = QColor(c)
        if c != self._c or c.isValid() != self._c.isValid():
            self._c = c
            self._say()
            self.colorChanged.emit(c)

    def setAllowOpacity(self, v):
        self._alpha = v

    def allowOpacity(self):
        return self._alpha

    def setColorDialogTitle(self, t):
        self._title = t

    def setDefaultColor(self, c):
        self._default = QColor(c)

    def setToDefaultColor(self):
        self.setColor(self._default)

    def setToNull(self):
        self.setColor(QColor())
        self.cleared.emit()

    def isNull(self):
        return not self._c.isValid()

    def _quiet(self, *_):
        pass

    setShowNoColor = setShowNull = setNoColorString = setShowMenu = setBehavior = setContext = setColorSchemeRegistry = setAcceptLiveUpdates = _quiet
    linkToColor = setToNoColor = _quiet


class QgsColorDialog(QColorDialog):
    pass


class QgsColorRampButton(QComboBox):
    colorRampChanged = pyqtSignal()

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        from .core import QgsStyle

        self._ramp, self._style = None, QgsStyle.defaultStyle()
        self.addItems(self._style.colorRampNames())
        self.currentTextChanged.connect(self._chose)
        self.setCurrentText('Viridis')

    def _chose(self, t):
        self._ramp = self._style.colorRamp(t)
        self.colorRampChanged.emit()

    def colorRamp(self):
        return self._ramp.clone() if self._ramp else None

    def setColorRamp(self, r):
        self._ramp = r
        self.colorRampChanged.emit()

    def setColorRampFromName(self, n):
        self.setCurrentText(n)

    def colorRampName(self):
        return self.currentText()

    def _quiet(self, *_):
        pass

    setShowGradientOnly = setShowRandomColorRamp = setShowNull = setDefaultColorRamp = setColorRampDialogTitle = _quiet


class QgsOpacityWidget(QWidget):
    opacityChanged = pyqtSignal(float)

    def __init__(self, parent=None):
        super().__init__(parent)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        self._bar, self._box = QSlider(Qt.Orientation.Horizontal), QgsDoubleSpinBox()
        self._bar.setRange(0, 1000)
        self._box.setRange(0, 100)
        self._box.setSuffix(' %')
        self._bar.valueChanged.connect(lambda v: self._box.setValue(v / 10))
        self._box.valueChanged.connect(lambda v: (self._bar.setValue(round(v * 10)), self.opacityChanged.emit(v / 100)))
        lay.addWidget(self._bar, 1)
        lay.addWidget(self._box)
        self._box.setValue(100)

    def opacity(self):
        return self._box.value() / 100

    def setOpacity(self, v):
        self._box.setValue(v * 100)


class QgsScaleWidget(QWidget):
    scaleChanged = pyqtSignal(float)

    def __init__(self, parent=None):
        super().__init__(parent)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        self._box = QComboBox()
        self._box.setEditable(True)
        self._box.addItems([f'1:{n}' for n in (500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000)])
        self._box.currentTextChanged.connect(lambda t: self.scaleChanged.emit(self.scale()))
        lay.addWidget(self._box)

    def scale(self):
        try:
            return float(self._box.currentText().replace(',', '').split(':')[-1])
        except ValueError:
            return 0.0

    def setScale(self, v):
        self._box.setCurrentText(f'1:{v:.0f}')

    def _quiet(self, *_):
        pass

    setMapCanvas = setShowCurrentScaleButton = setAllowNull = updateScales = _quiet


QgsScaleComboBox = QgsScaleWidget


class QgsProjectionSelectionDialog(QDialog):
    """Asks for a coordinate system by its code, a recent one or the project's."""

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        self.setWindowTitle('Coordinate Reference System Selector')
        self.resize(420, 200)
        self._c = QgsCoordinateReferenceSystem()
        lay = QVBoxLayout(self)
        self._words = QLabel('Enter an authority code, such as EPSG:3005.')
        self._words.setWordWrap(True)
        lay.addWidget(self._words)
        self._box = QComboBox()
        self._box.setEditable(True)
        own = QgsProject.instance().crs().authid()
        self._box.addItems(list(dict.fromkeys(([own] if own else []) + ['EPSG:3005', 'EPSG:4326', 'EPSG:3857', 'EPSG:4269', *(
            f'EPSG:{n}' for n in range(26907, 26912))])))
        lay.addWidget(self._box)
        self._said = QLabel()
        lay.addWidget(self._said)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        b.accepted.connect(self.accept)
        b.rejected.connect(self.reject)
        lay.addWidget(b)
        self._ok = b.button(QDialogButtonBox.StandardButton.Ok)
        self._box.currentTextChanged.connect(self._try)
        self._try()

    def _try(self, *_):
        t = self._box.currentText().strip()
        self._c = QgsCoordinateReferenceSystem('EPSG:' + t if t.isdigit() else t)
        self._said.setText(self._c.description() if self._c.isValid() else 'Unknown coordinate system' if t else '')
        self._ok.setEnabled(self._c.isValid())

    def crs(self):
        return QgsCoordinateReferenceSystem(self._c)

    def setCrs(self, c):
        self._box.setCurrentText(c.authid())

    def setMessage(self, t):
        self._words.setText(t)

    def hasValidSelection(self):
        return self._c.isValid()

    def _quiet(self, *_):
        pass

    showNoCrsForLayerMessage = setShowNoProjection = setShowNoCrs = setOgcWmsCrsFilter = setRequireValidSelection = _quiet

    def showNoProjection(self):
        return False


class QgsProjectionSelectionWidget(QWidget):
    crsChanged = pyqtSignal(object)
    cleared = pyqtSignal()

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        self._c, self._box, self._quietly = QgsCoordinateReferenceSystem(), QComboBox(), False
        self._title = ''
        p = QgsProject.instance().crs()
        for c, name in ((p, 'Project CRS'), (QgsCoordinateReferenceSystem('EPSG:4326'), 'Default CRS')):
            if c.isValid():
                self._box.addItem(f'{name}: {self._label(c)}', c.authid())
        self._box.setCurrentIndex(-1)
        self._box.currentIndexChanged.connect(lambda i: self.setCrs(QgsCoordinateReferenceSystem(self._box.itemData(i))) if i >= 0 else None)
        b = QToolButton()
        b.setText('…')
        b.setToolTip('Select CRS')
        b.clicked.connect(self.selectCrs)
        lay.addWidget(self._box, 1)
        lay.addWidget(b)

    @staticmethod
    def _label(c):
        return f'{c.authid()} - {c.description()}'

    def crs(self):
        return QgsCoordinateReferenceSystem(self._c)

    def setCrs(self, c):
        if c == self._c and c.isValid() == self._c.isValid():
            return
        self._c = QgsCoordinateReferenceSystem(c)
        old = self._box.blockSignals(True)
        i = self._box.findData(c.authid()) if c.isValid() else -1
        if i < 0 and c.isValid():
            self._box.addItem(self._label(c), c.authid())
            i = self._box.count() - 1
        self._box.setCurrentIndex(i)
        self._box.blockSignals(old)
        self.crsChanged.emit(self.crs())

    def selectCrs(self, *_):
        d = QgsProjectionSelectionDialog(self)
        if self._c.isValid():
            d.setCrs(self._c)
        d.accepted.connect(lambda: self.setCrs(d.crs()))
        d.show()

    def _quiet(self, *_):
        pass

    setOptionVisible = setLayerCrs = setMessage = setDialogTitle = setShowAccuracyWarnings = setNotSetText = setSourceEnsemble = setFilter = _quiet


scoped(QgsProjectionSelectionWidget, 'CrsOption', LayerCrs=0, ProjectCrs=1, CurrentCrs=2, DefaultCrs=3, RecentCrs=4, CrsNotSet=5, Invalid=6)


class QgsExtentWidget(QWidget):
    extentChanged = pyqtSignal(object)
    validationChanged = pyqtSignal(bool)
    toggleDialogVisibility = pyqtSignal(bool)
    extentLayerChanged = pyqtSignal(object)

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        self._crs, self._canvas, self._now, self._first = QgsCoordinateReferenceSystem(), None, None, None
        grid = QGridLayout(self)
        self._box = {}
        for k, r, c in (('North', 0, 1), ('West', 1, 0), ('East', 1, 2), ('South', 2, 1)):
            e = QLineEdit()
            e.setPlaceholderText(k)
            e.setAccessibleName(k) if hasattr(e, 'setAccessibleName') else None
            e.textChanged.connect(lambda *_: self._told())
            self._box[k] = e
            grid.addWidget(e, r, c)
        b = QPushButton('Map canvas extent')
        b.clicked.connect(lambda *_: self.setOutputExtentFromCurrent())
        grid.addWidget(b, 3, 0, 1, 3)
        self._quiet_now = False

    def _told(self):
        if not self._quiet_now:
            self.extentChanged.emit(self.outputExtent())

    def outputExtent(self):
        try:
            w, s, e, n = (float(self._box[k].text()) for k in ('West', 'South', 'East', 'North'))
            return QgsRectangle(w, s, e, n)
        except ValueError:
            return QgsRectangle()

    def isValid(self):
        return not self.outputExtent().isNull()

    def outputCrs(self):
        return self._crs

    def setOutputCrs(self, c):
        self._crs = QgsCoordinateReferenceSystem(c)

    def _put(self, r, crs):
        if self._crs.isValid() and crs is not None and crs.isValid():
            r = QgsCoordinateTransform(crs, self._crs).transformBoundingBox(r)
        self._quiet_now = True
        for k, v in (('West', r.xMinimum()), ('South', r.yMinimum()), ('East', r.xMaximum()), ('North', r.yMaximum())):
            self._box[k].setText(f'{v:.4f}')
        self._quiet_now = False
        self._told()

    def setCurrentExtent(self, r, crs):
        self._now = QgsRectangle(r), crs

    def setOriginalExtent(self, r, crs):
        self._first = QgsRectangle(r), crs

    def setOutputExtentFromCurrent(self):
        if self._canvas is not None:
            self._put(self._canvas.extent(), self._canvas.destinationCrs())
        elif self._now:
            self._put(*self._now)

    def setOutputExtentFromOriginal(self):
        if self._first:
            self._put(*self._first)

    def setOutputExtentFromUser(self, r, crs):
        self._put(r, crs)

    def setOutputExtentFromLayer(self, layer):
        self._put(layer.extent(), layer.crs())

    def setMapCanvas(self, canvas, *_):
        self._canvas = canvas

    def setRatio(self, *_):
        pass

    setNullValueAllowed = setTitleBase = setHint = setRatio


class QgsCollapsibleGroupBoxBasic(QGroupBox):
    collapsedStateChanged = pyqtSignal(bool)

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self._collapsed = False
        self._mark = _dom.make('button', 'qt-collapse', '▾', type='button', aria_label='Collapse group', aria_expanded='true')
        _dom.listen(self._mark, 'click', lambda e: self.setCollapsed(not self._collapsed))
        self._legend.prepend(self._mark)
        self.setTitle(self._title)

    def setTitle(self, t):
        super().setTitle(t)
        _dom.style(self._legend, display='')

    def isCollapsed(self):
        return self._collapsed

    def setCollapsed(self, v):
        v = bool(v)
        if v == self._collapsed:
            return
        self._collapsed = v
        self._mark.textContent = '▸' if v else '▾'
        self._mark.setAttribute('aria-expanded', 'false' if v else 'true')
        (self.el.setAttribute('data-collapsed', '') if v else self.el.removeAttribute('data-collapsed'))
        self.collapsedStateChanged.emit(v)

    def _quiet(self, *_):
        pass

    setSyncGroup = setScrollOnExpand = setTitleFlat = _quiet


class QgsCollapsibleGroupBox(QgsCollapsibleGroupBoxBasic):
    def _quiet(self, *_):
        pass

    setSaveCollapsedState = setSaveCheckedState = setSettingGroup = _quiet


class QgsExtentGroupBox(QgsCollapsibleGroupBox):
    extentChanged = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__('Extent', parent)
        lay = QVBoxLayout(self)
        self._w = QgsExtentWidget()
        self._w.extentChanged.connect(self.extentChanged.emit)
        lay.addWidget(self._w)

    def __getattr__(self, name):
        w = self.__dict__.get('_w')
        if w is not None and not name.startswith('_') and hasattr(type(w), name):
            return getattr(w, name)
        return super().__getattr__(name)


class QgsDockWidget(QDockWidget):
    closed = pyqtSignal()
    closedStateChanged = pyqtSignal(bool)
    opened = pyqtSignal()
    openedStateChanged = pyqtSignal(bool)

    def closeEvent(self, e):
        self.closed.emit()
        super().closeEvent(e)

    def isUserVisible(self):
        return self.isVisible()

    def setUserVisible(self, v):
        self.setVisible(v)

    def setToggleVisibilityAction(self, a):
        a.setCheckable(True)
        a.setChecked(self.isUserVisible())
        a.toggled.connect(self.setUserVisible)
        self.visibilityChanged.connect(a.setChecked)


class QgsPanelWidget(QWidget):
    panelAccepted = pyqtSignal(object)
    showPanel = pyqtSignal(object)
    widgetChanged = pyqtSignal()

    def setPanelTitle(self, t):
        self._panel = t

    def panelTitle(self):
        return self.__dict__.get('_panel', '')

    def setDockMode(self, on):
        self._docked = on

    def dockMode(self):
        return self.__dict__.get('_docked', False)

    def openPanel(self, w):
        """In place of this panel when it sits in a stack, else in a window of its own."""
        if self.dockMode():
            self.showPanel.emit(w)
            return
        d = QDialog(self)
        d.setWindowTitle(w.panelTitle())
        box = QVBoxLayout(d)
        box.addWidget(w)
        w.panelAccepted.connect(lambda *_: d.accept())
        d.finished.connect(lambda *_: w.panelAccepted.emit(w) if d.result() == 0 else None)
        d.show()

    def acceptPanel(self):
        self.panelAccepted.emit(self)


class QgsFontButton(QToolButton):
    """Shows a font and asks for another: family, size, bold, italic and colour."""

    changed = pyqtSignal()

    def __init__(self, parent=None, dialogTitle='Text Format'):  # noqa: N803
        super().__init__(parent)
        self._title, self._way, self._format = dialogTitle, 0, QgsTextFormat()
        self.clicked.connect(lambda *_: self._ask())
        self._say()

    def setMode(self, mode):
        self._way = int(mode)

    def mode(self):
        return QgsFontButton.Mode(self._way)

    def setDialogTitle(self, t):
        self._title = t

    def dialogTitle(self):
        return self._title

    def textFormat(self):
        return self._format

    def setTextFormat(self, f):
        self._format = f
        self._say()
        self.changed.emit()

    def currentFont(self):
        return QFont(self._format.font())

    def setCurrentFont(self, font):
        self._format.setFont(QFont(font))
        self._say()
        self.changed.emit()

    def setColor(self, c):
        self._format.setColor(QColor(c))
        self._say()
        self.changed.emit()

    def _taken(self, *_):
        pass

    setMapCanvas = setMessageBar = setLayer = registerExpressionContextGenerator = setNullFormatString = setShowNullFormat = setNoFormatString = _taken

    def _say(self):
        f = self._format.font()
        self.setText(f'{f.family() or "Sans Serif"} {f.pointSizeF() if self._way == 1 and f.pointSizeF() > 0 else self._format.size():g}')

    def _ask(self):
        d, f = QDialog(self), self.currentFont()
        d.setWindowTitle(self._title)
        lay, family, size = QGridLayout(d), QFontComboBox(), QDoubleSpinBox()
        bold, italic, colour = QCheckBox('Bold'), QCheckBox('Italic'), QgsColorButton()
        if f.family():
            family.setCurrentFont(f)
        size.setRange(0.1, 1000)
        size.setValue(f.pointSizeF() if self._way == 1 and f.pointSizeF() > 0 else self._format.size())
        bold.setChecked(f.bold())
        italic.setChecked(f.italic())
        colour.setColor(self._format.color())
        for i, (name, w) in enumerate((('Font', family), ('Size', size), ('', bold), ('', italic), ('Color', colour))):
            if name == 'Color' and self._way == 1:
                continue
            lay.addWidget(QLabel(name), i, 0)
            lay.addWidget(w, i, 1)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        b.accepted.connect(d.accept)
        b.rejected.connect(d.reject)
        lay.addWidget(b, 6, 0, 1, 2)
        if d.exec():
            f = family.currentFont()
            f.setPointSizeF(size.value())
            f.setBold(bold.isChecked())
            f.setItalic(italic.isChecked())
            self._format.setFont(f)
            self._format.setSize(size.value())
            self._format.setColor(colour.color())
            self._say()
            self.changed.emit()


scoped(QgsFontButton, 'Mode', ModeTextRenderer=0, ModeQFont=1)


class QgsLayoutItemComboBox(QComboBox):
    """The parts of a print layout: empty, as there are no layouts here."""

    itemChanged = pyqtSignal(object)

    def _none(self, *_):
        return None

    setCurrentLayout = setItemType = setItemFlags = setItem = setAllowEmptyItem = setExceptedItemList = currentItem = item = _none


class QgsPropertyOverrideButton(QToolButton):
    """The small button beside a setting that takes its value from a field or a formula instead."""

    changed, activated, createAuxiliaryField = pyqtSignal(), pyqtSignal(bool), pyqtSignal()

    def __init__(self, parent=None, layer=None):
        super().__init__(parent)
        self._key, self._what, self._prop, self._from = -1, None, QgsProperty(), layer
        self._makers, self._tied = [], []
        menu = QMenu(self)
        menu.aboutToShow.connect(self._fill)
        self.setMenu(menu)
        self.setPopupMode(QToolButton.ToolButtonPopupMode.InstantPopup)
        self._look()

    def init(self, propertyKey, properties, definitions, layer=None, auxiliaryStorageEnabled=False):  # noqa: N803
        self._key = int(propertyKey)
        self._what = definitions.get(propertyKey) if isinstance(definitions, dict) else definitions
        self._from = layer or self._from
        self.setToProperty(properties.property(propertyKey) if hasattr(properties, 'property') else properties)

    def propertyKey(self):
        return self._key

    def setVectorLayer(self, layer):
        self._from = layer

    def vectorLayer(self):
        return self._from

    def registerExpressionContextGenerator(self, maker):
        self._makers.append(maker)

    def _tie(self, widget, natural=True, how='on'):
        self._tied.append((widget, natural, how))
        self._look()

    def registerEnabledWidget(self, widget, natural=True):
        self._tie(widget, natural, 'on')

    def registerVisibleWidget(self, widget, natural=True):
        self._tie(widget, natural, 'seen')

    def registerCheckedWidget(self, widget, natural=True):
        self._tie(widget, natural, 'checked')

    def registerExpressionWidget(self, widget):
        self._tie(widget, True, 'text')

    def toProperty(self):
        return QgsProperty._of(self._prop._kind, self._prop._v, self._prop._on)

    def setToProperty(self, prop):
        self._prop = QgsProperty._of(prop._kind, prop._v, prop._on) if prop is not None else QgsProperty()
        self._look()

    def isActive(self):
        return self._prop.isActive()

    def setActive(self, on):
        if self._prop and self._prop._on != on:
            self._prop.setActive(on)
            self._tell()

    def _tell(self):
        self._look()
        self.changed.emit()
        self.activated.emit(self.isActive())

    def _look(self):
        on = self.isActive()
        self.setText('\u03b5' if self._prop._kind == 3 else '\u25a4')
        self.el.setAttribute('data-on', 'true' if on else 'false')
        self.setToolTip(f'Taken from: {self._prop.asExpression()}' if on else 'Take the value from a field or an expression')
        for w, natural, how in self._tied:
            if how == 'on':
                w.setEnabled(on == natural)
            elif how == 'seen':
                w.setVisible(on == natural)
            elif how == 'checked':
                w.setChecked(on == natural)
            elif hasattr(w, 'setText'):
                w.setText(self._prop.asExpression() if self._prop else '')

    def _fill(self):
        menu = self.menu()
        menu.clear()
        if self._prop:
            menu.addAction('Deactivate' if self._prop._on else 'Activate').triggered.connect(lambda *_: self.setActive(not self._prop._on))
            menu.addSeparator()
        if self._from is not None:
            fields = menu.addMenu('Field')
            for name in self._from.fields().names():
                fields.addAction(name).triggered.connect(lambda *_, n=name: self._take(QgsProperty.fromField(n)))
        menu.addAction('Edit\u2026').triggered.connect(lambda *_: self._edit())
        if self._prop:
            menu.addAction('Clear').triggered.connect(lambda *_: self._take(QgsProperty()))

    def _take(self, prop):
        self._prop = prop
        self._tell()

    def _edit(self):
        c = self._makers[0].createExpressionContext() if self._makers else None
        d = QgsExpressionBuilderDialog(self._from, self._prop.asExpression() if self._prop else '', self, 'generic', c)
        if d.exec():
            text = d.expressionText()
            self._take(QgsProperty.fromExpression(text) if text else QgsProperty())


class QgsPanelWidgetStack(QWidget):
    """One panel at a time, with a way back to the one before."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._deep, box, head = [], QVBoxLayout(self), QHBoxLayout()
        box.setContentsMargins(0, 0, 0, 0)
        self._back, self._title, self._pages = QToolButton(), QLabel(), QStackedWidget()
        self._back.setText('\u2039')
        self._back.setToolTip('Go back')
        self._back.clicked.connect(lambda *_: self.acceptCurrentPanel())
        head.addWidget(self._back)
        head.addWidget(self._title, 1)
        box.addLayout(head)
        box.addWidget(self._pages, 1)
        self._now()

    def _now(self):
        self._back.setVisible(len(self._deep) > 1)
        self._title.setVisible(len(self._deep) > 1)
        if self._deep:
            self._pages.setCurrentWidget(self._deep[-1])
            self._title.setText(self._deep[-1].panelTitle())

    def setMainPanel(self, panel):
        self.takeMainPanel()
        self._deep = []
        self.showPanel(panel)

    def mainPanel(self):
        return self._deep[0] if self._deep else None

    def takeMainPanel(self):
        panel = self.mainPanel()
        for w in self._deep:
            self._pages.removeWidget(w)
        self._deep = []
        self._now()
        return panel

    def currentPanel(self):
        return self._deep[-1] if self._deep else None

    def showPanel(self, panel):
        panel.showPanel.connect(self.showPanel)
        panel.panelAccepted.connect(self.closePanel)
        self._pages.addWidget(panel)
        self._deep.append(panel)
        self._now()

    def closePanel(self, panel):
        if panel in self._deep[1:]:
            self._pages.removeWidget(panel)
            self._deep.remove(panel)
            self._now()

    def acceptCurrentPanel(self):
        if len(self._deep) > 1:
            self._deep[-1].acceptPanel()

    def acceptAllPanels(self):
        while len(self._deep) > 1:
            self.acceptCurrentPanel()

    clear = acceptAllPanels


class QgsScrollArea(QScrollArea):
    pass


class QgsDateTimeEdit(QDateTimeEdit):
    def setAllowNull(self, *_):
        pass

    setNullRepresentation = setAllowNull


QgsDateEdit = QgsTimeEdit = QgsDateTimeEdit


class QgsCodeEditor(QPlainTextEdit):
    def text(self):
        return self.toPlainText()

    def setText(self, t):
        self.setPlainText(t)

    def _quiet(self, *_):
        pass

    setMarginVisible = setFoldingVisible = setLexer = setFont = setTitle = setLineNumbersVisible = _quiet


QgsCodeEditorPython = QgsCodeEditorSQL = QgsCodeEditorExpression = QgsCodeEditorHTML = QgsCodeEditor


class QgsVariantDelegate(QObject):
    pass


class QgsAuthConfigSelect(QWidget):
    """A list of the sign-in details held in memory."""

    selectedConfigIdChanged = pyqtSignal(str)
    selectedConfigIdRemoved = pyqtSignal(str)

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        lay = QHBoxLayout(self)
        self._box = QComboBox()
        self._box.addItem('No authentication', '')
        for i, c in QgsApplication.authManager().availableAuthMethodConfigs().items():
            self._box.addItem(c.name() or i, i)
        self._box.currentIndexChanged.connect(lambda *_: self.selectedConfigIdChanged.emit(self.configId()))
        lay.addWidget(self._box)

    def configId(self):
        return self._box.currentData() or ''

    def setConfigId(self, i):
        self._box.setCurrentIndex(max(self._box.findData(i), 0))


# Attribute forms


class QgsAttributeEditorContext(Named):
    _start = dict(formMode=0, mapCanvas=None, vectorLayerTools=None, distanceArea=None, allowCustomUi=True)


for _i, _n in enumerate('SingleEditMode AddFeatureMode MultiEditMode SearchMode AggregateSearchMode IdentifyMode FixAttributeMode PreviewMode'.split()):
    setattr(QgsAttributeEditorContext, _n, _i)


class QgsAttributeForm(QWidget):
    """A plain form of a feature's fields."""

    widgetValueChanged = pyqtSignal(str, object, bool)
    featureSaved = pyqtSignal(object)

    def __init__(self, layer, feature=None, context=None, parent=None):
        super().__init__(parent)
        from .PyQt.QtWidgets import QFormLayout

        self._l, self._f, self._boxes = layer, QgsFeature(feature) if feature is not None else QgsFeature(layer.fields()), []
        lay = QFormLayout(self)
        for i, d in enumerate(layer.fields()):
            e = QgsFilterLineEdit()
            v = self._f.attribute(i) if self._f.fields().count() > i else NULL
            e.setText('' if v is None or v == NULL else str(v))
            e.setEnabled(layer.isEditable() or self._f.id() < 0)
            lay.addRow(d.displayName(), e)
            self._boxes.append(e)

    def feature(self):
        return self._f

    currentFormFeature = feature

    def setMode(self, m):
        for e in self._boxes:
            e.setEnabled(self._l.isEditable() or int(m) == 1)

    def save(self):
        for i, (d, e) in enumerate(zip(self._l.fields(), self._boxes)):
            t = e.text()
            ok, v = d._fit(NULL if t == '' else t)
            if ok and v != self._f.attribute(i):
                self._f.setAttribute(i, v)
                if self._l.isEditable() and self._f.id() >= 0:
                    self._l.changeAttributeValue(self._f.id(), i, v)
        self.featureSaved.emit(self._f)
        return True

    def changeAttribute(self, name, v, *_):
        self._boxes[self._l.fields().lookupField(name)].setText('' if v == NULL else str(v))


class QgsAttributeDialog(QDialog):
    def __init__(self, layer, feature, featureOwner=False, parent=None, showDialogButtons=True, context=None):
        super().__init__(parent)
        self.setWindowTitle(f'{layer.name()} - Feature Attributes')
        self.resize(420, 400)
        lay = QVBoxLayout(self)
        self._form = QgsAttributeForm(layer, feature)
        area = QScrollArea()
        area.setWidgetResizable(True)
        area.setWidget(self._form)
        lay.addWidget(area, 1)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        b.accepted.connect(self.accept)
        b.rejected.connect(self.reject)
        lay.addWidget(b)

    def accept(self):
        self._form.save()
        super().accept()

    def attributeForm(self):
        return self._form

    def feature(self):
        return self._form.feature()

    def setMode(self, m):
        self._form.setMode(m)

    def setHighlight(self, *_):
        pass

    setEditCommandMessage = setExtraContextScope = setHighlight


# The layer tree


class _TreeModel(QAbstractItemModel):
    def __init__(self, root, parent=None):
        super().__init__(parent)
        self._root = root
        for s in (root.addedChildren, root.removedChildren, root.nameChanged):
            s.connect(lambda *_: (self.beginResetModel(), self.endResetModel()))
        root.visibilityChanged.connect(lambda n: self.dataChanged.emit(self.node2index(n), self.node2index(n)))

    def rootGroup(self):
        return self._root

    def index2node(self, i):
        return i.internalPointer() if i.isValid() else self._root

    def node2index(self, n):
        return QModelIndex() if n is None or n is self._root or n._up is None else self.createIndex(n._up._kids.index(n), 0, n)

    def index2legendNode(self, *_):
        return None

    def rowCount(self, i=None):
        return len(self.index2node(i or QModelIndex())._kids)

    def columnCount(self, i=None):
        return 1

    def index(self, r, c=0, up=None):
        kids = self.index2node(up or QModelIndex())._kids
        return self.createIndex(r, c, kids[r]) if 0 <= r < len(kids) else QModelIndex()

    def parent(self, *a):
        return self.node2index(self.index2node(a[0])._up) if a else QObject.parent(self)

    def flags(self, i):
        return Qt.ItemFlag.ItemIsEnabled | Qt.ItemFlag.ItemIsSelectable | Qt.ItemFlag.ItemIsUserCheckable

    def data(self, i, role=0):
        n = self.index2node(i)
        role = int(role)
        if role == 0:
            return n.name()
        if role == 10:
            return Qt.CheckState.Checked if n.itemVisibilityChecked() else Qt.CheckState.Unchecked
        return None

    def setData(self, i, v, role=2):
        if int(role) == 10:
            self.index2node(i).setItemVisibilityChecked(int(getattr(v, 'value', v)) == 2)
            return True
        return False

    def setFlag(self, *_):
        pass

    setFlags = setAutoCollapseLegendNodes = setLegendFilterByMap = refreshLayerLegend = setFlag


class QgsLayerTreeView(QTreeView):
    currentLayerChanged = pyqtSignal(object)
    contextMenuAboutToShow = pyqtSignal(object)
    datasetsDropped = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._now, self._menu_from = None, None
        self.setHeaderHidden(True) if hasattr(type(self), 'setHeaderHidden') else None
        self.setModel(_TreeModel(QgsProject.instance().layerTreeRoot(), self))

    def layerTreeModel(self):
        return self.model()

    def _picked(self, layer):
        if layer is not self._now:
            self._now = layer
            self.currentLayerChanged.emit(layer)

    def selectionChanged(self, *a):
        super().selectionChanged(*a) if hasattr(super(), 'selectionChanged') else None
        n = self.currentNode()
        self._picked(n.layer() if isinstance(n, QgsLayerTreeLayer) else None)

    def currentLayer(self):
        return self._now

    def setCurrentLayer(self, layer):
        n = QgsProject.instance().layerTreeRoot().findLayer(layer) if layer is not None else None
        self.setCurrentIndex(self.model().node2index(n))
        self._picked(layer)

    def currentNode(self):
        i = self.currentIndex()
        return self.model().index2node(i) if i.isValid() else None

    def currentGroupNode(self):
        n = self.currentNode()
        return n if isinstance(n, QgsLayerTreeGroup) else n.parent() if n is not None else QgsProject.instance().layerTreeRoot()

    def selectedNodes(self, *_):
        return [self.model().index2node(i) for i in self.selectionModel().selectedIndexes()]

    def selectedLayers(self):
        return [n.layer() for n in self.selectedNodes() if isinstance(n, QgsLayerTreeLayer) and n.layer()]

    selectedLayerNodes = lambda self: [n for n in self.selectedNodes() if isinstance(n, QgsLayerTreeLayer)]  # noqa: E731

    def selectedLayersRecursive(self):
        return [x for n in self.selectedNodes() for x in ([n.layer()] if isinstance(n, QgsLayerTreeLayer) else [k.layer() for k in n.findLayers()]) if x]

    def refreshLayerSymbology(self, i):
        x = QgsProject.instance().mapLayer(i)
        if x is not None:
            x._touch('style')

    def setMenuProvider(self, m):
        self._menu_from = m

    def menuProvider(self):
        return self._menu_from

    def defaultActions(self):
        return _host.absent('QgsLayerTreeView.defaultActions')

    def index2node(self, i):
        return self.model().index2node(i)

    def node2index(self, n):
        return self.model().node2index(n)

    def addIndicator(self, *_):
        pass

    removeIndicator = addIndicator

    def indicators(self, *_):
        return []


class QgsLayerTreeMapCanvasBridge(QObject):
    canvasLayersChanged = pyqtSignal(object)

    def __init__(self, root, canvas, parent=None):
        super().__init__(parent)
        self._root, self._canvas = root, canvas
        if not canvas._main:
            for s in (root.addedChildren, root.removedChildren, root.visibilityChanged):
                s.connect(lambda *_: self.setCanvasLayers())
            self.setCanvasLayers()

    def setCanvasLayers(self, *_):
        self._canvas.setLayers(self._root.checkedLayers())

    def rootGroup(self):
        return self._root

    def mapCanvas(self):
        return self._canvas

    def setAutoSetupOnFirstLayer(self, *_):
        pass


class QgsLayerTreeViewMenuProvider(QObject):
    pass


# What plugins hook into


class QgsGui(QObject):
    optionsChanged = pyqtSignal()
    _one = None

    @staticmethod
    def instance():
        QgsGui._one = QgsGui._one or QgsGui()
        return QgsGui._one

    @staticmethod
    def enableAutoGeometryRestore(*_):
        pass

    @staticmethod
    def shortcutsManager():
        return _Kept()

    @staticmethod
    def processingGuiRegistry():
        return registry()

    editorWidgetRegistry = mapLayerActionRegistry = layoutItemGuiRegistry = dataItemGuiProviderRegistry = shortcutsManager
    sourceSelectProviderRegistry = providerGuiRegistry = annotationItemGuiRegistry = processingRecentAlgorithmLog = shortcutsManager
    historyProviderRegistry = windowManager = shortcutsManager


class _Kept(QObject):
    """A registry plugins add to; nothing here asks it for anything."""

    def __getattr__(self, name):
        if name.startswith(('add', 'remove', 'register', 'unregister', 'set', 'init')):
            return lambda *_: True
        if name.startswith('_'):
            raise AttributeError(name)
        return _host.absent(f'QgsGui registry.{name}')


class QgsOptionsPageWidget(QWidget):
    def apply(self):
        pass

    def cancel(self):
        pass

    def helpKey(self):
        return ''

    def isValid(self):
        return True

    def registeredHighlightWidgets(self):
        return {}


class QgsOptionsWidgetFactory(QObject):
    def __init__(self, title='', icon=None, key=''):
        super().__init__(None)
        self._t, self._i = title, icon

    def setTitle(self, t):
        self._t = t

    def title(self):
        return self._t

    def setIcon(self, i):
        self._i = i

    def icon(self):
        return self._i or QIcon()

    def path(self):
        return []

    def createWidget(self, parent=None):
        return None


class QgsMapLayerConfigWidgetFactory(QgsOptionsWidgetFactory):
    def setSupportsStyleDock(self, *_):
        pass

    setSupportLayerPropertiesDialog = setLayerPropertiesPagePositionHint = setSupportsStyleDock


class QgsMapLayerConfigWidget(QgsPanelWidget):
    pass


class QgsCustomDropHandler(QObject):
    pass


class QgsMapLayerAction(QAction):
    pass


class QgsLayerTreeViewIndicator(QObject):
    clicked = pyqtSignal(object)

    def setIcon(self, *_):
        pass

    setToolTip = setIcon


class QgsDialog(QDialog):
    def __init__(self, parent=None, fl=None, buttons=None, orientation=None):
        super().__init__(parent)
        self._lay = QVBoxLayout(self)
        self._inner = QVBoxLayout()
        self._lay.addLayout(self._inner)
        self._buttons = QDialogButtonBox(buttons) if buttons is not None else None
        if self._buttons:
            self._buttons.accepted.connect(self.accept)
            self._buttons.rejected.connect(self.reject)
            self._lay.addWidget(self._buttons)

    def layout(self):
        return self._inner

    def buttonBox(self):
        return self._buttons


class QgsNewNameDialog(QgsDialog):
    pass


class QgsBusyIndicatorDialog(QDialog):
    def __init__(self, message='', parent=None, *_):
        super().__init__(parent)
        lay = QVBoxLayout(self)
        self._words, bar = QLabel(message), QProgressBar()
        bar.setRange(0, 0)
        lay.addWidget(self._words)
        lay.addWidget(bar)

    def setMessage(self, t):
        self._words.setText(t)


class QgsStatusBar(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent)
        lay = QHBoxLayout(self)
        self._words = QLabel()
        lay.addWidget(self._words, 1)

    def addPermanentWidget(self, w, *_):
        QWidget.layout(self).addWidget(w)

    def removeWidget(self, w):
        w.hide()

    def showMessage(self, t, ms=0):
        self._words.setText(t)
        if ms:
            _host.later(ms, self.clearMessage)

    def clearMessage(self):
        self._words.setText('')


class QgsLayerPropertiesDialog(QDialog):
    pass


class QgsLayoutItemAbstractGuiMetadata:
    """The base of plugins' own parts for print layouts: their button and their settings."""

    def __init__(self, type, visibleName, groupId='', isNodeBased=False, flags=0, visiblePluralName=''):  # noqa: A002,N803
        self._type, self._shown, self._group = type, visibleName, groupId

    def type(self):  # noqa: A003
        return self._type

    def visibleName(self):
        return self._shown

    def groupId(self):
        return self._group


class QgsLayoutCustomDropHandler(QObject):
    """The base of plugins' own answers to files dropped on a print layout. The page has no layout window, so it is never asked."""

    def __init__(self, parent=None):
        super().__init__(parent)

    def handlePaste(self, iface, point, data, items):
        return False


class QgsGeocoderLocatorFilter(QgsAbstractGeocoderLocatorFilter):
    """An address search that shows what it finds on the map."""

    def __init__(self, name='', displayName='', prefix='', geocoder=None, canvas=None, boundingBox=None):  # noqa: N803
        super().__init__(name, displayName, prefix, geocoder, boundingBox)
        self._map = canvas

    def clone(self):
        return QgsGeocoderLocatorFilter(self._called, self._shown, self._short, self._coder, self._map, self._box)

    def handleGeocodeResult(self, result):
        box = result.viewport()
        if box.isNull() or box.isEmpty():
            box = result.geometry().boundingBox()
        t = QgsCoordinateTransform(result.crs(), self._map.mapSettings().destinationCrs(), QgsProject.instance())
        box = t.transformBoundingBox(box)
        if box.isEmpty():
            self._map.setCenter(box.center())
        else:
            self._map.setExtent(box, True)
        self._map.refresh()
        self._map.flashGeometries([result.geometry()], result.crs())


from ._toolbox import (QgsAbstractProcessingParameterWidgetWrapper, QgsProcessingAlgorithmDialogBase, QgsProcessingAlgorithmWidgetBase,  # noqa: E402,F401
                       QgsProcessingContextGenerator, QgsProcessingGui, QgsProcessingGuiRegistry, QgsProcessingParametersGenerator,
                       QgsProcessingParameterWidgetContext, QgsProcessingParameterWidgetFactoryInterface, registry)
__getattr__ = _host.module_getattr('qgis.gui', ('Qgs', 'Qgis'))

complete(globals())
