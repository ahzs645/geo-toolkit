"""Processing: parameters, algorithms, providers and what they run in."""
import os
import re
import uuid

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QCoreApplication, QDate, QDateTime, QObject, QTime, QVariant, pyqtSignal
from ..PyQt.QtGui import QColor, QIcon
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsCoordinateTransformContext
from ._data import QgsFeature, QgsFeatureRequest, QgsField, QgsFields, _filtered
from ._enums import Named, Qgis, QgsUnitTypes, QgsWkbTypes
from ._expression import QgsExpression, QgsExpressionContext, QgsExpressionContextUtils
from ._geometry import QgsGeometry, QgsPointXY, QgsRectangle
from ._layers import QgsFeatureSink, QgsMapLayer, QgsRasterLayer, QgsVectorLayer, _Source
from ._misc import QgsFeedback, QgsMessageLog, QgsTask
from ._project import QgsMapLayerStore, QgsProject, QgsVectorFileWriter, _held
from ._style import QgsProperty


class QgsProcessingException(Exception):
    pass


class QgsProcessing:
    TEMPORARY_OUTPUT = 'TEMPORARY_OUTPUT'


scoped(QgsProcessing, 'SourceType', TypeMapLayer=-2, TypeVectorAnyGeometry=-1, TypeVectorPoint=0, TypeVectorLine=1, TypeVectorPolygon=2, TypeRaster=3,
       TypeFile=4, TypeVector=5, TypeMesh=6, TypePlugin=7, TypePointCloud=8, TypeAnnotation=9, TypeVectorTile=10, TypeTiledScene=11)


# Settings of a run


class QgsProcessingFeedback(QgsFeedback):
    """Keeps the messages; the page's algorithm window shows them as they come."""

    def __init__(self, logFeedback=True):
        super().__init__(None)
        self._log, self._html = [], []

    def _say(self, kind, text):
        self._log.append(str(text))
        self._html.append((kind, str(text)))
        show = self.__dict__.get('_show')
        if show:
            show(kind, str(text))

    def setProgressText(self, t):
        self._say('step', t)

    def pushInfo(self, t):
        self._say('info', t)

    def pushDebugInfo(self, t):
        self._say('debug', t)

    def pushConsoleInfo(self, t):
        self._say('console', t)

    def pushCommandInfo(self, t):
        self._say('command', t)

    def pushWarning(self, t):
        self._say('warning', t)

    def pushFormattedMessage(self, html, text):
        self._say('info', text)

    def pushVersionInfo(self, *_):
        self._say('info', f'QGIS version: {Qgis.version()} (browser)')

    def reportError(self, t, fatalError=False):
        self._say('error', t)
        QgsMessageLog.logMessage(str(t), 'Processing', Qgis.MessageLevel.Critical)

    def textLog(self):
        return '\n'.join(self._log)

    def htmlLog(self):
        from html import escape

        return ''.join(f'<p class="{k}">{escape(t)}</p>' for k, t in self._html)


class QgsProcessingMultiStepFeedback(QgsProcessingFeedback):
    def __init__(self, steps, feedback):
        super().__init__(False)
        self._n, self._to, self._at = steps, feedback, 0
        self.progressChanged.connect(self._pass)
        if feedback is not None:
            feedback.canceled.connect(self.cancel)

    def _pass(self, v):
        if self._to is not None and self._n:
            self._to.setProgress(100.0 * self._at / self._n + v / self._n)

    def setCurrentStep(self, i):
        self._at = i
        self._pass(0)

    def setSteps(self, n):
        self._n = n

    def isCanceled(self):
        return self._stop or (self._to is not None and self._to.isCanceled())

    def _say(self, kind, text):
        super()._say(kind, text)
        if self._to is not None:
            self._to._say(kind, text)


class QgsProcessingLayerPostProcessorInterface(Checked):
    def postProcessLayer(self, layer, context, feedback):
        raise NotImplementedError


class QgsProcessingContext(Checked):
    class LayerDetails:
        def __init__(self, name='', project=None, outputName='', *_):
            self.name, self.project, self.outputName, self.forceName, self.groupName, self.layerSortKey, self._post = (
                name, project, outputName, False, '', 0, None)

        def postProcessor(self):
            return self._post

        def setPostProcessor(self, p):
            self._post = p

        def setOutputLayerName(self, layer):
            if self.name:
                layer.setName(self.name)

    def __init__(self):
        self._store, self._project, self._load, self._x = QgsMapLayerStore(), None, {}, QgsExpressionContext()
        self._feedback, self._check, self._flags, self._folder, self._results = None, 0, 0, '', {}

    def project(self):
        return self._project

    def setProject(self, p):
        self._project = p
        if p is not None and not self._x.scopeCount():
            self._x = p.createExpressionContext()

    def temporaryLayerStore(self):
        return self._store

    def getMapLayer(self, i):
        return QgsProcessingUtils.mapLayerFromString(i, self)

    def takeResultLayer(self, i):
        return self._store._layers.pop(i, None)

    def layersToLoadOnCompletion(self):
        return self._load

    def setLayersToLoadOnCompletion(self, d):
        self._load = dict(d)

    def addLayerToLoadOnCompletion(self, i, details):
        self._load[i] = details

    def layerToLoadOnCompletionDetails(self, i):
        return self._load.setdefault(i, QgsProcessingContext.LayerDetails())

    def willLoadLayerOnCompletion(self, i):
        return i in self._load

    def expressionContext(self):
        return self._x

    def setExpressionContext(self, x):
        self._x = x

    def feedback(self):
        return self._feedback

    def setFeedback(self, f):
        self._feedback = f

    def invalidGeometryCheck(self):
        return self._check

    def setInvalidGeometryCheck(self, c):
        self._check = c

    def transformContext(self):
        return QgsCoordinateTransformContext()

    def ellipsoid(self):
        return self._project.ellipsoid() if self._project else 'NONE'

    def distanceUnit(self):
        return self._project.distanceUnits() if self._project else Qgis.DistanceUnit.Unknown

    def areaUnit(self):
        return self._project.areaUnits() if self._project else Qgis.AreaUnit.Unknown

    def temporaryFolder(self):
        return self._folder

    def setTemporaryFolder(self, f):
        self._folder = f

    def flags(self):
        return self._flags

    def _quiet(self, *_):
        pass

    setFlags = setTransformContext = setEllipsoid = setDistanceUnit = setAreaUnit = setDefaultEncoding = setLogLevel = _quiet
    setInvalidGeometryCallback = setTransformErrorCallback = setPreferredVectorFormat = setPreferredRasterFormat = _quiet

    def preferredVectorFormat(self):
        return 'gpkg'

    def preferredRasterFormat(self):
        return 'tif'

    def defaultEncoding(self):
        return 'UTF-8'


# What an algorithm takes and gives

_NO = object()


