"""Rasters: the Raster object with map algebra, the grid a tool works on, and GeoTIFF files.

A raster is a Dataset, so it lies in state.data under its path. The methods on plain arrays are in grids.py and the tools in
spatial.py and rasterdata.py. SciPy and rasterio are imported where they are needed: the page fetches them only for a run
that has to do with rasters.
"""
import itertools
import math
import re
import weakref
from collections import namedtuple

import numpy as np
import pyproj
import shapely

from . import core as T, grids
from .core import offer
from .data import Dataset, Extent, Field, Geometry, Layer, Point, SpatialReference, _to
from .sql import _tokens, where as _where
from .state import ExecuteError, Unsupported, env, state

MOST = 60_000_000  # cells of a grid: every step holds a few copies of it in memory
MANY = 4_000_000  # cells from which a run says that it will take a while


def chosen(value, default):
    return str(value).upper() if not isinstance(value, (int, float)) and blank(value) is not None else default


def agreed(value, word, default=False):
    """Whether a check box is on. Tools take its word or a yes, and a model keeps "true" and "false"."""
    return default if blank(value) is None else value if isinstance(value, bool) else str(value).upper() in (word, "TRUE")


def blank(v):
    """None for a value left out: None, "" or "#"."""
    return None if v is None or isinstance(v, str) and v in ("", "#") else v


def cannot(what):
    raise Unsupported(what)


def note(text):
    """A warning, once a run."""
    if (1, text) not in state.messages:
        state.say(1, text)


# --- grids and settings


class Frame(namedtuple("Frame", "x y cx cy rows cols sr")):
    """Where a raster lies: its lower left corner, cell size and shape."""
    top = property(lambda s: s.y + s.rows * s.cy)
    right = property(lambda s: s.x + s.cols * s.cx)

    def same(self, o):
        t = 1e-6 * self.cx
        return self.rows == o.rows and self.cols == o.cols and abs(self.x - o.x) < t and abs(self.y - o.y) < t and abs(self.cx - o.cx) < 1e-9 * self.cx and abs(self.cy - o.cy) < 1e-9 * self.cy and one_sr(self.sr, o.sr)

    def centres(self):
        return self.x + (np.arange(self.cols) + 0.5) * self.cx, self.top - (np.arange(self.rows) + 0.5) * self.cy

    @property
    def box(self):
        return self.x, self.y, self.right, self.top


def one_sr(a, b):
    a, b = a and a.crs, b and b.crs
    return a is b or a is None or b is None or a == b or bool(a.to_epsg() and a.to_epsg() == b.to_epsg())


PIXELS = {"1_BIT": ("U1", 0, 1), "2_BIT": ("U2", 0, 3), "4_BIT": ("U4", 0, 15), "8_BIT_UNSIGNED": ("U8", 0, 255), "8_BIT_SIGNED": ("S8", -128, 127), "16_BIT_UNSIGNED": ("U16", 0, 65535),
          "16_BIT_SIGNED": ("S16", -32768, 32767), "32_BIT_UNSIGNED": ("U32", 0, 2 ** 32 - 1), "32_BIT_SIGNED": ("S32", -2 ** 31, 2 ** 31 - 1), "32_BIT_FLOAT": ("F32", None, None), "64_BIT": ("F64", None, None)}
RANGE = {v[0]: v[1:] for v in PIXELS.values()}
VALUETYPE = {"U1": 0, "U2": 1, "U4": 2, "U8": 3, "S8": 4, "U16": 5, "S16": 6, "U32": 7, "S32": 8, "F32": 9, "F64": 10}
LOWEST = float(np.finfo(np.float32).min)


