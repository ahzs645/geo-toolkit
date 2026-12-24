"""Raster files and the sums over them, in numpy: what `osgeo.gdal`, QGIS's raster writer and calculator and the raster tools share.

A `Grid` holds bands of numbers and where they are. The page reads GeoTIFFs (geotiff.ts); they are written here."""
import importlib
import math
import os
import re
import struct
import zlib

from . import _host


def load(name):
    """A Python package the plugin may not have imported itself."""
    try:
        return importlib.import_module(name)
    except ImportError:
        import pyodide_js

        _host.wait_for(pyodide_js.loadPackage(name))
        importlib.invalidate_caches()
        return importlib.import_module(name)


class _Later:
    def __getattr__(self, name):
        return getattr(load('numpy'), name)


np = _Later()
# GDAL's numbers for kinds of cells, which are QGIS's too
KINDS = {1: 'u1', 2: '<u2', 3: '<i2', 4: '<u4', 5: '<i4', 6: '<f4', 7: '<f8', 12: '<u8', 13: '<i8', 14: 'i1'}
KIND_NAMES = {0: 'Unknown', 1: 'Byte', 2: 'UInt16', 3: 'Int16', 4: 'UInt32', 5: 'Int32', 6: 'Float32', 7: 'Float64', 8: 'CInt16', 9: 'CInt32',
              10: 'CFloat32', 11: 'CFloat64', 12: 'UInt64', 13: 'Int64', 14: 'Int8'}
LOWEST = -3.4028234663852886e+38


def file_path(name):
    """GDAL's files in memory are kept in a folder."""
    name = str(name)
    if name.startswith('/vsimem/'):
        name = '/tmp' + name
        os.makedirs(os.path.dirname(name), exist_ok=True)
    return name


def cast(values, kind):
    """Numbers as cells of a kind: rounded and kept in its range, as GDAL does."""
    a, to = np.asarray(values), np.dtype(KINDS[kind])
    if a.dtype == to:
        return a
    if to.kind == 'f':
        return a.astype(to)
    if a.dtype.kind == 'f':
        a = np.where(np.isnan(a), 0, np.trunc(a + np.copysign(0.5, a)))
    low = np.iinfo(to)
    return np.clip(a, low.min, low.max).astype(to)


def invert(gt):
    a, b, c, d, e, f = gt
    n = b * f - c * e
    if not n:
        return None
    return (c * d - a * f) / n, f / n, -c / n, (a * e - b * d) / n, -e / n, b / n


def place(gt, x, y):
    return gt[0] + gt[1] * x + gt[2] * y, gt[3] + gt[4] * x + gt[5] * y


class Band:
    def __init__(self, grid, kind, nodata=None, values=None, scale=1.0, offset=0.0, name='', read=None):
        self.grid, self.kind, self.nodata, self.scale, self.offset, self.name = grid, kind, nodata, scale, offset, name
        self._values, self._read, self.colours, self.meaning, self.notes = values, read, None, None, {}

    @property
    def values(self):
        if self._values is None:
            w, h = self.grid.width, self.grid.height
            self._values = np.zeros((h, w), KINDS[self.kind]) if self._read is None else self._read(0, 0, w, h).astype(KINDS[self.kind])
        return self._values

    @values.setter
    def values(self, v):
        self._values = v

    def window(self, x, y, w, h):
        if self._values is None and self._read is not None:
            return self._read(x, y, w, h).astype(KINDS[self.kind])
        return self.values[y:y + h, x:x + w]

    def good(self, values=None):
        """Which cells have data."""
        v = self.values if values is None else values
        ok = ~np.isnan(v) if v.dtype.kind == 'f' else np.ones(v.shape, bool)
        if self.nodata is not None and not math.isnan(self.nodata):
            ok &= v != (np.float32(self.nodata) if v.dtype == np.float32 else self.nodata)
        return ok

    def numbers(self):
        """As decimals, NaN where there is no data."""
        return np.where(self.good(), self.values.astype('f8'), np.nan)


class Grid:
    def __init__(self, width, height, gt=None, crs=None, kinds=(), nodata=None):
        self.width, self.height, self.gt, self.crs = int(width), int(height), tuple(gt or (0.0, 1.0, 0.0, 0.0, 0.0, 1.0)), crs
        self.placed, self.notes = gt is not None, {}
        self.bands = [Band(self, k, nodata) for k in kinds]

    @staticmethod
    def of(layer):
        """The grid behind a raster layer or its provider."""
        layer = getattr(layer, '_of', layer)
        info = layer._info
        if not info.get('width'):
            _host.absent('Reading a web map as numbers', layer.source())
        x0, y0, x1, y1 = info['extent']
        w, h = info['width'], info['height']
        g = Grid(w, h, info.get('gt') or (x0, (x1 - x0) / w, 0.0, y1, 0.0, -(y1 - y0) / h), layer._crs if layer._crs.isValid() else None)
        g.placed = info.get('placed', True)
        if not g.placed:
            g.gt = (0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
        for i, b in enumerate(info['bands']):
            g.bands.append(Band(g, _kind(b.get('type')), b.get('nodata'), None, b.get('scale', 1.0), b.get('offset', 0.0), b.get('name') or '', _reader(info, i + 1)))
        return g

    @staticmethod
    def open(path):
        """A raster file or address, or None."""
        from .core import QgsRasterLayer

        layer = QgsRasterLayer(file_path(path), 'x')
        return Grid.of(layer) if layer.isValid() else None

    def box(self):
        xs, ys = zip(*(place(self.gt, x, y) for x in (0, self.width) for y in (0, self.height)))
        return min(xs), min(ys), max(xs), max(ys)

    def cell(self):
        return abs(self.gt[1]), abs(self.gt[5])

    def like(self, kinds=(6,), nodata=None):
        return Grid(self.width, self.height, self.gt, self.crs, kinds, nodata)

    def save(self, path, options=()):
        with open(file_path(path), 'wb') as f:
            f.write(tiff(self, options))
        return path


def _kind(name):
    from .core._layers import _KINDS

    return _KINDS.get(str(name or 'float32').lower(), 6)


def _reader(info, band):
    if 'values' in info:
        return lambda x, y, w, h: np.asarray(info['values'][band - 1], 'f8').reshape(info['height'], info['width'])[y:y + h, x:x + w]

    def read(x, y, w, h):
        got = _host.bridge.readRaster(info['key'], band, x, y, w, h)
        if hasattr(got, 'then'):
            got = _host.wait_for(got)
        return np.array(got.to_py() if hasattr(got, 'to_py') else got, 'f8').reshape(h, w)

    return read


# Writing


def _number(v):
    v = float(v)
    return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)


