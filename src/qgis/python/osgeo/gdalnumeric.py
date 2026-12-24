from .gdal import *  # noqa: F401,F403
from . import fill

__getattr__ = fill('gdalnumeric', globals())


def BandReadAsArray(band, *a, **k):
    return band.ReadAsArray(*a, **k)


def BandWriteArray(band, array, *a, **k):
    return band.WriteArray(array, *a, **k)


def DatasetReadAsArray(ds, *a, **k):
    return ds.ReadAsArray(*a, **k)


def LoadFile(filename, *a, **k):
    from .gdal import Open

    ds = Open(filename)
    return None if ds is None else ds.ReadAsArray(*a, **k)


def OpenArray(array, prototype_ds=None, *_, **__):
    """An array as a raster in memory."""
    from qgis._raster import np

    from .gdal import GetDriverByName

    a = np.asarray(array)
    a = a[None] if a.ndim == 2 else a
    ds = GetDriverByName('MEM').Create('', a.shape[2], a.shape[1], a.shape[0], NumericTypeCodeToGDALTypeCode(a.dtype))
    ds.WriteArray(a)
    if prototype_ds is not None:
        ds.SetGeoTransform(prototype_ds.GetGeoTransform())
        ds.SetProjection(prototype_ds.GetProjection())
    return ds


def SaveArray(array, filename, format='GTiff', prototype=None):  # noqa: A002
    from .gdal import GetDriverByName

    return GetDriverByName(format).CreateCopy(filename, OpenArray(array, prototype))


def NumericTypeCodeToGDALTypeCode(kind):  # noqa: N802
    from qgis._raster import KINDS, np

    want = np.dtype(kind).newbyteorder('=')
    return next((k for k, d in KINDS.items() if np.dtype(d).newbyteorder('=') == want), 1 if want.kind == 'b' else None)


def GDALTypeCodeToNumericTypeCode(code):  # noqa: N802
    from qgis._raster import KINDS, np

    return np.dtype(KINDS[code]).type if code in KINDS else None