class Raster(Dataset):
    """Cells on a grid. Whole numbers are kept as such with a mask; real ones as 32-bit floats with NaN for NoData.

    `v` is the first band, which the tools work on. The others, each a raster of one band on the same grid, are in `more`.
    """
    raster, flat, fixed, shape, compressionType = True, False, False, None, "LZ77"
    file = None  # what the file of a raster of the project was called

    def __init__(self, item=None, is_multidimensional=False):
        d = ras(item) if not isinstance(item, tuple) else None
        if d is not None:
            item = (d.path, d.v, d.known_, d.frame, d.pixelType)
        path, self.v, self.known_, self.frame, self.pixelType = item
        self.table = d.table if d is not None else None
        self.more, self.named = (list(d.more), d.named) if d is not None else ([], None)
        self.path, self.edits, self.shortened, self.temporary = path, 0, {}, not path

    def _sr(self, sr):
        for r in (self, *self.more):
            r.frame = r.frame._replace(sr=sr)
    sr = property(lambda s: s.frame.sr, _sr)
    bandCount = property(lambda s: 1 + len(s.more))
    bandNames = property(lambda s: list(s.named or ["Band_%d" % (i + 1) for i in range(s.bandCount)]))

    def bands(self):
        """Each band as a raster of its own."""
        if not self.more:
            return [self]
        return [temporary(b.v, b.known_, self.frame, b.pixelType) for b in (self, *self.more)]

    def getRasterBands(self, band_ids=None):
        asked = self.bandNames if band_ids is None else band_ids if isinstance(band_ids, (list, tuple)) else [band_ids]
        return stacked([self.bands()[self._band(b)] for b in asked], [self.bandNames[self._band(b)] for b in asked])

    def _band(self, asked):
        names = [n.lower() for n in self.bandNames]
        at = names.index(asked.lower()) if isinstance(asked, str) and asked.lower() in names else int(asked) - 1 if str(asked).isdigit() else -1
        if not 0 <= at < self.bandCount:
            raise ExecuteError("The raster has no band %s. Its bands are %s." % (asked, ", ".join(self.bandNames)))
        return at

    isInteger = property(lambda s: s.pixelType[0] != "F")
    isTemporary = property(lambda s: s.temporary)
    catalogPath = property(lambda s: s.path)
    spatialReference = property(lambda s: s.sr or SpatialReference())
    height = property(lambda s: s.frame.rows)
    width = property(lambda s: s.frame.cols)
    meanCellWidth = property(lambda s: s.frame.cx)
    meanCellHeight = property(lambda s: s.frame.cy)
    extent = property(lambda s: Extent(*s.frame.box, s.sr))
    format = property(lambda s: {"tif": "TIFF", "tiff": "TIFF", "img": "IMAGINE Image", "asc": "AAIGrid"}.get(s.path.rsplit(".", 1)[-1].lower() if "." in s.path.rsplit("/", 1)[-1] else "", "FGDBR" if ".gdb" in s.path.lower() else "GRID"))
    hasRAT = property(lambda s: s.isInteger)
    uncompressedSize = property(lambda s: s.v.nbytes)

    @property
    def known(self):
        return ~np.isnan(self.v) if self.known_ is None and not self.isInteger else np.ones(self.v.shape, bool) if self.known_ is None else self.known_

    def nan(self):
        """The cells as 64-bit floats, NaN for NoData."""
        out = self.v.astype(np.float64)
        if self.known_ is not None:
            out[~self.known_] = np.nan
        return out

    @property
    def noDataValue(self):
        if not self.isInteger:
            return LOWEST
        low, high = RANGE[self.pixelType]
        if self.known_ is None and self.pixelType[0] == "U":
            return None
        return float(low if self.pixelType[0] == "S" else high)

    def _stat(self, f):
        v = self.v[self.known]
        return float(f(v.astype(np.float64))) if v.size else None
    minimum = property(lambda s: s._stat(np.min))
    maximum = property(lambda s: s._stat(np.max))
    mean = property(lambda s: s._stat(np.mean))
    standardDeviation = property(lambda s: s._stat(np.std))

    def getStatistics(self, variable_name=None):
        """One dictionary for each band, as ArcGIS Pro gives them."""
        return [{"min": b.minimum, "max": b.maximum, "mean": b.mean, "standardDeviation": b.standardDeviation, "skipX": 1, "skipY": 1, "count": float(b.known.sum())} for b in self.bands()]

    def computeStatistics(self, variable=None, aoi=None, cellsize=None):
        if variable or aoi or cellsize:
            cannot("Raster.computeStatistics with a variable, an area or a cell size")
        return self.getStatistics()

    # The attribute table of whole numbers: one row for each value, made when something asks for it.
    def _made(self):
        if self.table is None:
            fields, rows = [], {}
            if self.isInteger:
                values, counts = np.unique(self.v[self.known], return_counts=True)
                if len(values) > 1_000_000:
                    raise ExecuteError("The raster has %d different values, too many for an attribute table." % len(values))
                fields = [Field("Value", "Integer"), Field("Count", "Double")]
                rows = {i: {"Value": int(a), "Count": float(b), "SHAPE": None} for i, (a, b) in enumerate(zip(values, counts), 1)}
            self.table = (fields, rows)
        return self.table
    fields = property(lambda s: s._made()[0], lambda s, v: setattr(s, "table", (list(v), s._made()[1])))
    rows = property(lambda s: s._made()[1], lambda s, v: setattr(s, "table", (s._made()[0], v)))

    def save(self, name=None):
        put(self, name or scratch())
        self.path, self.temporary = T.key(name) if name else self.path, False

    def exportToString(self): return self.path
    def __str__(self): return self.path
    def __repr__(self): return "<Raster %s, %d x %d>" % (self.path or "(temporary)", self.width, self.height)
    __hash__ = object.__hash__
    def __bool__(self): return True

    def getColormap(self): return None
    def getRasterInfo(self): cannot("Raster.getRasterInfo")


_numbers = itertools.count(1)
_loose = weakref.WeakValueDictionary()  # temporary rasters by their path, which a script can hand on as text


def scratch():
    return "scratch/scratch.gdb/ras_%d" % next(_numbers)


def temporary(v, known, frame, kind):
    r = Raster((scratch(), v, known, frame, kind))
    r.temporary = True
    _loose[r.path.lower()] = r
    return r


def made(v, frame, whole=False, kind=None):
    """A temporary raster of an array with NaN for NoData."""
    if not whole:
        return temporary(v.astype(np.float64 if kind == "F64" else np.float32, copy=False), None, frame, kind or "F32")
    low, high = RANGE[kind or "S32"]
    known = ~np.isnan(v)
    with np.errstate(invalid="ignore"):
        out = known & ((v < low) | (v > high))
    if out.any():
        note("%d cells do not fit %s and became NoData." % (out.sum(), {"S32": "a 32-bit whole number"}.get(kind or "S32", "the pixel type " + str(kind))))
        known &= ~out
    if known.all():
        return temporary(v.astype(np.int64 if kind == "U32" else np.int32), None, frame, kind or "S32")
    if (kind or "S32")[0] == "U" and (v[known] == high).any() and kind != "U32":
        kind = {"U1": "U2", "U2": "U4", "U4": "U8", "U8": "S16", "U16": "S32"}[kind]  # the top value marks NoData, so a wider type is needed
    return temporary(np.where(known, v, 0).astype(np.int64 if kind == "U32" else np.int32), known, frame, kind or "S32")


def stacked(bands, names=None):
    """One raster of several bands, which lie on the same grid."""
    first = bands[0]
    if len(bands) == 1:
        out = first if names is None or names == ["Band_1"] else Raster(first)
    else:
        out = temporary(first.v, first.known_, first.frame, first.pixelType)
        out.more = [temporary(b.v, b.known_, first.frame, b.pixelType) for b in bands[1:]]
    if names and names != ["Band_%d" % (i + 1) for i in range(len(bands))]:
        out.named = list(names)
    return out


def each_band(r, f):
    """A raster with `f` done to each of its bands."""
    return f(r) if not r.more else stacked([f(b) for b in r.bands()], r.named)


def put(r, out):
    """Keeps a raster under a path, as a tool's output."""
    k = T.key(out)
    if k.lower() in state.data and not env.overwriteOutput and not k.lower().startswith("memory/") and state.data[k.lower()] is not r:
        raise ExecuteError("ERROR 000725: Output %s already exists" % out)
    d = Raster((k, r.v, r.known_, r.frame, r.pixelType))
    d.more, d.named = list(r.more), r.named
    if r.table is not None:
        d.table = ([f.copy() for f in r.table[0]], {i: dict(row) for i, row in r.table[1].items()})
    state.data[k.lower()] = d
    state.made(d)
    return T.Result(d.path)