def tiff(g, options=()):
    """A GeoTIFF's bytes. Options as GDAL's: COMPRESS=DEFLATE or LZW packs it (with DEFLATE); the rest only change the layout, so they are left out."""
    asked = dict(o.upper().split('=', 1) for o in options if '=' in o)
    pack = asked.get('COMPRESS', 'NONE') not in ('NONE', '')
    n = len(g.bands)
    kind = max((b.kind for b in g.bands), key=lambda k: (np.dtype(KINDS[k]).kind == 'f', np.dtype(KINDS[k]).itemsize)) if n else 1
    if kind in (12, 13):
        kind = 7
    cells = np.dtype(KINDS[kind])
    rows = max(1, 65536 // max(1, g.width * cells.itemsize))
    strips = []
    for b in g.bands:
        data = cast(b.values, kind)
        for y in range(0, g.height, rows):
            raw = data[y:y + rows].tobytes()
            strips.append(zlib.compress(raw, 6) if pack else raw)
    rgb = n in (3, 4) and kind == 1 and g.bands[0].meaning in (None, 3)
    palette = g.bands[0].colours if n == 1 and kind in (1, 2) else None
    tags = {}

    def tag(number, code, *values):
        tags[number] = (code, len(values), struct.pack('<' + {3: 'H', 4: 'I', 12: 'd'}[code] * len(values), *values))

    def text(number, t):
        raw = t.encode() + b'\0'
        tags[number] = (2, len(raw), raw)

    tag(256, 4, g.width)
    tag(257, 4, g.height)
    tag(258, 3, *[cells.itemsize * 8] * n)
    tag(259, 3, 8 if pack else 1)
    tag(262, 3, 3 if palette else 2 if rgb else 1)
    tag(277, 3, n)
    tag(278, 4, rows)
    tag(279, 4, *map(len, strips))
    tag(284, 3, 2 if n > 1 else 1)
    if palette:
        size = 1 << cells.itemsize * 8
        entries = [palette.get(i, (0, 0, 0, 255)) for i in range(size)]
        tag(320, 3, *(e[c] * 257 for c in range(3) for e in entries))
    extra = n - (3 if rgb else 1)
    if extra > 0:
        tag(338, 3, *([2] + [0] * (extra - 1) if rgb else [0] * extra))
    tag(339, 3, *[{'u': 1, 'i': 2, 'f': 3}[cells.kind]] * n)
    if g.placed:
        x0, dx, rx, y0, ry, dy = g.gt
        if rx or ry or dy > 0:
            tag(34264, 12, dx, rx, 0, x0, ry, dy, 0, y0, 0, 0, 0, 0, 0, 0, 0, 1)
        else:
            tag(33550, 12, dx, -dy, 0)
            tag(33922, 12, 0, 0, 0, x0, y0, 0)
    notes = []
    if g.crs is not None and g.crs.isValid():
        flat, code = g.crs.isGeographic(), g.crs.authid().partition(':')
        epsg = int(code[2]) if code[0] == 'EPSG' and code[2].isdigit() and int(code[2]) < 32767 else 32767
        keys = [(1024, 0, 1, 2 if flat else 1), (1025, 0, 1, 1)]
        if epsg == 32767:
            name = (g.crs.description() or 'unnamed').encode('ascii', 'replace').decode() + '|'
            text(34737, name)
            keys.append((1026, 34737, len(name), 0))
            notes.append(f'  <Item name="CRS">{_safe(g.crs.toWkt() or g.crs.toProj())}</Item>')
        keys.append((2048 if flat else 3072, 0, 1, epsg))
        tag(34735, 3, 1, 1, 0, len(keys), *(v for k in keys for v in k))
    for k, v in g.notes.items():
        if k != 'AREA_OR_POINT':
            notes.append(f'  <Item name="{_safe(k)}">{_safe(v)}</Item>')
    for i, b in enumerate(g.bands):
        for role, v, plain in (('scale', b.scale, 1), ('offset', b.offset, 0), ('description', b.name, '')):
            if v != plain:
                notes.append(f'  <Item name="{role.upper()}" sample="{i}" role="{role}">{_safe(v)}</Item>')
    if notes:
        text(42112, '<GDALMetadata>\n' + '\n'.join(notes) + '\n</GDALMetadata>\n')
    none = next((b.nodata for b in g.bands if b.nodata is not None), None)
    if none is not None:
        text(42113, 'nan' if math.isnan(none) else _number(none))
    # The header, then the tags with their long values, then the cells
    start = 8 + 2 + 12 * (len(tags) + 1) + 4
    far, at = b'', start
    entries = []
    sizes = {k: v for k, v in tags.items()}
    long = sum(len(v[2]) + (len(v[2]) & 1) for v in sizes.values() if len(v[2]) > 4) + (4 * len(strips) if len(strips) > 1 else 0)
    first = start + long
    where, offsets = first, []
    for s in strips:
        offsets.append(where)
        where += len(s) + (len(s) & 1)
    if where >= 1 << 32:
        raise RuntimeError('A GeoTIFF of more than 4 GB can\'t be written here')
    tag(273, 4, *offsets)
    for k in sorted(tags):
        code, count, raw = tags[k]
        if len(raw) > 4:
            entries.append(struct.pack('<HHII', k, code, count, at + len(far)))
            far += raw + b'\0' * (len(raw) & 1)
        else:
            entries.append(struct.pack('<HHI', k, code, count) + raw.ljust(4, b'\0'))
    out = [b'II*\0', struct.pack('<I', 8), struct.pack('<H', len(entries)), *entries, b'\0\0\0\0', far]
    for s in strips:
        out.append(s + b'\0' * (len(s) & 1))
    return b''.join(out)


def _safe(t):
    from xml.sax.saxutils import escape

    return escape(_number(t) if isinstance(t, float) else str(t), {'"': '&quot;'})


# Moving a grid onto another


def _same(a, b):
    return a is None or b is None or not a.isValid() or not b.isValid() or a == b


def move(a, b, x, y):
    """Coordinates from one system to another; NaN where that isn't possible."""
    if _same(a, b):
        return x, y
    from pyodide.ffi import to_js

    flat = np.stack([np.ravel(x), np.ravel(y)], 1).astype('f8').ravel()
    out = np.asarray(_host.bridge.project(a._proj, b._proj, to_js(flat)).to_py(), 'f8').reshape(-1, 2)
    out = np.where(np.isfinite(out), out, np.nan)
    return out[:, 0].reshape(np.shape(x)), out[:, 1].reshape(np.shape(x))


def _cubic(x):
    x = np.abs(x)
    return np.where(x <= 1, 1.5 * x ** 3 - 2.5 * x ** 2 + 1, np.where(x < 2, -0.5 * x ** 3 + 2.5 * x ** 2 - 4 * x + 2, 0))


def _spline(x):
    x = np.abs(x)
    return np.where(x <= 1, 2 / 3 - x ** 2 + x ** 3 / 2, np.where(x < 2, (2 - x) ** 3 / 6, 0))


KERNELS = {'bilinear': (1, lambda x: np.maximum(0, 1 - np.abs(x))), 'cubic': (2, _cubic), 'cubicspline': (2, _spline),
           'lanczos': (3, lambda x: np.where(np.abs(x) < 3, np.sinc(x) * np.sinc(x / 3), 0))}
WAYS = ['near', 'bilinear', 'cubic', 'cubicspline', 'lanczos', 'average', 'mode', None, 'max', 'min', 'med', 'q1', 'q3', 'sum', 'rms']


def way(v):
    """A resampling method by GDAL's number or name."""
    if v is None or v == '':
        return 'near'
    v = WAYS[int(v)] if isinstance(v, int) or str(v).isdigit() else str(v).lower()
    v = {'nearest': 'near', 'nearestneighbour': 'near', 'median': 'med', 'cubic_spline': 'cubicspline'}.get(v, v)
    if v not in WAYS:
        raise ValueError(f'Unknown resampling method: {v}')
    return v


def _pick(v, ok, x, y):
    """Values and whether there are any at whole cells, some of them outside."""
    inside = (x >= 0) & (x < v.shape[1]) & (y >= 0) & (y < v.shape[0])
    x, y = np.where(inside, x, 0).astype(int), np.where(inside, y, 0).astype(int)
    return v[y, x], ok[y, x] & inside


def resample(v, ok, sx, sy, how, kx=1.0, ky=1.0, spans=None, sharp=False):
    """A band at positions given in its cells (0 is the outer edge of the first). `kx`, `ky`: how many of its cells one result covers, or
    `spans`: the edges of each. `sharp`: as gdalwarp, bilinear and cubic take in more cells only from two cells to one up."""
    bad = ~(np.isfinite(sx) & np.isfinite(sy))
    sx, sy = np.where(bad, -9, sx), np.where(bad, -9, sy)
    if how == 'near':
        got, there = _pick(v, ok, np.floor(sx + 1e-10), np.floor(sy + 1e-10))
        return got, there & ~bad
    v = v.astype('f8')
    middle = (sx >= 0) & (sx <= v.shape[1]) & (sy >= 0) & (sy <= v.shape[0]) & ~bad
    if how in KERNELS:
        r, f = KERNELS[how]
        if sharp:
            kx, ky = (round(k) if k > 0.95 and abs(k - round(k)) < 0.05 else k for k in (kx, ky))
            if how in ('bilinear', 'cubic') and max(kx, ky) < 2:
                kx = ky = 1.0
        fx, fy = max(1.0, kx), max(1.0, ky)
        rx, ry = math.ceil(r * fx), math.ceil(r * fy)
        cx, cy = sx - 0.5, sy - 0.5
        ix, iy = np.floor(cx), np.floor(cy)
        total, weight, near = np.zeros(sx.shape), np.zeros(sx.shape), np.zeros(sx.shape)
        across = [(ix + i, f((ix + i - cx) / fx)) for i in range(1 - rx, rx + 1)]
        for j in range(1 - ry, ry + 1):
            wy = f((iy + j - cy) / fy)
            for x, wx in across:
                got, there = _pick(v, ok, x, iy + j)
                w = np.where(there, wx * wy, 0)
                total += np.where(there, got, 0) * w
                weight += w
                near += there
        if how == 'cubic' and fx == fy == 1:  # where one of the sixteen is missing, from the four round it
            total, weight = np.where(near == 16, (total, weight), _four(v, ok, cx, cy))
        there = middle & _pick(v, ok, np.floor(sx + 1e-10), np.floor(sy + 1e-10))[1] & (np.abs(weight) > 1e-6) & (near > 0)
        return np.where(there, total / np.where(there, weight, 1), 0), there
    # The cells one result covers
    x0, x1, y0, y1 = spans or (sx - kx / 2, sx + kx / 2, sy - ky / 2, sy + ky / 2)
    ix, iy = np.floor(x0 + 1e-9), np.floor(y0 + 1e-9)
    nx, ny = int(np.max(np.ceil(x1 - 1e-9) - ix)), int(np.max(np.ceil(y1 - 1e-9) - iy))
    values, shares = [], []
    for j in range(ny):
        # A raster's last cells also count for what is past them
        sharey = np.maximum(np.minimum(y1, np.where(iy + j == v.shape[0] - 1, y1, iy + j + 1)) - np.maximum(y0, iy + j), 0)
        for i in range(nx):
            share = np.maximum(np.minimum(x1, np.where(ix + i == v.shape[1] - 1, x1, ix + i + 1)) - np.maximum(x0, ix + i), 0) * sharey
            got, there = _pick(v, ok, ix + i, iy + j)
            values.append(np.where(there, got, np.nan))
            shares.append(np.where(there, share, 0))
    a, s = np.stack(values), np.stack(shares)
    a = np.where(s > 1e-9, a, np.nan)
    there = (s.sum(0) > 1e-9) & ~bad
    if how in ('average', 'sum', 'rms'):
        z = np.nan_to_num(a)
        got = (z * z * s if how == 'rms' else z * s).sum(0)
        return (got if how == 'sum' else np.where(there, got / np.where(there, s.sum(0), 1), 0) ** (0.5 if how == 'rms' else 1)), there
    if how == 'mode':
        votes = np.stack([(a == k).sum(0) for k in a])
        return np.nan_to_num(np.take_along_axis(a, votes.argmax(0)[None], 0)[0]), there
    a = np.sort(np.where(np.isnan(a), np.inf, a), 0)
    n = np.isfinite(a).sum(0)
    at = {'min': 0 * n, 'max': n - 1, 'med': (n + 1) // 2 - 1, 'q1': (n + 3) // 4 - 1, 'q3': (3 * n + 3) // 4 - 1}[how]
    return np.where(there, np.take_along_axis(a, np.clip(at, 0, len(a) - 1)[None], 0)[0], 0), there


def _four(v, ok, cx, cy):
    ix, iy = np.floor(cx), np.floor(cy)
    total, weight = np.zeros(cx.shape), np.zeros(cx.shape)
    for j in (0, 1):
        for i in (0, 1):
            got, there = _pick(v, ok, ix + i, iy + j)
            w = np.where(there, (1 - np.abs(ix + i - cx)) * (1 - np.abs(iy + j - cy)), 0)
            total, weight = total + np.where(there, got, 0) * w, weight + w
    return total, weight


def fit(g, crs, res=None, size=None, box=None, aligned=False):
    """The grid a raster takes in another system: (width, height, geotransform)."""
    if _same(g.crs, crs) and box is None and res is None and size is None and not (g.gt[2] or g.gt[4]):
        return g.width, g.height, g.gt
    n = 21
    t = np.linspace(0, 1, n)
    ex, ey = np.meshgrid(t * g.width, t * g.height)
    x, y = move(g.crs, crs, *place(g.gt, ex, ey))
    x0, x1, y0, y1 = np.nanmin(x), np.nanmax(x), np.nanmin(y), np.nanmax(y)
    if _same(g.crs, crs):
        dx, dy = g.cell()
    else:
        dx = dy = math.hypot(x[-1, -1] - x[0, 0], y[-1, -1] - y[0, 0]) / math.hypot(g.width, g.height)
    if box is not None:
        x0, y0, x1, y1 = box
    if res:
        dx, dy = res
    if aligned:
        x0, x1 = math.floor(x0 / dx + 1e-9) * dx, math.ceil(x1 / dx - 1e-9) * dx
        y0, y1 = math.floor(y0 / dy + 1e-9) * dy, math.ceil(y1 / dy - 1e-9) * dy
    if size:
        w, h = size
        w = w or max(1, int((x1 - x0) / ((y1 - y0) / h) + 0.5))
        h = h or max(1, int((y1 - y0) / ((x1 - x0) / w) + 0.5))
        return w, h, (float(x0), float((x1 - x0) / w), 0.0, float(y1), 0.0, float(-(y1 - y0) / h))
    w, h = max(1, int((x1 - x0) / dx + 0.5)), max(1, int((y1 - y0) / dy + 0.5))
    if box is not None and not res:
        dx, dy = (x1 - x0) / w, (y1 - y0) / h
    return w, h, (float(x0), float(dx), 0.0, float(y1), 0.0, float(-dy))


def warp(sources, out, how='near', none=None, cut=None, pairs=None):
    """Draws rasters into a grid, the last on top. `none`: the sources' own NoData instead of theirs; `cut`: polygons (geometry, system)
    outside which nothing is drawn. Gives which cells were drawn, band by band."""
    ex, ey = np.meshgrid(np.arange(out.width) + 0.5, np.arange(out.height) + 0.5)
    x, y = place(out.gt, ex, ey)
    drawn = [np.zeros((out.height, out.width), bool) for _ in out.bands]
    for g in sources:
        gx, gy = move(out.crs, g.crs, x, y)
        sx, sy = place(invert(g.gt), gx, gy)
        # How many of its cells one of the result covers, from the middle of the result
        i, j = out.height // 2, out.width // 2
        kx = abs(sx[i, min(j + 1, out.width - 1)] - sx[i, max(j - 1, 0)]) / max(1, min(j + 1, out.width - 1) - max(j - 1, 0))
        ky = abs(sy[min(i + 1, out.height - 1), j] - sy[max(i - 1, 0), j]) / max(1, min(i + 1, out.height - 1) - max(i - 1, 0))
        kx, ky = (kx if kx > 0 and math.isfinite(kx) else 1.0), (ky if ky > 0 and math.isfinite(ky) else 1.0)
        spans = None
        if how != 'near' and how not in KERNELS and not _same(out.crs, g.crs):  # between opposite corners of each cell
            back = invert(g.gt)
            (a, b), (c, d) = (place(back, *move(out.crs, g.crs, *place(out.gt, ex + q, ey + q))) for q in (-0.5, 0.5))
            spans = np.maximum(np.minimum(a, c), 0), np.minimum(np.maximum(a, c), g.width), np.maximum(np.minimum(b, d), 0), np.minimum(np.maximum(b, d), g.height)
        kept = None
        if cut:
            kept = np.zeros((g.height, g.width), bool)
            for geometry, crs in cut:
                burn(kept, g.gt, [_moved(geometry, crs, g.crs)], [True])
        for k, (target, done) in enumerate(zip(out.bands, drawn)):
            if pairs is None and k >= len(g.bands):
                continue
            b = g.bands[k if pairs is None else pairs[k]]
            ok = b.good() if none is None else b.values != none
            if kept is not None:
                ok &= kept
            got, there = resample(b.values, ok, sx, sy, how, kx, ky, spans, True)
            target.values = np.where(there, cast(got, target.kind), target.values)
            done |= there
    return drawn


def _moved(geometry, a, b):
    from .core import QgsCoordinateTransform, QgsGeometry, QgsProject

    g = QgsGeometry(geometry)
    if not _same(a, b):
        g.transform(QgsCoordinateTransform(a, b, QgsProject.instance()))
    return g


# Shapes to cells and back


def _spans(rings, height):
    """The stretches of cells whose middles are inside, row by row."""
    ends = {}
    for ring in rings:
        for (ax, ay), (bx, by) in zip(ring, ring[1:]):
            if ay > by:
                ax, ay, bx, by = bx, by, ax, ay
            for r in range(max(0, math.ceil(ay - 0.5)), min(height, math.ceil(by - 0.5))):
                ends.setdefault(r, []).append(ax + (r + 0.5 - ay) * (bx - ax) / (by - ay))
    for r, xs in ends.items():
        xs.sort()
        for a, b in zip(xs[::2], xs[1::2]):
            yield r, math.floor(a + 0.5), math.floor(b + 0.5)


def _line(points):
    """The cells of a line, one a step (Bresenham's way)."""
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        x, y, tx, ty = (math.floor(v) for v in (ax, ay, bx, by))
        dx, dy = abs(tx - x), abs(ty - y)
        ix, iy = (1 if tx > x else -1), (1 if ty > y else -1)
        if dx >= dy:
            e, up, over = 2 * dy - dx, 2 * dy, 2 * (dy - dx)
            for k in range(dx + 1):
                yield x, y
                x += ix
                if e >= 0:
                    y, e = y + iy, e + over
                else:
                    e += up
        else:
            e, up, over = 2 * dx - dy, 2 * dx, 2 * (dx - dy)
            for k in range(dy + 1):
                yield x, y
                y += iy
                if e >= 0:
                    x, e = x + ix, e + over
                else:
                    e += up


def _touched(points, edge=False):
    """Every cell a line passes through. `edge`: it goes round an area, and along the cells' own edges it touches none."""
    if not edge:
        yield from ((math.floor(x), math.floor(y)) for x, y in points[:-1] or points)
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        if edge and (ax == bx and ax == math.floor(ax) or ay == by and ay == math.floor(ay)):
            continue
        cuts = [0.0, 1.0]
        for a, b in ((ax, bx), (ay, by)):
            if a != b:
                lo, hi = sorted((a, b))
                cuts += [(k - a) / (b - a) for k in range(math.ceil(lo), math.floor(hi) + 1)]
        cuts = sorted(t for t in cuts if 0 <= t <= 1)
        if len(cuts) == 2 and cuts[0] == cuts[1]:
            yield math.floor(ax), math.floor(ay)
        for s, t in zip(cuts, cuts[1:]):
            if t > s:
                m = (s + t) / 2
                yield math.floor(ax + m * (bx - ax)), math.floor(ay + m * (by - ay))


def burn(target, gt, geometries, values, touched=False, add=False):
    """Draws geometries into an array, each with its value (or one for each corner's height)."""
    back, (h, w) = invert(gt), target.shape
    for g, v in zip(geometries, values):
        if g is None or g.isNull():
            continue
        kind, cells = int(g.type()), set()
        parts = [[[place(back, p[0], p[1]) for p in ring] for ring in part] for part in g._rings()]
        if kind == 2:
            spans = [s for part in parts for s in _spans(part, h)]
            if touched:
                cells = {c for part in parts for ring in part for c in _touched(ring, True)}
            if not cells and not add:
                for r, a, b in spans:
                    target[r, max(a, 0):max(b, 0)] = v
                continue
            cells |= {(x, r) for r, a, b in spans for x in range(max(a, 0), min(b, w))}
        elif kind == 1:
            cells = {c for part in parts for ring in part for c in (_touched if touched else _line)(ring)}
        else:
            cells = [(math.floor(p[0]), math.floor(p[1])) for part in parts for ring in part for p in ring]
        for x, y in cells:
            if 0 <= x < w and 0 <= y < h:
                target[y, x] = target[y, x] + v if add else v


def regions(v, ok, eight=False):
    """Numbers each patch of equal cells: (numbers from 0, -1 where there is no data; how many)."""
    h, w = v.shape
    start = np.ones((h, w), bool)
    start[:, 1:] = (v[:, 1:] != v[:, :-1]) | (ok[:, 1:] != ok[:, :-1])
    run = np.cumsum(start.ravel()).reshape(h, w) - 1
    top = list(range(int(run[-1, -1]) + 1))

    def root(i):
        while top[i] != i:
            top[i] = top[top[i]]
            i = top[i]
        return i

    for da, db in (((0, w), (0, w)), ((0, w - 1), (1, w)), ((1, w), (0, w - 1)))[:3 if eight else 1]:
        a, b = (slice(None, -1), slice(*da)), (slice(1, None), slice(*db))
        both = (v[a] == v[b]) & ok[a] & ok[b]
        for i, j in np.unique(np.stack([run[a][both], run[b][both]], 1), axis=0).tolist():
            i, j = root(i), root(j)
            if i != j:
                top[max(i, j)] = min(i, j)
    names, out = {}, np.empty(len(top), int)
    good = np.zeros(len(top), bool)
    good[run.ravel()] = ok.ravel()
    for i in range(len(top)):
        out[i] = names.setdefault(root(i), len(names)) if good[i] else -1
    return out[run], len(names)


def outlines(numbers, count, eight=False):
    """The rings round each patch, in cells: a list for each patch, the outer ring first."""
    h, w = numbers.shape
    p = np.full((h + 2, w + 2), -1)
    p[1:-1, 1:-1] = numbers
    edges = [{} for _ in range(count)]
    # Each edge runs with its patch on the right hand (rows go down)
    for (r, c), a, b in _borders(p[:-1, 1:-1], p[1:, 1:-1]):
        if b >= 0:
            edges[b].setdefault((c, r), []).append((c + 1, r))
        if a >= 0:
            edges[a].setdefault((c + 1, r), []).append((c, r))
    for (r, c), a, b in _borders(p[1:-1, :-1], p[1:-1, 1:]):
        if a >= 0:
            edges[a].setdefault((c, r), []).append((c, r + 1))
        if b >= 0:
            edges[b].setdefault((c, r + 1), []).append((c, r))
    out = []
    for e in edges:
        rings = []
        while e:
            first = min(e)
            ring, at, way_ = [first], first, None
            while True:
                nexts = e[at]
                if len(nexts) > 1 and way_:
                    right = (-way_[1], way_[0])
                    want = [(at[0] + right[0], at[1] + right[1]), (at[0] - right[0], at[1] - right[1])]
                    to = next(q for q in (want[::-1] if eight else want) if q in nexts)
                else:
                    to = nexts[0]
                nexts.remove(to)
                if not nexts:
                    del e[at]
                now = (to[0] - at[0], to[1] - at[1])
                if now == way_:
                    ring[-1] = to
                else:
                    ring.append(to)
                at, way_ = to, now
                if at == first and not (len(e.get(at, ())) and eight):
                    break
                if at == first and at not in e:
                    break
            if len(ring) > 3 and (ring[1][0] - ring[0][0]) * (ring[-1][1] - ring[-2][1]) == (ring[1][1] - ring[0][1]) * (ring[-1][0] - ring[-2][0]):
                ring = ring[1:-1] + [ring[1]]
            rings.append(ring)
        area = [sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:])) for r in rings]
        outer = max(range(len(rings)), key=lambda i: abs(area[i])) if rings else 0
        out.append([rings[outer]] + [r for i, r in enumerate(rings) if i != outer] if rings else [])
    return out


