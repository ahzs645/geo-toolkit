"""How layers look: symbols, renderers, colour ramps and labels. `look(layer)` turns them into plain JSON for the page:
a list of symbols and, for every feature, which of them draw it."""
import json
import math

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QPointF, QSizeF, Qt
from ..PyQt.QtGui import QColor, QFont, QIcon, QPixmap
from ._data import QgsFeatureRequest, _short
from ._enums import Named, Qgis
from ._expression import QgsExpression, QgsExpressionContext

_PX = 96 / 25.4  # pixels in a millimetre on screen
_UNITS = {0: 'MM', 1: 'MapUnit', 2: 'Pixel', 3: 'Percentage', 4: 'Point', 5: 'Inch', 7: 'RenderMetersInMapUnits'}


def _px(size, unit=0):
    """A size in screen pixels; sizes in map units are given back negative (the page scales those with the map)."""
    u = int(unit)
    return -size if u in (1, 7) else size * {0: _PX, 2: 1.0, 4: 96 / 72, 5: 96}.get(u, _PX)


def _rgba(c):
    c = QColor(c)
    return [c.red(), c.green(), c.blue(), round(c.alphaF(), 4)]


class QgsSymbolLayerUtils:
    @staticmethod
    def encodeColor(c):
        return f'{c.red()},{c.green()},{c.blue()},{c.alpha()}'

    @staticmethod
    def decodeColor(text):
        v = str(text).split(',')
        if len(v) >= 3:
            return QColor(*(int(float(x)) for x in v[:4] if ':' not in x))
        return QColor(text)

    colorToString, stringToColor = encodeColor, decodeColor

    @staticmethod
    def encodeRealVector(v):
        return ';'.join(_short(float(x)) for x in v)

    @staticmethod
    def decodeRealVector(t):
        return [float(x) for x in t.split(';') if x]

    @staticmethod
    def encodePenStyle(s):
        return ['no', 'solid', 'dash', 'dot', 'dash dot', 'dash dot dot'][int(s)]

    @staticmethod
    def decodePenStyle(t):
        names = ['no', 'solid', 'dash', 'dot', 'dash dot', 'dash dot dot']
        return Qt.PenStyle(names.index(t) if t in names else 1)

    @staticmethod
    def symbolPreviewPixmap(symbol, size, *_, **__):
        p = QPixmap(size)
        p.fill(symbol.color())
        return p

    @staticmethod
    def symbolPreviewIcon(symbol, size, *_, **__):
        return QIcon(QgsSymbolLayerUtils.symbolPreviewPixmap(symbol, size))

    @staticmethod
    def colorRampPreviewPixmap(ramp, size, *_, **__):
        p = QPixmap(size)
        p.fill(ramp.color(0.5))
        return p

    @staticmethod
    def prettyBreaks(lo, hi, n):
        return QgsClassificationPrettyBreaks._breaks(lo, hi, n)

    @staticmethod
    def createVectorLayerFromSldXml(*_):
        _host.absent('SLD styles')

    @staticmethod
    def parseColor(text, *_):
        return QColor(text)


class QgsProperty(Checked):
    def __init__(self):
        self._kind, self._v, self._on = 0, None, True

    @staticmethod
    def _of(kind, v, on=True):
        p = QgsProperty()
        p._kind, p._v, p._on = kind, v, on
        return p

    @staticmethod
    def fromExpression(x, isActive=True):
        return QgsProperty._of(3, x, isActive)

    @staticmethod
    def fromField(name, isActive=True):
        return QgsProperty._of(2, name, isActive)

    @staticmethod
    def fromValue(v, isActive=True):
        return QgsProperty._of(1, v, isActive)

    def isActive(self):
        return self._on and self._kind != 0

    def setActive(self, v):
        self._on = v

    def __bool__(self):
        return self._kind != 0

    def propertyType(self):
        return self._kind

    def expressionString(self):
        return self._v if self._kind == 3 else ''

    def setExpressionString(self, x):
        self._kind, self._v = 3, x

    def field(self):
        return self._v if self._kind == 2 else ''

    def staticValue(self):
        return self._v

    def asExpression(self):
        return self._v if self._kind == 3 else QgsExpression.quotedColumnRef(self._v) if self._kind == 2 else QgsExpression.quotedValue(self._v)

    def value(self, ctx, default=None):
        if self._kind == 1:
            return self._v, True
        x = QgsExpression(self.asExpression())
        v = x.evaluate(ctx)
        return (default, False) if x.hasEvalError() else (v, True)

    def toVariant(self):
        return {'type': self._kind, 'active': self._on, **({} if not self._kind else {{1: 'val', 2: 'field', 3: 'expression'}[self._kind]: self._v})}

    def loadVariant(self, v):
        self._kind, self._on = int(v.get('type', 0)), bool(v.get('active', True))
        self._v = v.get({1: 'val', 2: 'field', 3: 'expression'}.get(self._kind))
        return True

    def valueAsDouble(self, ctx, default=0.0):
        v, ok = self.value(ctx, default)
        try:
            return float(v), ok
        except (TypeError, ValueError):
            return default, False

    def valueAsString(self, ctx, default=''):
        v, ok = self.value(ctx, default)
        return str(v), ok


scoped(QgsProperty, 'Type', _='InvalidProperty StaticProperty FieldBasedProperty ExpressionBasedProperty')


class QgsPropertyCollection(Checked):
    def __init__(self, name=''):
        self._p = {}

    def setProperty(self, k, v):
        self._p[int(k)] = v if isinstance(v, QgsProperty) else QgsProperty.fromValue(v)

    def property(self, k):
        return self._p.get(int(k), QgsProperty())

    def isActive(self, k):
        return self.property(k).isActive()

    def hasProperty(self, k):
        return int(k) in self._p

    def hasActiveProperties(self):
        return any(p.isActive() for p in self._p.values())

    def propertyKeys(self):
        return list(self._p)

    def count(self):
        return len(self._p)

    def clear(self):
        self._p = {}

    def prepare(self, ctx=None):
        return True

    def referencedFields(self, ctx=None, ignoreContext=False):
        out = set()
        for p in self._p.values():
            if p.isActive() and p._kind > 1:
                out |= set(QgsExpression(p.asExpression()).referencedColumns())
        return out

    def _ask(self, how, k, ctx, default):
        p = self.property(k)
        return getattr(p, how)(ctx, default) if p.isActive() else (default, False)

    def value(self, k, ctx, default=None):
        return self._ask('value', k, ctx, default)[0]

    def valueAsDouble(self, k, ctx, default=0.0):
        return self._ask('valueAsDouble', k, ctx, default)

    def valueAsInt(self, k, ctx, default=0):
        v, ok = self._ask('valueAsDouble', k, ctx, default)
        return round(v), ok

    def valueAsString(self, k, ctx, default=''):
        return self._ask('valueAsString', k, ctx, default)

    def valueAsBool(self, k, ctx, default=False):
        v, ok = self._ask('value', k, ctx, default)
        return bool(v), ok

    def valueAsColor(self, k, ctx, default=None):
        v, ok = self._ask('value', k, ctx, None)
        c = QgsSymbolLayerUtils.decodeColor(v) if ok and isinstance(v, str) else QColor(v) if ok and v is not None else QColor()
        return (c, True) if c.isValid() else (default if default is not None else QColor(), False)

    def toVariant(self, definitions=None):
        names = {int(k): d.name() if hasattr(d, '_a') else str(k) for k, d in (definitions or {}).items()}
        return {'type': 'collection', 'name': '', 'properties': {names.get(k, str(k)): p.toVariant() for k, p in self._p.items() if p}}

    def loadVariant(self, v, definitions=None):
        keys = {d.name(): int(k) for k, d in (definitions or {}).items()}
        self._p = {}
        for name, one in ((v or {}).get('properties') or {}).items():
            k = keys.get(name, int(name) if name.lstrip('-').isdigit() else None)
            if k is not None:
                self._p[k] = QgsProperty()
                self._p[k].loadVariant(one)
        return True


# Symbol layers


class QgsSymbolLayer(Named):
    _type, _symbol = '', 0
    _defaults = {}
    _alias = {}

    def __init__(self, *_, **__):
        super().__init__()
        self._dd, self._sub, self._on = QgsPropertyCollection(), None, True

    def layerType(self):
        return self._type

    def type(self):
        return Qgis.SymbolType(self._symbol)

    def enabled(self):
        return self._on

    def setEnabled(self, v):
        self._on = v

    def isLocked(self):
        return False

    def setLocked(self, *_):
        pass

    setRenderingPass = setUserFlags = setPaintEffect = setLocked

    def renderingPass(self):
        return 0

    def paintEffect(self):
        return None

    def dataDefinedProperties(self):
        return self._dd

    def setDataDefinedProperties(self, p):
        self._dd = p

    def setDataDefinedProperty(self, k, p):
        self._dd.setProperty(k, p)

    def hasDataDefinedProperties(self):
        return self._dd.hasActiveProperties()

    def subSymbol(self):
        return self._sub

    def setSubSymbol(self, s):
        self._sub = s
        return True

    def setOutputUnit(self, u):
        self._v['unit'] = int(u)
        for k in list(self._v):
            if k.endswith('Unit'):
                self._v[k] = u

    def outputUnit(self):
        return Qgis.RenderUnit(self._v.get('unit', 0))

    def properties(self):
        """The property map a symbol is saved with (and `create()` reads)."""
        out = {}
        for key, name in self._alias.items():
            v = self._v.get(name)
            out[key] = _saved(v, key)
        return out

    def clone(self):
        c = super().clone()
        c._dd = QgsPropertyCollection()
        c._dd._p = dict(self._dd._p)
        c._sub = self._sub.clone() if self._sub else None
        return c

    @classmethod
    def create(cls, props=None):
        s = cls()
        s._read(props or {})
        return s

    def _read(self, props):
        for key, v in dict(props).items():
            name = self._alias.get(key) or self._alias.get({'color_border': 'outline_color', 'style_border': 'outline_style',
                                                            'width_border': 'outline_width', 'line_color': 'color', 'width': 'line_width'}.get(key))
            if name:
                self._v[name] = _loaded(v, self._start.get(name), key)
        return self


for _n, _v in {'PropertySize': 0, 'PropertyAngle': 1, 'PropertyName': 2, 'PropertyFillColor': 3, 'PropertyStrokeColor': 4,
               'PropertyStrokeWidth': 5, 'PropertyStrokeStyle': 6, 'PropertyOffset': 7, 'PropertyCharacter': 8, 'PropertyWidth': 9,
               'PropertyHeight': 10, 'PropertyInterval': 33, 'PropertyLayerEnabled': 45}.items():
    setattr(QgsSymbolLayer, _n, _v)
scoped(QgsSymbolLayer, 'Property', Size=0, Angle=1, Name=2, FillColor=3, StrokeColor=4, StrokeWidth=5, StrokeStyle=6, Offset=7, Character=8,
       Width=9, Height=10, Interval=33, LayerEnabled=45)


def _saved(v, key=''):
    if isinstance(v, QColor):
        return QgsSymbolLayerUtils.encodeColor(v)
    if isinstance(v, QPointF):
        return f'{_short(float(v.x()))},{_short(float(v.y()))}'
    if key in ('outline_style', 'line_style', 'style_border'):
        return QgsSymbolLayerUtils.encodePenStyle(v)
    if key.endswith('unit'):
        return _UNITS.get(int(v), 'MM')
    if key == 'style':
        return _BRUSH[int(v)]
    if isinstance(v, bool):
        return str(int(v))
    if isinstance(v, list):
        return ';'.join(map(_short, v))
    return _short(v) if isinstance(v, (int, float)) else str(v if v is not None else '')