def ras(item, strict=True):
    """The raster behind a path, layer, result or Raster. A layer's query and selection leave the other values out."""
    if isinstance(item, T.Result):
        item = item[0]
    layer = item if isinstance(item, Layer) else None
    if isinstance(item, str):
        layer = state.layers.get(item.lower())
        if layer is None:
            k = T.key(item).lower()
            band = re.fullmatch(r"(.+)/(band_\d+)", k)
            whole = state.data.get(band[1]) if band else None
            item = state.data.get(k) or (whole.getRasterBands(band[2]) if whole is not None and getattr(whole, "raster", False) else None) or _loose.get(k) or T.raster_named(item) or item
    if layer is not None:
        d = layer.data
        if getattr(d, "raster", False) and (layer.clause or layer.selected is not None):
            keep = [d.rows[i]["Value"] for i in layer.ids()]
            v = d.nan()
            v[~np.isin(d.v, keep)] = np.nan
            return made(v, d.frame, True, d.pixelType)
        item = d
    if getattr(type(item), "raster", False):  # a shape would note down that it was asked for something it has not
        return item
    if strict:
        raise ExecuteError("ERROR 000732: Raster %s does not exist or is not supported" % (item if isinstance(item, str) else type(item).__name__))


def is_raster(item):
    return not isinstance(item, (int, float, np.number)) and item is not None and ras(item, False) is not None


def cell_of(value, rasters=()):
    """A cell size given as a number, text, raster or MAXOF / MINOF."""
    if blank(value) is None or isinstance(value, str) and value.upper() in ("MAXOF", "DEFAULT"):
        return max((r.frame.cx, r.frame.cy) for r in rasters) if rasters else None
    if isinstance(value, str) and value.upper() == "MINOF":
        return min((r.frame.cx, r.frame.cy) for r in rasters) if rasters else None
    if isinstance(value, (int, float, np.number)):
        return float(value), float(value)
    text = str(value).strip()
    if not isinstance(value, Raster):
        try:
            n = [float(x) for x in text.split()]
            return (n[0], n[-1])
        except ValueError:
            pass
    r = ras(value)
    return r.frame.cx, r.frame.cy


def out_sr(sr):
    return SpatialReference(env.outputCoordinateSystem) if blank(env.outputCoordinateSystem) is not None else sr


def moved_box(box, a, b):
    """A rectangle in another coordinate system, by its sides."""
    if one_sr(a, b):
        return box
    g = _to(shapely.segmentize(shapely.box(*box), max(box[2] - box[0], box[3] - box[1]) / 50), a, b.crs)
    return g.bounds


def set_extent(sr):
    """The extent setting in a coordinate system, or None for the default; MAXOF and MINOF by name."""
    e = env.extent
    if blank(e) is None or isinstance(e, str) and e.upper() == "DEFAULT":
        return None
    if isinstance(e, str) and e.upper() in ("MAXOF", "MINOF"):
        return e.upper()
    if isinstance(e, (list, tuple)):
        return tuple(map(float, e[:4]))
    if isinstance(e, Extent):
        return moved_box((e.XMin, e.YMin, e.XMax, e.YMax), e.spatialReference, sr) if e.spatialReference else (e.XMin, e.YMin, e.XMax, e.YMax)
    if isinstance(e, str) and re.match(r"\s*-?[\d.]+(e[+-]?\d+)?[\s,]+-?[\d.]", e, re.I):
        words = re.split(r"[\s,]+", e.strip(), maxsplit=4)
        n = tuple(float(x) for x in words[:4])
        # ArcGIS Pro writes the coordinate system of the numbers after them.
        own = re.search(r"\w+\[.*", words[4], re.S) if len(words) > 4 else None
        return moved_box(n, SpatialReference(own[0]), sr) if own and sr else n
    r = ras(e, False)
    if r is not None:
        return moved_box(r.frame.box, r.sr, sr)
    d, ids = T.find(e)
    return tuple(shapely.total_bounds(list(T.shapes(d, ids, sr).values())))


def counted(n):
    """Stops at a grid that would not fit in memory, and says beforehand when one takes a while."""
    if n > MOST:
        raise ExecuteError("The raster would have %.0f million cells, and up to %d million fit here. Set a smaller extent or a larger cell size." % (n / 1e6, MOST / 1e6))
    if n > MANY and not any(text.startswith("This works on ") for _, text in state.messages):
        note("This works on %.1f million cells. Over 4 million, each step takes seconds to minutes and the run can need more than 1 GB of memory. Cancel stops it." % (n / 1e6))


def framed(box, cell, sr, anchor=None, rounding=False):
    """A grid over a rectangle. The snap raster (or `anchor`, a frame) sets where its cells start."""
    cx, cy = cell
    if blank(env.snapRaster) is not None:
        s = ras(env.snapRaster).frame
        if one_sr(s.sr, sr):
            anchor = s
            if anchor.sr is None:
                anchor = anchor._replace(sr=sr)
        else:
            cannot("a snap raster in another coordinate system")
    x0, y0, x1, y1 = box
    if anchor is not None:
        x = anchor.x + math.floor((x0 - anchor.x) / anchor.cx + 1e-6) * anchor.cx
        y = anchor.y + math.floor((y0 - anchor.y) / anchor.cy + 1e-6) * anchor.cy
    else:
        x, y = x0, y0
    near = (lambda n: max(1, math.floor(n + 0.5))) if rounding and anchor is None else (lambda n: max(1, math.ceil(n - 1e-6)))
    rows, cols = near((y1 - y) / cy), near((x1 - x) / cx)
    counted(rows * cols)
    return Frame(x, y, cx, cy, rows, cols, sr)