def _borders(a, b):
    r, c = np.nonzero(a != b)
    return zip(zip(r.tolist(), c.tolist()), a[r, c].tolist(), b[r, c].tolist())


def polygons(band, mask=None, eight=False):
    """(geometry, value) of each patch of equal cells."""
    from .core import QgsGeometry, QgsPointXY

    ok = band.good() if mask is None else mask
    numbers, count = regions(band.values, ok, eight)
    value = np.zeros(count, band.values.dtype)
    value[numbers[numbers >= 0]] = band.values[numbers >= 0]
    for rings, v in zip(outlines(numbers, count, eight), value.tolist()):
        yield QgsGeometry.fromPolygonXY([[QgsPointXY(*place(band.grid.gt, *p)) for p in ring] for ring in rings]), v


def sieve(v, ok, least, eight=False):
    """Patches of fewer cells than `least` take the value of their largest neighbour, the first one met row by row where two are as large."""
    numbers, count = regions(v, ok, eight)
    size = np.bincount(numbers[numbers >= 0], minlength=count).tolist()
    value = np.zeros(count, v.dtype)
    value[numbers[numbers >= 0]] = v[numbers >= 0]
    p = np.pad(numbers, ((1, 0), (1, 1)), constant_values=-1)
    beside = [p[:-1, 1:-1], *([p[:-1, :-2], p[:-1, 2:]] if eight else []), p[1:, :-2]]
    pairs = np.stack([np.stack([numbers, q], 2) for q in beside], 2).reshape(-1, 2)
    pairs = pairs[(pairs[:, 0] != pairs[:, 1]) & (pairs >= 0).all(1)]
    _, first = np.unique(pairs[:, 0] * count + pairs[:, 1], return_index=True)
    big = {}
    for i, j in pairs[np.sort(first)].tolist():
        for a, b in ((i, j), (j, i)):
            if a not in big or size[b] > size[big[a]]:
                big[a] = b
    out = value.copy()
    for i in range(count):
        at, seen = i, set()
        while size[at] < least and at in big and at not in seen:
            seen.add(at)
            at = big[at]
        if size[at] >= least:
            out[i] = value[at]
    return np.where(numbers >= 0, out[numbers], v)


