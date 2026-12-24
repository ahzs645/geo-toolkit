"""Writing rasters: QGIS's file writer, the pipe it takes its numbers from and the provider a new file gives."""
import math
import os

from .. import _host
from .. import _raster as R
from .._enums import scoped
from .._host import Checked
from .._raster import np
from ._crs import QgsCoordinateReferenceSystem
from ._layers import QgsRasterBlock, QgsRasterDataProvider, QgsRasterLayer, picked
from ._misc import QgsFeedback
from ._style import QgsRasterFilter, QgsRasterRenderer


class QgsRasterInterface(Checked):
    pass


class QgsRasterBlockFeedback(QgsFeedback):
    """Progress and messages while a raster is read or written."""

    def __init__(self, parent=None):
        super().__init__()
        self._partly, self._drawn, self._errors = False, False, []

    def isPreviewOnly(self):
        return self._partly

    def setPreviewOnly(self, on):
        self._partly = on

    def renderPartialOutput(self):
        return self._drawn

    def setRenderPartialOutput(self, on):
        self._drawn = on

    def appendError(self, text):
        self._errors.append(text)

    def errors(self):
        return list(self._errors)

    def onNewData(self):
        pass


class QgsRasterProjector(QgsRasterInterface):
    def __init__(self):
        self._from = self._to = QgsCoordinateReferenceSystem()

    def setCrs(self, src, dest, context=None):
        self._from, self._to = src, dest

    def sourceCrs(self):
        return self._from

    def destinationCrs(self):
        return self._to

    def setPrecision(self, *_):
        pass

    def clone(self):
        p = QgsRasterProjector()
        p._from, p._to = self._from, self._to
        return p


scoped(QgsRasterProjector, 'Precision', Approximate=0, Exact=1)


class QgsRasterNuller(QgsRasterInterface):
    def __init__(self, input=None):  # noqa: A002
        self._none = {}

    def setNoData(self, band, ranges):
        self._none[band] = ranges

    def noData(self, band):
        return self._none.get(band, [])

    def setOutputNoDataValue(self, band, v):
        self.__dict__.setdefault('_as', {})[band] = v


class QgsRasterPipe(Checked):
    """A provider and what follows it."""

    def __init__(self, pipe=None):
        self._parts = list(pipe._parts) if pipe is not None else []

    def _find(self, kind):
        return next((p for p in self._parts if isinstance(p, kind)), None)

    def set(self, part):  # noqa: A003
        if part is None:
            return False
        for kind in (QgsRasterDataProvider, QgsRasterRenderer, QgsRasterProjector, QgsRasterNuller):
            if isinstance(part, kind):
                self._parts = [p for p in self._parts if not isinstance(p, kind)]
        self._parts.append(part)
        return True

    def insert(self, i, part):
        self._parts.insert(i, part)
        return True

    def append(self, part):
        return self.set(part)

    def remove(self, i):
        part = self._parts[i] if isinstance(i, int) else i
        self._parts.remove(part)
        return True

    def size(self):
        return len(self._parts)

    def at(self, i):
        return self._parts[i] if 0 <= i < len(self._parts) else None

    def last(self):
        return self._parts[-1] if self._parts else None

    def provider(self):
        return self._find(QgsRasterDataProvider)

    def renderer(self):
        return self._find(QgsRasterRenderer)

    def projector(self):
        return self._find(QgsRasterProjector)

    def nuller(self):
        return self._find(QgsRasterNuller)

    def resampleFilter(self):
        return self._find(QgsRasterFilter)

    brightnessFilter = hueSaturationFilter = resampleFilter

    def setOn(self, *_):
        pass


scoped(QgsRasterPipe, 'Role', UnknownRole=0, ProviderRole=1, RendererRole=2, BrightnessRole=3, ResamplerRole=4, ProjectorRole=5, NullerRole=6, HueSaturationRole=7)


