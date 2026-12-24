"""QGIS's own enumerations: the `Qgis` class and the older names for the same values."""
from .._enums import scoped
from .._host import Checked, placeholder
from ..PyQt.QtCore import QMetaType, QVariant


class _QgisMeta(type):
    def __getattr__(cls, name):
        if name[:1].isupper():
            return placeholder(f'qgis.core.Qgis.{name}')
        raise AttributeError(name)


class Qgis(metaclass=_QgisMeta):
    QGIS_VERSION = '3.44.0-Browser'
    QGIS_VERSION_INT = 34400
    QGIS_RELEASE_NAME = 'Browser'
    QGIS_DEV_VERSION = ''
    DEFAULT_SEARCH_RADIUS_MM = 2.0
    DEFAULT_MAPTOPIXEL_THRESHOLD = 1.0
    DEFAULT_HIGHLIGHT_COLOR = None
    SCALE_PRECISION = 0.9999999999
    UI_SCALE_FACTOR = 1.0
    DEFAULT_SEGMENT_EPSILON = 1e-08
    DEFAULT_LINE_WIDTH = 0.26
    DEFAULT_POINT_SIZE = 2.0
    DEFAULT_SNAP_TOLERANCE = 12.0
    DEFAULT_HIGHLIGHT_BUFFER_MM = 0.5
    DEFAULT_HIGHLIGHT_MIN_WIDTH_MM = 1.0
    DEFAULT_Z_COORDINATE = DEFAULT_M_COORDINATE = 0.0
    USER_CRS_START_ID = 100000
    UserFullEncodedMetadata = 1

    @staticmethod
    def version():
        return Qgis.QGIS_VERSION

    @staticmethod
    def versionInt():
        return Qgis.QGIS_VERSION_INT

    @staticmethod
    def releaseName():
        return Qgis.QGIS_RELEASE_NAME

    @staticmethod
    def devVersion():
        return ''

    @staticmethod
    def geosVersion():
        return '3.13.0'

    @staticmethod
    def geosVersionInt():
        return 31300

    @staticmethod
    def hasExpression(*_):
        return False


_wkb = {'Unknown': 0, 'NoGeometry': 100}
for _n, _name in {1: 'Point', 2: 'LineString', 3: 'Polygon', 17: 'Triangle', 4: 'MultiPoint', 5: 'MultiLineString',
                  6: 'MultiPolygon', 7: 'GeometryCollection', 8: 'CircularString', 9: 'CompoundCurve', 10: 'CurvePolygon',
                  11: 'MultiCurve', 12: 'MultiSurface', 15: 'PolyhedralSurface', 16: 'TIN'}.items():
    for _add, _end in ((0, ''), (1000, 'Z'), (2000, 'M'), (3000, 'ZM')):
        _wkb[_name + _end] = _n + _add
for _n, _name in {1: 'Point', 2: 'LineString', 3: 'Polygon', 4: 'MultiPoint', 5: 'MultiLineString', 6: 'MultiPolygon'}.items():
    _wkb[f'{_name}25D'] = _n - 0x80000000