def distances(near, dx=1.0, dy=1.0):
    """How far each cell is from the nearest marked one."""
    h, w = near.shape
    rows = np.arange(h)[:, None]
    above = np.maximum.accumulate(np.where(near, rows, -1e9), 0)
    below = np.minimum.accumulate(np.where(near, rows, 1e9)[::-1], 0)[::-1]
    up = np.minimum(rows - above, below - rows) * dy
    x = np.arange(w)
    apart = ((x[:, None] - x[None]) * dx) ** 2
    return np.sqrt(np.stack([(r[None] ** 2 + apart).min(1) for r in up]))


def fill(v, ok, reach, smooth=0):
    """Cells without data from the nearest one in each quarter round them, by the inverse of their distance."""
    out, h, w = v.astype('f8'), *v.shape
    done, reach = ok.copy(), int(reach)
    y, x = np.mgrid[-reach:reach + 1, -reach:reach + 1]
    far = np.hypot(x, y)
    quarters = []
    for inside, tie in ((((y <= 0) & (x <= 0)), 1), ((y > 0) & (x <= 0), 1), ((y <= 0) & (x > 0), 1), ((y > 0) & (x > 0), -1)):
        dy, dx, d = (q[inside & (far <= reach)] for q in (y, x, far))
        order = np.lexsort((tie * np.abs(dx), d))
        quarters.append((dy[order], dx[order], d[order]))
    p, q = np.pad(ok, reach), np.pad(np.where(ok, out, 0), reach)
    for r, c in zip(*np.nonzero(~ok)):
        total = weight = 0.0
        for dy, dx, d in quarters:
            there = p[r + reach + dy, c + reach + dx]
            if there.size and there[i := int(there.argmax())]:
                total, weight = total + q[r + reach + dy[i], c + reach + dx[i]] / d[i], weight + 1 / d[i]
        if weight:
            out[r, c], done[r, c] = total / weight, True
    for _ in range(int(smooth)):
        p, q = np.pad(np.where(done, out, 0), 1), np.pad(done.astype('f8'), 1)
        s = sum(p[1 + i:h + 1 + i, 1 + j:w + 1 + j] for i in (-1, 0, 1) for j in (-1, 0, 1))
        n = sum(q[1 + i:h + 1 + i, 1 + j:w + 1 + j] for i in (-1, 0, 1) for j in (-1, 0, 1))
        out = np.where(done & ~ok, s / np.maximum(n, 1), out)
    return out, done