def analysis(rasters, cell=None, box=None, joined="MINOF", sr=None):
    """The grid a Spatial Analyst tool works on: inputs, then the Cell Size, Extent, Snap Raster and Output Coordinate System settings."""
    state.windowed = True
    for name, plain in (("cellAlignment", "DEFAULT"), ("cellSizeProjectionMethod", "CONVERT_UNITS"), ("resamplingMethod", "NEAREST"), ("nodata", "NONE")):
        if chosen(getattr(env, name), plain) != plain:
            cannot("the setting arcpy.env.%s = %s" % (name, getattr(env, name)))
    for r in rasters:
        if r.more:
            note("%s has %d bands. Tools work on the first one; Extract Bands or Composite Bands picks another." % (r.name if r.path and not r.temporary else "A raster", r.bandCount))
    first = rasters[0].frame if rasters else None
    sr = out_sr(sr or (first and first.sr))
    size = cell_of(cell if blank(cell) is not None else env.cellSize, rasters)
    if size is None:
        return None
    if any(not one_sr(r.sr, sr) for r in rasters) and blank(cell) is None and (blank(env.cellSize) is None or isinstance(env.cellSize, str) and env.cellSize.upper() in ("MAXOF", "MINOF")):
        if not one_sr(first.sr, sr):
            cannot("rasters projected on the fly without a Cell Size setting")
        size = max((r.frame.cx, r.frame.cy) for r in rasters if one_sr(r.sr, sr))
    e = set_extent(sr)
    boxes = [moved_box(r.frame.box, r.sr, sr) for r in rasters] + ([box] if box is not None else [])
    if e is None or isinstance(e, str):
        how = e or joined
        if how == "MAXOF":
            e = min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
        else:
            e = max(b[0] for b in boxes), max(b[1] for b in boxes), min(b[2] for b in boxes), min(b[3] for b in boxes)
            if e[0] >= e[2] or e[1] >= e[3]:
                raise ExecuteError("ERROR 010568: Invalid extent. The inputs do not overlap.")
        anchor = next((r.frame for r in rasters if one_sr(r.sr, sr) and abs(r.frame.cx - size[0]) < 1e-9 * size[0]), None)
        return framed(e, size, sr, anchor)
    return framed(e, size, sr)


def sample(r, f, how="NEAREST"):
    """A raster's cells on another grid: the nearest centre, or between the nearest four (BILINEAR) or sixteen (CUBIC)."""
    if r.frame.same(f):
        return r.nan()
    a, how = r.frame, str(how or "NEAREST").upper()
    out = np.full((f.rows, f.cols), np.nan)
    X, Y = f.centres()
    here = one_sr(a.sr, f.sr)
    back = None if here else pyproj.Transformer.from_crs(f.sr.crs, a.sr.crs, always_xy=True)
    src = r.nan()
    if here and how != "NEAREST":  # aligned grids need no blending
        i, j = (X[0] - a.x) / a.cx - 0.5, (a.top - Y[0]) / a.cy - 0.5
        if abs(a.cx - f.cx) < 1e-9 * a.cx and abs(a.cy - f.cy) < 1e-9 * a.cy and abs(i - round(i)) < 1e-6 and abs(j - round(j)) < 1e-6:
            how = "NEAREST"
    for lo, hi in grids.blocks(f.rows, 512):
        if here:
            c, w = (X - a.x) / a.cx, (a.top - Y[lo:hi]) / a.cy
            if how == "NEAREST":
                c, w = np.floor(c + 1e-9).astype(np.int64), np.floor(w + 1e-9).astype(np.int64)
                gc, gw = (c >= 0) & (c < a.cols), (w >= 0) & (w < a.rows)
                part = out[lo:hi]
                part[np.ix_(gw, gc)] = src[np.ix_(w[gw], c[gc])]
                continue
            c, w = np.meshgrid(c, w)
        else:
            x, y = back.transform(*np.meshgrid(X, Y[lo:hi]))
            c, w = (np.asarray(x) - a.x) / a.cx, (a.top - np.asarray(y)) / a.cy
        with np.errstate(invalid="ignore"):
            inside = (c >= 0) & (c < a.cols) & (w >= 0) & (w < a.rows) & np.isfinite(c) & np.isfinite(w)
        c, w = np.where(inside, c, 0), np.where(inside, w, 0)
        nearest = np.where(inside, src[np.floor(w).astype(np.int64), np.floor(c).astype(np.int64)], np.nan)
        if how == "NEAREST":
            out[lo:hi] = nearest
            continue
        c, w = c - 0.5, w - 0.5
        c0, w0 = np.floor(c).astype(np.int64), np.floor(w).astype(np.int64)
        fc, fw = c - c0, w - w0
        if how == "BILINEAR":
            wc, ww, k0 = [1 - fc, fc], [1 - fw, fw], 0
        elif how == "CUBIC":
            def cubic(t):
                t = np.abs(t)
                return np.where(t <= 1, 1.5 * t ** 3 - 2.5 * t ** 2 + 1, np.where(t < 2, -0.5 * t ** 3 + 2.5 * t ** 2 - 4 * t + 2, 0))
            wc, ww, k0 = [cubic(fc - k) for k in (-1, 0, 1, 2)], [cubic(fw - k) for k in (-1, 0, 1, 2)], -1
        else:
            cannot("the %s resampling method" % how)
        total, weight = np.zeros(c.shape), np.zeros(c.shape)
        for i, u in enumerate(ww):
            for j, v in enumerate(wc):
                got = src[np.clip(w0 + i + k0, 0, a.rows - 1), np.clip(c0 + j + k0, 0, a.cols - 1)]
                ok = ~np.isnan(got)
                total += np.where(ok, got, 0) * u * v
                weight += ok * u * v
        with np.errstate(divide="ignore", invalid="ignore"):
            out[lo:hi] = np.where(np.isnan(nearest) | (np.abs(weight) < 1e-9), np.nan, total / weight)
    return out


def by_field(r, v, field):
    """Values of a raster as the numbers a field of its table has for them."""
    if blank(field) is None or str(field).upper() == "VALUE":
        return v
    name = r.field(str(field)).name
    look = {row["Value"]: row[name] for row in r.rows.values()}
    if any(isinstance(x, str) for x in look.values()):
        raise ExecuteError("The field %s holds text, and numbers are needed." % name)
    u, back = np.unique(np.nan_to_num(v), return_inverse=True)
    return np.where(np.isnan(v), np.nan, np.array([look.get(int(x), np.nan) for x in u], float)[back].reshape(v.shape))