_E = {
    'WkbType': _wkb,
    'GeometryType': dict(Point=0, Line=1, Polygon=2, Unknown=3, Null=4),
    'MessageLevel': dict(Info=0, Warning=1, Critical=2, Success=3, NoLevel=4),
    'LayerType': dict(Vector=0, Raster=1, Plugin=2, Mesh=3, VectorTile=4, Annotation=5, PointCloud=6, Group=7, TiledScene=8),
    'DistanceUnit': dict(Meters=0, Kilometers=1, Feet=2, NauticalMiles=3, Yards=4, Miles=5, Degrees=6, Centimeters=7,
                         Millimeters=8, Unknown=9, Inches=10, FeetUSSurvey=22),
    'AreaUnit': dict(SquareMeters=0, SquareKilometers=1, SquareFeet=2, SquareYards=3, SquareMiles=4, Hectares=5, Acres=6,
                     SquareNauticalMiles=7, SquareDegrees=8, SquareCentimeters=9, SquareMillimeters=10, Unknown=11,
                     SquareInches=12),
    'RenderUnit': dict(Millimeters=0, MapUnits=1, Pixels=2, Percentage=3, Points=4, Inches=5, Unknown=6,
                       MetersInMapUnits=7),
    'LayoutUnit': dict(Centimeters=0, Meters=1, Inches=2, Feet=3, Points=4, Picas=5, Pixels=6, Millimeters=7),
    'AngleUnit': dict(Degrees=0, Radians=1, Gon=2, MinutesOfArc=3, SecondsOfArc=4, Turn=5, MilliradiansSI=6, MilNATO=7,
                      Unknown=8),
    'TemporalUnit': dict(Milliseconds=0, Seconds=1, Minutes=2, Hours=3, Days=4, Weeks=5, Months=6, Years=7, Decades=8,
                         Centuries=9, IrregularStep=10, Unknown=11),
    'VolumeUnit': dict(CubicMeters=0, CubicFeet=1, CubicYards=2, Barrel=3, CubicDecimeter=4, Liters=5, GallonUS=6,
                       CubicInch=7, CubicCentimeter=8, Unknown=9),
    'EndCapStyle': dict(Round=1, Flat=2, Square=3),
    'JoinStyle': dict(Round=1, Miter=2, Bevel=3),
    'BufferSide': dict(Left=0, Right=1),
    'AngularDirection': dict(Clockwise=0, CounterClockwise=1, NoOrientation=2),
    'TransformDirection': dict(Forward=0, Reverse=1),
    'GeometryOperationResult': dict(Success=0, NothingHappened=1000, InvalidBaseGeometry=1001, InvalidInputGeometryType=1002,
                                    SelectionIsEmpty=1003, SelectionIsGreaterThanOne=1004, GeometryEngineError=1005,
                                    LayerNotEditable=1006, AddPartSelectedGeometryNotFound=1007, AddPartNotMultiGeometry=1008,
                                    AddRingNotClosed=1009, AddRingNotValid=1010, AddRingCrossesExistingRings=1011,
                                    AddRingNotInExistingFeature=1012, SplitCannotSplitPoint=1013),
    'VectorEditResult': dict(Success=0, EmptyGeometry=1, EditFailed=2, FetchFeatureFailed=3, InvalidLayer=4),
    'SpatialIndexPresence': dict(Unknown=0, NotPresent=1, Present=2),
    'FieldDomainType': dict(Coded=0, Range=1, Glob=2),
    'SelectBehavior': dict(SetSelection=0, AddToSelection=1, IntersectSelection=2, RemoveFromSelection=3),
    'SymbolType': dict(Marker=0, Line=1, Fill=2, Hybrid=3),
    'MarkerShape': {n: i for i, n in enumerate(
        'Square Diamond Pentagon Hexagon Triangle EquilateralTriangle Star Arrow Circle Cross CrossFill Cross2 Line ArrowHead '
        'ArrowHeadFilled SemiCircle ThirdCircle QuarterCircle QuarterSquare HalfSquare DiagonalHalfSquare RightHalfTriangle '
        'LeftHalfTriangle'.split())},
    'DataType': dict(UnknownDataType=0, Byte=1, UInt16=2, Int16=3, UInt32=4, Int32=5, Float32=6, Float64=7, CInt16=8,
                     CInt32=9, CFloat32=10, CFloat64=11, ARGB32=12, ARGB32_Premultiplied=13, Int8=14),
    'RasterLayerType': dict(GrayOrUndefined=0, Palette=1, MultiBand=2, SingleBandColorData=3),
    'RasterColorInterpretation': {n: i for i, n in enumerate(
        'Undefined GrayIndex PaletteIndex RedBand GreenBand BlueBand AlphaBand'.split())},
    'RasterIdentifyFormat': dict(Undefined=0, Value=1, Text=2, Html=4, Feature=8),
    'ShaderInterpolationMethod': dict(Linear=0, Discrete=1, Exact=2),
    'ShaderClassificationMethod': dict(Continuous=1, EqualInterval=2, Quantile=3),
    'ProcessingSourceType': dict(MapLayer=-2, Vector=-1, VectorAnyGeometry=-1, VectorPoint=0, VectorLine=1, VectorPolygon=2,
                                 Raster=3, File=4, Mesh=6, Plugin=7, PointCloud=8, Annotation=9, VectorTile=10,
                                 TiledScene=11),
    'ProcessingNumberParameterType': dict(Integer=0, Double=1),
    'ProcessingFieldParameterDataType': dict(Any=-1, Numeric=0, String=1, DateTime=2, Binary=3, Boolean=4),
    'ProcessingFileParameterBehavior': dict(File=0, Folder=1),
    'AttributeEditorContainerType': dict(GroupBox=0, Tab=1, Row=2),
    'AttributeFormLayout': dict(AutoGenerated=0, DragAndDrop=1, UiFile=2),
    'LabelPlacement': dict(AroundPoint=0, OverPoint=1, Line=2, Curved=3, Horizontal=4, Free=5, OrderedPositionsAroundPoint=6,
                           PerimeterCurved=7, OutsidePolygons=8),
    'LabelQuadrantPosition': {n: i for i, n in enumerate(
        'AboveLeft Above AboveRight Left Over Right BelowLeft Below BelowRight'.split())},
    'ScaleMethod': dict(ScaleArea=0, ScaleDiameter=1),
    'GradientType': dict(Linear=0, Radial=1, Conical=2),
    'UnitType': dict(Distance=0, Area=1, Volume=2, UnknownType=3, Temporal=4),
    'MarkerClipMode': dict(NoClipping=0, Shape=1, CentroidWithin=2, CompletelyWithin=3),
    'FileOperationFlag': dict(IncludeMetadataFile=1, IncludeStyleFile=2),
    'ActionType': dict(Invalid=0, MapLayerAction=1, AttributeAction=2),
    'AttributeActionType': dict(Generic=0, GenericPython=1, Mac=2, Windows=3, Unix=4, OpenUrl=5),
    'NetworkRequest': dict(Get=0, Post=1),
    'MapToolUnit': dict(Layer=0, Pixels=1, Project=2),
    'SnappingMode': dict(ActiveLayer=1, AllLayers=2, AdvancedConfiguration=3),
    'CaptureTechnique': dict(StraightSegments=0, CircularString=1, Streaming=2, Shape=3),
    'BrowserItemState': dict(NotPopulated=0, Populating=1, Populated=2),
}
_FLAGS = {
    'LayerFilter': dict(RasterLayer=1, NoGeometry=2, PointLayer=4, LineLayer=8, PolygonLayer=16, HasGeometry=28,
                        VectorLayer=30, PluginLayer=32, WritableLayer=64, MeshLayer=128, VectorTileLayer=256,
                        PointCloudLayer=512, AnnotationLayer=1024, TiledSceneLayer=2048, All=0xFFF),
    'FieldFilter': None,
    'LineLabelPlacementFlag': dict(OnLine=1, AboveLine=2, BelowLine=4, MapOrientation=8),
    'FeatureRequestFlag': dict(NoFlags=0, NoGeometry=1, SubsetOfAttributes=2, ExactIntersect=4,
                               IgnoreStaticNodesDuringExpressionCompilation=8, EmbeddedSymbols=256),
    'FeatureSymbologyExport': dict(NoSymbology=0, PerFeature=1, PerSymbolLayer=2),
    'ProcessingParameterFlag': dict(Advanced=2, Hidden=4, Optional=16, IsModelOutput=32),
    'ProcessingAlgorithmFlag': dict(HideFromToolbox=2, HideFromModeler=4, SupportsBatch=8, CanCancel=16,
                                    RequiresMatchingCrs=32, NoThreading=64, DisplayNameIsLiteral=128, SupportsInPlaceEdits=256,
                                    KnownIssues=512, CustomException=1024, PruneModelBranchesBasedOnAlgorithmResults=2048,
                                    SkipGenericModelLogging=4096, NotAvailableInStandaloneTool=8192, RequiresProject=16384,
                                    SecurityRisk=32768, Deprecated=6),
    'MapSettingsFlag': dict(Antialiasing=1, DrawEditingInfo=2, ForceVectorOutput=4, UseAdvancedEffects=8, DrawLabeling=16,
                            UseRenderingOptimization=32, DrawSelection=64, DrawSymbolBounds=128, RenderMapTile=256),
    'SnappingType': dict(NoSnap=0, Vertex=1, Segment=2, Area=4, Centroid=8, MiddleOfSegment=16, LineEndpoint=32),
    'VectorProviderCapability': None,
}
for _k, _v in _E.items():
    setattr(Qgis, _k, scoped(type('_', (), {}), _k, _v, owner='Qgis'))