# Terrain: each cell from the nine round it


def nine(v):
    p = np.pad(v, 1, constant_values=np.nan)
    h, w = v.shape
    return {(r, c): p[1 + r:1 + r + h, 1 + c:1 + c + w] for r in (-1, 0, 1) for c in (-1, 0, 1)}


def _difference(n, east, cell):
    """The slope along one axis after Horn, from the neighbours there are."""
    total = count = 0
    for o in (-1, 0, 1):
        low, mid, high = (n[(o, k)] if east else n[(k, o)] for k in (-1, 0, 1))
        a, b, c = ~np.isnan(low), ~np.isnan(mid), ~np.isnan(high)
        w = 2 if o == 0 else 1
        if not east and o == -1:
            b = b & (c | np.isnan(n[(0, 1)]))  # QGIS leaves the western column out where its southern cell is missing
        x, y, z = (np.nan_to_num(k) for k in (low, mid, high))
        total = total + np.select([a & c, a & b, b & c], [(z - x) * w, (y - x) * w, (z - y) * w], 0)
        count = count + np.select([a & c, a & b, b & c], [2 * w, w, w], 0)
    return np.where(count > 0, total / np.where(count > 0, count, 1) / cell, np.nan)


def terrain(kind, v, dx, dy, z=1.0, azimuth=300.0, zenith=40.0):
    """QGIS's own filters: slope, aspect, hillshade and ruggedness."""
    n = nine(v)
    if kind == 'ruggedness':
        return np.where(np.isnan(v), np.nan, np.sqrt(sum(np.nan_to_num((n[k] - v) ** 2) for k in n)))
    ex, ny = _difference(n, True, dx) * z, -_difference(n, False, dy) * z
    steep = np.arctan(np.hypot(ex, ny))
    if kind == 'slope':
        return np.degrees(steep)
    facing = np.arctan2(-ex, -ny)
    if kind == 'aspect':
        return np.where((ex == 0) & (ny == 0), 0, np.degrees(facing) % 360)
    az, high = math.radians(azimuth), math.radians(90 - zenith)
    return np.maximum(0, 255 * (math.sin(high) * np.cos(steep) + math.cos(high) * np.sin(steep) * np.cos(az - facing)))


