"""qgis.analysis: the raster calculator, the terrain filters, zonal statistics and the toolbox's own algorithms."""
from . import _host
from . import _raster as R
from ._enums import complete, scoped
from ._host import Checked
from ._native import QgsNativeAlgorithms  # noqa: F401
from .core import QgsCoordinateReferenceSystem, QgsProcessingFeatureBasedAlgorithm, QgsZonalStatistics  # noqa: F401
from .core._rasterfile import formula, grid_of

__getattr__ = _host.module_getattr('qgis.analysis', ('Qgs',))


class QgsRasterCalculatorEntry:
    """One band by the name formulas use for it: `ref`, `raster` and `bandNumber`."""

    def __init__(self):
        self.ref, self.raster, self.bandNumber = '', None, 1

    @staticmethod
    def rasterEntries(*layers):
        from .core import QgsProject, QgsRasterLayer

        out = []
        for lay in layers[0] if layers and isinstance(layers[0], (list, tuple)) else QgsProject.instance().mapLayers().values():
            if isinstance(lay, QgsRasterLayer):
                for n in range(1, lay.bandCount() + 1):
                    e = QgsRasterCalculatorEntry()
                    e.ref, e.raster, e.bandNumber = f'{lay.name()}@{n}', lay, n
                    out.append(e)
        return out


class QgsRasterCalcNode:
    def __init__(self, text=''):
        self._t = text

    @staticmethod
    def parseRasterCalcString(text, error=''):
        try:
            R.references(text)
            return QgsRasterCalcNode(text)
        except R.CalcError:
            return None

    def referencedLayerNames(self):
        return [r.rpartition('@')[0] or r for r in R.references(self._t)]

    def cleanRasterReferences(self):
        return R.references(self._t)


class QgsRasterCalculator(Checked):
    """`(formula, file, format, extent, [crs,] columns, rows, entries[, transform context])`"""

    def __init__(self, formulaString, outputFile, outputFormat, outputExtent, *rest):  # noqa: N803
        rest = list(rest)
        self._crs = rest.pop(0) if isinstance(rest[0], QgsCoordinateReferenceSystem) else None
        self._f, self._path, self._format, self._box = formulaString, outputFile, outputFormat, outputExtent
        self._w, self._h, self._entries = rest[:3]
        self._said, self._options = '', []

    def setCreationOptions(self, v):
        self._options = list(v)

    def lastError(self):
        return self._said

    def _grid(self):
        crs = self._crs or (self._entries[0].raster.crs() if self._entries else QgsCoordinateReferenceSystem())
        return formula(self._f, {e.ref: (R.Grid.of(e.raster), e.bandNumber) for e in self._entries}, grid_of(self._box, self._w, self._h, crs))

    def processCalculation(self, feedback=None):
        E = QgsRasterCalculator.Result  # noqa: N806
        for e in self._entries:
            if e.raster is None or not e.raster.isValid():
                return E.InputLayerError
            if not 0 < e.bandNumber <= e.raster.bandCount():
                self._said = f'Band number {e.bandNumber} is not valid for entry {e.ref}'
                return E.BandError
        try:
            names = R.references(self._f)
        except R.CalcError as e:
            self._said = str(e)
            return E.ParserError
        lost = [n for n in names if n not in {e.ref for e in self._entries}]
        if lost:
            self._said = f'No raster for {lost[0]}'
            return E.CalculationError
        grid = self._grid()
        try:
            grid.save(self._path, self._options)
        except OSError as e:
            self._said = str(e)
            return E.CreateOutputError
        if feedback is not None:
            feedback.setProgress(100)
        return E.Success


scoped(QgsRasterCalculator, 'Result', Success=0, CreateOutputError=1, InputLayerError=2, Canceled=3, ParserError=4, MemoryError=5, BandError=6, CalculationError=7)