for _k, _v in _FLAGS.items():
    if _v:
        setattr(Qgis, _k, scoped(type('_', (), {}), _k, _v, flag=True, owner='Qgis'))
        setattr(Qgis, _k + 's', getattr(Qgis, _k))
for _k in 'Info Warning Critical Success'.split():
    setattr(Qgis, _k, Qgis.MessageLevel[_k])
for _k, _v in Qgis.DataType.__members__.items():
    setattr(Qgis, _k, _v)


def _flat(kind):
    """The kind without Z and M. The old 2.5D kinds are the plain ones with the sign bit set."""
    return int(kind) & 0xff if int(kind) < 0 else int(kind) % 1000


class _WkbMeta(type):
    def __getattr__(cls, name):
        if name.startswith('__'):
            raise AttributeError(name)
        raise AttributeError(f'QgsWkbTypes has no {name}')


class QgsWkbTypes(metaclass=_WkbMeta):
    Type, GeometryType = Qgis.WkbType, Qgis.GeometryType
    PointGeometry, LineGeometry, PolygonGeometry, UnknownGeometry, NullGeometry = list(Qgis.GeometryType)

    @staticmethod
    def geometryType(kind):
        flat = _flat(kind)
        if flat == 100:
            return Qgis.GeometryType.Null
        return Qgis.GeometryType({1: 0, 4: 0, 2: 1, 5: 1, 8: 1, 9: 1, 11: 1, 3: 2, 6: 2, 10: 2, 12: 2, 17: 2, 15: 2,
                                  16: 2}.get(flat, 3))

    @staticmethod
    def flatType(kind):
        return Qgis.WkbType(_flat(kind))

    @staticmethod
    def _dims(kind):
        kind = int(kind)
        return kind < 0 or kind // 1000 in (1, 3), kind // 1000 in (2, 3)

    @staticmethod
    def hasZ(kind):
        return QgsWkbTypes._dims(kind)[0]

    @staticmethod
    def hasM(kind):
        return QgsWkbTypes._dims(kind)[1]

    @staticmethod
    def _of(flat, z, m):
        return Qgis.WkbType(int(flat) + (1000 if z else 0) + (2000 if m else 0)) if int(flat) not in (0, 100) else Qgis.WkbType(
            int(flat))

    @staticmethod
    def addZ(kind):
        return QgsWkbTypes._of(QgsWkbTypes.flatType(kind), True, QgsWkbTypes.hasM(kind))

    @staticmethod
    def addM(kind):
        return QgsWkbTypes._of(QgsWkbTypes.flatType(kind), QgsWkbTypes.hasZ(kind), True)

    @staticmethod
    def dropZ(kind):
        return QgsWkbTypes._of(QgsWkbTypes.flatType(kind), False, QgsWkbTypes.hasM(kind))

    @staticmethod
    def dropM(kind):
        return QgsWkbTypes._of(QgsWkbTypes.flatType(kind), QgsWkbTypes.hasZ(kind), False)

    @staticmethod
    def zmType(kind, z, m):
        return QgsWkbTypes._of(QgsWkbTypes.flatType(kind), z, m)

    @staticmethod
    def singleType(kind):
        flat = int(QgsWkbTypes.flatType(kind))
        return QgsWkbTypes._of({4: 1, 5: 2, 6: 3, 11: 9, 12: 10, 7: 0}.get(flat, flat), *QgsWkbTypes._dims(kind))

    @staticmethod
    def multiType(kind):
        flat = int(QgsWkbTypes.flatType(kind))
        return QgsWkbTypes._of({1: 4, 2: 5, 3: 6, 8: 11, 9: 11, 10: 12, 17: 6}.get(flat, flat), *QgsWkbTypes._dims(kind))

    promoteNonPointTypesToMulti = multiType

    @staticmethod
    def linearType(kind):
        flat = int(QgsWkbTypes.flatType(kind))
        return QgsWkbTypes._of({8: 2, 9: 2, 10: 3, 11: 5, 12: 6}.get(flat, flat), *QgsWkbTypes._dims(kind))

    @staticmethod
    def isMultiType(kind):
        return int(QgsWkbTypes.flatType(kind)) in (4, 5, 6, 7, 11, 12)

    @staticmethod
    def isSingleType(kind):
        return int(kind) != 0 and not QgsWkbTypes.isMultiType(kind)

    @staticmethod
    def isCurvedType(kind):
        return int(QgsWkbTypes.flatType(kind)) in (8, 9, 10, 11, 12)

    @staticmethod
    def wkbDimensions(kind):
        return {0: 0, 1: 1, 2: 2}.get(int(QgsWkbTypes.geometryType(kind)), 0)

    @staticmethod
    def coordDimensions(kind):
        return 0 if int(kind) in (0, 100) else 2 + sum(QgsWkbTypes._dims(kind))

    @staticmethod
    def displayString(kind):
        name = Qgis.WkbType(int(kind)).name
        for end in ('ZM', 'Z', 'M'):
            if name.endswith(end) and int(kind) > 999:
                return name[:-len(end)] + end
        return name

    translatedDisplayString = displayString

    @staticmethod
    def geometryDisplayString(kind):
        return {0: 'Point', 1: 'Line', 2: 'Polygon', 3: 'Unknown geometry', 4: 'No geometry'}[int(kind)]

    @staticmethod
    def parseType(text):
        key = text.replace(' ', '').lower()
        return next((v for k, v in Qgis.WkbType.__members__.items() if k.lower() == key), Qgis.WkbType.Unknown)