class QgsProcessingParameterDefinition(Checked):
    _type, _order = '', ()

    def __init__(self, name='', description='', defaultValue=None, optional=False, *_, **__):
        self._name, self._text, self._default = name, description, defaultValue
        self._flags, self._meta, self._help, self._dynamic, self._alg = 16 if optional else 0, {}, '', False, None
        self._gui = None

    def type(self):
        return self._type

    def name(self):
        return self._name

    def setName(self, v):
        self._name = v

    def description(self):
        return self._text

    def setDescription(self, v):
        self._text = v

    def help(self):  # noqa: A003
        return self._help

    def setHelp(self, v):
        self._help = v

    def defaultValue(self):
        return self._default

    def setDefaultValue(self, v):
        self._default = v

    def guiDefaultValueOverride(self):
        return self._gui

    def setGuiDefaultValueOverride(self, v):
        self._gui = v

    def defaultGuiValue(self):
        return self._gui if self._gui is not None else self._default

    def flags(self):
        return QgsProcessingParameterDefinition.Flag(self._flags)

    def setFlags(self, f):
        self._flags = int(f)

    def metadata(self):
        return self._meta

    def setMetadata(self, m):
        self._meta = m

    def isDestination(self):
        return isinstance(self, QgsProcessingDestinationParameter)

    def isDynamic(self):
        return self._dynamic

    def setIsDynamic(self, v):
        self._dynamic = v

    def dynamicPropertyDefinition(self):
        return None

    def setDynamicPropertyDefinition(self, *_):
        pass

    setDynamicLayerParameterName = setAdditionalExpressionContextVariables = setDynamicPropertyDefinition

    def dependsOnOtherParameters(self):
        p = self.__dict__.get('_parent')
        return [p] if p else []

    def algorithm(self):
        return self._alg

    def provider(self):
        return self._alg.provider() if self._alg else None

    def valueAsPythonString(self, v, context=None):
        return repr(v)

    def toolTip(self):
        return self._help or self._text

    def clone(self):
        import copy

        return copy.copy(self)

    def _empty(self, v):
        return v is None or v == NULL or v == ''

    def checkValueIsAcceptable(self, v, context=None):
        if self._empty(v):
            return bool(self._flags & 16)
        return isinstance(v, QgsProperty) or self._fits(v)

    def _fits(self, v):
        return True


scoped(QgsProcessingParameterDefinition, 'Flag', FlagAdvanced=2, FlagHidden=4, FlagOptional=16, FlagIsModelOutput=32, flag=True)


class QgsProcessingDestinationParameter(QgsProcessingParameterDefinition):
    def __init__(self, name='', description='', defaultValue=None, optional=False, createByDefault=True, *_, **__):
        super().__init__(name, description, defaultValue, optional)
        self._make = createByDefault

    def createByDefault(self):
        return self._make

    def setCreateByDefault(self, v):
        self._make = v

    def supportsNonFileBasedOutput(self):
        return isinstance(self, QgsProcessingParameterFeatureSink)

    def setSupportsNonFileBasedOutput(self, *_):
        pass

    _ext = ''

    def defaultFileExtension(self):
        return self._ext

    def generateTemporaryDestination(self, context=None):
        return QgsProcessingUtils.generateTempFilename(self._name + ('.' + self.defaultFileExtension() if self.defaultFileExtension() else ''))

    def _output(self):
        return None


def _param(name, type_name, args, base=QgsProcessingParameterDefinition, fits=None, **more):
    """A parameter class: `args` are its constructor's arguments with their defaults, in QGIS's order."""
    keys = list(args)
    own = [k for k in keys if k not in ('defaultValue', 'optional', 'createByDefault', 'parentLayerParameterName')]

    def __init__(self, name='', description='', *a, **kw):  # noqa: A002
        got = dict(args)
        got.update(zip(keys, a))
        for k, v in kw.items():
            if k not in got:
                raise TypeError(f"'{k}' is an unknown keyword argument")
            got[k] = v
        base.__init__(self, name, description, got.get('defaultValue'), bool(got.get('optional', False)), *(
            [got['createByDefault']] if 'createByDefault' in got else []))
        self._v = {k: got[k] for k in own}
        self._parent = got.get('parentLayerParameterName', '')

    def reader(k):
        return lambda self: self._v[k]

    def writer(k):
        return lambda self, v: self._v.__setitem__(k, v)

    body = {'__init__': __init__, '_type': type_name, '__module__': __name__, 'typeName': staticmethod(lambda: type_name)}
    for k in own:
        body[k] = reader(k)
        body['set' + k[0].upper() + k[1:]] = writer(k)
    if 'parentLayerParameterName' in args:
        body['parentLayerParameterName'] = lambda self: self._parent
        body['setParentLayerParameterName'] = lambda self, v: setattr(self, '_parent', v)
    if fits:
        body['_fits'] = fits
    body.update(more)
    return type(name, (base,), body)


def _is_number(v):
    try:
        float(v)
        return not isinstance(v, bool)
    except (TypeError, ValueError):
        return False


def _in_range(self, v):
    return _is_number(v) and (self._v['minValue'] is None or float(v) >= self._v['minValue']) and (
        self._v['maxValue'] is None or float(v) <= self._v['maxValue'])


_NUM = dict(type=0, defaultValue=None, optional=False, minValue=None, maxValue=None)
QgsProcessingParameterNumber = _param('QgsProcessingParameterNumber', 'number', _NUM, fits=_in_range)
QgsProcessingParameterNumber.dataType = lambda self: QgsProcessingParameterNumber.Type(int(self._v['type']))
QgsProcessingParameterNumber.setDataType = lambda self, t: self._v.__setitem__('type', t)
QgsProcessingParameterNumber.minimum = lambda self: self._v['minValue'] if self._v['minValue'] is not None else -1.7976931348623157e308
QgsProcessingParameterNumber.maximum = lambda self: self._v['maxValue'] if self._v['maxValue'] is not None else 1.7976931348623157e308
QgsProcessingParameterNumber.setMinimum = lambda self, v: self._v.__setitem__('minValue', v)
QgsProcessingParameterNumber.setMaximum = lambda self, v: self._v.__setitem__('maxValue', v)
QgsProcessingParameterNumber.type = lambda self: self._type
scoped(QgsProcessingParameterNumber, 'Type', Integer=0, Double=1)
for _n, _t, _a in (('QgsProcessingParameterDistance', 'distance', dict(defaultValue=None, parentParameterName='', optional=False, minValue=None,
                                                                       maxValue=None)),
                   ('QgsProcessingParameterDuration', 'duration', _NUM), ('QgsProcessingParameterScale', 'scale', dict(defaultValue=None, optional=False)),
                   ('QgsProcessingParameterArea', 'area', dict(defaultValue=None, parentParameterName='', optional=False, minValue=None, maxValue=None))):
    def _make(kind=_t, given=_a):
        def __init__(self, name='', description='', *a, **kw):  # noqa: A002
            got = dict(given)
            got.update(zip(given, a))
            got.update(kw)
            QgsProcessingParameterNumber.__init__(self, name, description, got.get('type', 1), got['defaultValue'], got['optional'], got.get('minValue'),
                                                  got.get('maxValue'))
            self._v['parentParameterName'] = got.get('parentParameterName', '')
            self._v['defaultUnit'] = QgsUnitTypes.DistanceUnit.DistanceUnknownUnit if kind == 'distance' else 0

        def simple(k):
            return (lambda self: self._v[k]), (lambda self, v: self._v.__setitem__(k, v))

        g, s = simple('parentParameterName')
        du, sdu = simple('defaultUnit')
        return dict(__init__=__init__, _type=kind, parentParameterName=g, setParentParameterName=s, defaultUnit=du, setDefaultUnit=sdu,
                    dependsOnOtherParameters=lambda self: [self._v['parentParameterName']] if self._v['parentParameterName'] else [])
    globals()[_n] = type(_n, (QgsProcessingParameterNumber,), _make())
QgsProcessingParameterRange = _param('QgsProcessingParameterRange', 'range', dict(type=0, defaultValue=None, optional=False))
QgsProcessingParameterBoolean = _param('QgsProcessingParameterBoolean', 'boolean', dict(defaultValue=None, optional=False))
QgsProcessingParameterString = _param('QgsProcessingParameterString', 'string', dict(defaultValue=None, multiLine=False, optional=False))
QgsProcessingParameterString.checkValueIsAcceptable = lambda self, v, context=None: v not in (None, '') and v != NULL or bool(self._flags & 16)


def _enum_fits(self, v):
    n = len(self._v['options'])
    many = v if isinstance(v, (list, tuple)) else [v] if not (isinstance(v, str) and self._v['allowMultiple']) else v.split(',')
    if len(many) > 1 and not self._v['allowMultiple']:
        return False
    if self._v['usesStaticStrings']:
        return all(x in self._v['options'] for x in many)
    return bool(many) and all(_is_number(x) and 0 <= int(float(x)) < n for x in many) or bool(self._flags & 16)