class _NewFile(QgsRasterDataProvider):
    """The provider of a raster being written: blocks go into it, and it is saved when editing ends or it is let go."""

    def __init__(self, grid, path, options):
        layer = QgsRasterLayer('', os.path.basename(path))
        x0, y0, x1, y1 = grid.box()
        names = {k: n for n, k in (('uint8', 1), ('uint16', 2), ('int16', 3), ('uint32', 4), ('int32', 5), ('float32', 6), ('float64', 7), ('int8', 14))}
        info = dict(extent=(x0, y0, x1, y1), width=grid.width, height=grid.height, bands=[dict(type=names[b.kind], nodata=None) for b in grid.bands])
        layer._info, layer._crs, layer._ok, layer._source = info, grid.crs or QgsCoordinateReferenceSystem(), True, path
        super().__init__(layer, info)
        layer._provider = self
        self._g, self._path, self._options, self._dirty = grid, path, options, True
        self._save()
        self._dirty = True

    def _read(self, band, x0, y0, w, h):
        return self._g.bands[band - 1].window(x0, y0, w, h).ravel().tolist()

    def isEditable(self):
        return True

    def setEditable(self, on):
        if not on:
            self._save()
        return True

    def setNoDataValue(self, band, v):
        super().setNoDataValue(band, v)
        self._g.bands[band - 1].nodata = v
        self._dirty = True
        return True

    def writeBlock(self, block, band, xOffset=0, yOffset=0):  # noqa: N803
        w, h, g = block.width(), block.height(), self._g
        a, b = max(xOffset, 0), max(yOffset, 0)
        c, d = min(xOffset + w, g.width), min(yOffset + h, g.height)
        if c <= a or d <= b:
            return False
        v = np.asarray(block._v, 'f8').reshape(h, w)[b - yOffset:d - yOffset, a - xOffset:c - xOffset]
        g.bands[band - 1].values[b:d, a:c] = R.cast(v, g.bands[band - 1].kind)
        self._kept, self._dirty = {}, True
        return True

    def write(self, data, band, width, height, xOffset, yOffset):  # noqa: N803
        block = QgsRasterBlock(self.dataType(band), width, height)
        block.setData(data)
        return self.writeBlock(block, band, xOffset, yOffset)

    def _save(self):
        if self._dirty:
            self._g.save(self._path, self._options)
        self._dirty = False

    def __del__(self):
        try:
            self._save()
        except Exception:
            _host.report()


class QgsRasterFileWriter(Checked):
    def __init__(self, outputUrl=''):  # noqa: N803
        self._path, self._format, self._options, self._key = str(outputUrl), 'GTiff', [], 'gdal'
        self._tiled = False

    def outputUrl(self):
        return self._path

    def setOutputFormat(self, v):
        self._format = v

    def outputFormat(self):
        return self._format

    def setOutputProviderKey(self, v):
        self._key = v

    def outputProviderKey(self):
        return self._key

    def setCreateOptions(self, v):
        self._options = list(v)

    def createOptions(self):
        return self._options

    setCreationOptions, creationOptions = setCreateOptions, createOptions

    def _quiet(self, *_):
        pass

    setMaxTileWidth = setMaxTileHeight = setPyramidsList = setPyramidsFormat = setPyramidsConfigOptions = setPyramidsResampling = setBuildPyramidsFlag = \
        setTiledMode = _quiet

    def _can(self):
        return bool(self._path) and self._format in ('GTiff', 'COG') and os.path.isdir(os.path.dirname(R.file_path(self._path)) or '.')

    def createOneBandRaster(self, dataType, width, height, extent, crs):  # noqa: N803
        return self.createMultiBandRaster(dataType, width, height, extent, crs, 1)

    def createMultiBandRaster(self, dataType, width, height, extent, crs, nBands):  # noqa: N803
        if not self._can():
            return None
        gt = (extent.xMinimum(), extent.width() / width, 0.0, extent.yMaximum(), 0.0, -extent.height() / height)
        return _NewFile(R.Grid(width, height, gt, crs, [int(dataType)] * nBands), self._path, self._options)

    def writeRaster(self, pipe, nCols, nRows, outputExtent, crs, *rest):  # noqa: N803
        E = QgsRasterFileWriter.WriterError  # noqa: N806
        p = pipe.provider()
        if p is None:
            return E.SourceProviderError
        if not self._can():
            return E.CreateDatasourceError
        if pipe.renderer() is not None:
            _host.absent('QgsRasterFileWriter.writeRaster of a styled picture', 'without a renderer in the pipe it writes the numbers')
        source = R.Grid.of(p)
        if nRows < 1:
            nRows = max(1, round(nCols * outputExtent.height() / outputExtent.width()))  # noqa: N806
        gt = (outputExtent.xMinimum(), outputExtent.width() / nCols, 0.0, outputExtent.yMaximum(), 0.0, -outputExtent.height() / nRows)
        out = R.Grid(nCols, nRows, gt, crs, [b.kind for b in source.bands])
        for t, b in zip(out.bands, source.bands):
            none = b.nodata if b.nodata is not None else None
            t.nodata, t.scale, t.offset, t.name = none, b.scale, b.offset, b.name
            t.values = np.full((nRows, nCols), R.cast(np.float64(none or 0), b.kind)[()])
        if straight(source, out):
            rows, cols = picked(source.height, 0, -source.gt[5], source.gt[3] - gt[3], -gt[5], nRows), _columns(source, out)
            drawn = [_taken(np.ones(b.values.shape, bool), rows, cols, False) for b in source.bands]
            for t, b, d in zip(out.bands, source.bands, drawn):
                t.values = np.where(d, _taken(b.values, rows, cols, 0), t.values)
        else:
            drawn = R.warp([source], out)
        for t, d in zip(out.bands, drawn):
            if t.nodata is None and not d.all():  # cells outside the source need a value that says so
                t.nodata = float({1: 255, 2: 65535, 3: -32768, 4: 4294967295, 5: -2147483648, 7: -1.7976931348623157e+308}.get(t.kind, R.LOWEST))
                t.values = np.where(d, t.values, R.cast(np.float64(t.nodata), t.kind))
        out.save(self._path, self._options)
        feedback = rest[-1] if rest else None
        if isinstance(feedback, QgsRasterBlockFeedback):
            feedback.setProgress(100)
        return E.NoError

    @staticmethod
    def driverForExtension(extension):
        return 'GTiff' if extension.lower().lstrip('.') in ('tif', 'tiff') else ''

    @staticmethod
    def extensionsForFormat(driver):
        return ['tiff', 'tif'] if driver == 'GTiff' else []

    @staticmethod
    def supportedFormatExtensions(*_):
        return ['tif', 'tiff']

    @staticmethod
    def filterForDriver(driver):
        return 'GeoTIFF (*.tif *.TIF *.tiff *.TIFF)' if driver == 'GTiff' else ''