def read_at(v, f, xy, smooth=False):
    """The values of a grid at places: of the cell they lie in, or between the four nearest cells."""
    c, w = (xy[:, 0] - f.x) / f.cx, (f.top - xy[:, 1]) / f.cy
    with np.errstate(invalid="ignore"):
        inside = (c >= 0) & (c <= f.cols) & (w >= 0) & (w <= f.rows)
    c, w = np.where(inside, c, 0), np.where(inside, w, 0)
    pick = lambda i, j: v[np.clip(i, 0, f.rows - 1), np.clip(j, 0, f.cols - 1)]
    if not smooth:
        return np.where(inside, pick(np.floor(w).astype(np.int64), np.floor(c).astype(np.int64)), np.nan)
    i, j = np.floor(w - 0.5).astype(np.int64), np.floor(c - 0.5).astype(np.int64)
    a, b = w - 0.5 - i, c - 0.5 - j
    total, weight = np.zeros(len(xy)), np.zeros(len(xy))
    for di, u in ((0, 1 - a), (1, a)):
        for dj, t in ((0, 1 - b), (1, b)):
            got = pick(i + di, j + dj)
            known = ~np.isnan(got)
            total += np.where(known, got, 0) * u * t
            weight += known * u * t
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(inside & (weight > 1e-9), total / weight, np.nan)


def burnt(item, f):
    """The cells of a mask: a raster's valid cells, or those whose centre is in a polygon (or that a line or point touches)."""
    r = ras(item, False) if not isinstance(item, (list, Geometry)) else None
    if r is not None:
        return ~np.isnan(sample(r, f))
    d, ids = T.find(item)
    out = np.zeros((f.rows, f.cols), bool)
    for g in T.shapes(d, ids, f.sr).values():
        a, b = cells(g, f)
        out[a, b] = True
    return out


def cells(g, f):
    where = (f.x, f.top, f.cx, f.cy, f.rows, f.cols)
    if shapely.get_dimensions(g) == 2:
        return grids.cells_by_centre(g, *where)
    if shapely.get_dimensions(g) == 1:
        return grids.lengths(g, *where)[:2]
    xy = shapely.get_coordinates(g)
    c, r = np.floor((xy[:, 0] - f.x) / f.cx).astype(int), np.floor((f.top - xy[:, 1]) / f.cy).astype(int)
    c[xy[:, 0] == f.right] = f.cols - 1  # a point on the outer edge belongs to the last cell
    r[xy[:, 1] == f.y] = f.rows - 1
    ok = (r >= 0) & (r < f.rows) & (c >= 0) & (c < f.cols)
    return r[ok], c[ok]


def masked(v, f):
    if blank(env.mask) is not None:
        v = np.where(burnt(env.mask, f), v, np.nan)
    return v


# --- features on a grid


def features(item):
    d, ids = T.find(item)
    if not d.shape:
        raise ExecuteError("%s has no shapes." % d.name)
    sr = out_sr(d.sr)
    return d, T.shapes(d, ids, sr), sr


def placed(item, sr):
    """Features and their shapes in the coordinate system of a grid."""
    d, ids = T.find(item)
    if not d.shape:
        raise ExecuteError("%s has no shapes." % d.name)
    return d, T.shapes(d, ids, sr)


def plan(shapes, cell, sr):
    """The grid of a conversion from features."""
    state.windowed = True
    if not shapes:
        raise ExecuteError("ERROR 000117: The input has no features.")
    box = tuple(shapely.total_bounds(list(shapes.values())))
    e = set_extent(sr)
    size = cell_of(cell) if blank(cell) is not None else cell_of(env.cellSize)
    if size is None and blank(env.snapRaster) is not None:
        size = cell_of(env.snapRaster)
    box = e if isinstance(e, tuple) else box
    if size is None:
        size = (min(box[2] - box[0], box[3] - box[1]) / 250,) * 2
        if not size[0]:
            raise ExecuteError("A cell size is needed.")
    if box[0] == box[2]:
        box = (box[0] - size[0] / 2, box[1], box[2] + size[0] / 2, box[3])
    if box[1] == box[3]:
        box = (box[0], box[1] - size[1] / 2, box[2], box[3] + size[1] / 2)
    return framed(box, size, sr)


def valued(d, ids, name):
    """The value of each feature as a number, whether they are whole, and the texts by number."""
    f = next((x for x in d.all_fields() if x.name.upper() == str(name).upper()), None)
    if f is None:
        if str(name).upper() in ("FID", "OBJECTID"):
            return {i: i for i in ids}, True, None, "OBJECTID"
        raise ExecuteError("ERROR 000728: Field %s does not exist within table" % name)
    got = {i: d.get(i, f.name) for i in ids}
    got = {i: v for i, v in got.items() if v is not None}
    if f.type == "String":
        names = {}
        return {i: names.setdefault(v, len(names) + 1) for i, v in got.items()}, True, names, f.name
    if f.type not in ("Integer", "SmallInteger", "OID", "BigInteger", "Double", "Single"):
        raise ExecuteError("Field %s cannot be turned into cells." % name)
    return got, f.type in ("Integer", "SmallInteger", "OID", "BigInteger"), None, f.name


# --- map algebra


def operand(x):
    if isinstance(x, (bool, int, float, np.number)):
        return float(x), isinstance(x, (bool, int, np.integer)), None
    if isinstance(x, str) and ras(x, False) is None:
        try:
            return float(x), not re.search(r"[.eE]", x), None
        except ValueError:
            pass
    return None, None, ras(x)


def local(f, *inputs, whole=None):
    """Works cell by cell on rasters and constants. `whole`: whether the result is whole numbers (None: when all inputs are)."""
    got = [operand(x) for x in inputs]
    rasters = [r for _, _, r in got if r is not None]
    if not rasters:
        # A number stands for a raster of that value everywhere, and goes with whatever raster it meets next.
        with np.errstate(all="ignore"):
            n = float(f(*[np.float64(v) for v, _, _ in got]))
        if not np.isfinite(n):
            raise ExecuteError("Map algebra on numbers alone gave no number.")
        return int(n) if (all(w for _, w, _ in got) if whole is None else whole) and n.is_integer() else n
    fr = analysis(rasters)
    arrays = [v if r is None else sample(r, fr) for v, _, r in got]
    if whole is None:
        whole = all(w if r is None else r.isInteger for _, w, r in got)
    with np.errstate(all="ignore"):
        out = np.asarray(f(*arrays), np.float64)
        out[~np.isfinite(out)] = np.nan
    return made(masked(out, fr), fr, whole)


