"""GDAL's raster side for plugins, over this toolkit's GeoTIFF reader and writer and numpy (qgis/_raster.py).

It reads what the page reads (GeoTIFF here; more through `openRaster`) and writes GeoTIFF. Programs' options are understood where their
keyword is; anything else in GDAL can be named and fails with its name when it is used."""
import math
import os
import re

from qgis import _host
from qgis import _raster as R
from qgis._raster import file_path, np

from . import __version__, fill

_fallback = fill('gdal', globals())
GA_ReadOnly, GA_Update = 0, 1
GDT_Unknown, GDT_Byte, GDT_UInt16, GDT_Int16, GDT_UInt32, GDT_Int32, GDT_Float32, GDT_Float64, GDT_CInt16, GDT_CInt32, GDT_CFloat32, GDT_CFloat64, \
    GDT_UInt64, GDT_Int64, GDT_Int8 = range(15)
GDT_TypeCount = 15
GRA_NearestNeighbour, GRA_Bilinear, GRA_Cubic, GRA_CubicSpline, GRA_Lanczos, GRA_Average, GRA_Mode = range(7)
GRA_Max, GRA_Min, GRA_Med, GRA_Q1, GRA_Q3, GRA_Sum, GRA_RMS = range(8, 15)
GRIORA_NearestNeighbour, GRIORA_Bilinear, GRIORA_Cubic, GRIORA_CubicSpline, GRIORA_Lanczos, GRIORA_Average, GRIORA_Mode, GRIORA_Gauss = range(8)
GCI_Undefined, GCI_GrayIndex, GCI_PaletteIndex, GCI_RedBand, GCI_GreenBand, GCI_BlueBand, GCI_AlphaBand = range(7)
CE_None, CE_Debug, CE_Warning, CE_Failure, CE_Fatal = range(5)
CPLE_None, CPLE_AppDefined, CPLE_OutOfMemory, CPLE_FileIO, CPLE_OpenFailed, CPLE_IllegalArg, CPLE_NotSupported = range(7)
OF_READONLY, OF_UPDATE, OF_RASTER, OF_VECTOR, OF_ALL, OF_SHARED, OF_VERBOSE_ERROR = 0, 1, 2, 4, 0, 32, 64
GMF_ALL_VALID, GMF_PER_DATASET, GMF_ALPHA, GMF_NODATA = 1, 2, 4, 8
GFT_Integer, GFT_Real, GFT_String = range(3)
GDAL_OF_READONLY = 0
DMD_LONGNAME, DMD_EXTENSION, DMD_EXTENSIONS, DMD_CREATIONOPTIONLIST = 'DMD_LONGNAME', 'DMD_EXTENSION', 'DMD_EXTENSIONS', 'DMD_CREATIONOPTIONLIST'
DCAP_CREATE, DCAP_CREATECOPY, DCAP_RASTER, DCAP_VECTOR, DCAP_VIRTUALIO = 'DCAP_CREATE', 'DCAP_CREATECOPY', 'DCAP_RASTER', 'DCAP_VECTOR', 'DCAP_VIRTUALIO'
_KINDS = {n: k for k, n in R.KIND_NAMES.items()}
_state = {'raise': False, 'said': '', 'number': 0, 'handlers': [], 'config': {}}


def __getattr__(name):
    return _fallback(name)


def VersionInfo(what='VERSION_NUM'):
    major, minor, patch = (int(v) for v in __version__.split('.'))
    return __version__ if what == 'RELEASE_NAME' else f'GDAL {__version__}' if what == '--version' else str(major * 1000000 + minor * 10000 + patch * 100)


# Errors


def UseExceptions():
    _state['raise'] = True


def DontUseExceptions():
    _state['raise'] = False


def GetUseExceptions():
    return int(_state['raise'])


def _failed(text, number=CPLE_AppDefined):
    _state.update(said=text, number=number)
    if _state['raise']:
        raise RuntimeError(text)
    if _state['handlers'] and callable(_state['handlers'][-1]):
        _state['handlers'][-1](CE_Failure, number, text)
    return None


def ErrorReset():
    _state.update(said='', number=0)


def GetLastErrorMsg():
    return _state['said']


def GetLastErrorNo():
    return _state['number']


def GetLastErrorType():
    return CE_Failure if _state['said'] else CE_None


def PushErrorHandler(handler=None, *_):
    _state['handlers'].append(handler)
    return CE_None


def PopErrorHandler():
    if _state['handlers']:
        _state['handlers'].pop()


def SetErrorHandler(handler=None, *_):
    _state['handlers'][:] = [handler]
    return CE_None


def Error(kind=CE_Failure, number=0, text=''):
    _state.update(said=text, number=number)


def Debug(*_):
    pass


def SetConfigOption(key, value):
    _state['config'][key] = value


def GetConfigOption(key, default=None):
    return _state['config'].get(key, os.environ.get(key, default))


SetThreadLocalConfigOption, GetThreadLocalConfigOption = SetConfigOption, GetConfigOption


def TermProgress_nocb(*_):
    return 1


TermProgress = TermProgress_nocb


def _tell(callback, share, data=None):
    if callback:
        callback(share, '', data)


# Kinds of cells


def GetDataTypeName(kind):
    return R.KIND_NAMES.get(int(kind))


def GetDataTypeByName(name):
    return {n.lower(): k for n, k in _KINDS.items()}.get(str(name).lower(), 0)


def GetDataTypeSize(kind):
    return np.dtype(R.KINDS[kind]).itemsize * 8 if kind in R.KINDS else {8: 32, 9: 64, 10: 64, 11: 128}.get(kind, 0)


def GetDataTypeSizeBytes(kind):
    return GetDataTypeSize(kind) // 8


def DataTypeIsComplex(kind):
    return int(8 <= kind <= 11)


def DataTypeUnion(a, b):
    kinds = [np.dtype(R.KINDS[k]) for k in (a, b)]
    want = np.promote_types(*kinds)
    return next(k for k, d in R.KINDS.items() if np.dtype(d) == want)


def GetColorInterpretationName(v):
    return ('Undefined', 'Gray', 'Palette', 'Red', 'Green', 'Blue', 'Alpha')[v]


# Places


def InvGeoTransform(gt):
    return R.invert(gt)


def ApplyGeoTransform(gt, x, y):
    return list(R.place(gt, x, y))


def _crs(v):
    """A coordinate system from whatever a plugin gives one as."""
    from qgis.core import QgsCoordinateReferenceSystem

    if v is None or v == '':
        return None
    if isinstance(v, QgsCoordinateReferenceSystem):
        return v
    if hasattr(v, 'ExportToWkt'):
        code = v.GetAuthorityCode(None)
        v = f'{v.GetAuthorityName(None) or "EPSG"}:{code}' if code else v.ExportToWkt()
    c = QgsCoordinateReferenceSystem(str(v))
    if not c.isValid():
        raise RuntimeError(f'Cannot parse coordinate system: {str(v)[:80]}')
    return c


class ColorTable:
    def __init__(self, *_):
        self._c = {}

    def GetCount(self):
        return max(self._c, default=-1) + 1

    def GetColorEntry(self, i):
        return self._c.get(i, (0, 0, 0, 255))

    def SetColorEntry(self, i, colour):
        self._c[i] = tuple((*colour, 255)[:4])

    def CreateColorRamp(self, a, first, b, last):
        for i in range(a, b + 1):
            t = (i - a) / max(1, b - a)
            self.SetColorEntry(i, tuple(round(p + (q - p) * t) for p, q in zip((*first, 255)[:4], (*last, 255)[:4])))
        return self.GetCount()

    def Clone(self):
        c = ColorTable()
        c._c = dict(self._c)
        return c


class _Notes:
    """Metadata and descriptions, which datasets and bands both have."""

    def GetMetadata(self, domain=''):
        return dict(self._o.notes) if not domain else {}

    GetMetadata_Dict = GetMetadata

    def GetMetadata_List(self, domain=''):
        return [f'{k}={v}' for k, v in self.GetMetadata(domain).items()]

    def GetMetadataItem(self, key, domain=''):
        return self.GetMetadata(domain).get(key)

    def GetMetadataDomainList(self):
        return ['']

    def SetMetadata(self, values, domain=''):
        if not domain:
            self._o.notes = dict(v.split('=', 1) for v in values) if isinstance(values, (list, tuple)) else dict(values or {})
            self._changed()
        return CE_None

    def SetMetadataItem(self, key, value, domain=''):
        if not domain:
            self._o.notes[key] = value
            self._changed()
        return CE_None