_BRUSH = ['no', 'solid', 'dense1', 'dense2', 'dense3', 'dense4', 'dense5', 'dense6', 'dense7', 'horizontal', 'vertical', 'cross', 'b_diagonal',
          'f_diagonal', 'diagonal_x']


def _loaded(v, like, key=''):
    try:
        if isinstance(like, QColor):
            return QColor(v) if isinstance(v, QColor) else QgsSymbolLayerUtils.decodeColor(v)
        if key in ('outline_style', 'line_style', 'style_border'):
            return QgsSymbolLayerUtils.decodePenStyle(v)
        if key.endswith('unit'):
            return Qgis.RenderUnit(next((k for k, n in _UNITS.items() if n == v), 0))
        if key == 'style':
            return Qt.BrushStyle(_BRUSH.index(v) if v in _BRUSH else 1)
        if isinstance(like, QPointF):
            x, y = str(v).split(',')
            return QPointF(float(x), float(y))
        if isinstance(like, bool):
            return str(v) in ('1', 'true', 'True')
        if isinstance(like, list):
            return [float(x) for x in str(v).split(';') if x]
        if isinstance(like, (int, float)):
            return float(v)
    except (TypeError, ValueError):
        return like
    return v


def _layer_class(name, kind, type_name, start, alias, init=None):
    """A symbol layer class: what it holds, the names those have when saved, and its constructor's arguments."""

    def __init__(self, *args, **kw):
        QgsSymbolLayer.__init__(self)
        for key, v in zip(init or (), args):
            self._v[key] = QColor(v) if key.endswith(('olor',)) else v
        for key, v in kw.items():
            if key in self._v:
                self._v[key] = QColor(v) if key.endswith('olor') else v

    return type(name, (QgsSymbolLayer,), {'_type': type_name, '_symbol': kind, '_start': start, '_alias': alias, '__init__': __init__,
                                          '__module__': __name__})


_MARK = dict(color=QColor(255, 0, 0), strokeColor=QColor(35, 35, 35), strokeWidth=0.2, strokeStyle=Qt.PenStyle.SolidLine, size=2.0, angle=0.0,
             offset=QPointF(0, 0), shape='circle', sizeUnit=0, strokeWidthUnit=0, offsetUnit=0, scaleMethod=0, sizeMapUnitScale=None,
             penJoinStyle=0, horizontalAnchorPoint=1, verticalAnchorPoint=1)
_MARK_KEYS = dict(color='color', outline_color='strokeColor', outline_width='strokeWidth', outline_style='strokeStyle', size='size',
                  angle='angle', offset='offset', name='shape', size_unit='sizeUnit', outline_width_unit='strokeWidthUnit')
QgsSimpleMarkerSymbolLayer = _layer_class('QgsSimpleMarkerSymbolLayer', 0, 'SimpleMarker', _MARK, _MARK_KEYS,
                                          ('shape', 'size', 'angle', 'scaleMethod', 'color', 'strokeColor'))
QgsFilledMarkerSymbolLayer = _layer_class('QgsFilledMarkerSymbolLayer', 0, 'FilledMarker', _MARK, _MARK_KEYS, ('shape', 'size', 'angle'))
QgsSvgMarkerSymbolLayer = _layer_class('QgsSvgMarkerSymbolLayer', 0, 'SvgMarker', {**_MARK, 'path': ''}, {**_MARK_KEYS, 'name': 'path'},
                                       ('path', 'size', 'angle', 'scaleMethod'))
QgsRasterMarkerSymbolLayer = _layer_class('QgsRasterMarkerSymbolLayer', 0, 'RasterMarker', {**_MARK, 'path': ''}, {
    'imageFile': 'path', 'size': 'size', 'angle': 'angle'}, ('path', 'size', 'angle', 'scaleMethod'))
QgsFontMarkerSymbolLayer = _layer_class('QgsFontMarkerSymbolLayer', 0, 'FontMarker', {**_MARK, 'fontFamily': 'Arial', 'character': 'A'}, {
    'font': 'fontFamily', 'chr': 'character', 'size': 'size', 'color': 'color', 'angle': 'angle'}, (
    'fontFamily', 'character', 'size', 'color', 'angle'))
QgsEllipseSymbolLayer = _layer_class('QgsEllipseSymbolLayer', 0, 'EllipseMarker', {**_MARK, 'symbolWidth': 4.0, 'symbolHeight': 3.0}, {
    **_MARK_KEYS, 'symbol_width': 'symbolWidth', 'symbol_height': 'symbolHeight'})
_LINE = dict(color=QColor(35, 35, 35), width=0.26, penStyle=Qt.PenStyle.SolidLine, penJoinStyle=Qt.PenJoinStyle.BevelJoin,
             penCapStyle=Qt.PenCapStyle.SquareCap, offset=0.0, useCustomDashPattern=False, customDashVector=[5.0, 2.0], widthUnit=0, offsetUnit=0,
             customDashPatternUnit=0, drawInsidePolygon=False, widthMapUnitScale=None)
_LINE_KEYS = dict(line_color='color', line_width='width', line_style='penStyle', offset='offset', use_custom_dash='useCustomDashPattern',
                  customdash='customDashVector', line_width_unit='widthUnit', offset_unit='offsetUnit', customdash_unit='customDashPatternUnit')
QgsSimpleLineSymbolLayer = _layer_class('QgsSimpleLineSymbolLayer', 1, 'SimpleLine', _LINE, _LINE_KEYS, ('color', 'width', 'penStyle'))
QgsArrowSymbolLayer = _layer_class('QgsArrowSymbolLayer', 1, 'ArrowLine', dict(arrowWidth=1.0, arrowStartWidth=1.0, headLength=1.5,
                                   headThickness=1.5, headType=0, arrowType=0, isCurved=True, isRepeated=True, offset=0.0, color=QColor(35, 35, 35)), {})
_MARKS = dict(rotateSymbols=True, interval=3.0, placement=1, placements=1, offset=0.0, offsetAlongLine=0.0, intervalUnit=0, offsetUnit=0,
              averageAngleLength=4.0, offsetAlongLineUnit=0, placeOnEveryPart=True, color=QColor(255, 0, 0), averageAngleUnit=0)
QgsMarkerLineSymbolLayer = _layer_class('QgsMarkerLineSymbolLayer', 1, 'MarkerLine', _MARKS, dict(
    interval='interval', rotate='rotateSymbols', offset='offset', offset_along_line='offsetAlongLine', interval_unit='intervalUnit'),
    ('rotateSymbols', 'interval'))
QgsHashedLineSymbolLayer = _layer_class('QgsHashedLineSymbolLayer', 1, 'HashLine', {**_MARKS, 'hashAngle': 0.0, 'hashLength': 3.0}, dict(
    interval='interval', hash_angle='hashAngle', hash_length='hashLength'), ('rotateSymbols', 'interval'))
_FILL = dict(color=QColor(0, 0, 255), brushStyle=Qt.BrushStyle.SolidPattern, strokeColor=QColor(35, 35, 35), strokeStyle=Qt.PenStyle.SolidLine,
             strokeWidth=0.26, offset=QPointF(0, 0), penJoinStyle=Qt.PenJoinStyle.BevelJoin, strokeWidthUnit=0, offsetUnit=0)
_FILL_KEYS = dict(color='color', style='brushStyle', outline_color='strokeColor', outline_style='strokeStyle', outline_width='strokeWidth',
                  offset='offset', outline_width_unit='strokeWidthUnit')
QgsSimpleFillSymbolLayer = _layer_class('QgsSimpleFillSymbolLayer', 2, 'SimpleFill', _FILL, _FILL_KEYS, (
    'color', 'brushStyle', 'strokeColor', 'strokeStyle', 'strokeWidth', 'penJoinStyle'))
QgsLinePatternFillSymbolLayer = _layer_class('QgsLinePatternFillSymbolLayer', 2, 'LinePatternFill', dict(
    distance=5.0, lineAngle=45.0, lineWidth=0.5, color=QColor(0, 0, 0), offset=0.0, distanceUnit=0), dict(
    distance='distance', angle='lineAngle', line_width='lineWidth', color='color'))
QgsPointPatternFillSymbolLayer = _layer_class('QgsPointPatternFillSymbolLayer', 2, 'PointPatternFill', dict(
    distanceX=15.0, distanceY=15.0, displacementX=0.0, displacementY=0.0, color=QColor(0, 0, 0)), dict(
    distance_x='distanceX', distance_y='distanceY'))
QgsCentroidFillSymbolLayer = _layer_class('QgsCentroidFillSymbolLayer', 2, 'CentroidFill', dict(
    pointOnSurface=False, pointOnAllParts=True, color=QColor(255, 0, 0)), {'point_on_surface': 'pointOnSurface'})
QgsSVGFillSymbolLayer = _layer_class('QgsSVGFillSymbolLayer', 2, 'SVGFill', dict(svgFilePath='', patternWidth=20.0, color=QColor(0, 0, 0)), {
    'svgFile': 'svgFilePath', 'width': 'patternWidth'}, ('svgFilePath', 'patternWidth'))
QgsGradientFillSymbolLayer = _layer_class('QgsGradientFillSymbolLayer', 2, 'GradientFill', dict(color=QColor(0, 0, 255), color2=QColor(255, 255, 255)),
                                          dict(color='color', gradient_color2='color2'), ('color', 'color2'))
QgsMarkerSymbolLayer = QgsLineSymbolLayer = QgsFillSymbolLayer = QgsSymbolLayer
for _c, _more in ((QgsSimpleMarkerSymbolLayer, ('fillColor', 'color')), (QgsSimpleFillSymbolLayer, ('fillColor', 'color')),
                  (QgsSvgMarkerSymbolLayer, ('fillColor', 'color')), (QgsFilledMarkerSymbolLayer, ('fillColor', 'color'))):
    setattr(_c, _more[0], lambda self: self._v['color'])
    setattr(_c, 'setFillColor', lambda self, c: self._v.__setitem__('color', QColor(c)))
QgsSymbolLayer.setColor = lambda self, c: (self._v.__setitem__('color', QColor(c)), self._sub.setColor(c) if self._sub else None)[0]
QgsSymbolLayer.color = lambda self: self._sub.color() if self._sub else QColor(self._v.get('color', QColor()))
for _c in (QgsSimpleLineSymbolLayer,):
    _c.setStrokeColor, _c.strokeColor = _c.setColor, _c.color
for _n, _v in dict(Interval=1, Vertex=2, LastVertex=4, FirstVertex=8, CentralPoint=16, CurvePoint=32, SegmentCenter=64).items():
    setattr(QgsMarkerLineSymbolLayer, _n, _v)
_SHAPES = ('square diamond pentagon hexagon triangle equilateral_triangle star arrow circle cross cross_fill cross2 line arrowhead '
           'filled_arrowhead semi_circle third_circle quarter_circle quarter_square half_square diagonal_half_square right_half_triangle '
           'left_half_triangle octagon square_with_corners asterisk_fill').split()
_SHAPE_NAMES = {n.title().replace('_', '').replace('Filled', 'Filled'): n for n in _SHAPES}
_SHAPE_NAMES['ArrowHead'], _SHAPE_NAMES['ArrowHeadFilled'] = 'arrowhead', 'filled_arrowhead'


class _Shape(str):
    pass


for _k, _v in _SHAPE_NAMES.items():
    setattr(QgsSimpleMarkerSymbolLayer, _k, _Shape(_v))