for _k, _v in Qgis.WkbType.__members__.items():
    setattr(QgsWkbTypes, _k, _v)


class QgsMapLayerType:
    VectorLayer, RasterLayer, PluginLayer, MeshLayer, VectorTileLayer, AnnotationLayer, PointCloudLayer, GroupLayer, TiledSceneLayer = (
        list(Qgis.LayerType))


_TO_M = {0: 1, 1: 1000, 2: 0.3048, 3: 1852, 4: 0.9144, 5: 1609.344, 7: 0.01, 8: 0.001, 9: 0.0254, 29: 1200 / 3937}
_TO_M2 = {0: 1, 1: 1e6, 2: 0.3048 ** 2, 3: 0.9144 ** 2, 4: 1609.344 ** 2, 5: 1e4, 6: 4046.8564224, 7: 1852 ** 2, 9: 1e-4, 10: 1e-6,
          11: 0.0254 ** 2}
_DEGREE = 111319.49079327358
_NAMES = {0: ('meters', 'm'), 1: ('kilometers', 'km'), 2: ('feet', 'ft'), 3: ('nautical miles', 'NM'), 4: ('yards', 'yd'),
          5: ('miles', 'mi'), 6: ('degrees', 'deg'), 7: ('centimeters', 'cm'), 8: ('millimeters', 'mm'),
          49: ('<unknown>', ''), 9: ('inches', 'in'), 29: ('US survey feet', 'ft')}