def gdal_terrain(kind, v, dx, dy, edges=False, z=1.0, scale=1.0, azimuth=315.0, altitude=45.0, percent=False, thorne=False, trig=False, flat0=False,
                 combined=False, multi=False, riley=False):
    """What gdaldem computes: only where all nine cells are there, or with `edges` from those that are."""
    n = nine(v)
    if edges:
        p = np.pad(v, 1, constant_values=np.nan)
        for inner, outer, further in (((0, slice(1, -1)), 0, 1), ((-1, slice(1, -1)), -1, -2)):
            p[inner] = 2 * v[outer] - v[further]
        p[1:-1, 0], p[1:-1, -1] = 2 * v[:, 0] - v[:, 1], 2 * v[:, -1] - v[:, -2]
        h, w = v.shape
        n = {(r, c): p[1 + r:1 + r + h, 1 + c:1 + c + w].copy() for r in (-1, 0, 1) for c in (-1, 0, 1)}
        for row in (0, h - 1):  # in the corners the end column stands in for the one outside
            for col, side in ((0, -1), (w - 1, 1)):
                for r in (-1, 0, 1):
                    n[(r, side)][row, col] = n[(r, 0)][row, col]
        n = {k: np.where(np.isnan(q), v, q) for k, q in n.items()}
    if kind == 'roughness':
        s = np.stack(list(n.values()))
        return s.max(0) - s.min(0)
    round_ = [n[k] for k in n if k != (0, 0)]
    if kind == 'tpi':
        return v - sum(round_) / 8
    if kind == 'tri':
        return np.sqrt(sum((q - v) ** 2 for q in round_)) if riley else sum(np.abs(q - v) for q in round_) / 8
    if thorne:
        ex, sy = (n[(0, 1)] - n[(0, -1)]) / (2 * dx), (n[(1, 0)] - n[(-1, 0)]) / (2 * dy)
        for k in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
            ex = ex + 0 * n[k]
    else:
        ex = (n[(-1, 1)] + 2 * n[(0, 1)] + n[(1, 1)] - n[(-1, -1)] - 2 * n[(0, -1)] - n[(1, -1)]) / (8 * dx)
        sy = (n[(1, -1)] + 2 * n[(1, 0)] + n[(1, 1)] - n[(-1, -1)] - 2 * n[(-1, 0)] - n[(-1, 1)]) / (8 * dy)
    ex, ny = ex * z / scale, -sy * z / scale
    rise = np.hypot(ex, ny)
    if kind == 'slope':
        return np.where(np.isnan(v), np.nan, rise * 100 if percent else np.degrees(np.arctan(rise)))
    facing = np.arctan2(-ex, -ny)
    if kind == 'aspect':
        flat = rise == 0
        a = np.degrees(facing) % 360
        return np.where(flat, 0 if flat0 else np.nan, np.where(np.isnan(v), np.nan, (90 - a) % 360 if trig else a))
    steep = np.arctan(rise)

    def lit(az):
        return math.sin(high) * np.cos(steep) + math.cos(high) * np.sin(steep) * np.cos(math.radians(az) - facing)

    high = math.radians(altitude)
    if multi:
        w = [(a, np.cos(facing - math.radians(a)) ** 2) for a in (225, 270, 315, 360)]
        light = sum(np.maximum(0, lit(a)) * k for a, k in w) / 2
    else:
        light = lit(azimuth)
    if combined:
        light = 1 - np.arccos(np.clip(light, -1, 1)) * np.arctan(rise) / (math.pi / 2) ** 2
    return np.where(np.isnan(v), np.nan, 1 + 254 * np.maximum(0, light))