QgsSimpleMarkerSymbolLayer.Shape = type('Shape', (), {k: _Shape(v) for k, v in _SHAPE_NAMES.items()})
QgsSimpleMarkerSymbolLayer.encodeShape = staticmethod(lambda s: str(s))
QgsSimpleMarkerSymbolLayer.decodeShape = staticmethod(lambda s: (_Shape(s), s in _SHAPES))
QgsSimpleMarkerSymbolLayerBase = QgsSimpleMarkerSymbolLayer
Qgis.MarkerShape = QgsSimpleMarkerSymbolLayer.Shape

_LAYER_TYPES = {c._type: c for c in (QgsSimpleMarkerSymbolLayer, QgsFilledMarkerSymbolLayer, QgsSvgMarkerSymbolLayer, QgsRasterMarkerSymbolLayer,
                                     QgsFontMarkerSymbolLayer, QgsEllipseSymbolLayer, QgsSimpleLineSymbolLayer, QgsArrowSymbolLayer,
                                     QgsMarkerLineSymbolLayer, QgsHashedLineSymbolLayer, QgsSimpleFillSymbolLayer, QgsLinePatternFillSymbolLayer,
                                     QgsPointPatternFillSymbolLayer, QgsCentroidFillSymbolLayer, QgsSVGFillSymbolLayer, QgsGradientFillSymbolLayer)}


class QgsSymbolLayerRegistry(Checked):
    def symbolLayerMetadata(self, name):
        c = _LAYER_TYPES.get(name)
        if c is None:
            return None
        m = Checked()
        m.createSymbolLayer, m.name = c.create, lambda: name
        return m

    def symbolLayersForType(self, t):
        return [n for n, c in _LAYER_TYPES.items() if c._symbol == int(t)]

    def defaultSymbolLayer(self, t):
        return [QgsSimpleMarkerSymbolLayer, QgsSimpleLineSymbolLayer, QgsSimpleFillSymbolLayer][int(t)]()


# Symbols


class QgsSymbol(Checked):
    _kind, _first = 3, None

    def __init__(self, layers=None):
        self._layers = list(layers) if layers else [self._first()] if self._first else []
        self._opacity, self._clip = 1.0, True

    @classmethod
    def createSimple(cls, props):
        return cls([cls._first.create(props)])

    @staticmethod
    def defaultSymbol(kind):
        import random

        k = int(kind)
        if k > 2:
            return None
        s = [QgsMarkerSymbol, QgsLineSymbol, QgsFillSymbol][k]()
        s.setColor(QColor.fromHsvF(random.random(), 0.55, 0.85))
        return s

    def type(self):
        return Qgis.SymbolType(self._kind)

    def symbolLayers(self):
        return list(self._layers)

    def symbolLayer(self, i):
        return self._layers[i] if 0 <= i < len(self._layers) else None

    __getitem__ = symbolLayer

    def symbolLayerCount(self):
        return len(self._layers)

    __len__ = symbolLayerCount

    def appendSymbolLayer(self, s):
        self._layers.append(s)
        return True

    def insertSymbolLayer(self, i, s):
        self._layers.insert(i, s)
        return True

    def changeSymbolLayer(self, i, s):
        self._layers[i] = s
        return True

    def deleteSymbolLayer(self, i):
        del self._layers[i]
        return True

    def takeSymbolLayer(self, i):
        return self._layers.pop(i)

    def color(self):
        return self._layers[0].color() if self._layers else QColor()

    def setColor(self, c):
        for s in self._layers:
            s.setColor(c)

    def opacity(self):
        return self._opacity

    def setOpacity(self, v):
        self._opacity = v

    def setOutputUnit(self, u):
        for s in self._layers:
            s.setOutputUnit(u)

    def outputUnit(self):
        return self._layers[0].outputUnit() if self._layers else Qgis.RenderUnit.Unknown

    def setClipFeaturesToExtent(self, v):
        self._clip = v

    def setForceRHR(self, *_):
        pass

    setMapUnitScale = setRenderHints = setForceRHR

    def dump(self):
        return f'{type(self).__name__} {self.color().name()}'

    def clone(self):
        c = type(self)([s.clone() for s in self._layers] or None)
        c._opacity = self._opacity
        return c

    def dataDefinedProperties(self):
        return QgsPropertyCollection()

    def asImage(self, size, *_):
        return QgsSymbolLayerUtils.symbolPreviewPixmap(self, size)

    def usedAttributes(self, *_):
        return set()

    def startRender(self, *_):
        pass

    stopRender = startRender


for _n, _v in dict(Marker=0, Line=1, Fill=2, Hybrid=3).items():
    setattr(QgsSymbol, _n, Qgis.SymbolType(_v))
QgsSymbol.SymbolType = Qgis.SymbolType
QgsSymbol.ScaleArea, QgsSymbol.ScaleDiameter = 0, 1


class QgsMarkerSymbol(QgsSymbol):
    _kind, _first = 0, QgsSimpleMarkerSymbolLayer

    def size(self):
        return max((s._v.get('size', 0) for s in self._layers), default=0)

    def setSize(self, v):
        old = self.size()
        for s in self._layers:
            if 'size' in s._v:
                s._v['size'] = s._v['size'] * v / old if old and len(self._layers) > 1 else v

    def angle(self):
        return self._layers[0]._v.get('angle', 0) if self._layers else 0

    def setAngle(self, v):
        for s in self._layers:
            if 'angle' in s._v:
                s._v['angle'] = v

    def setSizeUnit(self, u):
        for s in self._layers:
            s._v['sizeUnit'] = u

    def sizeUnit(self):
        return self._layers[0]._v.get('sizeUnit', 0)

    def setDataDefinedSize(self, p):
        for s in self._layers:
            s.setDataDefinedProperty(0, p)

    def setDataDefinedAngle(self, p):
        for s in self._layers:
            s.setDataDefinedProperty(1, p)

    def setScaleMethod(self, *_):
        pass


class QgsLineSymbol(QgsSymbol):
    _kind, _first = 1, QgsSimpleLineSymbolLayer

    def width(self):
        return max((s._v.get('width', 0) for s in self._layers), default=0)

    def setWidth(self, v):
        for s in self._layers:
            if 'width' in s._v:
                s._v['width'] = v

    def setWidthUnit(self, u):
        for s in self._layers:
            s._v['widthUnit'] = u

    def setDataDefinedWidth(self, p):
        for s in self._layers:
            s.setDataDefinedProperty(5, p)


class QgsFillSymbol(QgsSymbol):
    _kind, _first = 2, QgsSimpleFillSymbolLayer


QgsMarkerLineSymbolLayer.subSymbol = QgsHashedLineSymbolLayer.subSymbol = QgsCentroidFillSymbolLayer.subSymbol = lambda self: self.__dict__[
    '_sub'] if self.__dict__['_sub'] is not None else self.__dict__.__setitem__('_sub', (QgsLineSymbol if isinstance(
        self, QgsHashedLineSymbolLayer) else QgsMarkerSymbol)()) or self.__dict__['_sub']


# Colour ramps


class QgsColorRamp(Checked):
    def invert(self):
        pass

    def clone(self):
        import copy

        return copy.copy(self)

    def properties(self):
        return {}

    @staticmethod
    def rampTypes():
        return [('gradient', 'Gradient'), ('random', 'Random'), ('preset', 'Color Presets')]


class QgsGradientStop(Checked):
    def __init__(self, offset=0.0, color=None):
        self.offset, self.color = offset, QColor(color) if color is not None else QColor()


class QgsGradientColorRamp(QgsColorRamp):
    def __init__(self, color1=None, color2=None, discrete=False, stops=(), *_):
        self._a, self._b = QColor(color1) if color1 is not None else QColor(0, 0, 255), QColor(color2) if color2 is not None else QColor(0, 255, 0)
        self._discrete, self._stops = discrete, sorted(stops, key=lambda s: s.offset)

    def type(self):
        return 'gradient'

    def color1(self):
        return self._a

    def color2(self):
        return self._b

    def setColor1(self, c):
        self._a = QColor(c)

    def setColor2(self, c):
        self._b = QColor(c)

    def stops(self):
        return self._stops

    def setStops(self, s):
        self._stops = sorted(s, key=lambda s: s.offset)

    def isDiscrete(self):
        return self._discrete

    def setDiscrete(self, v):
        self._discrete = v

    def count(self):
        return len(self._stops) + 2

    def value(self, i):
        return 0.0 if i == 0 else 1.0 if i > len(self._stops) else self._stops[i - 1].offset

    def color(self, v):
        if v is None or math.isnan(v):
            return QColor()
        at = [(0.0, self._a), *((s.offset, s.color) for s in self._stops), (1.0, self._b)]
        if v <= 0:
            return QColor(self._a)
        if v >= 1:
            return QColor(self._b)
        for (x0, c0), (x1, c1) in zip(at, at[1:]):
            if v <= x1:
                if self._discrete:
                    return QColor(c0)
                t = (v - x0) / (x1 - x0) if x1 > x0 else 1
                return QColor(*(int(a + t * (b - a)) for a, b in zip((c0.red(), c0.green(), c0.blue(), c0.alpha()), (
                    c1.red(), c1.green(), c1.blue(), c1.alpha()))))
        return QColor(self._b)

    def invert(self):
        self._a, self._b = self._b, self._a
        self._stops = [QgsGradientStop(1 - s.offset, s.color) for s in reversed(self._stops)]

    def properties(self):
        return {'color1': QgsSymbolLayerUtils.encodeColor(self._a), 'color2': QgsSymbolLayerUtils.encodeColor(self._b),
                'discrete': str(int(self._discrete)), 'stops': ':'.join(f'{_short(s.offset)};{QgsSymbolLayerUtils.encodeColor(s.color)}'
                                                                      for s in self._stops)}

    @staticmethod
    def create(props):
        stops = [QgsGradientStop(float(a), QgsSymbolLayerUtils.decodeColor(b)) for a, b in (
            s.split(';')[:2] for s in props.get('stops', '').split(':') if s)]
        return QgsGradientColorRamp(QgsSymbolLayerUtils.decodeColor(props.get('color1', '0,0,255')), QgsSymbolLayerUtils.decodeColor(
            props.get('color2', '0,255,0')), props.get('discrete') == '1', stops)


class QgsPresetSchemeColorRamp(QgsColorRamp):
    def __init__(self, colors=()):
        self._c = [QColor(c[0] if isinstance(c, tuple) else c) for c in colors]

    def colors(self):
        return self._c

    def count(self):
        return len(self._c)

    def value(self, i):
        return i / (len(self._c) - 1) if len(self._c) > 1 else 0.0

    def color(self, v):
        return QColor(self._c[max(0, min(len(self._c) - 1, int(v * (len(self._c) - 1) + 0.5)))]) if self._c else QColor()

    def invert(self):
        self._c.reverse()

    def type(self):
        return 'preset'


class QgsRandomColorRamp(QgsColorRamp):
    def __init__(self):
        import random

        self._start, self._n = random.random(), 0

    def setTotalColorCount(self, n):
        self._n = n

    def count(self):
        return -1

    def value(self, i):
        return i / max(self._n - 1, 1)

    def color(self, v):
        n = max(self._n, 1)
        return QColor.fromHsvF((self._start + v * (n - 1) / n) % 1.0, 0.65, 0.85)

    def type(self):
        return 'random'