QgsProcessingParameterEnum = _param('QgsProcessingParameterEnum', 'enum', dict(options=[], allowMultiple=False, defaultValue=None, optional=False,
                                                                                usesStaticStrings=False), fits=_enum_fits)
QgsProcessingParameterField = _param('QgsProcessingParameterField', 'field', dict(
    defaultValue=None, parentLayerParameterName='', type=-1, allowMultiple=False, optional=False, defaultToAllFields=False))
QgsProcessingParameterField.dataType = lambda self: QgsProcessingParameterField.DataType(int(self._v['type']))
QgsProcessingParameterField.setDataType = lambda self, t: self._v.__setitem__('type', t)
QgsProcessingParameterField.type = lambda self: self._type
scoped(QgsProcessingParameterField, 'DataType', Any=-1, Numeric=0, String=1, DateTime=2, DateBinary=3, Boolean=4)
QgsProcessingParameterFile = _param('QgsProcessingParameterFile', 'file', dict(behavior=0, extension='', defaultValue=None, optional=False, fileFilter=''),
                                    fits=lambda self, v: isinstance(v, str))
scoped(QgsProcessingParameterFile, 'Behavior', File=0, Folder=1)
QgsProcessingParameterCrs = _param('QgsProcessingParameterCrs', 'crs', dict(defaultValue=None, optional=False))
QgsProcessingParameterExtent = _param('QgsProcessingParameterExtent', 'extent', dict(defaultValue=None, optional=False))
QgsProcessingParameterPoint = _param('QgsProcessingParameterPoint', 'point', dict(defaultValue=None, optional=False))
QgsProcessingParameterGeometry = _param('QgsProcessingParameterGeometry', 'geometry', dict(defaultValue=None, optional=False, geometryTypes=[],
                                                                                           allowMultipart=True))
QgsProcessingParameterColor = _param('QgsProcessingParameterColor', 'color', dict(defaultValue=None, opacityEnabled=True, optional=False))
QgsProcessingParameterExpression = _param('QgsProcessingParameterExpression', 'expression', dict(
    defaultValue=None, parentLayerParameterName='', optional=False, type=0))
QgsProcessingParameterExpression.type = lambda self: self._type
QgsProcessingParameterDateTime = _param('QgsProcessingParameterDateTime', 'datetime', dict(type=0, defaultValue=None, optional=False, minValue=None,
                                                                                         maxValue=None))
QgsProcessingParameterDateTime.dataType = lambda self: QgsProcessingParameterDateTime.Type(int(self._v['type']))
QgsProcessingParameterDateTime.type = lambda self: self._type
scoped(QgsProcessingParameterDateTime, 'Type', DateTime=0, Date=1, Time=2)
QgsProcessingParameterMatrix = _param('QgsProcessingParameterMatrix', 'matrix', dict(numberRows=3, hasFixedNumberRows=False, headers=[],
                                                                                    defaultValue=None, optional=False))
QgsProcessingParameterBand = _param('QgsProcessingParameterBand', 'band', dict(defaultValue=None, parentLayerParameterName='', optional=False,
                                                                                allowMultiple=False))
QgsProcessingParameterAuthConfig = _param('QgsProcessingParameterAuthConfig', 'authcfg', dict(defaultValue=None, optional=False))
QgsProcessingParameterCoordinateOperation = _param('QgsProcessingParameterCoordinateOperation', 'coordinateoperation', dict(
    defaultValue=None, sourceCrsParameterName='', destinationCrsParameterName='', staticSourceCrs=None, staticDestinationCrs=None, optional=False))
QgsProcessingParameterFieldMapping = _param('QgsProcessingParameterFieldMapping', 'fields_mapping', dict(parentLayerParameterName='', optional=False))
QgsProcessingParameterAggregate = _param('QgsProcessingParameterAggregate', 'aggregates', dict(parentLayerParameterName='', optional=False))
QgsProcessingParameterProviderConnection = _param('QgsProcessingParameterProviderConnection', 'providerconnection', dict(provider='', defaultValue=None,
                                                                                                                       optional=False))
QgsProcessingParameterDatabaseSchema = _param('QgsProcessingParameterDatabaseSchema', 'databaseschema', dict(
    connectionParameterName='', defaultValue=None, optional=False))
QgsProcessingParameterDatabaseTable = _param('QgsProcessingParameterDatabaseTable', 'databasetable', dict(
    connectionParameterName='', schemaParameterName='', defaultValue=None, optional=False, allowNewTableNames=False))
QgsProcessingParameterLayout = _param('QgsProcessingParameterLayout', 'layout', dict(defaultValue=None, optional=False))
QgsProcessingParameterMapTheme = _param('QgsProcessingParameterMapTheme', 'maptheme', dict(defaultValue=None, optional=False))


def _layer_fits(self, v):
    return isinstance(v, (str, QgsMapLayer, QgsProcessingFeatureSourceDefinition)) or v is None


QgsProcessingParameterFeatureSource = _param('QgsProcessingParameterFeatureSource', 'source', dict(types=[], defaultValue=None, optional=False),
                                             fits=_layer_fits)
QgsProcessingParameterVectorLayer = _param('QgsProcessingParameterVectorLayer', 'vector', dict(types=[], defaultValue=None, optional=False),
                                           fits=_layer_fits)
QgsProcessingParameterMapLayer = _param('QgsProcessingParameterMapLayer', 'layer', dict(defaultValue=None, optional=False, types=[]), fits=_layer_fits)
for _c in (QgsProcessingParameterFeatureSource, QgsProcessingParameterVectorLayer, QgsProcessingParameterMapLayer):
    _c.dataTypes, _c.setDataTypes = _c.types, _c.setTypes
QgsProcessingParameterRasterLayer = _param('QgsProcessingParameterRasterLayer', 'raster', dict(defaultValue=None, optional=False), fits=_layer_fits)
QgsProcessingParameterMeshLayer = _param('QgsProcessingParameterMeshLayer', 'mesh', dict(defaultValue=None, optional=False))
QgsProcessingParameterPointCloudLayer = _param('QgsProcessingParameterPointCloudLayer', 'pointcloud', dict(defaultValue=None, optional=False))
QgsProcessingParameterMultipleLayers = _param('QgsProcessingParameterMultipleLayers', 'multilayer', dict(
    layerType=-1, defaultValue=None, optional=False, minimumNumberInputs=0), fits=lambda self, v: len(v if isinstance(v, (list, tuple)) else [v]) >= max(
        self._v['minimumNumberInputs'], 0))


def _sink_output(self):
    kind = {'sink': QgsProcessingOutputVectorLayer, 'vectorDestination': QgsProcessingOutputVectorLayer, 'rasterDestination': QgsProcessingOutputRasterLayer,
            'folderDestination': QgsProcessingOutputFolder}.get(self._type)
    if kind is None:
        return (QgsProcessingOutputHtml if self.defaultFileExtension() in ('html', 'htm') else QgsProcessingOutputFile)(self._name, self._text)
    if kind is QgsProcessingOutputVectorLayer:
        return kind(self._name, self._text, self._v['type'])
    return kind(self._name, self._text)


_D = QgsProcessingDestinationParameter
QgsProcessingParameterFeatureSink = _param('QgsProcessingParameterFeatureSink', 'sink', dict(
    type=-1, defaultValue=None, optional=False, createByDefault=True, supportsAppend=False), _D, _output=_sink_output, _ext='gpkg')
QgsProcessingParameterVectorDestination = _param('QgsProcessingParameterVectorDestination', 'vectorDestination', dict(
    type=-1, defaultValue=None, optional=False, createByDefault=True), _D, _output=_sink_output, _ext='gpkg')
for _c in (QgsProcessingParameterFeatureSink, QgsProcessingParameterVectorDestination):
    _c.dataType = lambda self: self._v['type']
    _c.type = lambda self: self._type