def _known(a, *arrays):
    """1/0 of a test, NoData where any input is."""
    bad = np.zeros(np.shape(a), bool)
    for x in arrays:
        bad |= np.isnan(x)
    return np.where(bad, np.nan, a)


def _whole(*items):
    return all(w if r is None else r.isInteger for _, w, r in map(operand, items))


_TEST = {"GreaterThan": np.greater, "GreaterThanEqual": np.greater_equal, "LessThan": np.less, "LessThanEqual": np.less_equal, "EqualTo": np.equal, "NotEqual": np.not_equal,
         "BooleanAnd": lambda a, b: (a != 0) & (b != 0), "BooleanOr": lambda a, b: (a != 0) | (b != 0), "BooleanXOr": lambda a, b: (a != 0) ^ (b != 0)}


def _tested(name):
    return lambda a, b: local(lambda x, y: _known(_TEST[name](x, y), x, y), a, b, whole=True)


def _divided(a, b):
    """The / operator: real division in Python 3."""
    return local(lambda x, y: np.where(y == 0, np.nan, np.divide(x, y)), a, b, whole=False)


def _floored(a, b):
    return local(lambda x, y: np.where(y == 0, np.nan, np.floor(np.divide(x, y))), a, b, whole=_whole(a, b))


_plus, _minus, _times = (lambda a, b: local(np.add, a, b)), (lambda a, b: local(np.subtract, a, b)), (lambda a, b: local(np.multiply, a, b))
_mod = lambda a, b: local(lambda x, y: np.where(y == 0, np.nan, np.fmod(x, y)), a, b)
_power = lambda a, b: local(np.power, a, b)


def _operator(name, f):
    def forward(self, other): return NotImplemented if other is None else f(self, other)
    def reverse(self, other): return NotImplemented if other is None else f(other, self)
    setattr(Raster, "__%s__" % name, forward)
    if name not in ("lt", "le", "gt", "ge", "eq", "ne"):
        setattr(Raster, "__r%s__" % name, reverse)


for _n, _f in dict(add=_plus, sub=_minus, mul=_times, truediv=_divided, floordiv=_floored, mod=_mod, pow=_power, lt=_tested("LessThan"), le=_tested("LessThanEqual"), gt=_tested("GreaterThan"), ge=_tested("GreaterThanEqual"),
                   eq=_tested("EqualTo"), ne=_tested("NotEqual"), **{"and": _tested("BooleanAnd"), "or": _tested("BooleanOr"), "xor": _tested("BooleanXOr")}).items():
    _operator(_n, _f)
offer("sa.Raster", Raster)
Raster.__neg__ = lambda s: local(np.negative, s)
Raster.__pos__ = lambda s: s
Raster.__abs__ = lambda s: local(np.abs, s)
Raster.__invert__ = lambda s: local(lambda x: _known(x == 0, x), s, whole=True)



# --- where clauses


def query(v, clause, r):
    """A where clause on the values of a raster, as a mask. Other fields than Value go through the attribute table."""
    t = _tokens(clause)
    names = {b.upper() for a, b in t if a == "name"}
    if names - {"VALUE"}:
        if not r.isInteger:
            raise ExecuteError("ERROR 000358: Invalid expression %s" % clause)
        test, d = _where(clause), r
        keep = [d.rows[i]["Value"] for i in d.rows if test(lambda n: d.get(i, n))]
        return np.isin(v, keep)
    at = [0]

    def peek(): return t[at[0]]

    def take(kind, *vals):
        if peek()[0] == kind and (not vals or peek()[1] in vals):
            at[0] += 1
            return t[at[0] - 1]

    def either():
        a = both()
        while take("word", "OR"):
            a = a | both()
        return a

    def both():
        a = no()
        while take("word", "AND"):
            a = a & no()
        return a

    def no():
        return ~no() if take("word", "NOT") else test_()

    def test_():
        start = at[0]
        if take("op", "("):
            a = either()
            if isinstance(a, np.ndarray) and a.dtype == bool and take("op", ")"):
                return a
            at[0] = start
        a = total()
        if take("word", "IS"):
            n = take("word", "NOT")
            take("word", "NULL")
            return ~np.isnan(a) if n else np.isnan(a)
        n = take("word", "NOT")
        if take("word", "BETWEEN"):
            low = total()
            take("word", "AND")
            got = (a >= low) & (a <= total())
        elif take("word", "IN"):
            take("op", "(")
            vals = [total()]
            while take("op", ","):
                vals.append(total())
            take("op", ")")
            got = np.isin(a, vals)
        else:
            o = take("op")
            if not o or o[1] not in ("=", "<>", "!=", "<", ">", "<=", ">="):
                if isinstance(a, np.ndarray) and a.dtype == bool:
                    return a
                raise ExecuteError("ERROR 000358: Invalid expression %s" % clause)
            b = total()
            got = {"=": np.equal, "<>": np.not_equal, "!=": np.not_equal, "<": np.less, ">": np.greater, "<=": np.less_equal, ">=": np.greater_equal}[o[1]](a, b)
        return ~got if n else got

    def total():
        a = part()
        while peek()[0] == "op" and peek()[1] in "+-":
            o = take("op")[1]
            a = a + part() if o == "+" else a - part()
        return a

    def part():
        a = atom()
        while peek()[0] == "op" and peek()[1] in "*/":
            o = take("op")[1]
            a = a * atom() if o == "*" else a / atom()
        return a

    def atom():
        if take("op", "-"):
            return -atom()
        if take("op", "("):
            a = either_or_total()
            take("op", ")")
            return a
        got = take("value")
        if got:
            return float(got[1])
        if take("name"):
            return v
        raise ExecuteError("ERROR 000358: Invalid expression %s" % clause)

    def either_or_total():
        return total()
    with np.errstate(invalid="ignore"):
        got = either()
    if peek()[0] != "end":
        raise ExecuteError("ERROR 000358: Invalid expression %s" % clause)
    return np.asarray(got, bool) & ~np.isnan(v)