scoped(QgsRasterFileWriter, 'WriterError', NoError=0, SourceProviderError=1, DestProviderError=2, CreateDatasourceError=3, WriteError=4, NoDataConflict=5,
       WriteCanceled=6)
scoped(QgsRasterFileWriter, 'Mode', Raw=0, Image=1)
scoped(QgsRasterFileWriter, 'RasterFormatOption', SortRecommended=1, flag=True)


class QgsRasterChecker:
    pass


def grid_of(extent, width, height, crs, kinds=(6,), nodata=R.LOWEST):
    return R.Grid(width, height, (extent.xMinimum(), extent.width() / width, 0.0, extent.yMaximum(), 0.0, -extent.height() / height), crs, kinds, nodata)


def straight(g, out):
    """Whether two grids are in one system and neither leans."""
    return R._same(g.crs, out.crs) and not any((g.gt[2], g.gt[4], out.gt[2], out.gt[4])) and g.gt[5] < 0 and out.gt[5] < 0


def _columns(g, out):
    return picked(g.width, 0, g.gt[1], out.gt[0] - g.gt[0], out.gt[1], out.width)


def _taken(v, rows, cols, blank):
    r, c = np.array(rows), np.array(cols)
    return np.where((r >= 0)[:, None] & (c >= 0), v[np.maximum(r, 0)][:, np.maximum(c, 0)], blank)


def formula(text, bands, out):
    """A raster calculator formula into a grid's first band. `bands`: name -> (grid, band number)."""
    kept = {}

    def of(name):
        if name not in kept:
            if name not in bands:
                raise R.CalcError(f'No raster for {name}')
            g, n = bands[name]
            b = g.bands[n - 1]
            if straight(g, out):
                rows = [picked(g.height, 0, -g.gt[5], g.gt[3] - out.gt[3] - i * out.gt[5], -out.gt[5], 1)[0] for i in range(out.height)]
                kept[name] = _taken(b.numbers(), rows, _columns(g, out), math.nan) * b.scale + b.offset
            else:
                t = R.Grid(out.width, out.height, out.gt, out.crs, (7,), math.nan)
                t.bands[0].values = np.full((out.height, out.width), np.nan)
                R.warp([g], t, pairs=[n - 1])
                kept[name] = t.bands[0].values * b.scale + b.offset
        return kept[name]

    v = R.calculate(text, of, (out.height, out.width))
    out.bands[0].values = R.cast(R.filled(v, out.bands[0].nodata), out.bands[0].kind)
    return out


__all__ = ['QgsRasterInterface', 'QgsRasterBlockFeedback', 'QgsRasterProjector', 'QgsRasterNuller', 'QgsRasterPipe', 'QgsRasterFileWriter']