QgsProcessingParameterRasterDestination = _param('QgsProcessingParameterRasterDestination', 'rasterDestination', dict(
    defaultValue=None, optional=False, createByDefault=True), _D, _output=_sink_output, _ext='tif')
QgsProcessingParameterFileDestination = _param('QgsProcessingParameterFileDestination', 'fileDestination', dict(
    fileFilter='', defaultValue=None, optional=False, createByDefault=True), _D, _output=_sink_output)
QgsProcessingParameterFileDestination.defaultFileExtension = lambda self: (re.findall(r'\*\.(\w+)', self._v['fileFilter'] or '') or ['file'])[0]
QgsProcessingParameterFolderDestination = _param('QgsProcessingParameterFolderDestination', 'folderDestination', dict(
    defaultValue=None, optional=False, createByDefault=True), _D, _output=_sink_output)


class QgsProcessingOutputDefinition(Checked):
    _type = ''

    def __init__(self, name='', description='', *a, **kw):
        self._name, self._text, self._more, self._auto = name, description, a or tuple(kw.values()), False

    def name(self):
        return self._name

    def description(self):
        return self._text

    def setDescription(self, v):
        self._text = v

    def type(self):
        return self._type

    def dataType(self):
        return self._more[0] if self._more else -1

    def autoCreated(self):
        return self._auto


for _n, _t in dict(VectorLayer='outputVector', RasterLayer='outputRaster', MultipleLayers='outputMultilayer', MapLayer='outputLayer', Html='outputHtml',
                   Number='outputNumber', String='outputString', Boolean='outputBoolean', Folder='outputFolder', File='outputFile',
                   PointCloudLayer='outputPointCloud', VectorTileLayer='outputVectorTile', Variant='outputVariant').items():
    globals()['QgsProcessingOutput' + _n] = type('QgsProcessingOutput' + _n, (QgsProcessingOutputDefinition,), {
        '_type': _t, '__module__': __name__, 'typeName': staticmethod(lambda _t=_t: _t)})


class QgsProcessingFeatureSourceDefinition(Checked):
    def __init__(self, source='', selectedFeaturesOnly=False, featureLimit=-1, flags=0, geometryCheck=0, filterExpression=''):
        self.source = source if isinstance(source, QgsProperty) else QgsProperty.fromValue(source)
        self.selectedFeaturesOnly, self.featureLimit, self.flags = selectedFeaturesOnly, featureLimit, flags
        self.geometryCheck, self.filterExpression = geometryCheck, filterExpression


class QgsProcessingOutputLayerDefinition(Checked):
    def __init__(self, sink='', destinationProject=None, *_):
        self.sink = sink if isinstance(sink, QgsProperty) else QgsProperty.fromValue(sink)
        self.destinationProject, self.destinationName, self.createOptions, self.remappingDefinition = destinationProject, '', {}, None

    def setRemappingDefinition(self, d):
        self.remappingDefinition = d

    def useRemapping(self):
        return self.remappingDefinition is not None


class QgsProcessingFeatureSource(_Source):
    """A layer's rows as an algorithm reads them, with the run's rule for broken shapes."""
    FlagSkipGeometryValidityChecks = 2

    def __init__(self, layer, context, own=False, limit=-1, selected=False, check=None, filterExpression=''):
        self._l, self._c, self._n, self._sel, self._check, self._f = layer, context, limit, selected, check, filterExpression

    def getFeatures(self, request=None, flags=0):
        q = QgsFeatureRequest(request) if request is not None else QgsFeatureRequest()
        if self._f:
            q.combineFilterExpression(self._f)
        rows = self._l.getSelectedFeatures(q) if self._sel else self._l.getFeatures(q)
        check = int(self._c.invalidGeometryCheck() if self._check is None and self._c else self._check or 0)
        n = 0
        for f in rows:
            if 0 <= self._n <= n:
                return
            if check and not int(flags) & 2 and f.hasGeometry() and not f.geometry().isGeosValid():
                if check == 1:
                    if self._c and self._c.feedback():
                        self._c.feedback().reportError(f'Feature ({f.id()}) from “{self.sourceName()}” has invalid geometry and has been skipped.')
                    continue
                raise QgsProcessingException(f'Feature ({f.id()}) from “{self.sourceName()}” has invalid geometry. Please fix the geometry or change the '
                                             '“Invalid features filtering” option for this input or globally in Processing settings.')
            n += 1
            yield f

    def featureCount(self):
        n = self._l.selectedFeatureCount() if self._sel else self._l.featureCount()
        if self._f:
            n = sum(1 for _ in self.getFeatures(QgsFeatureRequest().setFlags(1), 2))
        return min(n, self._n) if self._n >= 0 else n

    def fields(self):
        return self._l.fields()

    def wkbType(self):
        return self._l.wkbType()

    def sourceCrs(self):
        return self._l.crs()

    crs = sourceCrs

    def sourceExtent(self):
        return self._l.boundingBoxOfSelected() if self._sel else self._l.extent()

    extent = sourceExtent

    def sourceName(self):
        return self._l.name()

    name = sourceName

    def createExpressionContextScope(self):
        return QgsExpressionContextUtils.layerScope(self._l)

    def invalidGeometryCheck(self):
        return self._check or 0

    def setInvalidGeometryCheck(self, c):
        self._check = c

    def minimumValue(self, i):
        return min((f._a[i] for f in self.getFeatures(None, 2) if f._a[i] != NULL), default=NULL)

    def maximumValue(self, i):
        return max((f._a[i] for f in self.getFeatures(None, 2) if f._a[i] != NULL), default=NULL)


class QgsProcessingFeatureSink(QgsFeatureSink):
    """Where an algorithm writes its rows: a layer in memory, saved to a file at the end if one was named."""

    def __init__(self, layer, path='', driver='GPKG'):
        self._layer, self._path, self._driver, self._saved = layer, path, driver, False

    def addFeature(self, f, *_):
        return self._layer._store.add([f])[0]

    def addFeatures(self, fs, *_):
        return self._layer._store.add(fs)[0]

    def finalize(self):
        if self._path and not self._saved:
            self._saved = True
            QgsVectorFileWriter._write(self._layer, self._path, self._driver)

    def flushBuffer(self):
        return True

    def lastError(self):
        return self._layer._store.error

    def __del__(self):
        try:
            self.finalize()
        except Exception:
            _host.report()