# The raster calculator


class CalcError(Exception):
    pass


_TOKENS = re.compile(r'\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|"((?:[^"]|"")*)"|(!=|<=|>=|[-+*/^(),<>=])|([A-Za-z_][\w@.]*))')


def _parse(text):
    """A formula as nested tuples."""
    tokens, at = [], 0
    text = text.strip()
    while at < len(text):
        m = _TOKENS.match(text, at)
        if not m:
            raise CalcError(f'syntax error, unexpected {text[at:at + 10]!r}')
        at = m.end()
        n, ref, sign, word = m.groups()
        if n is not None:
            tokens.append(('n', float(n)))
        elif ref is not None:
            tokens.append(('ref', ref.replace('""', '"')))
        elif sign:
            tokens.append(('', sign))
        elif word.lower() in ('and', 'or'):
            tokens.append(('', word.lower()))
        elif word.lower() in _FUNCTIONS:
            tokens.append(('call', word.lower()))
        else:
            tokens.append(('ref', word))
        while at < len(text) and text[at].isspace():
            at += 1
    tokens.append(('', ''))
    i = 0

    def take(*signs):
        nonlocal i
        if tokens[i][0] == '' and tokens[i][1] in signs and tokens[i][1]:
            i += 1
            return tokens[i - 1][1]
        return None

    def need(sign):
        if not take(sign):
            raise CalcError(f'syntax error, unexpected {tokens[i][1] or "end of formula"!r}, expecting {sign!r}')

    levels = [('and',), ('or',), ('!=',), ('>=',), ('<=',), ('=', '<', '>'), ('+', '-'), ('*', '/')]

    def level(k):
        if k == len(levels):
            return power()
        left = level(k + 1)
        while s := take(*levels[k]):
            left = (s, left, level(k + 1))
        return left

    def minus():
        if take('-'):
            return ('neg', minus())
        if take('+'):
            return minus()
        return atom()

    def power():
        left = minus()
        while take('^'):
            left = ('^', left, minus())
        return left

    def atom():
        nonlocal i
        kind, v = tokens[i]
        if kind == 'n' or kind == 'ref':
            i += 1
            return kind, v
        if kind == 'call':
            i += 1
            need('(')
            inside = [level(0)]
            while take(','):
                inside.append(level(0))
            need(')')
            if len(inside) != _FUNCTIONS[v]:
                raise CalcError(f'{v}() takes {_FUNCTIONS[v]} values')
            return ('call', v, *inside)
        if take('('):
            inside = level(0)
            need(')')
            return inside
        raise CalcError(f'syntax error, unexpected {v or "end of formula"!r}')

    tree = level(0)
    if tokens[i] != ('', ''):
        raise CalcError(f'syntax error, unexpected {tokens[i][1]!r}')
    return tree