class QgsLimitedRandomColorRamp(QgsPresetSchemeColorRamp):
    def __init__(self, count=10, hueMin=0, hueMax=359, satMin=100, satMax=240, valMin=200, valMax=240):
        self._a = count, hueMin, hueMax, satMin, satMax, valMin, valMax
        super().__init__(self.randomColors(*self._a))

    @staticmethod
    def randomColors(count, hueMax=359, hueMin=0, satMax=240, satMin=100, valMax=240, valMin=200):
        lo, hi = sorted((hueMin, hueMax))
        return [QColor.fromHsv(int(lo + (hi - lo) * i / max(count, 1)), (satMin + satMax) // 2, (valMin + valMax) // 2) for i in range(count)]


class QgsRandomColorScheme(Checked):
    def __init__(self):
        self._n = 0

    def fetchRandomStyleColor(self):
        self._n += 1
        return QColor.fromHsvF((self._n * 0.618033988749895) % 1.0, 0.6, 0.85)


# The well-known ramps: the published control colours of matplotlib's and ColorBrewer's maps
_RAMPS = {'Viridis': '440154 482878 3e4989 31688e 26828e 1f9e89 35b779 6ece58 b5de2b fde725', 'Magma': '000004 180f3d 440f76 721f81 9e2f7f cd4071 '
          'f1605d fd9668 feca8d fcfdbf', 'Inferno': '000004 1b0c41 4a0c6b 781c6d a52c60 cf4446 ed6925 fb9b06 f7d13d fcffa4', 'Plasma':
          '0d0887 46039f 7201a8 9c179e bd3786 d8576b ed7953 fb9f3a fdca26 f0f921', 'Greys': 'fafafa 050505', 'Blues': 'f7fbff deebf7 c6dbef 9ecae1 '
          '6baed6 4292c6 2171b5 08519c 08306b', 'Greens': 'f7fcf5 e5f5e0 c7e9c0 a1d99b 74c476 41ab5d 238b45 006d2c 00441b', 'Reds': 'fff5f0 fee0d2 '
          'fcbba1 fc9272 fb6a4a ef3b2c cb181d a50f15 67000d', 'Oranges': 'fff5eb fee6ce fdd0a2 fdae6b fd8d3c f16913 d94801 a63603 7f2704', 'Purples':
          'fcfbfd efedf5 dadaeb bcbddc 9e9ac8 807dba 6a51a3 54278f 3f007d', 'RdYlGn': 'd7191c fdae61 ffffc0 a6d96a 1a9641', 'RdYlBu': 'd7191c fdae61 '
          'ffffbf abd9e9 2c7bb6', 'Spectral': 'd7191c fdae61 ffffbf abdda4 2b83ba', 'RdBu': 'ca0020 f4a582 f7f7f7 92c5de 0571b0', 'YlOrRd': 'ffffb2 '
          'fecc5c fd8d3c f03b20 bd0026', 'YlGnBu': 'ffffcc a1dab4 41b6c4 2c7fb8 253494', 'YlGn': 'ffffcc c2e699 78c679 31a354 006837', 'BrBG':
          'a6611a dfc27d f5f5f5 80cdc1 018571', 'PuOr': 'e66101 fdb863 f7f7f7 b2abd2 5e3c99', 'Turbo': '30123b 4145ab 4675ed 39a2fc 1bcfd4 24eca6 '
          '61fc6c a4fc3b d1e834 f3c63a fe9b2d f36315 d93806 b11901 7a0403', 'Cividis': '00224e 123570 3b496c 575d6d 707173 8a8678 a59c74 c3b369 '
          'e1cc55 fee838', 'Rocket': '03051a 4c1d4b a11a5b e83f3f f69c73 faebdd', 'Mako': '0b0405 3e356b 357ba3 49c1ad def5e5'}


class QgsStyle(Checked):
    _one = None

    def __init__(self, *_):
        self._ramps, self._symbols = {}, {}

    @staticmethod
    def defaultStyle(*_):
        QgsStyle._one = QgsStyle._one or QgsStyle()
        return QgsStyle._one

    def colorRampNames(self):
        return sorted({*_RAMPS, *self._ramps})

    def colorRampCount(self):
        return len(self.colorRampNames())

    def colorRamp(self, name):
        if name in self._ramps:
            return self._ramps[name].clone()
        if name not in _RAMPS:
            return None
        c = [QColor('#' + h) for h in _RAMPS[name].split()]
        return QgsGradientColorRamp(c[0], c[-1], False, [QgsGradientStop(i / (len(c) - 1), x) for i, x in enumerate(c)][1:-1])

    def addColorRamp(self, name, ramp, *_):
        self._ramps[name] = ramp
        return True

    def symbolNames(self):
        return list(self._symbols)

    def symbol(self, name):
        return self._symbols[name].clone() if name in self._symbols else None

    def addSymbol(self, name, s, *_):
        self._symbols[name] = s
        return True

    def tags(self):
        return []

    def importXml(self, *_):
        return False


# Renderers


class QgsFeatureRenderer(Checked):
    _type = ''

    def __init__(self):
        self._order, self._order_on = None, False

    def type(self):
        return self._type

    def symbols(self, *_):
        return []

    def usedAttributes(self, *_):
        return set()

    def orderBy(self):
        return self._order or []

    def setOrderBy(self, o):
        self._order = o

    def setOrderByEnabled(self, v):
        self._order_on = v

    def orderByEnabled(self):
        return self._order_on

    def setUsingSymbolLevels(self, *_):
        pass

    setForceRasterRender = setReferenceScale = setPaintEffect = setUsingSymbolLevels

    def usingSymbolLevels(self):
        return False

    def startRender(self, *_):
        pass

    stopRender = startRender

    def legendSymbolItems(self):
        return []

    def clone(self):
        import copy

        c = copy.copy(self)
        for k, v in vars(self).items():
            if isinstance(v, QgsSymbol):
                c.__dict__[k] = v.clone()
            elif isinstance(v, list):
                c.__dict__[k] = [x.clone() if hasattr(type(x), 'clone') else x for x in v]
        return c

    @staticmethod
    def defaultRenderer(kind):
        s = QgsSymbol.defaultSymbol(kind)
        return QgsSingleSymbolRenderer(s) if s else None

    def _classes(self):
        """The symbols it draws with, and a function giving which of them a feature gets."""
        return [], lambda f, ctx: []


class QgsSingleSymbolRenderer(QgsFeatureRenderer):
    _type = 'singleSymbol'

    def __init__(self, symbol=None):
        super().__init__()
        self._s = symbol

    def symbol(self):
        return self._s

    def setSymbol(self, s):
        self._s = s

    def symbols(self, *_):
        return [self._s]

    symbolForFeature = originalSymbolForFeature = lambda self, *_: self._s  # noqa: E731

    def legendSymbolItems(self):
        return [QgsLegendSymbolItem(self._s, '', '0')]

    def _classes(self):
        return [self._s], lambda f, ctx: [0]

    @staticmethod
    def convertFromRenderer(r):
        s = r.symbols()
        return QgsSingleSymbolRenderer(s[0].clone()) if s else None


class QgsNullSymbolRenderer(QgsFeatureRenderer):
    _type = 'nullSymbol'


class QgsLegendSymbolItem(Checked):
    def __init__(self, symbol=None, label='', ruleKey='', *_):
        self._s, self._l, self._k = symbol, label, ruleKey

    def symbol(self):
        return self._s

    def label(self):
        return self._l

    def ruleKey(self):
        return self._k


class _Class(Checked):
    def symbol(self):
        return self._s

    def setSymbol(self, s):
        self._s = s

    def label(self):
        return self._l

    def setLabel(self, v):
        self._l = v

    def renderState(self):
        return self._on

    def setRenderState(self, v):
        self._on = v

    def clone(self):
        import copy

        c = copy.copy(self)
        c._s = self._s.clone() if self._s else None
        return c


class QgsRendererCategory(_Class):
    def __init__(self, value=None, symbol=None, label='', render=True, uuid=''):
        self._value, self._s, self._l, self._on, self._u = value, symbol, label, render, uuid

    def value(self):
        return self._value

    def setValue(self, v):
        self._value = v

    def uuid(self):
        return self._u


class QgsRendererRange(_Class):
    def __init__(self, a=0.0, b=0.0, symbol=None, label='', render=True, uuid=''):
        if isinstance(a, QgsClassificationRange):
            a, b, symbol, label, render = a.lowerBound(), a.upperBound(), b, a.label(), True if symbol is None else symbol
        self._a, self._b, self._s, self._l, self._on = float(a), float(b), symbol, label, render

    def lowerValue(self):
        return self._a

    def upperValue(self):
        return self._b

    def setLowerValue(self, v):
        self._a = v

    def setUpperValue(self, v):
        self._b = v


class QgsClassificationRange(Checked):
    def __init__(self, label, a, b):
        self._l, self._a, self._b = label, a, b

    def lowerBound(self):
        return self._a

    def upperBound(self):
        return self._b

    def label(self):
        return self._l


class _Classed(QgsFeatureRenderer):
    def __init__(self, attr='', items=()):
        super().__init__()
        self._attr, self._items, self._ramp, self._source = attr, list(items), None, None

    def classAttribute(self):
        return self._attr

    def setClassAttribute(self, v):
        self._attr = v

    def sourceColorRamp(self):
        return self._ramp

    def setSourceColorRamp(self, r):
        self._ramp = r

    def sourceSymbol(self):
        return self._source

    def setSourceSymbol(self, s):
        self._source = s

    def symbols(self, *_):
        return [i._s for i in self._items if i._s]

    def updateSymbols(self, s):
        for i in self._items:
            c = i._s.color() if i._s else s.color()
            i._s = s.clone()
            i._s.setColor(c)
        self._source = s.clone()

    def updateColorRamp(self, ramp=None):
        self._ramp = ramp or self._ramp
        n = len(self._items)
        if hasattr(self._ramp, 'setTotalColorCount'):
            self._ramp.setTotalColorCount(n)
        for k, i in enumerate(self._items):
            i._s.setColor(self._ramp.color(k / (n - 1) if n > 1 else 0))

    def legendSymbolItems(self):
        return [QgsLegendSymbolItem(i._s, i._l, str(k)) for k, i in enumerate(self._items)]

    def usedAttributes(self, *_):
        return QgsExpression(self._attr).referencedColumns()

    def _value(self):
        a = self._attr
        x = QgsExpression(a)

        def get(f, ctx):
            i = f.fieldNameIndex(a)
            if i >= 0:
                return f._a[i]
            return x.evaluate(ctx)

        return get

    def symbolForFeature(self, f, *_):
        ctx = QgsExpressionContext()
        ctx.setFeature(f)
        ctx.setFields(f.fields())
        at = self._classes()[1](f, ctx)
        return self._items[at[0]]._s if at else None


class QgsCategorizedSymbolRenderer(_Classed):
    _type = 'categorizedSymbol'

    def categories(self):
        return self._items

    def addCategory(self, c):
        self._items.append(c)

    def deleteCategory(self, i):
        del self._items[i]
        return True

    def deleteAllCategories(self):
        self._items = []

    def updateCategorySymbol(self, i, s):
        self._items[i]._s = s
        return True

    def updateCategoryLabel(self, i, v):
        self._items[i]._l = v
        return True

    def updateCategoryRenderState(self, i, v):
        self._items[i]._on = v
        return True

    def updateCategoryValue(self, i, v):
        self._items[i]._value = v
        return True

    def categoryIndexForValue(self, v):
        return next((i for i, c in enumerate(self._items) if _same(c._value, v)), -1)

    def sortByValue(self, order=0):
        self._items.sort(key=lambda c: (str(type(c._value)), c._value), reverse=bool(int(order)))

    def sortByLabel(self, order=0):
        self._items.sort(key=lambda c: c._l, reverse=bool(int(order)))

    @staticmethod
    def createCategoryList(values, symbol, layer=None, attribute=''):
        out = []
        for v in values:
            out.append(QgsRendererCategory(v, symbol.clone(), '' if v is None or v == NULL else str(v)))
        return out

    def _classes(self):
        get, table, other = self._value(), {}, None
        for i, c in enumerate(self._items):
            if isinstance(c._value, list):
                for v in c._value:
                    table.setdefault(_key(v), i)
            elif c._value is None or c._value == NULL or c._value == '':
                other = i
            else:
                table.setdefault(_key(c._value), i)

        def of(f, ctx):
            i = table.get(_key(get(f, ctx)), other)
            return [i] if i is not None and self._items[i]._on else []

        return [c._s for c in self._items], of


def _key(v):
    return None if v is None or v == NULL else str(v) if isinstance(v, bool) or not isinstance(v, (int, float)) else _short(v)


def _same(a, b):
    return _key(a) == _key(b)


class QgsGraduatedSymbolRenderer(_Classed):
    _type = 'graduatedSymbol'

    def __init__(self, attr='', items=()):
        super().__init__(attr, items)
        self._method, self._format = QgsClassificationEqualInterval(), None

    def ranges(self):
        return self._items

    def addClassRange(self, r):
        self._items.append(r)

    def addClass(self, s):
        self._items.append(s if isinstance(s, QgsRendererRange) else QgsRendererRange(0, 0, s))

    addClassLowerUpper = lambda self, a, b: self._items.append(QgsRendererRange(a, b, self._source.clone()))  # noqa: E731

    def deleteClass(self, i):
        del self._items[i]

    def deleteAllClasses(self):
        self._items = []

    def updateRangeSymbol(self, i, s):
        self._items[i]._s = s
        return True

    def updateRangeLabel(self, i, v):
        self._items[i]._l = v
        return True

    def updateRangeRenderState(self, i, v):
        self._items[i]._on = v
        return True

    def updateRangeUpperValue(self, i, v):
        self._items[i]._b = v
        return True

    def updateRangeLowerValue(self, i, v):
        self._items[i]._a = v
        return True

    def classificationMethod(self):
        return self._method

    def setClassificationMethod(self, m):
        self._method = m

    def setMode(self, m):
        self._method = [QgsClassificationEqualInterval, QgsClassificationQuantile, QgsClassificationJenks, QgsClassificationStandardDeviation,
                        QgsClassificationPrettyBreaks, QgsClassificationEqualInterval][int(m)]()

    def setLabelFormat(self, *_):
        pass

    setGraduatedMethod = setLabelFormat

    def updateClasses(self, layer, *a):
        if len(a) == 2:
            self.setMode(a[0])
        n = a[-1]
        s = self._source or (self._items[0]._s if self._items else QgsSymbol.defaultSymbol(layer.geometryType()))
        self._items = [QgsRendererRange(c, s.clone()) for c in self._method.classes(layer, self._attr, n)]
        if self._ramp:
            self.updateColorRamp()

    @staticmethod
    def createRenderer(layer, attr, classes, mode, symbol, ramp, *_):
        r = QgsGraduatedSymbolRenderer(attr)
        r.setMode(mode)
        r._source, r._ramp = symbol.clone(), ramp
        r.updateClasses(layer, classes)
        return r

    def rangeForValue(self, v):
        return next((r for r in self._items if r._a <= v <= r._b), None)

    def _classes(self):
        get = self._value()

        def of(f, ctx):
            v = get(f, ctx)
            try:
                v = float(v)
            except (TypeError, ValueError):
                return []
            for i, r in enumerate(self._items):
                if r._a <= v <= r._b:
                    return [i] if r._on else []
            return []

        return [r._s for r in self._items], of


for _n, _v in dict(EqualInterval=0, Quantile=1, Jenks=2, StdDev=3, Pretty=4, Custom=5).items():
    setattr(QgsGraduatedSymbolRenderer, _n, _v)
QgsGraduatedSymbolRenderer.Mode = type('Mode', (), dict(EqualInterval=0, Quantile=1, Jenks=2, StdDev=3, Pretty=4, Custom=5))


class QgsClassificationMethod(Checked):
    _name = ''

    def id(self):
        return self._name

    name = id

    def setLabelFormat(self, *_):
        pass

    setLabelPrecision = setLabelTrimTrailingZeroes = setSymmetricMode = setLabelFormat

    def classes(self, a, b, c=None):
        """classes(layer, expression, n) or classes(values, n)."""
        if c is None:
            values, n = [float(v) for v in a if v is not None and v != NULL], b
        else:
            from ._layers import QgsVectorLayerUtils

            got, _ = QgsVectorLayerUtils.getValues(a, b)
            values, n = [float(v) for v in got if v != NULL], c
        if not values:
            return []
        values.sort()
        if values[0] == values[-1]:
            return [QgsClassificationRange(f'{_neat(values[0])} - {_neat(values[0])}', values[0], values[0])]
        ups = self._ups(values, n)
        out, low = [], values[0] if ups[0] >= values[0] else ups[0]
        if isinstance(self, QgsClassificationPrettyBreaks):
            low = values[0]
        for u in ups:
            out.append(QgsClassificationRange(f'{_neat(low)} - {_neat(u)}', low, u))
            low = u
        return out


def _neat(v):
    return f'{v:.4f}'.rstrip('0').rstrip('.')


class QgsClassificationEqualInterval(QgsClassificationMethod):
    _name = 'EqualInterval'

    def _ups(self, v, n):
        lo, hi = v[0], v[-1]
        return [lo + (hi - lo) * i / n for i in range(1, n)] + [hi]


class QgsClassificationQuantile(QgsClassificationMethod):
    _name = 'Quantile'

    def _ups(self, v, n):
        out = []
        for i in range(1, n):
            q = i / n * (len(v) - 1)
            k = int(q)
            out.append(v[k] + (q - k) * (v[min(k + 1, len(v) - 1)] - v[k]))
        return out + [v[-1]]


class QgsClassificationStandardDeviation(QgsClassificationMethod):
    _name = 'StdDev'

    def _ups(self, v, n):
        mean = sum(v) / len(v)
        sd = math.sqrt(sum((x - mean) ** 2 for x in v) / len(v))
        b = [mean + x * sd for x in QgsClassificationPrettyBreaks._breaks((v[0] - mean) / sd, (v[-1] - mean) / sd, n)]
        return [x for x in b if v[0] < x < v[-1]] + [v[-1]]


class QgsClassificationPrettyBreaks(QgsClassificationMethod):
    _name = 'Pretty'

    @staticmethod
    def _breaks(lo, hi, n):
        raw = (hi - lo) / max(n, 1)
        base = 10 ** math.floor(math.log10(raw)) if raw > 0 else 1
        step = next(k * base for k in (1, 2, 5, 10) if raw <= k * base * 1.0000001 or k == 10)
        first = math.floor(lo / step + 1e-9)
        out = []
        while first * step < hi - step * 1e-9 or not out:
            out.append(first * step)
            first += 1
        return out + [first * step]

    def _ups(self, v, n):
        return [x for x in self._breaks(v[0], v[-1], n) if x > v[0]][:-1] + [v[-1]]


class QgsClassificationJenks(QgsClassificationMethod):
    _name = 'Jenks'

    def _ups(self, v, n):
        """Natural breaks: the split of the sorted values with the least spread inside classes (Fisher's exact method)."""
        if len(v) > 1500:
            k = len(v) / 1500
            v = [v[int(i * k)] for i in range(1500)] + [v[-1]]
        m = len(v)
        n = min(n, len(set(v)))
        s1, s2 = [0.0], [0.0]
        for x in v:
            s1.append(s1[-1] + x)
            s2.append(s2[-1] + x * x)
        cost = lambda i, j: s2[j] - s2[i] - (s1[j] - s1[i]) ** 2 / (j - i)  # noqa: E731
        best = [0.0] + [cost(0, j) for j in range(1, m + 1)]
        back = []
        for c in range(1, n):
            new, at = [math.inf] * (m + 1), [0] * (m + 1)

            def solve(lo, hi, a, b):  # the best split only moves right, so halves can be searched apart
                stack = [(lo, hi, a, b)]
                while stack:
                    lo, hi, a, b = stack.pop()
                    if lo > hi:
                        continue
                    j = (lo + hi) // 2
                    for i in range(max(a, c), min(b, j - 1) + 1):
                        t = best[i] + cost(i, j)
                        if t < new[j]:
                            new[j], at[j] = t, i
                    stack += [(lo, j - 1, a, at[j] or b), (j + 1, hi, at[j] or a, b)]

            solve(c + 1, m, c, m - 1)
            back.append(at)
            best = new
        ups, j = [v[-1]], m
        for at in reversed(back):
            j = at[j]
            ups.append(v[j - 1])
        return ups[::-1]


class QgsRuleBasedRenderer(QgsFeatureRenderer):
    _type = 'RuleRenderer'

    class Rule(_Class):
        def __init__(self, symbol=None, maximumScale=0, minimumScale=0, filterExp='', label='', description='', elseRule=False):
            self._s, self._l, self._on, self._filter, self._else = symbol, label, True, filterExp, elseRule
            self._hi, self._lo, self._kids, self._up = maximumScale, minimumScale, [], None

        def filterExpression(self):
            return self._filter

        def setFilterExpression(self, x):
            self._filter = x

        def filter(self):
            return QgsExpression(self._filter)

        def isElse(self):
            return self._else or self._filter == 'ELSE'

        def setIsElse(self, v):
            self._else = v

        def active(self):
            return self._on

        def setActive(self, v):
            self._on = v

        def children(self):
            return self._kids

        def appendChild(self, r):
            r._up = self
            self._kids.append(r)

        def insertChild(self, i, r):
            r._up = self
            self._kids.insert(i, r)

        def removeChild(self, r):
            self._kids.remove(r)

        def removeChildAt(self, i):
            del self._kids[i]

        def parent(self):
            return self._up

        def descendants(self):
            return [d for k in self._kids for d in (k, *k.descendants())]

        def minimumScale(self):
            return self._lo

        def maximumScale(self):
            return self._hi

        def setMinimumScale(self, v):
            self._lo = v

        def setMaximumScale(self, v):
            self._hi = v

        def ruleKey(self):
            return str(id(self))

        def clone(self):
            c = super().clone()
            c._kids = []
            for k in self._kids:
                c.appendChild(k.clone())
            return c

    def __init__(self, root=None):
        super().__init__()
        if isinstance(root, QgsSymbol) or root is None:
            s, root = root, QgsRuleBasedRenderer.Rule()
            if s is not None:
                root.appendChild(QgsRuleBasedRenderer.Rule(s))
        self._root = root

    def rootRule(self):
        return self._root

    def symbols(self, *_):
        return [r._s for r in self._root.descendants() if r._s]

    def _classes(self):
        rules = [r for r in self._root.descendants() if r._s]
        at = {id(r): i for i, r in enumerate(rules)}
        tests = {id(r): QgsExpression(r._filter) for r in self._root.descendants() if r._filter and not r.isElse()}

        def draw(r, f, ctx):
            out = [at[id(r)]] if r._s else []
            hit = False
            for k in r._kids:
                if k._on and not k.isElse():
                    v = tests[id(k)].evaluate(ctx) if id(k) in tests else True
                    if v != NULL and v:
                        hit = True
                        out += draw(k, f, ctx)
            if not hit:
                for k in r._kids:
                    if k._on and k.isElse():
                        out += draw(k, f, ctx)
            return out

        return [r._s for r in rules], lambda f, ctx: draw(self._root, f, ctx)

    @staticmethod
    def convertFromRenderer(r, *_):
        root = QgsRuleBasedRenderer.Rule()
        for i in getattr(r, '_items', None) or [None]:
            if i is None:
                root.appendChild(QgsRuleBasedRenderer.Rule(r.symbols()[0].clone()))
            elif isinstance(i, QgsRendererRange):
                a = QgsExpression.quotedColumnRef(r._attr)
                root.appendChild(QgsRuleBasedRenderer.Rule(i._s.clone(), 0, 0, f'{a} >= {i._a} AND {a} <= {i._b}', i._l))
            else:
                root.appendChild(QgsRuleBasedRenderer.Rule(i._s.clone(), 0, 0, QgsExpression.createFieldEqualityExpression(r._attr, i._value), i._l))
        return QgsRuleBasedRenderer(root)


class _Around(QgsFeatureRenderer):
    """Renderers that wrap another: drawn as the one inside."""

    def __init__(self, inner=None, *_):
        super().__init__()
        self._in = inner

    def embeddedRenderer(self):
        return self._in

    def setEmbeddedRenderer(self, r):
        self._in = r

    def symbols(self, *_):
        return self._in.symbols() if self._in else []

    def _classes(self):
        return self._in._classes() if self._in else ([], lambda f, ctx: [])


class QgsInvertedPolygonRenderer(_Around):
    _type = 'invertedPolygonRenderer'


class QgsPointDisplacementRenderer(_Around):
    _type = 'pointDisplacement'


class QgsPointClusterRenderer(_Around):
    _type = 'pointCluster'


class QgsHeatmapRenderer(QgsFeatureRenderer):
    _type = 'heatmapRenderer'

    def __init__(self):
        super().__init__()
        self._h = dict(radius=10.0, radiusUnit=0, maximumValue=0.0, renderQuality=2, weightExpression='', colorRamp=QgsGradientColorRamp(
            QColor(255, 255, 255, 0), QColor(0, 0, 0)))

    def __getattr__(self, name):
        h = self.__dict__.get('_h', {})
        key = name[3:4].lower() + name[4:] if name.startswith('set') else name
        if key in h:
            return (lambda *a: h.__setitem__(key, a[0])) if name.startswith('set') else lambda: h[key]
        return super().__getattr__(name)


class QgsRendererAbstractMetadata(Checked):
    pass


# Labels


class QgsTextBufferSettings(Named):
    _start = dict(enabled=False, size=1.0, sizeUnit=0, color=QColor(255, 255, 255), opacity=1.0, joinStyle=0, fillBufferInterior=False)


class QgsTextBackgroundSettings(Named):
    _start = dict(enabled=False, type=0, fillColor=QColor(255, 255, 255), strokeColor=QColor(128, 128, 128), strokeWidth=0.0, size=QSizeF(0, 0),
                  sizeType=0, sizeUnit=0, opacity=1.0, radii=QSizeF(0, 0), offset=QPointF(0, 0), svgFile='', strokeWidthUnit=0, radiiUnit=0)


for _n, _v in dict(ShapeRectangle=0, ShapeSquare=1, ShapeEllipse=2, ShapeCircle=3, ShapeSVG=4, SizeBuffer=0, SizeFixed=1).items():
    setattr(QgsTextBackgroundSettings, _n, _v)


class QgsTextShadowSettings(Named):
    _start = dict(enabled=False, color=QColor(0, 0, 0), opacity=0.7, offsetDistance=1.0, offsetAngle=135, blurRadius=1.5)


class QgsTextFormat(Named):
    _start = dict(font=QFont(), size=10.0, sizeUnit=4, color=QColor(0, 0, 0), opacity=1.0, buffer=None, background=None, shadow=None,
                  lineHeight=1.0, orientation=0, allowHtmlFormatting=False, namedStyle='', forcedBold=False, forcedItalic=False, capitalization=0,
                  sizeMapUnitScale=None, blendMode=0, stretchFactor=100)

    def __init__(self, *_):
        super().__init__()
        self._v.update(buffer=QgsTextBufferSettings(), background=QgsTextBackgroundSettings(), shadow=QgsTextShadowSettings(), font=QFont())

    def isValid(self):
        return True

    def toQFont(self):
        return self._v['font']

    def dataDefinedProperties(self):
        return self.__dict__.setdefault('_dd', QgsPropertyCollection())

    def setDataDefinedProperties(self, p):
        self._dd = p


for _n, _v in dict(HorizontalOrientation=0, VerticalOrientation=1, RotationBasedOrientation=2).items():
    setattr(QgsTextFormat, _n, _v)


class QgsPalLayerSettings:
    """Label settings: plain attributes, as in QGIS."""

    def __init__(self, other=None):
        self._f, self._dd = QgsTextFormat(), QgsPropertyCollection()
        self.fieldName, self.isExpression, self.drawLabels, self.enabled = '', False, True, True
        self.placement, self.xOffset, self.yOffset, self.dist, self.angleOffset, self.priority = 0, 0.0, 0.0, 0.0, 0.0, 5
        self.quadOffset, self.offsetUnits, self.distUnits, self.centroidInside, self.multilineAlign = 4, 0, 0, False, 3
        self.scaleVisibility, self.minimumScale, self.maximumScale, self.autoWrapLength, self.wrapChar = False, 0, 0, 0, ''
        self.displayAll, self.formatNumbers, self.decimals, self.obstacle, self.fitInPolygonOnly = False, False, 3, True, False
        self.geometryGenerator, self.geometryGeneratorEnabled, self.geometryGeneratorType, self.repeatDistance = '', False, 0, 0.0
        self.placementFlags, self.mergeLines, self.limitNumLabels, self.maxNumLabels, self.upsidedownLabels = 0, False, False, 2000, 0
        self.layerType, self.centroidWhole, self.fontSizeFromMapUnits, self.zIndex, self.labelPerPart = 0, False, False, 0.0, False
        if other is not None:
            self.__dict__.update(other.__dict__)

    def format(self):
        return self._f

    def setFormat(self, f):
        self._f = f

    def dataDefinedProperties(self):
        return self._dd

    def setDataDefinedProperties(self, p):
        self._dd = p

    def getLabelExpression(self):
        return QgsExpression(self.fieldName if self.isExpression else QgsExpression.quotedColumnRef(self.fieldName))

    def polygonPlacementFlags(self):
        return 1

    def lineSettings(self):
        return self.__dict__.setdefault('_line', Named())

    def _quiet(self, *_):
        pass

    setPolygonPlacementFlags = setLineSettings = setObstacleSettings = setThinningSettings = setPlacementSettings = setCallout = _quiet
    setPointSettings = setDotSettings = _quiet

    def obstacleSettings(self):
        return QgsLabelObstacleSettings()

    def placementSettings(self):
        return QgsLabelObstacleSettings()

    def callout(self):
        return None


for _n, _v in dict(AroundPoint=0, OverPoint=1, Line=2, Curved=3, Horizontal=4, Free=5, OrderedPositionsAroundPoint=6, PerimeterCurved=7,
                   OutsidePolygons=8).items():
    setattr(QgsPalLayerSettings, _n, _v)
QgsPalLayerSettings.Placement = Qgis.LabelPlacement = type('LabelPlacement', (), {n: getattr(QgsPalLayerSettings, n) for n in (
    'AroundPoint', 'OverPoint', 'Line', 'Curved', 'Horizontal', 'Free', 'OrderedPositionsAroundPoint', 'PerimeterCurved', 'OutsidePolygons')})
for _i, _n in enumerate('QuadrantAboveLeft QuadrantAbove QuadrantAboveRight QuadrantLeft QuadrantOver QuadrantRight QuadrantBelowLeft '
                        'QuadrantBelow QuadrantBelowRight'.split()):
    setattr(QgsPalLayerSettings, _n, _i)
for _n, _v in dict(OnLine=1, AboveLine=2, BelowLine=4, MapOrientation=8, MultiLeft=0, MultiCenter=1, MultiRight=2, Upright=0, ShowAll=2).items():
    setattr(QgsPalLayerSettings, _n, _v)
for _n, _v in dict(Size=0, Bold=1, Italic=2, Underline=3, Color=4, Strikeout=5, Family=6, PositionX=9, PositionY=10, LabelRotation=96, Show=15,
                   AlwaysShow=20, LabelDistance=13, OffsetXY=26, OffsetQuad=25).items():
    setattr(QgsPalLayerSettings, _n, _v)
QgsPalLayerSettings.Property = type('Property', (), {n: getattr(QgsPalLayerSettings, n) for n in (
    'Size', 'Bold', 'Italic', 'Color', 'Family', 'PositionX', 'PositionY', 'LabelRotation', 'Show', 'AlwaysShow')})


class QgsLabelObstacleSettings(Named):
    _start = dict(isObstacle=True, factor=1.0, type=0, overlapHandling=0, allowDegradedPlacement=False)


class QgsLabelLineSettings(Named):
    _start = dict(placementFlags=0, mergeLines=False, addDirectionSymbol=False, lineAnchorPercent=0.5, overrunDistance=0.0)


class QgsAbstractVectorLayerLabeling(Checked):
    def settings(self, *_):
        return self._s

    def requiresAdvancedEffects(self):
        return False


class QgsVectorLayerSimpleLabeling(QgsAbstractVectorLayerLabeling):
    def __init__(self, settings):
        self._s = QgsPalLayerSettings(settings)

    def type(self):
        return 'simple'

    def setSettings(self, s):
        self._s = s

    def clone(self):
        return QgsVectorLayerSimpleLabeling(self._s)


class QgsRuleBasedLabeling(QgsAbstractVectorLayerLabeling):
    class Rule(QgsRuleBasedRenderer.Rule):
        def __init__(self, settings=None, maximumScale=0, minimumScale=0, filterExp='', description='', elseRule=False):
            super().__init__(None, maximumScale, minimumScale, filterExp, description, '', elseRule)
            self._set = settings

        def settings(self):
            return self._set

        def setSettings(self, s):
            self._set = s

        def setDescription(self, v):
            self._l = v

        def description(self):
            return self._l

    def __init__(self, root):
        self._root = root

    def rootRule(self):
        return self._root

    def type(self):
        return 'rule-based'

    def settings(self, *_):
        return next((r._set for r in self._root.descendants() if r._set), None)

    def clone(self):
        return QgsRuleBasedLabeling(self._root.clone())


# Rasters


class QgsColorRampShader(Checked):
    class ColorRampItem:
        def __init__(self, value=math.inf, color=None, label=''):
            self.value, self.color, self.label = value, QColor(color) if color is not None else QColor(), label

    def __init__(self, minimumValue=0.0, maximumValue=255.0, colorRamp=None, type=0, classificationMode=1):  # noqa: A002
        self._lo, self._hi, self._ramp, self._t, self._mode, self._items, self._clip = (
            minimumValue, maximumValue, colorRamp, int(type), int(classificationMode), [], False)

    def setColorRampItemList(self, items):
        self._items = list(items)

    def colorRampItemList(self):
        return self._items

    def setColorRampType(self, t):
        self._t = {'INTERPOLATED': 0, 'DISCRETE': 1, 'EXACT': 2}.get(t) if isinstance(t, str) else int(t)

    def colorRampType(self):
        return QgsColorRampShader.Type(self._t)

    def setClassificationMode(self, m):
        self._mode = int(m)

    def setSourceColorRamp(self, r):
        self._ramp = r

    def sourceColorRamp(self):
        return self._ramp

    def setMinimumValue(self, v):
        self._lo = v

    def setMaximumValue(self, v):
        self._hi = v

    def minimumValue(self):
        return self._lo

    def maximumValue(self):
        return self._hi

    def setClip(self, v):
        self._clip = v

    def classifyColorRamp(self, classes=0, band=-1, extent=None, provider=None):
        r = self._ramp
        if r is None:
            return
        n = classes or 5
        at = [r.value(i) for i in range(r.count())] if self._mode == 1 else [i / (n - 1 or 1) for i in range(n)]
        self._items = [QgsColorRampShader.ColorRampItem(self._lo + (self._hi - self._lo) * t, r.color(t), _neat(
            self._lo + (self._hi - self._lo) * t)) for t in at]

    def shade(self, v):
        c = self._colour(v)
        return (c is not None, *((c.red(), c.green(), c.blue(), c.alpha()) if c is not None else (0, 0, 0, 0)))

    def _colour(self, v):
        items = sorted(self._items, key=lambda i: i.value)
        if not items:
            return None
        if self._t == 2:
            return next((i.color for i in items if math.isclose(i.value, v)), None)
        if self._t == 1:
            return next((i.color for i in items if v <= i.value), None)
        if v <= items[0].value:
            return None if self._clip and v < items[0].value else items[0].color
        for a, b in zip(items, items[1:]):
            if v <= b.value:
                t = (v - a.value) / (b.value - a.value)
                return QgsGradientColorRamp(a.color, b.color).color(t)
        return None if self._clip else items[-1].color


scoped(QgsColorRampShader, 'Type', _='Interpolated Discrete Exact')
scoped(QgsColorRampShader, 'ClassificationMode', Continuous=1, EqualInterval=2, Quantile=3)


class QgsRasterShader(Checked):
    def __init__(self, lo=0.0, hi=255.0):
        self._f, self._lo, self._hi = None, lo, hi

    def setRasterShaderFunction(self, f):
        self._f = f

    def rasterShaderFunction(self):
        return self._f

    def shade(self, v):
        return self._f.shade(v)

    def setMinimumValue(self, v):
        self._lo = v

    def setMaximumValue(self, v):
        self._hi = v


class QgsRasterRenderer(Checked):
    _type = ''

    def __init__(self, provider=None, *a):
        self._p, self._o = provider, 1.0
        self._band = a[0] if a else 1

    def type(self):
        return self._type

    def opacity(self):
        return self._o

    def setOpacity(self, v):
        self._o = v

    def inputBand(self):
        return self._band

    def setInputBand(self, b):
        self._band = b
        return True

    setBand, grayBand, band = setInputBand, inputBand, inputBand

    def setNodataColor(self, *_):
        pass

    setAlphaBand = setRasterTransparency = setMinMaxOrigin = setNodataColor

    def rasterTransparency(self):
        return Named()

    def usesBands(self):
        return [self._band]

    def clone(self):
        import copy

        return copy.copy(self)


class QgsSingleBandGrayRenderer(QgsRasterRenderer):
    _type = 'singlebandgray'

    def contrastEnhancement(self):
        return self.__dict__.get('_ce')

    def setContrastEnhancement(self, c):
        self._ce = c

    def setGradient(self, g):
        self._g = g


for _n, _v in dict(BlackToWhite=0, WhiteToBlack=1).items():
    setattr(QgsSingleBandGrayRenderer, _n, _v)


class QgsSingleBandPseudoColorRenderer(QgsRasterRenderer):
    _type = 'singlebandpseudocolor'

    def __init__(self, provider=None, band=1, shader=None):
        super().__init__(provider, band)
        self._s, self._lo, self._hi = shader, math.nan, math.nan

    def shader(self):
        return self._s

    def setShader(self, s):
        self._s = s

    def setClassificationMin(self, v):
        self._lo = v

    def setClassificationMax(self, v):
        self._hi = v

    def classificationMin(self):
        return self._lo

    def classificationMax(self):
        return self._hi

    def createShader(self, ramp, kind=0, mode=1, classes=0, *_):
        f = QgsColorRampShader(self._lo, self._hi, ramp, kind, mode)
        f.classifyColorRamp(classes)
        self._s = QgsRasterShader(self._lo, self._hi)
        self._s.setRasterShaderFunction(f)


class QgsPalettedRasterRenderer(QgsRasterRenderer):
    _type = 'paletted'

    class Class:
        def __init__(self, value, color=None, label=''):
            self.value, self.color, self.label = value, QColor(color) if color is not None else QColor(), label

    def __init__(self, provider=None, band=1, classes=()):
        super().__init__(provider, band)
        self._c = list(classes)

    def classes(self):
        return self._c

    @staticmethod
    def classDataFromRaster(provider, band, ramp=None, feedback=None):
        v = sorted({x for r in range(provider.ySize()) for c in range(provider.xSize()) if (x := provider._cell(band, c, r)) is not None})
        ramp = ramp or QgsRandomColorRamp()
        if hasattr(ramp, 'setTotalColorCount'):
            ramp.setTotalColorCount(len(v))
        return [QgsPalettedRasterRenderer.Class(x, ramp.color(i / max(len(v) - 1, 1)), _short(x)) for i, x in enumerate(v)]


class QgsMultiBandColorRenderer(QgsRasterRenderer):
    _type = 'multibandcolor'

    def __init__(self, provider=None, r=1, g=2, b=3, *_):
        super().__init__(provider, r)
        self._rgb = [r, g, b]

    def redBand(self):
        return self._rgb[0]

    def greenBand(self):
        return self._rgb[1]

    def blueBand(self):
        return self._rgb[2]

    def setRedBand(self, v):
        self._rgb[0] = v

    def setGreenBand(self, v):
        self._rgb[1] = v

    def setBlueBand(self, v):
        self._rgb[2] = v

    def usesBands(self):
        return list(self._rgb)

    def _quiet(self, *_):
        pass

    setRedContrastEnhancement = setGreenContrastEnhancement = setBlueContrastEnhancement = _quiet


class QgsHillshadeRenderer(QgsRasterRenderer):
    _type = 'hillshade'

    def __init__(self, provider=None, band=1, azimuth=315.0, altitude=45.0):
        super().__init__(provider, band)
        self._az, self._alt, self._z, self._many = azimuth, altitude, 1.0, False

    def azimuth(self):
        return self._az

    def altitude(self):
        return self._alt

    def setAzimuth(self, v):
        self._az = v

    def setAltitude(self, v):
        self._alt = v

    def setZFactor(self, v):
        self._z = v

    def zFactor(self):
        return self._z

    def setMultiDirectional(self, v):
        self._many = v


class QgsContrastEnhancement(Checked):
    def __init__(self, *_):
        self._a, self._lo, self._hi = 0, 0.0, 255.0

    def setContrastEnhancementAlgorithm(self, a, *_):
        self._a = int(a)

    def setMinimumValue(self, v, *_):
        self._lo = v

    def setMaximumValue(self, v, *_):
        self._hi = v

    def minimumValue(self):
        return self._lo

    def maximumValue(self):
        return self._hi


scoped(QgsContrastEnhancement, 'ContrastEnhancementAlgorithm', _='NoEnhancement StretchToMinimumMaximum StretchAndClipToMinimumMaximum '
                                                                 'ClipToMinimumMaximum')


class QgsRasterFilter(Checked):
    """Brightness, contrast, saturation and resampling: remembered and passed to the page."""

    def __init__(self, layer):
        self._l, self._f = layer, {}

    def __getattr__(self, name):
        if name.startswith('set') and name[3:4].isupper():
            def put(*a):
                self._f[name[3].lower() + name[4:]] = a[0] if len(a) == 1 else a
                self._l._touch('style')
            return put
        if name in self._f:
            return lambda: self._f[name]
        if name in ('brightness', 'contrast', 'saturation', 'gamma'):
            return lambda: 0
        return super().__getattr__(name)


# What the page draws


def _dash(style, width, custom=None):
    """Dash lengths in line widths, as Qt draws its pen styles."""
    if custom:
        return custom
    return {2: [4, 2], 3: [1, 2], 4: [4, 2, 1, 2], 5: [4, 2, 1, 2, 1, 2]}.get(int(style))


def _drawn(symbol, ctx=None):
    """A symbol as plain values: one entry for each of its layers, sizes in pixels (negative: map units)."""
    out = []
    if symbol is None:
        return out
    for s in symbol._layers:
        if not s._on:
            continue
        v = dict(s._v)
        for k, name in {0: 'size', 1: 'angle', 2: 'shape', 3: 'color', 4: 'strokeColor', 5: 'width' if 'width' in v else 'strokeWidth', 45: '_on'}.items():
            p = s._dd._p.get(k)
            if p is not None and p.isActive() and ctx is not None and (name in v or name == '_on'):
                got, ok = p.value(ctx)
                if ok and got is not None and got != NULL:
                    v[name] = QgsSymbolLayerUtils.decodeColor(got) if name.endswith('olor') else got if name == 'shape' else float(got)
        if v.get('_on', 1) == 0:
            continue
        o = round(symbol._opacity, 4)
        if s._symbol == 0:
            d = {'draw': 'marker', 'shape': str(v['shape']), 'size': _px(v['size'], v['sizeUnit']), 'angle': v['angle'], 'fill': _rgba(v['color']),
                 'stroke': _rgba(v['strokeColor']), 'strokeWidth': _px(v['strokeWidth'], v['strokeWidthUnit']) if int(v['strokeStyle']) else 0,
                 'offset': [v['offset'].x() * _PX, v['offset'].y() * _PX]}
            if v.get('path'):
                d['image'] = str(v['path'])
            if 'character' in v:
                d['text'], d['font'] = v['character'], v['fontFamily']
        elif isinstance(s, (QgsMarkerLineSymbolLayer, QgsHashedLineSymbolLayer)):
            where = next((n for n, b in dict(interval=1, vertex=2, last=4, first=8, centre=16, middle=64).items() if int(v['placement'] or v[
                'placements']) & b), 'interval')
            d = {'draw': 'along', 'where': where, 'interval': _px(v['interval'], v['intervalUnit']), 'rotate': bool(v['rotateSymbols']),
                 'offset': _px(v['offset'], v['offsetUnit']), 'marks': _drawn(s.subSymbol(), ctx)}
        elif s._symbol == 1:
            w = v.get('width', v.get('arrowWidth', 1.0))
            unit = v.get('widthUnit', 0)
            custom = None
            if v.get('useCustomDashPattern') and v['customDashVector']:
                custom = [x / (w or 1) for x in v['customDashVector']]
            d = {'draw': 'line', 'color': _rgba(v['color']), 'width': _px(w, unit) if int(v.get('penStyle', 1)) else 0,
                 'dash': _dash(v.get('penStyle', 1), w, custom), 'offset': _px(v['offset'], v.get('offsetUnit', 0)),
                 'cap': {0: 'butt', 16: 'square', 32: 'round'}.get(int(v.get('penCapStyle', 16)), 'square'),
                 'join': {0: 'miter', 64: 'bevel', 128: 'round'}.get(int(v.get('penJoinStyle', 64)), 'bevel')}
            if isinstance(s, QgsArrowSymbolLayer):
                d['arrow'] = True
        elif isinstance(s, QgsCentroidFillSymbolLayer):
            d = {'draw': 'centre', 'marks': _drawn(s.subSymbol(), ctx)}
        elif isinstance(s, QgsSimpleFillSymbolLayer):
            b = int(v['brushStyle'])
            d = {'draw': 'fill', 'fill': _rgba(v['color']) if b else None, 'pattern': _BRUSH[b] if b > 1 else None, 'stroke': _rgba(v['strokeColor']),
                 'strokeWidth': _px(v['strokeWidth'], v['strokeWidthUnit']) if int(v['strokeStyle']) else 0,
                 'dash': _dash(v['strokeStyle'], v['strokeWidth'])}
        elif isinstance(s, QgsLinePatternFillSymbolLayer):
            d = {'draw': 'hatch', 'color': _rgba(s.color()), 'angle': v['lineAngle'], 'distance': _px(v['distance'], v['distanceUnit']),
                 'width': _px(v['lineWidth'])}
        elif isinstance(s, QgsGradientFillSymbolLayer):
            d = {'draw': 'fill', 'fill': _rgba(v['color']), 'pattern': None, 'stroke': [0, 0, 0, 0], 'strokeWidth': 0, 'dash': None}
        else:
            d = {'draw': 'fill', 'fill': _rgba(s.color())[:3] + [0.4], 'pattern': 'cross', 'stroke': [0, 0, 0, 0], 'strokeWidth': 0, 'dash': None}
        d['opacity'] = o
        out.append(d)
    return out


def look(layer):
    """How a layer is drawn, for the page: `symbols` (each a list of drawing steps) and `use`: feature id -> the symbols' numbers;
    `labels`: feature id -> text, with one text style. Rasters: their renderer's colours."""
    r = layer.renderer() if hasattr(layer, 'renderer') else None
    if hasattr(layer, 'getFeatures'):
        out = {'symbols': [], 'use': {}, 'legend': []}
        if r is None:
            return out
        if isinstance(r, QgsHeatmapRenderer):
            ramp = r._h['colorRamp']
            return {'heatmap': {'radius': _px(r._h['radius'], r._h['radiusUnit']), 'weight': r._h['weightExpression'],
                                'colors': [_rgba(ramp.color(i / 10)) for i in range(11)]}, 'symbols': [], 'use': {}, 'legend': []}
        symbols, of = r._classes()
        varied = [s is not None and any(p.hasDataDefinedProperties() or p._sub and any(q.hasDataDefinedProperties() for q in p._sub._layers)
                                        for p in s._layers) for s in symbols]
        out['symbols'] = [_drawn(s) for s in symbols]
        out['legend'] = [{'label': i.label(), 'symbol': k} for k, i in enumerate(r.legendSymbolItems())]
        ctx = layer.createExpressionContext()
        seen = {}
        labels = layer._labels.settings() if layer._labels_on and layer._labels is not None else None
        text_of = labels.getLabelExpression() if labels is not None and labels.drawLabels and labels.fieldName else None
        texts = {}
        plain = isinstance(r, QgsSingleSymbolRenderer) and not any(varied) and text_of is None
        if plain:
            out['use'] = None  # every feature has the one symbol
            return out
        need = isinstance(r, QgsRuleBasedRenderer) or any(varied) or text_of is not None
        q = QgsFeatureRequest() if need else QgsFeatureRequest().setFlags(1)
        for f in layer.getFeatures(q):
            ctx.setFeature(f)
            use = []
            for i in of(f, ctx):
                if varied[i]:
                    d = json.dumps(_drawn(symbols[i], ctx))
                    if d not in seen:
                        seen[d] = len(out['symbols'])
                        out['symbols'].append(json.loads(d))
                    i = seen[d]
                use.append(i)
            out['use'][f._id] = use
            if text_of is not None:
                t = text_of.evaluate(ctx)
                if t is not None and t != NULL and use:
                    texts[f._id] = _said(t, labels)
        if text_of is not None:
            v = labels._f._v
            b = v['buffer']._v
            out['labels'] = {'text': texts, 'size': _px(v['size'], v['sizeUnit']), 'color': _rgba(v['color']), 'font': v['font'].family(),
                             'bold': v['font'].bold(), 'italic': v['font'].italic(), 'halo': _rgba(b['color']) if b['enabled'] else None,
                             'haloWidth': _px(b['size'], b['sizeUnit']) if b['enabled'] else 0,
                             'line': labels.placement in (2, 3, 7), 'offset': [labels.xOffset * _PX, labels.yOffset * _PX],
                             'all': labels.displayAll}
        return out
    if isinstance(r, QgsRasterRenderer):
        d = {'renderer': r._type, 'band': r._band, 'opacity': r._o}
        if isinstance(r, QgsMultiBandColorRenderer):
            d['bands'] = r._rgb
        f = r._s.rasterShaderFunction() if isinstance(r, QgsSingleBandPseudoColorRenderer) and r._s else None
        if isinstance(f, QgsColorRampShader):
            d['stops'] = [[i.value if math.isfinite(i.value) else None, _rgba(i.color), i.label] for i in f._items]
            d['how'] = ('interpolated', 'discrete', 'exact')[f._t]
        if isinstance(r, QgsPalettedRasterRenderer):
            d['stops'], d['how'] = [[c.value, _rgba(c.color), c.label] for c in r._c], 'exact'
        if isinstance(r, QgsHillshadeRenderer):
            d.update(azimuth=r._az, altitude=r._alt, zFactor=r._z)
        if isinstance(r, QgsSingleBandGrayRenderer) and r.contrastEnhancement():
            d['range'] = [r._ce._lo, r._ce._hi]
        kept = layer.__dict__.get('_filters', ())
        filters = {k: x for f in (kept.values() if isinstance(kept, dict) else kept) for k, x in f._f.items() if isinstance(x, (int, float, bool))}
        if filters:
            d['filters'] = filters
        return d
    return None


def _said(v, labels):
    if labels.formatNumbers and isinstance(v, (int, float)):
        v = f'{v:.{labels.decimals}f}'
    t = v if isinstance(v, str) else _short(v)
    return t.replace(labels.wrapChar, '\n') if labels.wrapChar else t


# Style files


def _read_symbol(el):
    kind = {'marker': QgsMarkerSymbol, 'line': QgsLineSymbol, 'fill': QgsFillSymbol}[el.attribute('type')]
    s = kind([])
    s._layers, s._opacity = [], float(el.attribute('alpha', '1'))
    c = el.firstChildElement('layer')
    while not c.isNull():
        cls = _LAYER_TYPES.get(c.attribute('class'), kind._first)
        props = {}
        p = c.firstChildElement('Option').firstChildElement('Option') if not c.firstChildElement('Option').isNull() else c.firstChildElement('prop')
        while not p.isNull():
            props[p.attribute('name') or p.attribute('k')] = p.attribute('value') or p.attribute('v')
            p = p.nextSiblingElement()
        made = cls.create(props)
        made._on = c.attribute('enabled', '1') != '0'
        inner = c.firstChildElement('symbol')
        if not inner.isNull():
            made._sub = _read_symbol(inner)
        s._layers.append(made)
        c = c.nextSiblingElement('layer')
    return s


def _write_symbol(s, name):
    kind = {0: 'marker', 1: 'line', 2: 'fill'}[s._kind]
    rows = []
    for x in s._layers:
        rows.append(f'<layer class="{x._type}" enabled="{int(x._on)}" locked="0" pass="0"><Option type="Map">' + ''.join(
            f'<Option name="{_esc(k)}" type="QString" value="{_esc(v)}"/>' for k, v in x.properties().items()) + '</Option>' + (
            _write_symbol(x._sub, '@' + name) if x._sub else '') + '</layer>')
    return f'<symbol type="{kind}" name="{_esc(name)}" alpha="{s._opacity:g}" clip_to_extent="1" force_rhr="0">' + ''.join(rows) + '</symbol>'


def _esc(t):
    from xml.sax.saxutils import escape

    return escape(str(t), {'"': '&quot;'})


def read_qml(layer, text):
    from ..PyQt.QtXml import QDomDocument

    doc = QDomDocument()
    if not doc.setContent(text) or not hasattr(layer, 'getFeatures'):
        return False
    r = doc.documentElement().firstChildElement('renderer-v2')
    if r.isNull():
        return False
    symbols = {}
    s = r.firstChildElement('symbols').firstChildElement('symbol')
    while not s.isNull():
        symbols[s.attribute('name')] = _read_symbol(s)
        s = s.nextSiblingElement('symbol')
    kind = r.attribute('type')

    def each(parent, name):
        e = parent.firstChildElement(name)
        while not e.isNull():
            yield e
            e = e.nextSiblingElement(name)

    if kind == 'singleSymbol':
        made = QgsSingleSymbolRenderer(symbols.get('0'))
    elif kind == 'categorizedSymbol':
        made = QgsCategorizedSymbolRenderer(r.attribute('attr'), [QgsRendererCategory(
            _typed(c.attribute('value'), c.attribute('type')), symbols[c.attribute('symbol')], c.attribute('label'), c.attribute(
                'render', 'true') == 'true') for c in each(r.firstChildElement('categories'), 'category')])
    elif kind == 'graduatedSymbol':
        made = QgsGraduatedSymbolRenderer(r.attribute('attr'), [QgsRendererRange(
            float(c.attribute('lower')), float(c.attribute('upper')), symbols[c.attribute('symbol')], c.attribute('label'), c.attribute(
                'render', 'true') == 'true') for c in each(r.firstChildElement('ranges'), 'range')])
    elif kind == 'RuleRenderer':
        def rule(e):
            x = QgsRuleBasedRenderer.Rule(symbols.get(e.attribute('symbol')), float(e.attribute('scalemindenom', '0')), float(
                e.attribute('scalemaxdenom', '0')), e.attribute('filter'), e.attribute('label'))
            x._on = e.attribute('checkstate', '1') != '0'
            for k in each(e, 'rule'):
                x.appendChild(rule(k))
            return x

        made = QgsRuleBasedRenderer(rule(r.firstChildElement('rules')))
    else:
        return False
    layer._renderer = made
    return True


def _typed(v, t):
    if t in ('long', 'int', 'integer', 'longlong'):
        return int(v)
    if t == 'double':
        return float(v)
    return NULL if t == 'NULL' else v


def write_qml(layer):
    r = layer.renderer()
    head, body = '', ''
    names = [str(i) for i in range(len(r.symbols()))]
    symbols = '<symbols>' + ''.join(_write_symbol(s, n) for s, n in zip(r.symbols(), names)) + '</symbols>'
    if isinstance(r, _Classed):
        head = f' attr="{_esc(r._attr)}"'
        if isinstance(r, QgsCategorizedSymbolRenderer):
            body = '<categories>' + ''.join(f'<category value="{_esc("" if c._value == NULL else c._value)}" symbol="{i}" label="{_esc(c._l)}" render="'
                                            f'{str(bool(c._on)).lower()}" type="{"NULL" if c._value == NULL else "long" if isinstance(c._value, int) else "double" if isinstance(c._value, float) else "string"}"/>'
                                            for i, c in enumerate(r._items)) + '</categories>'
        else:
            body = '<ranges>' + ''.join(f'<range lower="{c._a!r}" upper="{c._b!r}" symbol="{i}" label="{_esc(c._l)}" render="{str(bool(c._on)).lower()}"/>'
                                        for i, c in enumerate(r._items)) + '</ranges>'
    elif isinstance(r, QgsRuleBasedRenderer):
        at = {id(x): i for i, x in enumerate(x for x in r._root.descendants() if x._s)}

        def rule(x):
            return ''.join(f'<rule filter="{_esc(k._filter)}" label="{_esc(k._l)}"' + (f' symbol="{at[id(k)]}"' if k._s else '') + (
                ' checkstate="0"' if not k._on else '') + f'>{rule(k)}</rule>' for k in x._kids)

        body = f'<rules>{rule(r._root)}</rules>'
    return (f'<!DOCTYPE qgis PUBLIC \'http://mrcc.com/qgis.dtd\' \'SYSTEM\'>\n<qgis version="{Qgis.version()}" styleCategories="AllStyleCategories">'
            f'<renderer-v2 type="{r._type}"{head} enableorderby="0" forceraster="0" symbollevels="0">{body}{symbols}</renderer-v2></qgis>')


__all__ = [n for n in dir() if n.startswith('Qgs') and n not in ('QgsExpression', 'QgsExpressionContext', 'QgsFeatureRequest')]