class QgsProcessingUtils:
    _tmp = '/tmp/processing'

    @staticmethod
    def tempFolder(*_):
        os.makedirs(QgsProcessingUtils._tmp, exist_ok=True)
        return QgsProcessingUtils._tmp

    @staticmethod
    def generateTempFilename(name, *_):
        d = os.path.join(QgsProcessingUtils.tempFolder(), uuid.uuid4().hex)
        os.makedirs(d, exist_ok=True)
        return os.path.join(d, name)

    @staticmethod
    def mapLayerFromString(text, context, allowLoadingNewLayers=True, *_):
        if not text:
            return None
        for store in (context.project(), context.temporaryLayerStore()):
            if store is not None:
                got = store.mapLayer(text) or next((x for x in store.layers() if x.name() == text or x.source() == text), None)
                if got is not None:
                    return got
        if not allowLoadingNewLayers:
            return None
        path = str(text).split('|')[0]
        kinds = (QgsRasterLayer, QgsVectorLayer) if path.lower().endswith(('.tif', '.tiff', '.asc', '.img', '.vrt', '.dem')) else (QgsVectorLayer,)
        if os.path.exists(path) or text.startswith('memory:'):
            for k in kinds:
                lay = k(text, os.path.splitext(os.path.basename(path))[0], *(('memory',) if text.startswith('memory:') else ()))
                if lay.isValid():
                    context.temporaryLayerStore().addMapLayer(lay)
                    return lay
        return None

    @staticmethod
    def compatibleLayers(project, *_):
        return sorted(project.layers(), key=lambda x: x.name().lower())

    @staticmethod
    def compatibleVectorLayers(project, types=(), *_):
        want = {int(t) for t in types}
        return [x for x in QgsProcessingUtils.compatibleLayers(project) if isinstance(x, QgsVectorLayer) and (
            not want or 5 in want or int(x.geometryType()) in want or -1 in want and x.isSpatial())]

    @staticmethod
    def compatibleRasterLayers(project, *_):
        return [x for x in QgsProcessingUtils.compatibleLayers(project) if isinstance(x, QgsRasterLayer)]

    @staticmethod
    def variantToSource(v, context, fallback=None):
        return _source(v, context)

    @staticmethod
    def createFeatureSink(destination, context, fields, wkb, crs, *_):
        return _sink(destination, context, fields, wkb, crs)

    @staticmethod
    def combineFields(a, b, prefix=''):
        out = QgsFields(a)
        used = {f.name().lower() for f in a}
        for f in b:
            f = QgsField(f)
            base = prefix + f.name()
            n, i = base, 2
            while n.lower() in used:
                n, i = f'{base}_{i}', i + 1
            f.setName(n)
            used.add(n.lower())
            out.append(f)
        return out

    @staticmethod
    def fieldNamesToIndices(names, fields):
        return [i for i in (fields.lookupField(n) for n in names) if i >= 0] if names else list(range(len(fields)))

    @staticmethod
    def indicesToFields(ids, fields):
        out = QgsFields()
        for i in ids:
            out.append(fields.at(i))
        return out

    @staticmethod
    def combineLayerExtents(layers, crs, *_):
        r = QgsRectangle()
        for x in layers:
            r.combineExtentWith(QgsCoordinateTransform(x.crs(), crs).transformBoundingBox(x.extent()) if crs.isValid() else x.extent())
        return r

    @staticmethod
    def generateIteratingDestination(d, i, *_):
        return f'{d}_{i}' if isinstance(d, str) else d

    @staticmethod
    def normalizeLayerSource(s):
        return s.replace('\\', '/').replace('"', "'").strip()

    @staticmethod
    def stringToPythonLiteral(s):
        return repr(s)

    @staticmethod
    def formatHelpMapAsHtml(m, alg):
        out = f"<h2>{alg.displayName()}</h2>" + ''.join(f'<h3>{t}</h3><p>{m[k]}</p>' for k, t in (('ALG_DESC', 'Description'),) if m.get(k))
        return out + ''.join(f'<h3>{p.description()}</h3><p>{m[p.name()]}</p>' for p in alg.parameterDefinitions() if m.get(p.name()))

    @staticmethod
    def convertToCompatibleFormat(layer, selectedFeaturesOnly, baseName, compatibleFormats, preferredFormat, context, feedback, *_):
        path = layer.source().split('|')[0]
        if not selectedFeaturesOnly and any(path.lower().endswith('.' + f.lower()) for f in compatibleFormats) and os.path.exists(path):
            return path
        o = QgsVectorFileWriter.SaveVectorOptions()
        o.driverName, o.onlySelectedFeatures = QgsVectorFileWriter.driverForExtension(preferredFormat), selectedFeaturesOnly
        return QgsVectorFileWriter._save(layer, QgsProcessingUtils.generateTempFilename(f'{baseName}.{preferredFormat}'), o)[2]


# Reading an algorithm's parameters


def _given(alg_or_def, params, name=None):
    d = alg_or_def
    v = params.get(d.name()) if d is not None else None
    if v is None and d is not None and d.name() not in params:
        v = d.defaultValue()
    return v


def _fixed(v, context, default=None):
    if isinstance(v, QgsProperty):
        return v.value(context.expressionContext(), default)[0]
    return v


def _source(v, context):
    limit, selected, check, only = -1, False, None, ''
    if isinstance(v, QgsProcessingFeatureSourceDefinition):
        limit, selected, only = v.featureLimit, v.selectedFeaturesOnly, v.filterExpression
        if int(v.flags) & 1:
            check = int(v.geometryCheck)
        v = v.source
    v = _fixed(v, context)
    lay = v if isinstance(v, QgsVectorLayer) else QgsProcessingUtils.mapLayerFromString(str(v), context) if v is not None and v != '' else None
    return QgsProcessingFeatureSource(lay, context, False, limit, selected, check, only) if isinstance(lay, QgsVectorLayer) else None


def _sink(dest, context, fields, wkb, crs, name='', title=''):
    project, called = None, ''
    if isinstance(dest, QgsProcessingOutputLayerDefinition):
        project, called, dest = dest.destinationProject, dest.destinationName, dest.sink
    dest = _fixed(dest, context)
    if dest is None or dest == '':
        return None, ''
    dest = str(dest)
    crs = QgsCoordinateReferenceSystem(crs)
    if dest in ('memory:', QgsProcessing.TEMPORARY_OUTPUT) or dest.startswith('memory:'):
        lay = _held(dest[7:] or called or title or 'output', QgsFields(fields), wkb, crs)
        lay.setName(dest[7:] if dest.startswith('memory:') and dest[7:] else called or title or 'output')
        context.temporaryLayerStore().addMapLayer(lay)
        if project is not None:
            context.addLayerToLoadOnCompletion(lay.id(), QgsProcessingContext.LayerDetails(called or lay.name(), project, name))
        return QgsProcessingFeatureSink(lay), lay.id()
    path = dest[4:] if dest.startswith('ogr:') else dest
    m = re.match(r"dbname='([^']+)'", path)
    path = m[1] if m else path
    ext = os.path.splitext(path)[1].lstrip('.')
    if not ext:
        path, ext = path + '.gpkg', 'gpkg'
    driver = QgsVectorFileWriter.driverForExtension(ext)
    if not driver:
        raise QgsProcessingException(f'Could not create layer {path}: no driver for .{ext} files')
    lay = _held(path, QgsFields(fields), wkb, crs)
    if project is not None:
        context.addLayerToLoadOnCompletion(path, QgsProcessingContext.LayerDetails(called or title, project, name))
    return QgsProcessingFeatureSink(lay, path, driver), path