class Band(_Notes):
    def __init__(self, ds, number):
        self._ds, self._n, self._o = ds, number, ds._g.bands[number - 1]
        self._mask = None

    @property
    def XSize(self):
        return self._o.grid.width

    @property
    def YSize(self):
        return self._o.grid.height

    @property
    def DataType(self):
        return self._o.kind

    def _changed(self):
        self._ds._changed()

    def GetDataset(self):
        return self._ds

    def GetBand(self):
        return self._n

    def GetBlockSize(self):
        return [self.XSize, max(1, min(self.YSize, 8192 // max(1, self.XSize * GetDataTypeSizeBytes(self.DataType))))]

    def GetNoDataValue(self):
        v = self._o.nodata
        return None if v is None else float(v)

    def SetNoDataValue(self, v):
        self._o.nodata = None if v is None else float(v)
        self._changed()
        return CE_None

    def DeleteNoDataValue(self):
        return self.SetNoDataValue(None)

    def GetScale(self):
        return self._o.scale if self._o.scale != 1 or self._o.offset else None

    def GetOffset(self):
        return self._o.offset if self._o.scale != 1 or self._o.offset else None

    def SetScale(self, v):
        self._o.scale = float(v)
        self._changed()
        return CE_None

    def SetOffset(self, v):
        self._o.offset = float(v)
        self._changed()
        return CE_None

    def GetDescription(self):
        return self._o.name

    def SetDescription(self, v):
        self._o.name = v
        self._changed()

    def GetUnitType(self):
        return self._o.notes.get('UNITTYPE', '')

    def SetUnitType(self, v):
        return self.SetMetadataItem('UNITTYPE', v)

    def GetCategoryNames(self):
        return self.__dict__.get('_names')

    def SetCategoryNames(self, names):
        self._names = names
        return CE_None

    def GetColorInterpretation(self):
        g = self._o.grid
        if self._o.meaning is not None:
            return self._o.meaning
        if len(g.bands) in (3, 4) and all(b.kind == 1 for b in g.bands) and self._ds._read:
            return GCI_RedBand + self._n - 1
        return GCI_PaletteIndex if self._o.colours else GCI_GrayIndex if self._n == 1 else GCI_Undefined

    GetRasterColorInterpretation = GetColorInterpretation

    def SetColorInterpretation(self, v):
        self._o.meaning = v
        return CE_None

    SetRasterColorInterpretation = SetColorInterpretation

    def GetColorTable(self):
        if not self._o.colours:
            return None
        t = ColorTable()
        t._c = dict(self._o.colours)
        return t

    GetRasterColorTable = GetColorTable

    def SetColorTable(self, t):
        self._o.colours = dict(t._c) if t else None
        self._changed()
        return CE_None

    SetRasterColorTable = SetColorTable

    def GetOverviewCount(self):
        return 0

    def GetOverview(self, i):
        return None

    def GetRasterCategoryNames(self):
        return self.GetCategoryNames()

    def ReadAsArray(self, xoff=0, yoff=0, win_xsize=None, win_ysize=None, buf_xsize=None, buf_ysize=None, buf_type=None, buf_obj=None, resample_alg=0,
                    callback=None, callback_data=None):
        w, h = self.XSize - xoff if win_xsize is None else win_xsize, self.YSize - yoff if win_ysize is None else win_ysize
        if xoff < 0 or yoff < 0 or w < 1 or h < 1 or xoff + w > self.XSize or yoff + h > self.YSize:
            return _failed(f'Access window out of range in RasterIO().  Requested\n({int(xoff)},{int(yoff)}) of size {int(w)}x{int(h)} on raster of '
                           f'{self.XSize}x{self.YSize}.', CPLE_IllegalArg)
        x, y = int(math.floor(xoff)), int(math.floor(yoff))
        a = self._o.window(x, y, int(w), int(h))
        if buf_obj is not None and buf_xsize is None:
            buf_ysize, buf_xsize = buf_obj.shape[-2:]
        bw, bh = buf_xsize or int(w), buf_ysize or int(h)
        if (bw, bh) != (int(w), int(h)):
            ex, ey = np.meshgrid((np.arange(bw) + 0.5) * w / bw, (np.arange(bh) + 0.5) * h / bh)
            how = R.way(resample_alg)
            got, there = R.resample(a, self._o.good(a), ex, ey, how, w / bw, h / bh)
            a = R.cast(got if how == 'near' else np.where(there, got, self._o.nodata or 0), self._o.kind)
        a = R.cast(a, buf_type) if buf_type else np.array(a, np.dtype(R.KINDS[self._o.kind]).newbyteorder('='))
        if buf_obj is not None:
            buf_obj[...] = a
            return buf_obj
        return a

    def WriteArray(self, array, xoff=0, yoff=0, *_, **__):
        a = np.asarray(array)
        if np.ma.isMaskedArray(array):
            a = array.filled(self._o.nodata if self._o.nodata is not None else 0)
        if a.ndim != 2:
            raise ValueError('expected array of dim 2')
        if xoff < 0 or yoff < 0 or yoff + a.shape[0] > self.YSize or xoff + a.shape[1] > self.XSize:
            raise ValueError('array larger than output file, or offset off edge')
        self._writable()[yoff:yoff + a.shape[0], xoff:xoff + a.shape[1]] = R.cast(a, self._o.kind)
        self._changed()
        return CE_None

    def _writable(self):
        v = self._o.values
        if not v.flags.writeable:
            v = self._o.values = v.copy()
        return v

    def ReadRaster(self, xoff=0, yoff=0, xsize=None, ysize=None, buf_xsize=None, buf_ysize=None, buf_type=None, *_, **__):
        a = self.ReadAsArray(xoff, yoff, xsize, ysize, buf_xsize, buf_ysize, buf_type)
        return None if a is None else a.tobytes()

    def WriteRaster(self, xoff, yoff, xsize, ysize, data, buf_xsize=None, buf_ysize=None, buf_type=None, *_, **__):
        a = np.frombuffer(bytes(data), R.KINDS[buf_type or self._o.kind]).reshape(buf_ysize or ysize, buf_xsize or xsize)
        return self.WriteArray(a, xoff, yoff)

    def ReadBlock(self, x, y, *_, **__):
        w, h = self.GetBlockSize()
        return self.ReadRaster(x * w, y * h, min(w, self.XSize - x * w), min(h, self.YSize - y * h))

    def Fill(self, v, *_):
        self._o.values = np.full((self.YSize, self.XSize), R.cast(np.float64(v), self._o.kind)[()])
        self._changed()
        return CE_None

    def Checksum(self, *_):
        return int(np.nansum(np.floor(self._o.values.astype('f8'))) % 65536)

    def ComputeRasterMinMax(self, *_, **__):
        v = self._o.values[self._o.good()]
        return (float(v.min()), float(v.max())) if v.size else _failed('Failed to compute min/max, no valid pixels found in sampling.')

    def ComputeStatistics(self, approx_ok=False, *_, **__):
        v = self._o.values[self._o.good()].astype('f8')
        if not v.size:
            return _failed('Failed to compute statistics, no valid pixels found in sampling.') or [0.0, 0.0, 0.0, 0.0]
        s = [float(v.min()), float(v.max()), float(v.mean()), float(v.std())]
        for k, x in zip(('MINIMUM', 'MAXIMUM', 'MEAN', 'STDDEV'), s):
            self._o.notes['STATISTICS_' + k] = f'{x:.14g}'
        self._stats = s
        return s

    def GetStatistics(self, approx_ok=True, force=True):
        return self.__dict__.get('_stats') or self.ComputeStatistics()

    def SetStatistics(self, low, high, mean, sd):
        self._stats = [low, high, mean, sd]
        return CE_None

    ComputeBandStats = ComputeStatistics

    def GetMinimum(self):
        return self.__dict__['_stats'][0] if '_stats' in self.__dict__ else None

    def GetMaximum(self):
        return self.__dict__['_stats'][1] if '_stats' in self.__dict__ else None

    def GetHistogram(self, min=-0.5, max=255.5, buckets=256, include_out_of_range=0, approx_ok=1, *_, **__):  # noqa: A002
        v = self._o.values[self._o.good()].astype('f8')
        if include_out_of_range:
            v = np.clip(v, min, np.nextafter(max, min))
        return np.histogram(v[(v >= min) & (v < max)], buckets, (min, max))[0].tolist()

    def GetDefaultHistogram(self, *_, **__):
        low, high = self.ComputeRasterMinMax()
        half = (high - low) / 510 or 0.5
        return low - half, high + half, 256, self.GetHistogram(low - half, high + half, 256)

    def GetMaskFlags(self):
        return GMF_NODATA if self._o.nodata is not None else GMF_ALL_VALID

    def GetMaskBand(self):
        g = R.Grid(self.XSize, self.YSize, self._o.grid.gt, self._o.grid.crs, (1,))
        g.bands[0].values = np.where(self._o.good(), 255, 0).astype('u1')
        return Dataset(g).GetRasterBand(1)

    def FlushCache(self):
        self._ds.FlushCache()


class Dataset(_Notes):
    """A raster. Changes are written to its file when it is flushed, closed or let go, as in GDAL."""

    def __init__(self, grid, path=None, driver='MEM', write=False, options=(), read=False):
        self._g, self._o, self._path, self._d, self._write, self._options, self._read = grid, grid, path, driver, write, options, read
        self._dirty, self._points = write and not read, []

    RasterXSize = property(lambda self: self._open().width)
    RasterYSize = property(lambda self: self._open().height)
    RasterCount = property(lambda self: len(self._open().bands))

    def _open(self):
        if self._g is None:
            raise ValueError('The dataset is closed')
        return self._g

    def _changed(self):
        self._dirty = True

    def GetRasterBand(self, n):
        return Band(self, n) if 0 < n <= self.RasterCount else _failed(f'{self.GetDescription()}: GDALDataset::GetRasterBand({n}) - Illegal band #\n', CPLE_IllegalArg)

    def __getitem__(self, i):
        return self.GetRasterBand(i + 1)

    def GetDriver(self):
        return Driver(self._d)

    def GetDescription(self):
        return self._path or ''

    def SetDescription(self, v):
        self._path = self._path or v

    def GetFileList(self):
        return [self._path] if self._path else []

    def GetGeoTransform(self, can_return_null=False):
        return None if can_return_null and not self._open().placed else self._open().gt

    def SetGeoTransform(self, gt):
        self._open().gt, self._g.placed = tuple(float(v) for v in gt), True
        self._changed()
        return CE_None

    def GetProjection(self):
        c = self._open().crs
        return c.toWkt() if c is not None and c.isValid() else ''

    GetProjectionRef = GetProjection

    def SetProjection(self, v):
        self._open().crs = _crs(v)
        self._changed()
        return CE_None

    SetSpatialRef = SetProjection

    def GetSpatialRef(self):
        from . import osr

        if not self.GetProjection():
            return None
        s = osr.SpatialReference()
        code = self._g.crs.authid().partition(':')
        if code[0] == 'EPSG':
            s.ImportFromEPSG(int(code[2]))
        else:
            s.ImportFromWkt(self.GetProjection())
        s.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        return s

    def GetGCPCount(self):
        return len(self._points)

    def GetGCPs(self):
        return self._points

    def GetSubDatasets(self):
        return []

    def GetLayerCount(self):
        return 0

    def GetMetadata(self, domain=''):
        return {'AREA_OR_POINT': 'Area', **self._open().notes} if not domain and self._d == 'GTiff' else super().GetMetadata(domain)

    def ReadAsArray(self, xoff=0, yoff=0, xsize=None, ysize=None, buf_obj=None, buf_xsize=None, buf_ysize=None, buf_type=None, resample_alg=0,
                    callback=None, callback_data=None, interleave='band', band_list=None):
        bands = band_list or range(1, self.RasterCount + 1)
        a = [self.GetRasterBand(b).ReadAsArray(xoff, yoff, xsize, ysize, buf_xsize, buf_ysize, buf_type, None, resample_alg) for b in bands]
        if any(v is None for v in a):
            return None
        a = a[0] if len(a) == 1 else np.stack(a, 2 if interleave == 'pixel' else 0)
        if buf_obj is not None:
            buf_obj[...] = a
            return buf_obj
        return a

    def WriteArray(self, array, xoff=0, yoff=0, band_list=None, interleave='band', *_, **__):
        a = np.asarray(array)
        if a.ndim == 3 and interleave == 'pixel':
            a = np.moveaxis(a, 2, 0)
        for b, v in zip(band_list or range(1, self.RasterCount + 1), a if a.ndim == 3 else [a]):
            self.GetRasterBand(b).WriteArray(v, xoff, yoff)
        return CE_None

    def ReadRaster(self, xoff=0, yoff=0, xsize=None, ysize=None, buf_xsize=None, buf_ysize=None, buf_type=None, band_list=None, *_, **__):
        return b''.join(self.GetRasterBand(b).ReadRaster(xoff, yoff, xsize, ysize, buf_xsize, buf_ysize, buf_type)
                        for b in band_list or range(1, self.RasterCount + 1))

    def WriteRaster(self, xoff, yoff, xsize, ysize, data, buf_xsize=None, buf_ysize=None, buf_type=None, band_list=None, *_, **__):
        bands = band_list or range(1, self.RasterCount + 1)
        size = len(data) // len(bands)
        for i, b in enumerate(bands):
            self.GetRasterBand(b).WriteRaster(xoff, yoff, xsize, ysize, bytes(data)[i * size:(i + 1) * size], buf_xsize, buf_ysize, buf_type)
        return CE_None

    def AddBand(self, kind=GDT_Byte, options=()):
        g = self._open()
        g.bands.append(R.Band(g, kind))
        self._changed()
        return CE_None

    def BuildOverviews(self, *_, **__):
        return CE_None  # the page reads the full raster; there is nothing to build

    def CreateMaskBand(self, *_):
        return CE_None

    def FlushCache(self):
        if self._g is not None and self._dirty and self._write and self._path and self._d != 'MEM':
            self._g.save(self._path, self._options)
        self._dirty = False
        return CE_None

    def Close(self):
        self.FlushCache()
        self._g = None
        return CE_None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.Close()

    def __del__(self):
        try:
            self.FlushCache()
        except Exception:
            _host.report()


_DRIVERS = {'GTiff': ('GeoTIFF', 'tif tiff'), 'MEM': ('In Memory raster, vector and multidimensional raster', ''), 'VRT': ('Virtual Raster', 'vrt'),
            'COG': ('Cloud optimized GeoTIFF generator', 'tif tiff')}


class Driver:
    def __init__(self, name):
        self.ShortName, (self.LongName, self._e) = name, _DRIVERS[name]
        self.HelpTopic = ''

    def GetDescription(self):
        return self.ShortName

    def GetMetadata(self, *_):
        out = {'DMD_LONGNAME': self.LongName, 'DCAP_RASTER': 'YES', 'DCAP_OPEN': 'YES', 'DCAP_CREATECOPY': 'YES', 'DCAP_VIRTUALIO': 'YES',
               'DMD_CREATIONDATATYPES': 'Byte Int8 UInt16 Int16 UInt32 Int32 Float32 Float64'}
        if self._e:
            out.update(DMD_EXTENSION=self._e.split()[0], DMD_EXTENSIONS=self._e)
        if self.ShortName in ('GTiff', 'MEM'):
            out['DCAP_CREATE'] = 'YES'
        return out

    def GetMetadataItem(self, key, *_):
        if key == 'DMD_CREATIONOPTIONLIST':
            return '<CreationOptionList><Option name="COMPRESS" type="string-select"><Value>NONE</Value><Value>DEFLATE</Value></Option></CreationOptionList>'
        return self.GetMetadata().get(key)

    def Create(self, name, xsize, ysize, bands=1, eType=GDT_Byte, options=()):  # noqa: N803
        if eType not in R.KINDS:
            return _failed(f'Cells of the kind {GetDataTypeName(eType)} can\'t be made here', CPLE_NotSupported)
        ds = Dataset(R.Grid(xsize, ysize, None, None, [eType] * bands), str(name), self.ShortName, True, _pairs(options))
        if self.ShortName != 'MEM':
            folder = os.path.dirname(file_path(name))
            if folder and not os.path.isdir(folder):
                return _failed(f'Attempt to create new tiff file \'{name}\' failed: No such file or directory', CPLE_OpenFailed)
            ds.FlushCache()
            ds._dirty = True
        return ds

    def CreateCopy(self, name, src, strict=1, options=(), callback=None, callback_data=None):
        ds = Dataset(_copy(src._open()), str(name), self.ShortName, True, _pairs(options))
        _tell(callback, 1.0, callback_data)
        ds.FlushCache()
        return ds

    def Delete(self, name):
        return Unlink(name)

    def Rename(self, new, old):
        os.replace(file_path(old), file_path(new))
        return CE_None

    def CopyFiles(self, new, old):
        import shutil

        shutil.copy(file_path(old), file_path(new))
        return CE_None

    def Register(self):
        return 0


def _pairs(options):
    if isinstance(options, dict):
        return [f'{k}={v}' for k, v in options.items()]
    return list(options or ())


def _copy(g):
    out = R.Grid(g.width, g.height, g.gt, g.crs)
    out.placed, out.notes = g.placed, dict(g.notes)
    for b in g.bands:
        n = R.Band(out, b.kind, b.nodata, b.values.copy(), b.scale, b.offset, b.name)
        n.colours, n.meaning, n.notes = b.colours, b.meaning, dict(b.notes)
        out.bands.append(n)
    return out


def GetDriverByName(name):
    known = {k.lower(): k for k in _DRIVERS}.get(str(name).lower())
    if known:
        return Driver(known)
    from . import ogr

    return ogr.GetDriverByName(name)


def GetDriverCount():
    return len(_DRIVERS)


def GetDriver(i):
    return Driver(list(_DRIVERS)[i]) if 0 <= i < len(_DRIVERS) else None


def Open(name, eAccess=GA_ReadOnly):  # noqa: N803
    if isinstance(name, Dataset):
        return name
    path = str(name)
    here = file_path(path)
    outside = re.match(r'(https?:|/vsicurl/)', path)
    if not outside and not os.path.exists(here):
        return _failed(f'{path}: No such file or directory', CPLE_OpenFailed)
    g = R.Grid.open(path.removeprefix('/vsicurl/'))
    if g is None:
        return _failed(f'`{path}\' not recognized as being in a supported file format.', CPLE_OpenFailed)
    return Dataset(g, path, 'GTiff', bool(int(eAccess) & 1), (), True)


def OpenEx(name, nOpenFlags=0, allowed_drivers=None, open_options=None, sibling_files=None):  # noqa: N803
    flags = int(nOpenFlags)
    vector = flags & OF_VECTOR
    if vector and not flags & OF_RASTER or re.search(r'\.(gpkg|shp|geojson|json|csv)$', str(name), re.I) and not flags & OF_RASTER:
        from . import ogr

        return ogr.Open(str(name), flags & 1)
    return Open(name, flags & 1)


OpenShared = Open


def Unlink(name):
    try:
        os.remove(file_path(name))
        return 0
    except OSError:
        return -1


def VSIStatL(name, *_):
    try:
        s = os.stat(file_path(name))
    except OSError:
        return None

    class Stat:
        size, mtime, mode = s.st_size, int(s.st_mtime), s.st_mode

        def IsDirectory(self):
            return int(os.path.isdir(file_path(name)))

    return Stat()


def VSIFOpenL(name, mode='rb'):
    try:
        return open(file_path(name), mode if 'b' in mode else mode + 'b')
    except OSError:
        return None


def VSIFCloseL(f):
    f.close()
    return 0


def VSIFReadL(size, count, f):
    return f.read(size * count)


def VSIFWriteL(data, size, count, f):
    return f.write(data.encode() if isinstance(data, str) else bytes(data)) // max(1, size)


def VSIFSeekL(f, offset, whence=0):
    f.seek(offset, whence)
    return 0


def VSIFTellL(f):
    return f.tell()


def FileFromMemBuffer(name, data):
    with open(file_path(name), 'wb') as f:
        f.write(bytes(data))


def ReadDir(name, *_):
    return os.listdir(file_path(name)) if os.path.isdir(file_path(name)) else None


def Mkdir(name, mode=0o777):
    os.makedirs(file_path(name), exist_ok=True)
    return 0


def Rmdir(name):
    os.rmdir(file_path(name))
    return 0


# The programs: gdal_translate, gdalwarp, gdalbuildvrt, gdaldem, gdal_rasterize


def ParseCommandLine(text):
    import shlex

    return shlex.split(text) if isinstance(text, str) else [str(v) for v in text or ()]


def _words(options, known):
    """A program's options as keywords: `known` says what each flag is called and how many values it has ('+': it may come again)."""
    out, rest, words = {}, [], ParseCommandLine(options)
    i = 0
    while i < len(words):
        w = words[i]
        i += 1
        if w not in known:
            if w.startswith('-') and not re.match(r'-?[\d.]+$', w):
                _host.absent(f'The option {w}', ' '.join(words))
            rest.append(w)
            continue
        name, n, *more = known[w]
        got = words[i:i + n]
        i += n
        if more and more[0] == 'float':
            got = [float(v) for v in got]
        v = True if n == 0 else got[0] if n == 1 else got
        if '+' in more:
            out.setdefault(name, []).append(v)
        else:
            out[name] = v
    return out, rest


class _Options(dict):
    def __init__(self, options, kw, known):
        words, self.rest = _words(options, known)
        super().__init__({**{k: v for k, v in kw.items() if v is not None}, **words})


_COMMON = {'-of': ('format', 1), '-co': ('creationOptions', 1, '+'), '-ot': ('outputType', 1), '-r': ('resampleAlg', 1), '-q': ('quiet', 0), '-multi': ('multithread', 0),
           '-wo': ('warpOptions', 1, '+'), '-wm': ('memory', 1), '-overwrite': ('overwrite', 0), '-stats': ('stats', 0), '-oo': ('openOptions', 1, '+'),
           '-strict': ('strict', 0), '-ovr': ('overviewLevel', 1), '-mo': ('metadataOptions', 1, '+')}


def TranslateOptions(options=None, **kw):
    return _Options(options, kw, {**_COMMON, '-b': ('bandList', 1, '+'), '-outsize': ('_size', 2), '-tr': ('_res', 2, 'float'), '-srcwin': ('srcWin', 4, 'float'),
                                  '-projwin': ('projWin', 4, 'float'), '-a_srs': ('outputSRS', 1), '-a_nodata': ('noData', 1), '-a_ullr': ('outputBounds', 4, 'float'),
                                  '-unscale': ('unscale', 0), '-projwin_srs': ('projWinSRS', 1), '-epo': ('_epo', 0), '-eco': ('_eco', 0),
                                  '-a_scale': ('_scale', 1, 'float'), '-a_offset': ('_offset', 1, 'float'), **_scale_words(options)})


def _scale_words(options):
    """`-scale` may have none, two or four numbers after it."""
    words = ParseCommandLine(options)
    for i, w in enumerate(words):
        if w == '-scale':
            n = 0
            while i + 1 + n < len(words) and n < 4 and re.match(r'-?[\d.]+(e-?\d+)?$', words[i + 1 + n]):
                n += 1
            return {'-scale': ('scaleParams', n, 'float', '+')}
    return {}


def _all(v):
    return [] if v is None else list(v) if isinstance(v, (list, tuple)) else [v]


def _kind_of(v, otherwise):
    if v in (None, '', 0):
        return otherwise
    return v if isinstance(v, int) else GetDataTypeByName(v)


def _none(v):
    return None if v is None or str(v).lower() == 'none' else float(v)


def _finish(grid, name, o, driver='GTiff'):
    how = o.get('format') or ('MEM' if name == '' else driver)
    if how not in _DRIVERS:
        return _failed(f'Output driver `{how}\' not recognised.', CPLE_NotSupported)
    ds = Dataset(grid, str(name), how, how != 'MEM', _pairs(o.get('creationOptions') if not isinstance(o.get('creationOptions'), str) else [o['creationOptions']]))
    ds.FlushCache()
    _tell(o.get('callback'), 1.0, o.get('callback_data'))
    return ds


def _source(v):
    ds = Open(v) if not isinstance(v, Dataset) else v
    return None if ds is None else ds._open()


_RANGES = {1: (0, 255), 2: (0, 65535), 3: (-32768, 32767), 4: (0, 4294967295), 5: (-2147483648, 2147483647), 14: (-128, 127)}


def Translate(destName, srcDS, options=None, **kw):  # noqa: N803
    o = options if isinstance(options, _Options) else TranslateOptions(options, **kw)
    g = _source(srcDS)
    if g is None:
        return None
    bands = [int(b) for b in _all(o.get('bandList'))] or range(1, len(g.bands) + 1)
    how = R.way(o.get('resampleAlg'))
    x0, y0, w, h = o.get('srcWin') or (0, 0, g.width, g.height)
    if o.get('projWin'):
        ulx, uly, lrx, lry = o['projWin']
        if o.get('projWinSRS'):
            from qgis.core import QgsCoordinateTransform, QgsProject, QgsRectangle

            r = QgsCoordinateTransform(_crs(o['projWinSRS']), g.crs, QgsProject.instance()).transformBoundingBox(QgsRectangle(ulx, lry, lrx, uly))
            ulx, uly, lrx, lry = r.xMinimum(), r.yMaximum(), r.xMaximum(), r.yMinimum()
        (x0, y0), (x1, y1) = R.place(R.invert(g.gt), ulx, uly), R.place(R.invert(g.gt), lrx, lry)
        w, h = x1 - x0, y1 - y0
        if how == 'near':
            a, b = math.floor(x0 + 0.001), math.floor(y0 + 0.001)
            x0, y0, w, h = a, b, math.ceil(x1 - 0.001) - a, math.ceil(y1 - 0.001) - b
        if x0 >= g.width or y0 >= g.height or x0 + w <= 0 or y0 + h <= 0:
            return _failed('Computed -srcwin falls completely outside raster extent.')
    ow, oh = int(w + 0.5), int(h + 0.5)
    res = o.get('_res') or ((o['xRes'], o['yRes']) if o.get('xRes') else None)
    if res:
        ow, oh = int(w * abs(g.gt[1]) / res[0] + 0.5), int(h * abs(g.gt[5]) / res[1] + 0.5)
    size = o.get('_size') or (o.get('width') or o.get('widthPct') and f'{o["widthPct"]}%', o.get('height') or o.get('heightPct') and f'{o["heightPct"]}%')
    if any(size):
        ow, oh = (0 if not s else int(w0 * float(s[:-1]) / 100 + 0.5) if str(s).endswith('%') else int(float(s)) for s, w0 in zip(size, (w, h)))
        ow, oh = ow or int(oh * w / h + 0.5), oh or int(ow * h / w + 0.5)
    a, b = R.place(g.gt, x0, y0)
    gt = (a, g.gt[1] * w / ow, g.gt[2] * h / oh, b, g.gt[4] * w / ow, g.gt[5] * h / oh)
    if res:
        gt = (a, res[0], 0.0, b, 0.0, -res[1])
    if o.get('outputBounds'):
        ulx, uly, lrx, lry = o['outputBounds']
        gt = (ulx, (lrx - ulx) / ow, 0.0, uly, 0.0, (lry - uly) / oh)
    out = R.Grid(ow, oh, gt, _crs(o['outputSRS']) if o.get('outputSRS') else g.crs)
    out.placed, out.notes = g.placed or bool(o.get('outputBounds')), dict(g.notes)
    out.notes.update(v.split('=', 1) for v in _pairs(o.get('metadataOptions')))
    kx, ky = (res[0] / abs(g.gt[1]), res[1] / abs(g.gt[5])) if res and how != 'near' else (w / ow, h / oh)
    ex, ey = np.meshgrid(x0 + (np.arange(ow) + 0.5) * kx, y0 + (np.arange(oh) + 0.5) * ky)
    whole = float(x0).is_integer() and float(y0).is_integer() and (ow, oh) == (w, h) and x0 >= 0 and y0 >= 0 and x0 + w <= g.width and y0 + h <= g.height
    scales = o.get('scaleParams')
    for i, n in enumerate(bands):
        s = g.bands[n - 1]
        none = _none(o['noData']) if 'noData' in o else s.nodata
        if whole:
            got, there = s.window(int(x0), int(y0), ow, oh), True
        else:
            got, there = R.resample(s.values, s.good() if how != 'near' else np.ones(s.values.shape, bool), ex, ey, how, kx, ky)
        kind = _kind_of(o.get('outputType'), s.kind)
        if 'noData' in o and none is not None and kind in _RANGES and not _RANGES[kind][0] <= none <= _RANGES[kind][1]:
            none = None  # the band can't hold it
        if scales is not None:
            p = scales if scales is True or scales and not isinstance(scales[0], (list, tuple, bool)) else scales[min(i, len(scales) - 1)]
            p = [] if p is True else list(p)
            if len(p) < 2:
                v = s.values[s.good()]
                p = [float(v.min()), float(v.max())]
            low, high, a, b = (*p, 0.0, 255.0)[:4] if len(p) < 4 else p
            power = (_all(o.get('exponents')) or [1.0])[min(i, len(_all(o.get('exponents')) or [1.0]) - 1)]
            t = np.clip((np.asarray(got, 'f8') - low) / (high - low), 0, 1) if power != 1 else (np.asarray(got, 'f8') - low) / (high - low)
            got = t ** power * (b - a) + a
        elif o.get('unscale'):
            got = np.asarray(got, 'f8') * s.scale + s.offset
            kind = _kind_of(o.get('outputType'), GDT_Float32)
        b = R.Band(out, kind, none, R.cast(np.where(there, got, none or 0), kind), 1.0 if o.get('unscale') else s.scale, 0.0 if o.get('unscale') else s.offset, s.name)
        b.colours, b.meaning = s.colours, s.meaning
        out.bands.append(b)
    return _finish(out, destName, o)


def WarpOptions(options=None, **kw):
    return _Options(options, kw, {**_COMMON, '-s_srs': ('srcSRS', 1), '-t_srs': ('dstSRS', 1), '-te': ('outputBounds', 4, 'float'), '-te_srs': ('outputBoundsSRS', 1),
                                  '-tr': ('_res', 2, 'float'), '-ts': ('_size', 2, 'float'), '-tap': ('targetAlignedPixels', 0), '-srcnodata': ('srcNodata', 1),
                                  '-dstnodata': ('dstNodata', 1), '-dstalpha': ('dstAlpha', 0), '-cutline': ('cutlineDSName', 1), '-cl': ('cutlineLayer', 1),
                                  '-cwhere': ('cutlineWhere', 1), '-crop_to_cutline': ('cropToCutline', 0), '-et': ('errorThreshold', 1), '-order': ('polynomialOrder', 1),
                                  '-wt': ('workingType', 1), '-nosrcalpha': ('_nsa', 0), '-srcalpha': ('srcAlpha', 0), '-cblend': ('cutlineBlend', 1), '-nomd': ('_md', 0)})


def _cutline(o):
    """The polygons of `-cutline`: (geometry, system)."""
    from qgis.core import QgsGeometry, QgsVectorLayer

    v = o.get('cutlineDSName') or o.get('cutlineWKT')
    if not v:
        return []
    if hasattr(v, 'getFeatures'):
        layer = v
    elif o.get('cutlineWKT'):
        return [(QgsGeometry.fromWkt(v), _crs(o.get('cutlineSRS')))]
    else:
        name = o.get('cutlineLayer')
        layer = QgsVectorLayer(file_path(v) + (f'|layername={name}' if name and str(v).lower().endswith('.gpkg') else ''), 'cut', 'ogr')
    if hasattr(layer, 'isValid') and not layer.isValid():
        return _failed(f'Cannot open {v}.', CPLE_OpenFailed) or []
    if o.get('cutlineWhere'):
        layer.setSubsetString(o['cutlineWhere'])
    return [(QgsGeometry(f.geometry()), layer.crs() if hasattr(layer, 'crs') else layer.sourceCrs()) for f in layer.getFeatures()]


def _trimmed(g, crs, w, h, gt):
    """A grid without the outer rows and columns the raster doesn't reach."""
    ex, ey = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    x, y = R.place(R.invert(g.gt), *R.move(crs, g.crs, *R.place(gt, ex, ey)))
    there = (x >= 0) & (y >= 0) & (x <= g.width) & (y <= g.height)
    if not there.any():
        return w, h, gt
    cols, rows = np.flatnonzero(there.any(0)), np.flatnonzero(there.any(1))
    a, b, c, d = int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1
    return c - a, d - b, (gt[0] + a * gt[1], gt[1], 0.0, gt[3] + b * gt[5], 0.0, gt[5])


def Warp(destNameOrDestDS, srcDSOrSrcDSTab, options=None, **kw):  # noqa: N803
    o = options if isinstance(options, _Options) else WarpOptions(options, **kw)
    sources = [_source(s) for s in (srcDSOrSrcDSTab if isinstance(srcDSOrSrcDSTab, (list, tuple)) else [srcDSOrSrcDSTab])]
    if any(s is None for s in sources):
        return None
    if o.get('srcSRS'):
        for s in sources:
            s.crs = _crs(o['srcSRS'])
    how, cut = R.way(o.get('resampleAlg')), _cutline(o)
    none = None if o.get('srcNodata') is None else _none(str(o['srcNodata']).split()[0])
    if isinstance(destNameOrDestDS, Dataset):
        R.warp(sources, destNameOrDestDS._open(), how, none, cut)
        destNameOrDestDS._changed()
        return destNameOrDestDS
    first = sources[0]
    crs = _crs(o['dstSRS']) if o.get('dstSRS') else first.crs
    res = o.get('_res') or ((abs(o['xRes']), abs(o['yRes'])) if o.get('xRes') else None)
    size = [int(v) for v in o['_size']] if o.get('_size') else (int(o.get('width') or 0), int(o.get('height') or 0)) if o.get('width') or o.get('height') else None
    box, aligned, plain = o.get('outputBounds'), bool(o.get('targetAlignedPixels')), R._same(first.crs, crs)
    if box and o.get('outputBoundsSRS'):
        from qgis.core import QgsCoordinateTransform, QgsProject, QgsRectangle

        r = QgsCoordinateTransform(_crs(o['outputBoundsSRS']), crs, QgsProject.instance()).transformBoundingBox(QgsRectangle(*box))
        box = r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum()
    if cut and o.get('cropToCutline') and not box:
        parts = [R._moved(g, c, crs).boundingBox() for g, c in cut]
        box = (min(p.xMinimum() for p in parts), min(p.yMinimum() for p in parts), max(p.xMaximum() for p in parts), max(p.yMaximum() for p in parts))
        if plain and not res and not size:
            (x0, y1), (dx, dy) = (first.gt[0], first.gt[3]), first.cell()
            box = (x0 + math.ceil((box[0] - x0) / dx - 1e-6) * dx, y1 - math.floor((y1 - box[1]) / dy + 1e-6) * dy,
                   x0 + math.floor((box[2] - x0) / dx + 1e-6) * dx, y1 - math.ceil((y1 - box[3]) / dy - 1e-6) * dy)
            res = dx, dy
    if box is None and len(sources) > 1:
        fits = [R.fit(s, crs) for s in sources]
        boxes = [R.Grid(*f).box() for f in fits]
        box = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
        res = res or (min(f[2][1] for f in fits), min(-f[2][5] for f in fits))
    w, h, gt = R.fit(first, crs, res, size, box, aligned)
    if aligned and not o.get('outputBounds'):
        w, h, gt = _trimmed(first, crs, w, h, gt)
    want = o.get('dstNodata')
    target = none if want is None and none is not None else next((b.nodata for b in first.bands if b.nodata is not None), None) if want is None else _none(str(want).split()[0])
    out = R.Grid(w, h, gt, crs, [_kind_of(o.get('outputType'), b.kind) for b in first.bands], target)
    for b in out.bands:
        b.values = np.full((h, w), R.cast(np.float64(target or 0), b.kind)[()])
    for b, s in zip(out.bands, first.bands):
        b.scale, b.offset, b.name, b.colours, b.meaning = s.scale, s.offset, s.name, s.colours, s.meaning
    drawn = R.warp(sources, out, how, none, cut)
    if o.get('dstAlpha'):
        shown = np.any(drawn, 0) if drawn else np.zeros((h, w), bool)
        out.bands.append(R.Band(out, out.bands[0].kind, None, R.cast(np.where(shown, 255, 0), out.bands[0].kind)))
        out.bands[-1].meaning = GCI_AlphaBand
    return _finish(out, destNameOrDestDS, o)


def ReprojectImage(src_ds, dst_ds, src_wkt=None, dst_wkt=None, eResampleAlg=0, *_, **__):  # noqa: N803
    a, b = src_ds._open(), dst_ds._open()
    if src_wkt:
        a.crs = _crs(src_wkt)
    if dst_wkt:
        b.crs = _crs(dst_wkt)
    R.warp([a], b, R.way(eResampleAlg))
    dst_ds._changed()
    return CE_None


def AutoCreateWarpedVRT(src_ds, src_wkt=None, dst_wkt=None, eResampleAlg=0, *_):  # noqa: N803
    return Warp('', src_ds, format='MEM', srcSRS=src_wkt or None, dstSRS=dst_wkt or None, resampleAlg=eResampleAlg)


def BuildVRTOptions(options=None, **kw):
    return _Options(options, kw, {'-resolution': ('resolution', 1), '-separate': ('separate', 0), '-r': ('resampleAlg', 1), '-srcnodata': ('srcNodata', 1), '-te': ('outputBounds', 4, 'float'),
                                  '-vrtnodata': ('VRTNodata', 1), '-addalpha': ('addAlpha', 0), '-a_srs': ('outputSRS', 1), '-overwrite': ('overwrite', 0), '-tr': ('_res', 2, 'float'),
                                  '-hidenodata': ('hideNodata', 0), '-allow_projection_difference': ('allowProjectionDifference', 0), '-b': ('bandList', 1, '+'), '-q': ('quiet', 0), '-tap': ('targetAlignedPixels', 0)})


def BuildVRT(destName, srcDSOrSrcDSTab, options=None, **kw):  # noqa: N803
    """The mosaic itself, as a GeoTIFF under the name asked for: there is no virtual raster here."""
    o = options if isinstance(options, _Options) else BuildVRTOptions(options, **kw)
    sources = [_source(s) for s in (srcDSOrSrcDSTab if isinstance(srcDSOrSrcDSTab, (list, tuple)) else [srcDSOrSrcDSTab])]
    sources = [s for s in sources if s is not None]
    if not sources:
        return None
    boxes, cells = [s.box() for s in sources], [s.cell() for s in sources]
    box = o.get('outputBounds') or (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    pick = {'highest': min, 'lowest': max}.get(str(o.get('resolution') or 'average').lower(), lambda v: sum(v) / len(v))
    res = o.get('_res') or ((o['xRes'], o['yRes']) if o.get('xRes') else (pick([c[0] for c in cells]), pick([c[1] for c in cells])))
    w, h, gt = R.fit(sources[0], sources[0].crs, res, None, box, bool(o.get('targetAlignedPixels')))
    crs = _crs(o['outputSRS']) if o.get('outputSRS') else sources[0].crs
    apart = o.get('separate')
    models = [s.bands[0] for s in sources] if apart else [sources[0].bands[int(b) - 1] for b in _all(o.get('bandList'))] or sources[0].bands
    none = None if o.get('srcNodata') is None else _none(str(o['srcNodata']).split()[0])
    out = R.Grid(w, h, gt, crs)
    for m in models:
        nd = _none(str(o['VRTNodata']).split()[0]) if o.get('VRTNodata') is not None else m.nodata if none is None else none
        b = R.Band(out, m.kind, nd, None, m.scale, m.offset, m.name)
        b.values, b.meaning, b.colours = np.full((h, w), R.cast(np.float64(nd or 0), m.kind)[()]), m.meaning, m.colours
        out.bands.append(b)
    for i, s in enumerate(sources):
        s.crs = out.crs
        if apart:
            only = R.Grid(w, h, gt, crs)
            only.bands = [out.bands[i]]
            R.warp([s], only, R.way(o.get('resampleAlg')), none)
        else:
            R.warp([s], out, R.way(o.get('resampleAlg')), none, None, [s.bands.index(s.bands[int(b) - 1]) for b in _all(o.get('bandList'))] or None)
    return _finish(out, destName, {k: v for k, v in o.items() if k.startswith('callback')}, 'VRT')


def DEMProcessingOptions(options=None, **kw):
    return _Options(options, kw, {**_COMMON, '-z': ('zFactor', 1, 'float'), '-s': ('scale', 1, 'float'), '-az': ('azimuth', 1, 'float'), '-alt': ('altitude', 1, 'float'),
                                  '-combined': ('combined', 0), '-multidirectional': ('multiDirectional', 0), '-compute_edges': ('computeEdges', 0), '-b': ('band', 1),
                                  '-p': ('_percent', 0), '-alg': ('alg', 1), '-trigonometric': ('trigonometric', 0), '-zero_for_flat': ('zeroForFlat', 0)})


def DEMProcessing(destName, srcDS, processing, options=None, **kw):  # noqa: N803
    o = options if isinstance(options, _Options) else DEMProcessingOptions(options, **kw)
    g = _source(srcDS)
    if g is None:
        return None
    kind = {'TRI': 'tri', 'TPI': 'tpi', 'Roughness': 'roughness'}.get(processing, processing)
    if kind not in ('slope', 'aspect', 'hillshade', 'tri', 'tpi', 'roughness'):
        _host.absent(f'gdal.DEMProcessing: {processing}')
    b, (dx, dy), alg = g.bands[int(o.get('band') or 1) - 1], g.cell(), str(o.get('alg') or '').lower()
    v = R.gdal_terrain(kind, b.numbers(), dx, dy, bool(o.get('computeEdges')), float(o.get('zFactor') or 1), float(o.get('scale') or 1),
                       float(o.get('azimuth') if o.get('azimuth') is not None else 315), float(o.get('altitude') or 45),
                       bool(o.get('_percent')) or o.get('slopeFormat') == 'percent', alg.startswith('zev'), bool(o.get('trigonometric')), bool(o.get('zeroForFlat')),
                       bool(o.get('combined')), bool(o.get('multiDirectional')), alg != 'wilson')
    shade = kind == 'hillshade'
    out = g.like((1 if shade else 6,), 0 if shade else -9999)
    if kind == 'aspect' and o.get('zeroForFlat'):
        out.bands[0].nodata, v = None, R.filled(v, 0)
    out.bands[0].values = R.cast(R.filled(v, out.bands[0].nodata or 0), out.bands[0].kind)
    return _finish(out, destName, o)


def _shapes(layer, attribute=None):
    """A layer's geometries and one field, from QGIS's layers or OGR's."""
    from qgis.core import QgsGeometry

    if hasattr(layer, 'getFeatures'):
        for f in layer.getFeatures():
            yield QgsGeometry(f.geometry()), f[attribute] if attribute else None
        return
    layer.ResetReading()
    for f in layer:
        g = QgsGeometry()
        if f.GetGeometryRef() is not None:
            g.fromWkb(bytes(f.GetGeometryRef().ExportToWkb()))
        yield g, f.GetField(attribute) if attribute else None


def RasterizeLayer(dataset, bands, layer, pfnTransformer=None, pTransformArg=None, burn_values=(), options=(), callback=None, callback_data=None):  # noqa: N803
    asked = {k.upper(): v for k, v in (p.split('=', 1) for p in _pairs(options))}
    field, g = asked.get('ATTRIBUTE'), dataset._open()
    rows = [(s, v) for s, v in _shapes(layer, field)]
    for i, n in enumerate(bands):
        value = burn_values[min(i, len(burn_values) - 1)] if len(burn_values) else 255
        b = dataset.GetRasterBand(n)
        kept = [(s, float(value if field is None else v)) for s, v in rows if field is None or v is not None]
        R.burn(b._writable(), g.gt, [s for s, _ in kept], R.cast([v for _, v in kept], b.DataType).tolist(), asked.get('ALL_TOUCHED', '').upper() == 'TRUE',
               asked.get('MERGE_ALG', '').upper() == 'ADD')
    dataset._changed()
    _tell(callback, 1.0, callback_data)
    return CE_None


def RasterizeOptions(options=None, **kw):
    return _Options(options, kw, {**_COMMON, '-a': ('attribute', 1), '-burn': ('burnValues', 1, 'float', '+'), '-at': ('allTouched', 0), '-i': ('inverse', 0), '-l': ('layers', 1), '-b': ('bands', 1, '+'),
                                  '-where': ('where', 1), '-add': ('add', 0), '-tr': ('_res', 2, 'float'), '-ts': ('_size', 2, 'float'), '-te': ('outputBounds', 4, 'float'),
                                  '-a_nodata': ('noData', 1), '-init': ('initValues', 1), '-a_srs': ('outputSRS', 1), '-tap': ('targetAlignedPixels', 0), '-3d': ('useZ', 0)})


def Rasterize(destNameOrDestDS, srcDS, options=None, **kw):  # noqa: N803
    from qgis.core import QgsVectorLayer

    o = options if isinstance(options, _Options) else RasterizeOptions(options, **kw)
    if o.get('useZ'):
        _host.absent('gdal.Rasterize with heights (-3d)')
    if isinstance(srcDS, str):
        name = _all(o.get('layers'))
        layer = QgsVectorLayer(file_path(srcDS) + (f'|layername={name[0]}' if name and srcDS.lower().endswith('.gpkg') else ''), 'v', 'ogr')
        if not layer.isValid():
            return _failed(f'{srcDS}: could not be opened', CPLE_OpenFailed)
    else:
        layer = srcDS if hasattr(srcDS, 'getFeatures') else srcDS.GetLayer(_all(o.get('layers'))[0] if o.get('layers') else 0)
    if o.get('where'):
        layer = layer.clone() if hasattr(layer, 'clone') else layer
        (layer.setSubsetString if hasattr(layer, 'setSubsetString') else layer.SetAttributeFilter)(o['where'])
    field = o.get('attribute')
    rows = [(s, v) for s, v in _shapes(layer, field) if not s.isNull()]
    crs = _crs(o['outputSRS']) if o.get('outputSRS') else layer.crs() if hasattr(layer, 'crs') else _crs(layer.GetSpatialRef())
    made = not isinstance(destNameOrDestDS, Dataset) and not (isinstance(destNameOrDestDS, str) and not (o.get('_res') or o.get('_size') or o.get('xRes') or o.get('width'))
                                                              and os.path.exists(file_path(destNameOrDestDS)))
    if made:
        res = o.get('_res') or ((o['xRes'], o['yRes']) if o.get('xRes') else None)
        size = [int(v) for v in o['_size']] if o.get('_size') else (o.get('width'), o.get('height')) if o.get('width') else None
        box = o.get('outputBounds')
        if not box:
            boxes = [s.boundingBox() for s, _ in rows]
            box = [min(b.xMinimum() for b in boxes), min(b.yMinimum() for b in boxes), max(b.xMaximum() for b in boxes), max(b.yMaximum() for b in boxes)]
            if res and not size:  # half a cell more on each side
                (dx, dy), (x0, y0, x1, y1) = res, box
                box = [x0 - dx / 2, y0 - dy / 2, x1 + dx / 2, y1 + dy / 2]
        if res and o.get('targetAlignedPixels'):
            (dx, dy), (x0, y0, x1, y1) = res, box
            box = [math.floor(x0 / dx) * dx, math.floor(y0 / dy) * dy, math.ceil(x1 / dx) * dx, math.ceil(y1 / dy) * dy]
        w, h = size or (int(0.5 + (box[2] - box[0]) / res[0]), int(0.5 + (box[3] - box[1]) / res[1]))
        gt = (box[0], (box[2] - box[0]) / w if size else res[0], 0.0, box[3], 0.0, -(box[3] - box[1]) / h if size else -res[1])
        none = _none(o.get('noData'))
        n = max(1, len(_all(o.get('burnValues'))))
        g = R.Grid(w, h, gt, crs, [_kind_of(o.get('outputType'), GDT_Float64)] * n, none)
        start = _all(o.get('initValues'))
        for b in g.bands:
            b.values = np.full((h, w), R.cast(np.float64(float(str(start[0]).split()[0]) if start else none or 0), b.kind)[()])
    else:
        ds = Open(destNameOrDestDS, GA_Update) if isinstance(destNameOrDestDS, str) else destNameOrDestDS
        g = ds._open()
        crs = crs if crs is not None else g.crs
    values, chosen = _all(o.get('burnValues')) or [0.0 if field else 255.0], [int(b) for b in _all(o.get('bands'))] or range(1, len(g.bands) + 1)
    shapes = [R._moved(s, crs, g.crs) for s, _ in rows]
    if o.get('inverse') and shapes:
        shapes = None
    for i, n in enumerate(chosen):
        b = g.bands[n - 1]
        v = b.values if b.values.flags.writeable else b.values.copy()
        if shapes is None:
            inside = np.zeros(v.shape, bool)
            for s, _ in rows:
                if int(s.type()) == 2:  # only areas have an inside
                    R.burn(inside, g.gt, [R._moved(s, crs, g.crs)], [True], bool(o.get('allTouched')))
            last = rows[0][1] if field else values[min(i, len(values) - 1)]
            v = np.where(inside, v, R.cast(np.float64(last), b.kind))
        else:
            burns = [float(r) if field and r is not None and r == r else values[min(i, len(values) - 1)] for _, r in rows]
            R.burn(v, g.gt, shapes, R.cast(burns, b.kind).tolist(), bool(o.get('allTouched')), bool(o.get('add')))
        b.values = v
    if made:
        return _finish(g, destNameOrDestDS, o)
    ds._changed()
    ds.FlushCache()
    return ds


# Sums


def Polygonize(srcBand, maskBand, outLayer, iPixValField=0, options=(), callback=None, callback_data=None):  # noqa: N803
    from . import ogr

    b = srcBand._o
    ok = b.good() if maskBand is None else maskBand._o.values != 0
    for g, v in R.polygons(b, ok, '8CONNECTED=8' in [p.upper() for p in _pairs(options)]):
        f = ogr.Feature(outLayer.GetLayerDefn())
        if iPixValField >= 0:
            f.SetField(iPixValField, int(v))
        f.SetGeometry(ogr.CreateGeometryFromWkb(bytes(g.asWkb())))
        outLayer.CreateFeature(f)
    _tell(callback, 1.0, callback_data)
    return CE_None


def SieveFilter(srcBand, maskBand, dstBand, threshold, connectedness=4, *_, **__):  # noqa: N803
    b = srcBand._o
    dstBand.WriteArray(R.sieve(b.values, b.good() if maskBand is None else maskBand._o.values != 0, threshold, connectedness == 8))
    return CE_None


def ComputeProximity(srcBand, dstBand, options=(), *_, **__):  # noqa: N803
    o = {k.upper(): v for k, v in (p.split('=', 1) for p in _pairs(options))}
    b = srcBand._o
    v = b.values
    near = np.isin(v, [float(x) for x in o['VALUES'].split(',')]) if o.get('VALUES') else (v != 0) & b.good()
    unit = b.grid.cell() if o.get('DISTUNITS', 'PIXEL').upper() == 'GEO' else (1.0, 1.0)
    d = R.distances(near, *unit) if near.any() else np.full(v.shape, np.inf)
    none = float(o['NODATA']) if 'NODATA' in o else dstBand.GetNoDataValue()
    far = d > float(o.get('MAXDIST', 'inf')) if 'MAXDIST' in o else ~np.isfinite(d)
    if 'FIXED_BUF_VAL' in o:
        d = np.where(d > 0, float(o['FIXED_BUF_VAL']), 0)
    dstBand.WriteArray(np.where(far, 65535 if none is None else none, d))
    return CE_None


def FillNodata(targetBand, maskBand, maxSearchDist, smoothingIterations=0, *_, **__):  # noqa: N803
    b = targetBand._o
    v, done = R.fill(b.values, b.good() if maskBand is None else maskBand._o.values != 0, maxSearchDist, smoothingIterations)
    targetBand.WriteArray(np.where(done, v, b.values))
    return CE_None


def InfoOptions(options=None, **kw):
    return _Options(options, kw, {'-json': ('_json', 0), '-stats': ('stats', 0), '-mm': ('computeMinMax', 0), '-hist': ('reportHistograms', 0), '-proj4': ('reportProj4', 0)})


def Info(ds, options=None, **kw):
    o = options if isinstance(options, _Options) else InfoOptions(options, **kw)
    ds = Open(ds) if isinstance(ds, str) else ds
    if ds is None:
        return None
    g = ds._open()
    x0, y0, x1, y1 = g.box()
    corners = dict(upperLeft=[x0, y1], lowerLeft=[x0, y0], lowerRight=[x1, y0], upperRight=[x1, y1], center=[(x0 + x1) / 2, (y0 + y1) / 2])
    out = {'description': ds.GetDescription(), 'driverShortName': ds._d, 'driverLongName': ds.GetDriver().LongName, 'files': ds.GetFileList(),
           'size': [g.width, g.height], 'coordinateSystem': {'wkt': ds.GetProjection()}, 'geoTransform': list(g.gt), 'metadata': {'': ds.GetMetadata()},
           'cornerCoordinates': corners, 'bands': []}
    for i in range(len(g.bands)):
        b = ds.GetRasterBand(i + 1)
        row = {'band': i + 1, 'block': b.GetBlockSize(), 'type': GetDataTypeName(b.DataType), 'colorInterpretation': GetColorInterpretationName(b.GetColorInterpretation())}
        if b.GetNoDataValue() is not None:
            row['noDataValue'] = b.GetNoDataValue()
        if o.get('stats') or o.get('computeMinMax'):
            s = b.ComputeStatistics()
            row.update(zip(('minimum', 'maximum', 'mean', 'stdDev'), s), computedMin=s[0], computedMax=s[1])
        out['bands'].append(row)
    if o.get('_json') or o.get('format') == 'json':
        return out
    lines = [f'Driver: {ds._d}/{out["driverLongName"]}', f'Files: {", ".join(out["files"])}', f'Size is {g.width}, {g.height}', 'Coordinate System is:', ds.GetProjection(),
             f'Origin = ({g.gt[0]:.15f},{g.gt[3]:.15f})', f'Pixel Size = ({g.gt[1]:.15f},{g.gt[5]:.15f})']
    lines += [f'Band {b["band"]} Block={b["block"][0]}x{b["block"][1]} Type={b["type"]}, ColorInterp={b["colorInterpretation"]}' + (
        f'\n  NoData Value={b["noDataValue"]:g}' if 'noDataValue' in b else '') for b in out['bands']]
    return '\n'.join(lines) + '\n'


def MultiDimInfo(*_, **__):
    _host.absent('gdal.MultiDimInfo')


def VectorTranslate(destNameOrDestDS, srcDS, options=None, **kw):  # noqa: N803
    """Copies a layer to another file, with a filter and a new coordinate system if asked."""
    from qgis.core import QgsCoordinateTransform, QgsProject, QgsVectorFileWriter, QgsVectorLayer

    from . import ogr

    o = _Options(options if not isinstance(options, dict) else None, options if isinstance(options, dict) else kw, {
        '-f': ('format', 1), '-of': ('format', 1), '-t_srs': ('dstSRS', 1), '-s_srs': ('srcSRS', 1), '-where': ('where', 1), '-nln': ('layerName', 1), '-lco': ('layerCreationOptions', 1, '+'),
        '-overwrite': ('_o', 0), '-dsco': ('datasetCreationOptions', 1, '+'), '-nlt': ('geometryType', 1), '-skipfailures': ('skipFailures', 0), '-dim': ('dim', 1), '-append': ('_a', 0), '-update': ('_u', 0)})
    if not isinstance(srcDS, str) or not isinstance(destNameOrDestDS, str):
        _host.absent('gdal.VectorTranslate between open datasets', 'file names work')
    names = _all(o.get('layers')) + o.rest
    layer = QgsVectorLayer(file_path(srcDS) + (f'|layername={names[0]}' if names else ''), 'v', 'ogr')
    if not layer.isValid():
        return _failed(f'Unable to open datasource `{srcDS}\'', CPLE_OpenFailed)
    if o.get('where'):
        layer.setSubsetString(o['where'])
    if o.get('srcSRS'):
        layer.setCrs(_crs(o['srcSRS']))
    s = QgsVectorFileWriter.SaveVectorOptions()
    s.driverName = o.get('format') or QgsVectorFileWriter.driverForExtension(os.path.splitext(destNameOrDestDS)[1])
    s.layerName = o.get('layerName') or (names[0] if names else ogr.Open(srcDS).GetLayer(0).GetName())
    if s.driverName != 'GPKG' and layer.dataProvider().storageType() == 'GPKG':
        s.attributes, s.skipAttributeCreation = layer.attributeList()[1:], len(layer.fields()) < 2  # the row number, which QGIS shows as a field and GDAL doesn't
    if o.get('dstSRS'):
        s.ct = QgsCoordinateTransform(layer.crs(), _crs(o['dstSRS']), QgsProject.instance())
    got = QgsVectorFileWriter.writeAsVectorFormatV3(layer, file_path(destNameOrDestDS), QgsProject.instance().transformContext(), s)
    if got[0]:
        return _failed(got[1])
    return ogr.Open(destNameOrDestDS)


def VectorTranslateOptions(options=None, **kw):
    return options if options is not None else kw