# --- functions of the arcpy module


def RasterToNumPyArray(in_raster, lower_left_corner=None, ncols=None, nrows=None, nodata_to_value=None):
    r = ras(in_raster)
    if r.more:
        return np.stack([RasterToNumPyArray(b, lower_left_corner, ncols, nrows, nodata_to_value) for b in r.bands()])
    f, c0, bottom = r.frame, 0, 0
    if lower_left_corner is not None:
        c0, bottom = int(math.floor((lower_left_corner.X - f.x) / f.cx + 1e-6)), int(math.floor((lower_left_corner.Y - f.y) / f.cy + 1e-6))
    cols, rows = int(ncols or f.cols - c0), int(nrows or f.rows - bottom)
    known = r.known
    fill = nodata_to_value if nodata_to_value is not None else r.noDataValue
    kind = {"U1": np.uint8, "U2": np.uint8, "U4": np.uint8, "U8": np.uint8, "S8": np.int8, "U16": np.uint16, "S16": np.int16, "U32": np.uint32, "S32": np.int32, "F32": np.float32, "F64": np.float64}[r.pixelType]
    if fill is None:
        fill = 0
    if np.issubdtype(kind, np.integer):
        if isinstance(fill, float) and fill != fill or float(fill) != int(fill):
            raise ValueError("NoData of whole numbers cannot become %s." % fill)
        i = np.iinfo(kind)
        if not i.min <= fill <= i.max:
            kind = np.int32 if abs(fill) < 2 ** 31 else np.int64
    out = np.full((rows, cols), fill, kind)
    r1 = f.rows - bottom          # the row under the array, in the raster
    r0 = r1 - rows
    a, b, c, d = max(r0, 0), min(r1, f.rows), max(c0, 0), min(c0 + cols, f.cols)
    if b > a and d > c:
        part = r.v[a:b, c:d]
        out[a - r0:b - r0, c - c0:d - c0] = np.where(known[a:b, c:d], part, fill)
    return out


def NumPyArrayToRaster(in_array, lower_left_corner=None, x_cell_size=1.0, y_cell_size=None, value_to_nodata=None, mdinfo=None):
    a = np.asarray(in_array)
    if a.ndim == 3:
        return stacked([NumPyArrayToRaster(b, lower_left_corner, x_cell_size, y_cell_size, value_to_nodata, mdinfo) for b in a])
    if a.ndim != 2:
        raise ValueError("NumPyArrayToRaster takes an array of rows and columns, or of bands, rows and columns.")
    cx, _ = cell_of(x_cell_size)
    cy = cell_of(y_cell_size)[1] if blank(y_cell_size) is not None else cx
    p = lower_left_corner or Point(0, 0)
    v = a.astype(np.float64)
    if value_to_nodata is not None:
        v[a == value_to_nodata] = np.nan
    kind = {"b": "U1", "i1": "S8", "u1": "U8", "i2": "S16", "u2": "U16", "i4": "S32", "u4": "U32", "i8": "S32", "u8": "U32", "f8": "F64"}.get("b" if a.dtype == bool else a.dtype.str[1:], "F32")
    sr = SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem else None
    r = made(v, Frame(p.X, p.Y, cx, cy, *a.shape, sr), kind[0] != "F", kind)
    e = set_extent(sr)
    if isinstance(e, tuple) or blank(env.snapRaster) is not None:
        f = framed(e if isinstance(e, tuple) else r.frame.box, (cx, cy), sr)
        r = made(sample(r, f), f, r.isInteger, kind)
    return r


def ListRasters(wild_card=None, raster_type=None):
    from .data import matches
    w = re.sub("/+", "/", str(env.workspace).replace("\\", "/")).replace("in_memory", "memory").lower().rstrip("/") + "/" if env.workspace else None
    ends = {"TIF": (".tif", ".tiff"), "IMG": (".img",), "GRID": ("",)}.get(str(raster_type or "ALL").upper())
    out = []
    for k, d in state.data.items():
        if getattr(d, "raster", False) and w and k.startswith(w) and "/" not in k[len(w):] and matches(d.name, wild_card):
            end = "." + k.rsplit(".", 1)[1] if "." in k.rsplit("/", 1)[1] else ""
            if not ends or end in ends:
                out.append(d.name)
    return sorted(out, key=str.lower)


# --- files


def load(path, source, epsg=None):
    """Puts a raster file (a path or bytes that GDAL reads) or (array, lower left x, y, cell size) under a path."""
    if isinstance(source, tuple):
        a, x, y, cell = source
        v = np.asarray(a, float)
        r = made(v, Frame(float(x), float(y), float(cell), float(cell), *v.shape, SpatialReference(epsg) if epsg else None), np.issubdtype(np.asarray(a).dtype, np.integer))
    else:
        import rasterio
        from rasterio.io import MemoryFile
        if not isinstance(source, (bytes, bytearray)) and str(source).lower().endswith((".tif", ".tiff")):
            with open(source, "rb") as file:
                source = file.read()
        # `memory` has to stay named until the reading is done: GDAL reads from it.
        memory = MemoryFile(inflated(source)) if isinstance(source, (bytes, bytearray)) else None
        with (memory.open() if memory else rasterio.open(source)) as s:
            t = s.transform
            if t.b or t.d or t.e > 0:
                cannot("a rotated raster")
            counted(s.height * s.width * s.count)
            sr = SpatialReference(epsg) if epsg else SpatialReference(pyproj.CRS.from_wkt(s.crs.to_wkt())) if s.crs else None
            f = Frame(t.c, t.f + t.e * s.height, t.a, -t.e, s.height, s.width, sr)

            def band(i):
                a = s.read(i)
                v = a.astype(np.float64)
                # An alpha band says what is clear, and is no NoData of the others.
                flags = s.mask_flag_enums[i - 1]
                if not any(flag.name == "alpha" for flag in flags):
                    v[s.read_masks(i) == 0] = np.nan
                kind = {"uint8": "U8", "int8": "S8", "uint16": "U16", "int16": "S16", "uint32": "U32", "int32": "S32", "float64": "F64"}.get(a.dtype.name, "F32")
                return made(v, f, np.issubdtype(a.dtype, np.integer), kind)
            r = stacked([band(i) for i in range(1, s.count + 1)], [name or "Band_%d" % (i + 1) for i, name in enumerate(s.descriptions)])
    r.path = re.sub("/+", "/", path.replace("\\", "/"))
    r.temporary = False
    state.data[r.path.lower()] = r
    return r