_FUNCTIONS = {'sqrt': 1, 'cos': 1, 'sin': 1, 'tan': 1, 'acos': 1, 'asin': 1, 'atan': 1, 'ln': 1, 'log10': 1, 'abs': 1, 'min': 2, 'max': 2, 'if': 3}


def references(text):
    out, todo = [], [_parse(text)]
    while todo:
        t = todo.pop()
        if t[0] == 'ref':
            out.append(t[1])
        else:
            todo += [k for k in t[1:] if isinstance(k, tuple)]
    return list(dict.fromkeys(out))


def calculate(text, of, shape):
    """A calculator formula over arrays; `of(name)` gives a band as decimals with NaN for NoData. Sums that have no answer are NoData."""

    def go(t):
        k = t[0]
        if k == 'n':
            return np.float64(t[1])
        if k == 'ref':
            return of(t[1])
        if k == 'neg':
            return -go(t[1])
        if k == 'call':
            a = [go(x) for x in t[2:]]
            if t[1] == 'if':
                return np.where(np.isnan(a[0]), np.nan, np.where(a[0] != 0, a[1], a[2]))
            f = {'ln': 'log', 'abs': 'abs', 'min': 'minimum', 'max': 'maximum', 'acos': 'arccos', 'asin': 'arcsin', 'atan': 'arctan'}.get(t[1], t[1])
            return getattr(np, f)(*a)
        a, b = go(t[1]), go(t[2])
        if k in ('+', '-', '*'):
            return a + b if k == '+' else a - b if k == '-' else a * b
        if k == '/':
            return np.where(b == 0, np.nan, a / np.where(b == 0, 1, b))
        if k == '^':
            return np.power(a, b)
        got = {'=': lambda: a == b, '!=': lambda: a != b, '<': lambda: a < b, '>': lambda: a > b, '<=': lambda: a <= b, '>=': lambda: a >= b,
               'and': lambda: (a != 0) & (b != 0), 'or': lambda: (a != 0) | (b != 0)}[k]()
        return np.where(np.isnan(a) | np.isnan(b), np.nan, got)

    tree = _parse(text)
    with np.errstate(all='ignore'):
        v = np.broadcast_to(np.asarray(go(tree), 'f8'), shape)
    return np.where(np.isfinite(v), v, np.nan)


def filled(values, nodata):
    return np.where(np.isnan(values), nodata, values)