class QgsNineCellFilter(Checked):
    _kind = None

    def __init__(self, inputFile, outputFile, outputFormat='GTiff'):  # noqa: N803
        self._in, self._out, self._z, self._size, self._none = inputFile, outputFile, 1.0, None, -9999.0

    def cellSizeX(self):
        return self._size[0] if self._size else -1.0

    def cellSizeY(self):
        return self._size[1] if self._size else -1.0

    def setCellSizeX(self, v):
        self._size = (v, self._size[1] if self._size else v)

    def setCellSizeY(self, v):
        self._size = (self._size[0] if self._size else v, v)

    def zFactor(self):
        return self._z

    def setZFactor(self, v):
        self._z = float(v)

    def inputNodataValue(self):
        return self._none

    outputNodataValue = inputNodataValue

    def setInputNodataValue(self, v):
        self._own = v

    def setOutputNodataValue(self, v):
        self._none = v

    def _more(self):
        return {}

    def processRaster(self, feedback=None):
        g = R.Grid.open(self._in)
        if g is None:
            return 1
        out = g.like((6,), self._none)
        out.bands[0].values = R.cast(R.filled(R.terrain(self._kind, g.bands[0].numbers(), *(self._size or g.cell()), self._z, **self._more()), self._none), 6)
        try:
            out.save(self._out)
        except OSError:
            return 4
        if feedback is not None:
            feedback.setProgress(100)
        return 0


class QgsDerivativeFilter(QgsNineCellFilter):
    pass


class QgsSlopeFilter(QgsDerivativeFilter):
    _kind = 'slope'


class QgsAspectFilter(QgsDerivativeFilter):
    _kind = 'aspect'


class QgsRuggednessFilter(QgsNineCellFilter):
    _kind = 'ruggedness'


class QgsHillshadeFilter(QgsDerivativeFilter):
    _kind = 'hillshade'

    def __init__(self, inputFile, outputFile, outputFormat='GTiff', lightAzimuth=300, lightAngle=40):  # noqa: N803
        super().__init__(inputFile, outputFile, outputFormat)
        self._az, self._angle = lightAzimuth, lightAngle

    def lightAzimuth(self):
        return self._az

    def lightAngle(self):
        return self._angle

    def setLightAzimuth(self, v):
        self._az = v

    def setLightAngle(self, v):
        self._angle = v

    def _more(self):
        return dict(azimuth=self._az, zenith=self._angle)


complete(globals())


class QgsBatchGeocodeAlgorithm(QgsProcessingFeatureBasedAlgorithm):
    """The base of plugins' algorithms that look up an address for every row."""

    def __init__(self, geocoder):
        super().__init__()
        self._coder = geocoder

    def inputLayerTypes(self):
        return [5]

    def outputName(self):
        return 'Geocoded'

    def outputWkbType(self, t):
        return self._coder.wkbType()

    def initParameters(self, configuration=None):
        from .core import QgsProcessingParameterField

        self.addParameter(QgsProcessingParameterField('FIELD', 'Address field', None, 'INPUT', type=1))

    def prepareAlgorithm(self, parameters, context, feedback):
        self._field = self.parameterAsStrings(parameters, 'FIELD', context)[0]
        return True

    def outputFields(self, fields):
        for f in self._coder.appendedFields():
            fields.append(f)
        return fields

    def processFeature(self, feature, context, feedback):
        from .core import QgsCoordinateTransform, QgsGeocoderContext, QgsGeometry

        extra = self._coder.appendedFields()
        found = self._coder.geocodeString(str(feature[self._field] or ''), QgsGeocoderContext(context.transformContext()), feedback) if feature[self._field] else []
        best = next((r for r in found if r.isValid()), None)
        values, more = list(feature.attributes()), best.additionalAttributes() if best else {}
        feature.setAttributes([*values, *(more.get(f.name()) for f in extra)])
        if best:
            g = QgsGeometry(best.geometry())
            g.transform(QgsCoordinateTransform(best.crs(), self.sourceCrs(), context.transformContext()))
            feature.setGeometry(g)
        else:
            feature.clearGeometry()
        return [feature]