_AREAS = {0: ('square meters', 'm²'), 1: ('square kilometers', 'km²'), 2: ('square feet', 'ft²'), 3: ('square yards', 'yd²'),
          4: ('square miles', 'mi²'), 5: ('hectares', 'ha'), 6: ('acres', 'ac'), 7: ('square nautical miles', 'NM²'),
          8: ('square degrees', 'deg²'), 9: ('square centimeters', 'cm²'), 10: ('square millimeters', 'mm²'),
          12: ('<unknown>', ''), 11: ('square inches', 'in²')}


class QgsUnitTypes:
    @staticmethod
    def fromUnitToUnitFactor(a, b):
        if type(a) is Qgis.AreaUnit:
            m = {**_TO_M2, 8: _DEGREE ** 2}
        elif type(a) in (Qgis.TemporalUnit, Qgis.VolumeUnit, Qgis.AngleUnit):
            m = {Qgis.TemporalUnit: {0: 0.001, 1: 1, 2: 60, 3: 3600, 4: 86400, 5: 604800, 6: 2592000, 7: 31557600},
                 Qgis.VolumeUnit: {0: 1, 1: 0.3048 ** 3, 2: 0.9144 ** 3, 5: 0.001, 4: 0.001},
                 Qgis.AngleUnit: {0: 1, 1: 57.29577951308232, 2: 0.9, 3: 1 / 60, 4: 1 / 3600, 5: 360}}[type(a)]
        else:
            m = {**_TO_M, 6: _DEGREE}
        return m[int(a)] / m[int(b)] if int(a) in m and int(b) in m else 1.0

    @staticmethod
    def toString(u):
        t = type(u)
        if t is Qgis.AreaUnit:
            return _AREAS[int(u)][0]
        if t is Qgis.RenderUnit:
            return {0: 'millimeters', 1: 'map units', 2: 'pixels', 3: 'percent', 4: 'points', 5: 'inches'}.get(int(u), '')
        return _NAMES[int(u)][0] if t is Qgis.DistanceUnit or t is int else u.name.lower()

    encodeUnit = toString

    @staticmethod
    def toAbbreviatedString(u):
        return (_AREAS if type(u) is Qgis.AreaUnit else _NAMES)[int(u)][1]

    @staticmethod
    def decodeDistanceUnit(text):
        found = next((k for k, v in _NAMES.items() if v[0] == text.lower()), None)
        return Qgis.DistanceUnit(found if found is not None else 49), found is not None

    stringToDistanceUnit = decodeDistanceUnit

    @staticmethod
    def decodeAreaUnit(text):
        found = next((k for k, v in _AREAS.items() if v[0] == text.lower()), None)
        return Qgis.AreaUnit(found if found is not None else 12), found is not None

    @staticmethod
    def decodeRenderUnit(text):
        found = {'mm': 0, 'mapunit': 1, 'pixel': 2, 'point': 4, 'inch': 5}.get(text.lower())
        return Qgis.RenderUnit(found or 0), found is not None

    @staticmethod
    def distanceToAreaUnit(u):
        return Qgis.AreaUnit({0: 0, 1: 1, 2: 2, 3: 7, 4: 3, 5: 4, 6: 8, 7: 9, 8: 10, 9: 11, 29: 2}.get(int(u), 12))

    @staticmethod
    def _scaled(value, digits, unit, keep, names):
        text = f'{value:,.{digits}f}'
        return f'{text} {names[int(unit)][1]}'.strip()

    @staticmethod
    def formatDistance(value, digits, unit, keepBaseUnit=False):
        if not keepBaseUnit and int(unit) == 0:
            if abs(value) > 1000:
                value, unit = value / 1000, 1
            elif abs(value) < 0.01:
                value, unit = value * 1000, 8
            elif abs(value) < 0.1:
                value, unit = value * 100, 7
        elif not keepBaseUnit and int(unit) == 2 and abs(value) > 5280:
            value, unit = value / 5280, 5
        return QgsUnitTypes._scaled(value, digits, unit, keepBaseUnit, _NAMES)

    @staticmethod
    def formatArea(value, digits, unit, keepBaseUnit=False):
        if not keepBaseUnit and int(unit) == 0:
            if abs(value) > 1e6:
                value, unit = value / 1e6, 1
            elif abs(value) > 1e4:
                value, unit = value / 1e4, 5
        return QgsUnitTypes._scaled(value, digits, unit, keepBaseUnit, _AREAS)