def inflated(b):
    """The same TIFF with its Deflate blocks unpacked: GDAL in the browser is built without Deflate, which most public elevation tiles use."""
    import struct
    import zlib
    order = "<" if b[:2] == b"II" else ">" if b[:2] == b"MM" else None
    if not order or struct.unpack_from(order + "H", b, 2)[0] not in (42, 43):
        return b
    big = struct.unpack_from(order + "H", b, 2)[0] == 43
    entry, slot, word = (20, 8, "Q") if big else (12, 4, "I")
    at = struct.unpack_from(order + word, b, 8 if big else 4)[0]
    n, = struct.unpack_from(order + ("Q" if big else "H"), b, at)
    first = at + (8 if big else 2)
    size, code = {1: 1, 3: 2, 4: 4, 16: 8}, {1: "B", 3: "H", 4: "I", 16: "Q"}
    where, tags = {}, {}
    for k in range(first, first + n * entry, entry):
        tag, kind = struct.unpack_from(order + "HH", b, k)
        count, = struct.unpack_from(order + word, b, k + 4)
        if kind in size:
            start = k + entry - slot if size[kind] * count <= slot else struct.unpack_from(order + word, b, k + entry - slot)[0]
            where[tag], tags[tag] = k, struct.unpack_from(order + str(count) + code[kind], b, start)
    if tags.get(259, (1,))[0] not in (8, 32946):
        return b
    tiled = 324 in tags
    offsets, counts = (324, 325) if tiled else (273, 279)
    width = tags[322][0] if tiled else tags[256][0]
    samples = tags.get(277, (1,))[0] if tags.get(284, (1,))[0] == 1 else 1
    depth, predictor = tags.get(258, (1,))[0] // 8, tags.get(317, (1,))[0]
    out, places, sizes = bytearray(b), [], []
    for o, c in zip(tags[offsets], tags[counts]):
        block = zlib.decompress(b[o:o + c]) if c else b""
        if block and predictor == 2:
            a = np.frombuffer(block, order + "u%d" % depth).reshape(-1, width, samples)
            block = np.cumsum(a, axis=1, dtype="u%d" % depth).astype(order + "u%d" % depth).tobytes()
        elif block and predictor == 3:
            a = np.cumsum(np.frombuffer(block, np.uint8).reshape(-1, width * depth, samples), axis=1, dtype=np.uint8).reshape(-1, depth, width * samples)
            block = np.moveaxis(a, 1, 2)[..., ::-1 if order == "<" else 1].tobytes()
        places.append(len(out) if block else 0)
        sizes.append(len(block))
        out += block
    for tag, values in ((offsets, places), (counts, sizes)):
        k = where[tag]
        packed = struct.pack(order + str(len(values)) + word, *values)
        struct.pack_into(order + "H", out, k + 2, 16 if big else 4)
        if len(packed) > slot:
            struct.pack_into(order + word, out, k + entry - slot, len(out))
            out += packed
        else:
            out[k + entry - slot:k + entry] = packed
    struct.pack_into(order + "H", out, where[259] + entry - slot, 1)
    if 317 in where:
        struct.pack_into(order + "H", out, where[317] + entry - slot, 1)
    return bytes(out)


def named(crs):
    """By its EPSG number where it has one, which is all that some readers of GeoTIFF look at."""
    return "EPSG:%d" % crs.to_epsg() if crs.to_epsg() else crs.to_wkt()


def geotiff(r, path=None):
    """A GeoTIFF of a raster: its bytes, or written to a path."""
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.transform import from_origin
    f, bands = r.frame, r.bands()
    kinds = {b.pixelType for b in bands}
    if len(kinds) > 1:  # one file has one type: the widest of them, or one that holds both ends
        low, high = (min if i == 0 else max for i in (0, 1))
        whole = [RANGE[k] for k in kinds if k[0] != "F"]
        ends = (low(a for a, _ in whole), high(b for _, b in whole)) if len(whole) == len(kinds) else None
        kinds = {next(k for k in ("U8", "S8", "U16", "S16", "S32", "U32", "F64") if k == "F64" or RANGE[k][0] <= ends[0] and RANGE[k][1] >= ends[1]) if ends else "F64" if kinds & {"F64", "S32", "U32"} else "F32"}
    kind = kinds.pop()
    if kind[0] == "U" and kind != "U32" and any(b.known_ is not None for b in bands) and any((b.v[b.known] == RANGE[kind][1]).any() for b in bands):
        kind = {"U1": "U2", "U2": "U4", "U4": "U8", "U8": "S16", "U16": "S32"}[kind]  # its top value marks NoData
    dtype = {"F32": "float32", "F64": "float64", "S32": "int32", "S16": "int16", "U16": "uint16", "S8": "int8", "U32": "uint32"}.get(kind, "uint8")
    empty = None if all(b.noDataValue is None for b in bands) else LOWEST if kind[0] == "F" else float(RANGE[kind][0] if kind[0] == "S" else RANGE[kind][1])
    make = dict(driver="GTiff", width=f.cols, height=f.rows, count=len(bands), dtype=dtype, nodata=empty, transform=from_origin(f.x, f.top, f.cx, f.cy), compress="lzw", crs=named(f.sr.crs) if f.sr and f.sr.crs else None)
    if len(bands) > 3:
        make["photometric"] = "MINISBLACK"  # else the fourth band of whole bytes would be taken for alpha

    def fill(o):
        for i, b in enumerate(bands, 1):
            o.write(np.where(b.known, b.v, 0 if empty is None else empty).astype(dtype), i)
            if r.named:
                o.set_band_description(i, r.named[i - 1])
    if path:
        with rasterio.open(path, "w", **make) as o:
            fill(o)
        return path
    with MemoryFile() as m:
        with m.open(**make) as o:
            fill(o)
        return m.read()