class QgsProcessingParameters:
    """The parameter reading rules, by definition."""

    @staticmethod
    def isDynamic(params, name):
        v = params.get(name)
        return isinstance(v, QgsProperty) and v.propertyType() != 1

    @staticmethod
    def _v(d, params, context):
        v = _fixed(_given(d, params), context, d.defaultValue() if d else None)
        return None if v == NULL else v

    @staticmethod
    def parameterAsString(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if isinstance(v, QgsMapLayer):
            return v.id()
        return '' if v is None else 'true' if v is True else 'false' if v is False else str(v)

    parameterAsFile = parameterAsSchema = parameterAsConnectionName = parameterAsDatabaseTableName = parameterAsString

    @staticmethod
    def parameterAsExpression(d, params, context):
        v = params.get(d.name())
        return v.asExpression() if isinstance(v, QgsProperty) else QgsProcessingParameters.parameterAsString(d, params, context)

    @staticmethod
    def parameterAsDouble(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if _is_number(v):
            return float(v)
        return float(d.defaultValue()) if d is not None and _is_number(d.defaultValue()) else 0.0

    @staticmethod
    def parameterAsInt(d, params, context):
        v = QgsProcessingParameters.parameterAsDouble(d, params, context)
        return int(v + 0.5) if v >= 0 else -int(-v + 0.5)

    @staticmethod
    def parameterAsBool(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return v.strip().lower() not in ('', '0', 'false', 'no') if isinstance(v, str) else bool(v)

    parameterAsBoolean = parameterAsBool

    @staticmethod
    def parameterAsEnum(d, params, context):
        v = QgsProcessingParameters.parameterAsInt(d, params, context)
        n = len(d.options())
        return v if 0 <= v < n else int(d.defaultValue() or 0)

    @staticmethod
    def parameterAsEnums(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if v is None:
            return []
        return [int(float(x)) for x in (v if isinstance(v, (list, tuple)) else str(v).split(',') if v != '' else [])]

    @staticmethod
    def parameterAsEnumString(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return d.options()[int(v)] if _is_number(v) and not d.usesStaticStrings() else str(v or '')

    @staticmethod
    def parameterAsEnumStrings(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return list(v) if isinstance(v, (list, tuple)) else [x for x in str(v or '').split(',') if x]

    @staticmethod
    def parameterAsDoubles(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return [float(x) for x in (v if isinstance(v, (list, tuple)) else str(v or '').split(';')) if _is_number(x)]

    @staticmethod
    def parameterAsInts(d, params, context):
        return [int(x) for x in QgsProcessingParameters.parameterAsDoubles(d, params, context)]

    @staticmethod
    def parameterAsRange(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return [float(x) for x in (v if isinstance(v, (list, tuple)) else str(v or '').split(','))[:2] if _is_number(x)] or [float('nan')] * 2

    @staticmethod
    def parameterAsFields(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return [str(x) for x in v] if isinstance(v, (list, tuple)) else [x for x in str(v or '').split(';') if x]

    parameterAsStrings = parameterAsFields

    @staticmethod
    def parameterAsMatrix(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        v = v if isinstance(v, (list, tuple)) else [x for x in str(v or '').split(',') if x]
        return [y for x in v for y in (x if isinstance(x, (list, tuple)) else [x])]

    @staticmethod
    def parameterAsLayer(d, params, context, *_):
        v = QgsProcessingParameters._v(d, params, context)
        if isinstance(v, QgsProcessingFeatureSourceDefinition):
            v = _fixed(v.source, context)
        return v if isinstance(v, QgsMapLayer) else QgsProcessingUtils.mapLayerFromString(str(v), context) if v else None

    @staticmethod
    def parameterAsVectorLayer(d, params, context):
        v = QgsProcessingParameters.parameterAsLayer(d, params, context)
        return v if isinstance(v, QgsVectorLayer) else None

    @staticmethod
    def parameterAsRasterLayer(d, params, context):
        v = QgsProcessingParameters.parameterAsLayer(d, params, context)
        return v if isinstance(v, QgsRasterLayer) else None

    @staticmethod
    def parameterAsLayerList(d, params, context, *_):
        v = QgsProcessingParameters._v(d, params, context)
        v = v if isinstance(v, (list, tuple)) else [v] if v else []
        got = [x if isinstance(x, QgsMapLayer) else QgsProcessingUtils.mapLayerFromString(str(_fixed(x, context)), context) for x in v]
        return [x for x in got if x is not None]

    @staticmethod
    def parameterAsFileList(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return [str(x) for x in (v if isinstance(v, (list, tuple)) else [v] if v else [])]

    @staticmethod
    def parameterAsSource(d, params, context):
        return _source(_given(d, params), context)

    @staticmethod
    def parameterAsSink(d, params, context, fields, wkb, crs, *_):
        v = params.get(d.name())
        if v is None and d.name() not in params:
            v = d.defaultValue()
        return _sink(v, context, fields, wkb, crs, d.name(), d.description())

    @staticmethod
    def parameterAsOutputLayer(d, params, context, *_):
        v = params.get(d.name(), d.defaultValue())
        project, called = None, ''
        if isinstance(v, QgsProcessingOutputLayerDefinition):
            project, called, v = v.destinationProject, v.destinationName, v.sink
        v = _fixed(v, context)
        if v in (QgsProcessing.TEMPORARY_OUTPUT, 'memory:'):
            v = d.generateTemporaryDestination(context)
        v = str(v or '')
        if v and project is not None:
            context.addLayerToLoadOnCompletion(v, QgsProcessingContext.LayerDetails(called or d.description(), project, d.name()))
        return v

    @staticmethod
    def parameterAsFileOutput(d, params, context):
        return QgsProcessingParameters.parameterAsOutputLayer(d, params, context)

    @staticmethod
    def parameterAsOutputFormat(d, params, context):
        return QgsVectorFileWriter.driverForExtension(os.path.splitext(QgsProcessingParameters.parameterAsFileOutput(d, params, context))[1])

    @staticmethod
    def parameterAsCrs(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if isinstance(v, QgsCoordinateReferenceSystem):
            return v
        if v == 'ProjectCrs':
            return context.project().crs() if context.project() else QgsCoordinateReferenceSystem()
        if isinstance(v, QgsMapLayer):
            return v.crs()
        if not v:
            return QgsCoordinateReferenceSystem()
        c = QgsCoordinateReferenceSystem(str(v))
        lay = None if c.isValid() else QgsProcessingUtils.mapLayerFromString(str(v), context)
        return lay.crs() if lay else c

    @staticmethod
    def _extent(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if isinstance(v, QgsMapLayer):
            return QgsRectangle(v.extent()), v.crs()
        if isinstance(v, QgsRectangle):
            return QgsRectangle(v), v.crs() if hasattr(v, '_ref') else QgsCoordinateReferenceSystem()
        if isinstance(v, QgsGeometry):
            return v.boundingBox(), QgsCoordinateReferenceSystem()
        m = re.fullmatch(r'\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*(?:\[(.*)\])?\s*', str(v or ''))
        if m:
            a, b, c, e = map(float, m.groups()[:4])
            return QgsRectangle(a, c, b, e), QgsCoordinateReferenceSystem(m[5]) if m[5] else QgsCoordinateReferenceSystem()
        lay = QgsProcessingUtils.mapLayerFromString(str(v), context) if v else None
        return (QgsRectangle(lay.extent()), lay.crs()) if lay else (QgsRectangle(), QgsCoordinateReferenceSystem())

    @staticmethod
    def parameterAsExtent(d, params, context, crs=None):
        r, c = QgsProcessingParameters._extent(d, params, context)
        return QgsCoordinateTransform(c, crs).transformBoundingBox(r) if crs is not None and crs.isValid() and c.isValid() and not r.isNull() else r

    @staticmethod
    def parameterAsExtentCrs(d, params, context):
        c = QgsProcessingParameters._extent(d, params, context)[1]
        return c if c.isValid() or context.project() is None else context.project().crs()

    @staticmethod
    def parameterAsExtentGeometry(d, params, context, crs=None):
        return QgsGeometry.fromRect(QgsProcessingParameters.parameterAsExtent(d, params, context, crs))

    @staticmethod
    def _point(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        if isinstance(v, QgsPointXY):
            return QgsPointXY(v), QgsCoordinateReferenceSystem()
        if isinstance(v, QgsGeometry):
            return v.centroid().asPoint(), QgsCoordinateReferenceSystem()
        m = re.fullmatch(r'\s*\(?\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*\)?\s*(?:\[(.*)\])?\s*', str(v or ''))
        return (QgsPointXY(float(m[1]), float(m[2])), QgsCoordinateReferenceSystem(m[3] or '')) if m else (QgsPointXY(), QgsCoordinateReferenceSystem())

    @staticmethod
    def parameterAsPoint(d, params, context, crs=None):
        p, c = QgsProcessingParameters._point(d, params, context)
        return QgsCoordinateTransform(c, crs).transform(p) if crs is not None and crs.isValid() and c.isValid() else p

    @staticmethod
    def parameterAsPointCrs(d, params, context):
        c = QgsProcessingParameters._point(d, params, context)[1]
        return c if c.isValid() or context.project() is None else context.project().crs()

    @staticmethod
    def parameterAsGeometry(d, params, context, *_):
        v = QgsProcessingParameters._v(d, params, context)
        return v if isinstance(v, QgsGeometry) else QgsGeometry.fromRect(v) if isinstance(v, QgsRectangle) else QgsGeometry.fromPointXY(v) if isinstance(
            v, QgsPointXY) else QgsGeometry.fromWkt(re.sub(r'^CRS=[^;]*;', '', str(v or '')))

    @staticmethod
    def parameterAsColor(d, params, context):
        return QColor(QgsProcessingParameters._v(d, params, context))

    @staticmethod
    def parameterAsDateTime(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return v if isinstance(v, QDateTime) else QDateTime(v, QTime(0, 0)) if isinstance(v, QDate) else QDateTime.fromString(str(v or ''), 1)

    @staticmethod
    def parameterAsDate(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return v if isinstance(v, QDate) else v.date() if isinstance(v, QDateTime) else QDate.fromString(str(v or ''), 1)

    @staticmethod
    def parameterAsTime(d, params, context):
        v = QgsProcessingParameters._v(d, params, context)
        return v if isinstance(v, QTime) else v.time() if isinstance(v, QDateTime) else QTime.fromString(str(v or ''), 1)


# Algorithms


class QgsProcessingAlgorithm(Checked):
    def __init__(self):
        self._defs, self._outs, self._provider, self._sinks = [], [], None, []

    # What a plugin gives

    def initAlgorithm(self, configuration=None):
        pass

    def name(self):
        raise NotImplementedError

    def displayName(self):
        return self.name()

    def group(self):
        return ''

    def groupId(self):
        return ''

    def tags(self):
        return []

    def shortHelpString(self):
        return ''

    def shortDescription(self):
        return ''

    def helpString(self):
        return ''

    def helpUrl(self):
        return ''

    def icon(self):
        return QIcon()

    def svgIconPath(self):
        return ''

    def flags(self):
        return QgsProcessingAlgorithm.Flag.FlagSupportsBatch | QgsProcessingAlgorithm.Flag.FlagCanCancel

    def createInstance(self):
        raise NotImplementedError('Error creating algorithm from createInstance()')

    def createCustomParametersWidget(self, *_):
        return None

    def canExecute(self):
        return True, ''

    def prepareAlgorithm(self, parameters, context, feedback):
        return True

    def processAlgorithm(self, parameters, context, feedback):
        raise NotImplementedError

    def postProcessAlgorithm(self, context, feedback):
        return {}

    def sinkProperties(self, *_):
        return Named()

    def validateInputCrs(self, *_):
        return True

    def supportInPlaceEdit(self, layer):
        return False

    # What it is

    def id(self):
        return f'{self._provider.id()}:{self.name()}' if self._provider else self.name()

    def provider(self):
        return self._provider

    def setProvider(self, p):
        self._provider = p

    def create(self, configuration=None):
        a = self.createInstance()
        if a is None:
            raise QgsProcessingException(f'Error creating algorithm from createInstance(): {self.name()}')
        if '_defs' not in a.__dict__:
            QgsProcessingAlgorithm.__init__(a)
        a._provider = self._provider
        a.initAlgorithm(configuration or {})
        return a

    def _ready(self):
        """This algorithm with its parameters: a plugin's own instance only gets them from `create()`."""
        if not self.__dict__.get('_defs') and not self.__dict__.get('_inited'):
            self._inited = True
            if '_defs' not in self.__dict__:
                QgsProcessingAlgorithm.__init__(self)
            self.initAlgorithm({})
        return self

    def addParameter(self, d, createOutput=True):
        if any(p.name().lower() == d.name().lower() for p in self._defs):
            return False
        d._alg = self
        self._defs.append(d)
        if createOutput and d.isDestination():
            o = d._output()
            if o is not None:
                o._auto = True
                self.addOutput(o)
        return True

    def removeParameter(self, name):
        self._defs = [p for p in self._defs if p.name() != name]
        self._outs = [o for o in self._outs if not (o._auto and o.name() == name)]

    def addOutput(self, o):
        if any(x.name().lower() == o.name().lower() for x in self._outs):
            return False
        self._outs.append(o)
        return True

    def parameterDefinitions(self):
        return list(self._defs)

    def parameterDefinition(self, name):
        return next((p for p in self._defs if p.name() == name), next((p for p in self._defs if p.name().lower() == name.lower()), None))

    def countVisibleParameters(self):
        return sum(not p._flags & 4 for p in self._defs)

    def destinationParameterDefinitions(self):
        return [p for p in self._defs if p.isDestination()]

    def outputDefinitions(self):
        return list(self._outs)

    def outputDefinition(self, name):
        return next((o for o in self._outs if o.name().lower() == name.lower()), None)

    def hasHtmlOutputs(self):
        return any(o._type == 'outputHtml' for o in self._outs)

    def checkParameterValues(self, parameters, context):
        for d in self._defs:
            v = parameters.get(d.name(), d.defaultValue())
            if d.isDestination() and d.name() not in parameters and v is None and d._flags & 16:
                continue
            if not d.checkValueIsAcceptable(v, context):
                return False, self.invalidSourceError(parameters, d.name()) if d.type() in ('source', 'vector', 'raster', 'layer') else (
                    f'Incorrect parameter value for {d.name()}')
        return True, ''

    def preprocessParameters(self, parameters):
        return parameters

    def createExpressionContext(self, parameters, context, source=None):
        x = QgsExpressionContext(context.expressionContext())
        if source is not None:
            x.appendScope(source.createExpressionContextScope())
        return x

    def invalidSourceError(self, parameters, name):
        v = parameters.get(name)
        if isinstance(v, QgsProcessingFeatureSourceDefinition):
            v = v.source.staticValue()
        v = v.name() if isinstance(v, QgsMapLayer) else v
        return f'Could not load source layer for {name}: ' + (f'{v} not found' if name in parameters and v not in (None, '') else 'no value specified for parameter'
                                                              if name in parameters or True else '')

    def invalidRasterError(self, parameters, name):
        return self.invalidSourceError(parameters, name)

    def invalidSinkError(self, parameters, name):
        v = parameters.get(name)
        return f'Could not create destination layer for {name}: ' + (str(v) if v is not None else 'no value specified for parameter')

    @staticmethod
    def writeFeatureError(sink, parameters, name):
        e = sink.lastError() if sink else ''
        return f'Could not write feature into {name}' + (f': {e}' if e else '')

    def asPythonCommand(self, parameters, context):
        return f"processing.run({self.id()!r}, {parameters!r})"

    def run(self, parameters, context, feedback, configuration=None, catchExceptions=True):
        """Runs a fresh copy, as QGIS does: (results, whether it worked)."""
        a = self.create(configuration)
        feedback = feedback or QgsProcessingFeedback()
        context._feedback = context._feedback or feedback
        try:
            if not a.prepareAlgorithm(parameters, context, feedback):
                raise QgsProcessingException('There was an error preparing the algorithm.')
            got = a.processAlgorithm(parameters, context, feedback)
            a._finish()
            more = a.postProcessAlgorithm(context, feedback)
        except QgsProcessingException as e:
            a._sinks = []
            if not catchExceptions:
                raise
            QgsMessageLog.logMessage(str(e), 'Processing', Qgis.MessageLevel.Critical)
            feedback.reportError(str(e))
            return {}, False
        return {**(got or {}), **(more or {})}, True

    def _finish(self):
        for s in self.__dict__.get('_sinks', []):
            s.finalize()
        self._sinks = []

    def parameterAsSink(self, parameters, name, context, fields, wkb=100, crs=None, *_):
        sink, dest = QgsProcessingParameters.parameterAsSink(self.parameterDefinition(name), parameters, context, fields, wkb, crs)
        if sink is not None:
            self.__dict__.setdefault('_sinks', []).append(sink)
        return sink, dest


def _reader(what):
    fn = getattr(QgsProcessingParameters, what)
    return lambda self, parameters, name, context, *a: fn(self.parameterDefinition(name) or QgsProcessingParameterDefinition(name), parameters, context, *a)


for _n in dir(QgsProcessingParameters):
    if _n.startswith('parameterAs') and _n != 'parameterAsSink':
        setattr(QgsProcessingAlgorithm, _n, _reader(_n))
scoped(QgsProcessingAlgorithm, 'Flag', FlagHideFromToolbox=2, FlagHideFromModeler=4, FlagSupportsBatch=8, FlagCanCancel=16,
       FlagRequiresMatchingCrs=32, FlagNoThreading=64, FlagDisplayNameIsLiteral=128, FlagSupportsInPlaceEdits=256, FlagKnownIssues=512,
       FlagCustomException=1024, FlagPruneModelBranchesBasedOnAlgorithmResults=2048, FlagSkipGenericModelLogging=4096,
       FlagNotAvailableInStandaloneTool=8192, FlagRequiresProject=16384, FlagDeprecated=6, flag=True)


class QgsProcessingFeatureBasedAlgorithm(QgsProcessingAlgorithm):
    """An algorithm that turns one feature into others: `processFeature` is its work."""

    def inputParameterName(self):
        return 'INPUT'

    def inputParameterDescription(self):
        return 'Input layer'

    def inputLayerTypes(self):
        return []

    def outputName(self):
        raise NotImplementedError

    def outputLayerType(self):
        return QgsProcessing.SourceType.TypeVectorAnyGeometry

    def outputWkbType(self, t):
        return t

    def outputFields(self, f):
        return f

    def outputCrs(self, c):
        return c

    def sinkFlags(self):
        return 0

    def sourceFlags(self):
        return 0

    def request(self):
        return QgsFeatureRequest()

    def initParameters(self, configuration=None):
        pass

    def processFeature(self, feature, context, feedback):
        raise NotImplementedError

    def sourceCrs(self):
        return self.__dict__.get('_src_crs', QgsCoordinateReferenceSystem())

    def initAlgorithm(self, configuration=None):
        self.addParameter(QgsProcessingParameterFeatureSource(self.inputParameterName(), self.inputParameterDescription(), self.inputLayerTypes()))
        self.initParameters(configuration or {})
        self.addParameter(QgsProcessingParameterFeatureSink('OUTPUT', self.outputName(), self.outputLayerType(), None, False, True, True))

    def processAlgorithm(self, parameters, context, feedback):
        name = self.inputParameterName()
        source = self.parameterAsSource(parameters, name, context)
        if source is None:
            raise QgsProcessingException(self.invalidSourceError(parameters, name))
        self._src_crs = source.sourceCrs()
        sink, dest = self.parameterAsSink(parameters, 'OUTPUT', context, self.outputFields(source.fields()), self.outputWkbType(source.wkbType()),
                                          self.outputCrs(source.sourceCrs()), self.sinkFlags())
        if sink is None:
            raise QgsProcessingException(self.invalidSinkError(parameters, 'OUTPUT'))
        x = self.createExpressionContext(parameters, context, source)
        context.setExpressionContext(x)
        n = source.featureCount()
        for i, f in enumerate(source.getFeatures(self.request(), self.sourceFlags())):
            if feedback.isCanceled():
                break
            x.setFeature(f)
            out = self.processFeature(f, context, feedback)
            for r in out if isinstance(out, (list, tuple)) else [out]:
                if not sink.addFeature(r):
                    raise QgsProcessingException(self.writeFeatureError(sink, parameters, 'OUTPUT'))
            feedback.setProgress(100 * (i + 1) / n if n > 0 else 0)
        return {'OUTPUT': dest}


class QgsProcessingProvider(QObject):
    algorithmsLoaded = pyqtSignal()

    def __init__(self, parent=None):
        super().__init__(parent)
        self._algs, self._loaded = {}, False

    def id(self):
        raise NotImplementedError

    def name(self):
        raise NotImplementedError

    def longName(self):
        return self.name()

    def icon(self):
        return QIcon()

    def svgIconPath(self):
        return ''

    def helpId(self):
        return self.id()

    def versionInfo(self):
        return ''

    def warningMessage(self):
        return ''

    def flags(self):
        return 0

    def canBeActivated(self):
        return True

    isActive = canBeActivated

    def load(self):
        self.refreshAlgorithms()
        return True

    def unload(self):
        pass

    def loadAlgorithms(self):
        pass

    def refreshAlgorithms(self):
        self._algs = {}
        self.loadAlgorithms()
        self._loaded = True
        self.algorithmsLoaded.emit()

    def addAlgorithm(self, a):
        if '_defs' not in a.__dict__:
            QgsProcessingAlgorithm.__init__(a)
        if a.name() in self._algs:
            QgsMessageLog.logMessage(f'Duplicate algorithm name {a.name()} for provider {self.id()}', 'Processing')
            return False
        a.setProvider(self)
        self._algs[a.name()] = a
        return True

    def algorithms(self):
        return list(self._algs.values())

    def algorithm(self, name):
        return self._algs.get(name)

    def supportedOutputVectorLayerExtensions(self):
        return QgsVectorFileWriter.supportedFormatExtensions()

    def supportedOutputTableExtensions(self):
        return ['csv', 'gpkg']

    def supportedOutputRasterLayerExtensions(self):
        return ['tif']

    def supportsNonFileBasedOutput(self):
        return True

    def isSupportedOutputValue(self, *_):
        return True, ''

    def defaultVectorFileExtension(self, hasGeometry=True):
        return 'gpkg'

    def defaultRasterFileExtension(self):
        return 'tif'


scoped(QgsProcessingProvider, 'Flag', FlagDeemphasiseSearchResults=2, FlagCompatibleWithVirtualRaster=4, flag=True)


class QgsProcessingRegistry(QObject):
    providerAdded = pyqtSignal(str)
    providerRemoved = pyqtSignal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._all, self._types = {}, {}

    def addProvider(self, p):
        if p is None or p.id() in self._all:
            return False
        if not p.load():
            return False
        self._all[p.id()] = p
        self.providerAdded.emit(p.id())
        return True

    def removeProvider(self, p):
        i = p if isinstance(p, str) else p.id() if p is not None else ''
        got = self._all.pop(i, None)
        if got is not None:
            got.unload()
            self.providerRemoved.emit(i)
        return got is not None

    def providers(self):
        return list(self._all.values())

    def providerById(self, i):
        return self._all.get(i)

    def algorithms(self):
        return [a for p in self._all.values() for a in p.algorithms()]

    def algorithmById(self, i):
        prov, _, name = str(i).partition(':')
        if name:
            for k in (prov, *{'qgis': ('native',), 'native': ('qgis',)}.get(prov, ())):
                got = self._all[k].algorithm(name) if k in self._all else None
                if got is not None:
                    return got
            return None
        return next((a for p in self._all.values() for a in p.algorithms() if a.name() == i), None)

    def createAlgorithmById(self, i, configuration=None):
        a = self.algorithmById(i)
        return a.create(configuration) if a is not None else None

    def addParameterType(self, t):
        self._types[t.id()] = t
        return True

    def removeParameterType(self, t):
        self._types.pop(t.id(), None)

    def parameterTypes(self):
        return list(self._types.values())

    def parameterType(self, i):
        return self._types.get(i)

    def addAlgorithmAlias(self, *_):
        pass


class QgsProcessingParameterType(Checked):
    pass


class QgsProcessingAlgRunnerTask(QgsTask):
    executed = pyqtSignal(bool, object)

    def __init__(self, algorithm, parameters, context, feedback=None, flags=2):
        super().__init__(algorithm.displayName(), flags)
        self._a, self._p, self._c, self._f = algorithm, parameters, context, feedback or QgsProcessingFeedback()
        self._f.progressChanged.connect(self.setProgress)
        self._got = {}

    def cancel(self):
        self._f.cancel()
        super().cancel()

    def isCanceled(self):
        return self._stop

    def run(self):
        self._got, ok = self._a.run(self._p, self._c, self._f)
        return ok

    def finished(self, ok):
        self.executed.emit(ok, self._got)


_used = QCoreApplication, QVariant, QgsExpression, QgsFeature, QgsWkbTypes, QgsProject, _filtered
__all__ = [n for n in dir() if n.startswith('QgsProcessing')]