for _k, _v in Qgis.DistanceUnit.__members__.items():
    setattr(QgsUnitTypes, f'Distance{_k}' if _k != 'Unknown' else 'DistanceUnknownUnit', _v)
for _k, _v in Qgis.AreaUnit.__members__.items():
    setattr(QgsUnitTypes, f'Area{_k}' if _k != 'Unknown' else 'AreaUnknownUnit', _v)
for _k, _v in Qgis.RenderUnit.__members__.items():
    setattr(QgsUnitTypes, f'Render{_k}', _v)
for _k, _v in Qgis.LayoutUnit.__members__.items():
    setattr(QgsUnitTypes, f'Layout{_k}', _v)
for _k, _v in Qgis.TemporalUnit.__members__.items():
    setattr(QgsUnitTypes, f'Temporal{_k}', _v)
for _k in ('DistanceUnit', 'AreaUnit', 'RenderUnit', 'LayoutUnit', 'TemporalUnit', 'VolumeUnit'):
    setattr(QgsUnitTypes, _k, getattr(Qgis, _k))


class Named(Checked):
    """Base of small objects that only remember what they are given: `setX(v)` then `x()`."""

    _start = {}

    def __init__(self, *_, **__):
        self.__dict__['_v'] = dict(self._start)

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        if name[:3] == 'set' and name[3:4].isupper():
            key = name[3].lower() + name[4:]
            if key in self._start:
                return lambda *a: self._v.__setitem__(key, a[0] if len(a) == 1 else a)
        elif name in self._start:
            return lambda *_: self._v[name]
        return super().__getattr__(name)

    def clone(self):
        c = object.__new__(type(self))
        c.__dict__.update(self.__dict__)
        c.__dict__['_v'] = dict(self._v)
        return c


# Field types: both the old QVariant names and the new QMetaType ones are the same numbers
INT, LONG, DOUBLE, STRING, BOOL, DATE, TIME, DATETIME, LIST, BYTES, MAP, UINT = (
    2, 4, 6, 10, 1, 14, 15, 16, 9, 12, 8, 3)
TYPE_NAMES = {INT: 'Integer', LONG: 'Integer64', DOUBLE: 'Real', STRING: 'String', BOOL: 'Boolean', DATE: 'Date', TIME: 'Time',
              DATETIME: 'DateTime', LIST: 'List', BYTES: 'Binary', MAP: 'JSON', 11: 'StringList'}


def field_type(t):
    """The number of a field type given as QVariant.Int, QMetaType.Type.Int or a number. Qt 6's own numbers for text
    and dates are taken as the same types."""
    return int(t)


__all__ = ['Qgis', 'QgsWkbTypes', 'QgsMapLayerType', 'QgsUnitTypes', 'Named', 'QMetaType', 'QVariant']
