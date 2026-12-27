"""LAS datasets: point clouds with what their files say of every point, rasters from them, and their classes.

A cloud is a Dataset without rows, so it lies in state.data under its path. Its columns are NumPy arrays, as the page has
them (src/point-clouds/cloud.ts): coordinates are whole numbers times a scale plus an offset, a byte holds the return
number and how many there were, and another the flags. SciPy is imported where it is needed.
"""
import re

import numpy as np
import pyproj
import shapely

from . import core as T, raster as R
from .core import tool
from .data import Dataset, Field, SpatialReference, _to, length_of
from .raster import agreed, blank, cannot, chosen, note
from .state import ExecuteError, env, state

FLAGS = {"synthetic": 1, "key": 2, "withheld": 4, "overlap": 8}
COLUMNS = ("x", "y", "z", "classes", "returns", "flags", "intensity", "rgb")
CHUNK = 2_000_000  # points whose coordinates are real numbers at the same time
MOST = 3_000_000  # points of one triangulation
GROUND, LOW_NOISE, HIGH_NOISE = 2, 7, 18


class Cloud(Dataset):
    """The points of one or more LAS files, which follow each other in the order of `files`."""
    las, shape, flat, fixed = True, None, False, False

    def __init__(self, path, columns, scale, offset, sr, files, clip=None, metres=None):
        super().__init__(path, None, sr)
        self.columns, self.scale, self.offset, self.files = columns, tuple(scale), tuple(offset), files
        self.clip = clip  # a polygon in its coordinates that says where its surface is
        self.metres = metres  # in one unit of height, where the files say so
        self.filter = {}
        self.like = None  # the layer of the project whose points these are

    count = property(lambda s: len(s.columns["x"]))
    classes = property(lambda s: s.columns["classes"])
    returns = property(lambda s: s.columns["returns"])
    flags = property(lambda s: s.columns["flags"])

    def at(self, axis, keep=slice(None)):
        """Coordinates of points, as real numbers."""
        return self.columns["xyz"[axis]][keep] * self.scale[axis] + self.offset[axis]

    @property
    def box(self):
        got = [f for f in self.files if f["count"]]
        if not got:
            raise ExecuteError("%s has no points." % self.name)
        return tuple(min(f["min"][i] for f in got) for i in (0, 1)) + tuple(max(f["max"][i] for f in got) for i in (0, 1))

    @property
    def spacing(self):
        """The average distance between points, as if they were spread evenly over the files' extents."""
        area = sum((f["max"][0] - f["min"][0]) * (f["max"][1] - f["min"][1]) for f in self.files if f["count"])
        return (area / self.count) ** 0.5 if self.count and area else 0.0

    def dirty(self):
        self.edits += 1

    def part(self, keep):
        """The points numbered in `keep`, in their order, as a new cloud without a place."""
        files, start = [], 0
        ends = np.searchsorted(keep, np.cumsum([f["count"] for f in self.files])).tolist()
        columns = {k: v.reshape(-1, 3)[keep].ravel() if k == "rgb" else v[keep] for k, v in self.columns.items()}
        out = Cloud(R.scratch(), columns, self.scale, self.offset, self.sr, files, self.clip, self.metres)
        for f, end in zip(self.files, ends):
            files.append({**f, "count": end - start, **out.corners(slice(start, end))})
            start = end
        return out

    def corners(self, keep):
        got = [self.at(i, keep) for i in range(3)]
        return {"min": [float(v.min()) if len(v) else 0.0 for v in got], "max": [float(v.max()) if len(v) else 0.0 for v in got]}


def of(item):
    """The cloud behind a path, a layer, a result or its name."""
    d = T.find(item)[0]
    if not getattr(d, "las", False):
        raise ExecuteError("ERROR 000732: Input LAS Dataset: %s does not exist or is not supported" % (item if isinstance(item, str) else getattr(item, "name", item)))
    return d


def passing(c, filter=None):
    """Which points a filter lets through, as a mask, or None for all. It is written as src/point-clouds/filter.ts has it."""
    filter = c.filter if filter is None else filter
    keep = None

    def also(mask):
        nonlocal keep
        keep = mask if keep is None else keep & mask
    if filter.get("classes") is not None:
        table = np.zeros(256, bool)
        table[list(filter["classes"])] = True
        also(table[c.classes])
    if filter.get("returns") is not None:
        byte = np.arange(256)
        nth, many = byte & 15, byte >> 4
        rules = {"last": nth == many, "single": many == 1, "first-of-many": (nth == 1) & (many > 1), "last-of-many": (nth == many) & (many > 1)}
        table = np.zeros(256, bool)
        for r in filter["returns"]:
            table |= rules[r] if r in rules else nth == int(r)
        also(table[c.returns])
    without = filter.get("without") or []
    bits = sum(FLAGS[n] for n in without if n != "none")
    if bits:
        also((c.flags & bits) == 0)
    if "none" in without:
        also(c.flags != 0)
    if filter.get("heights"):
        low, high = ((v - c.offset[2]) / c.scale[2] if v is not None else None for v in filter["heights"])
        if low is not None:
            also(c.columns["z"] >= low - 0.5)
        if high is not None:
            also(c.columns["z"] <= high + 0.5)
    return keep


def numbers(c, filter=None):
    """The places of the points a filter lets through."""
    keep = passing(c, filter)
    out = np.arange(c.count) if keep is None else np.flatnonzero(keep)
    return out


def chunks(places):
    for a in range(0, len(places), CHUNK):
        yield places[a:a + CHUNK]


def area_of(c, extent=None, boundary=None):
    """The box and the polygon that points have to be in, in the cloud's coordinates; None where there is none."""
    before = env.extent
    try:
        if blank(extent) is not None:
            env.extent = extent
        box = R.set_extent(c.sr)
    finally:
        env.extent = before
    state.windowed = True
    if isinstance(box, str):
        box = None
    zone = None
    if blank(boundary) is not None:
        d, ids = T.find(boundary)
        if d.shape != "Polygon":
            raise ExecuteError("The boundary has to be a layer of polygons.")
        zone = shapely.union_all(list(T.shapes(d, ids, c.sr).values()))
    return box, zone


def within(c, places, box, zone):
    """Those of the points that lie in a box and a polygon."""
    if box is None and zone is None:
        return places
    if zone is not None:
        shapely.prepare(zone)
    kept = []
    for some in chunks(places):
        x, y = c.at(0, some), c.at(1, some)
        ok = np.ones(len(some), bool) if box is None else (x >= box[0]) & (x <= box[2]) & (y >= box[1]) & (y <= box[3])
        if zone is not None:
            ok[ok] = shapely.intersects_xy(zone, x[ok], y[ok])
        kept.append(some[ok])
    return np.concatenate(kept) if kept else places


# --- surfaces


def triangles(xy, v):
    """A surface through points, by the triangles between them: NaN outside."""
    from scipy.interpolate import LinearNDInterpolator
    from scipy.spatial import Delaunay, QhullError
    origin = xy.min(axis=0)
    try:
        surface = LinearNDInterpolator(Delaunay(xy - origin), v)
    except (QhullError, ValueError):  # fewer than three points, or all of them on a line
        return lambda q: np.full(len(q), np.nan)
    return lambda q: np.concatenate([surface(q[a:a + CHUNK] - origin) for a in range(0, len(q), CHUNK)]) if len(q) else np.zeros(0)


def bridged(v, frame):
    """Empty cells from a triangulated surface between the cells around them, as far as there are cells on all sides."""
    from scipy.ndimage import binary_dilation
    empty = np.isnan(v)
    if not empty.any() or empty.all():
        return v
    rim = ~empty & binary_dilation(empty, np.ones((3, 3)))
    places = lambda mask: np.argwhere(mask).astype(float) * (frame.cy, frame.cx)
    out = v.copy()
    out[empty] = triangles(places(rim), v[rim])(places(empty))
    return out


def averaged(v):
    """Empty cells from the average of the cells right around them."""
    from scipy.ndimage import convolve
    known = ~np.isnan(v)
    total, n = (convolve(a, np.ones((3, 3)), mode="constant") for a in (np.where(known, v, 0.0), known.astype(float)))
    out = v.copy()
    with np.errstate(divide="ignore", invalid="ignore"):
        out[~known] = np.where(n > 0.5, total / n, np.nan)[~known]
    return out


def grid(c, sampling_type, sampling_value):
    """The cells of a raster of a cloud: over all of it, whatever its filter, so that two of one cloud lie on each other."""
    box, _ = area_of(c)
    box = box or c.box
    if blank(env.outputCoordinateSystem) is not None and not R.one_sr(R.out_sr(c.sr), c.sr):
        cannot("a raster of a LAS dataset in another coordinate system: use Project Raster after it, with the setting outputCoordinateSystem")
    size = float(blank(sampling_value) or 0)
    if chosen(sampling_type, "CELLSIZE") == "OBSERVATIONS":
        size = max(box[2] - box[0], box[3] - box[1]) / size if size > 0 else 0
    if not size > 0:
        raise ExecuteError("ERROR 000800: The Sampling Value has to be more than 0.")
    return R.framed(box, (size, size), c.sr)


def cells(c, places, f):
    """The cell each point lies in, from the top left, and the points that lie in one. A point on the outer edge belongs to the last cell."""
    at, kept, t = [], [], 1e-9
    for some in chunks(places):
        u, w = (c.at(0, some) - f.x) / f.cx, (f.top - c.at(1, some)) / f.cy
        ok = (u >= -t) & (u <= f.cols + t) & (w >= -t) & (w <= f.rows + t)
        col, row = np.clip(u[ok], 0, f.cols - 1e-9).astype(np.int64), np.clip(w[ok], 0, f.rows - 1e-9).astype(np.int64)
        at.append((row * f.cols + col).astype(np.int32))
        kept.append(some[ok])
    return (np.concatenate(at), np.concatenate(kept)) if at else (np.zeros(0, np.int32), places)


def offs(c, places, at, f):
    """The square of each point's distance to the middle of its cell."""
    col, row = at % f.cols, at // f.cols
    return (c.at(0, places) - f.x - (col + 0.5) * f.cx) ** 2 + (f.top - (row + 0.5) * f.cy - c.at(1, places)) ** 2


def binned(c, places, at, f, values, how):
    """One value for each cell that has points."""
    size = f.rows * f.cols
    n = np.bincount(at, minlength=size)
    out = np.full(size, np.nan)
    if how == "AVERAGE":
        total = np.bincount(at, weights=values, minlength=size)
        np.divide(total, n, out=out, where=n > 0)
    elif how in ("MINIMUM", "MAXIMUM"):
        low = how == "MINIMUM"
        best = np.full(size, np.inf if low else -np.inf)
        (np.minimum if low else np.maximum).at(best, at, values)
        out[n > 0] = best[n > 0]
    elif how == "NEAREST":
        far = offs(c, places, at, f)
        best = np.full(size, np.inf)
        np.minimum.at(best, at, far)
        near = np.flatnonzero(far == best[at])[::-1]  # of points as near as each other the first
        out[at[near]] = values[near]
    else:  # IDW
        weight = 1 / np.maximum(offs(c, places, at, f), 1e-12)
        total, w = np.bincount(at, weights=values * weight, minlength=size), np.bincount(at, weights=weight, minlength=size)
        np.divide(total, w, out=out, where=n > 0)
    return out.reshape(f.rows, f.cols)


def thinned(c, places, values, size, how):
    """One point of each window: the highest, the lowest, or the one nearest to the average."""
    box = c.box
    f = R.Frame(box[0], box[1], size, size, int((box[3] - box[1]) // size) + 1, int((box[2] - box[0]) // size) + 1, c.sr)
    at, places_in = cells(c, places, f)
    if len(places_in) != len(places):
        raise ExecuteError("A window of %s is too small for these coordinates." % size)
    order = {"MAXIMUM": lambda: -values, "MINIMUM": lambda: values}.get(how)
    if order is None:
        n = np.bincount(at, minlength=f.rows * f.cols)
        mean = np.bincount(at, weights=values, minlength=f.rows * f.cols) / np.maximum(n, 1)
        order = lambda: np.abs(values - mean[at])
    first = np.lexsort((order(), at))
    return np.sort(first[np.r_[True, np.diff(at[first]) != 0]]) if len(first) else first


def words(value, default):
    """The interpolation type is one text, "BINNING AVERAGE LINEAR"."""
    text = " ".join(map(str, value)) if isinstance(value, (list, tuple)) else str(blank(value) or default)
    return [w.upper() for w in re.split(r"[\s;]+", text.strip().strip("'\"")) if w]


@tool("conversion.LasDatasetToRaster", "ddd.LasDatasetToRaster")
def LasDatasetToRaster(in_las_dataset, out_raster, value_field="ELEVATION", interpolation_type="BINNING AVERAGE LINEAR", data_type="FLOAT", sampling_type="CELLSIZE", sampling_value=10, z_factor=1):
    c = of(in_las_dataset)
    field, whole = T.choice(value_field, "ELEVATION", "INTENSITY", "RGB"), T.choice(data_type, "FLOAT", "INT") == "INT"
    how, *more = words(interpolation_type, "BINNING")
    T.choice(how, "BINNING", "TRIANGULATION")
    f = grid(c, T.choice(sampling_type, "CELLSIZE", "OBSERVATIONS"), sampling_value)
    if field == "RGB" and "rgb" not in c.columns:
        raise ExecuteError("The points of %s have no colors." % c.name)
    places = numbers(c)
    if not len(places):
        raise ExecuteError("The filter of %s lets no points through." % c.name)
    if how == "BINNING":
        cell, void = T.choice(more[0] if more else "AVERAGE", "AVERAGE", "MINIMUM", "MAXIMUM", "IDW", "NEAREST"), T.choice(more[1] if len(more) > 1 else "LINEAR", "NONE", "SIMPLE", "LINEAR", "NATURAL_NEIGHBOR")
        if void == "NATURAL_NEIGHBOR":
            cannot("LasDatasetToRaster with the void fill method NATURAL_NEIGHBOR")
        at, places = cells(c, places, f)
        if not len(places):
            raise ExecuteError("No points lie in the extent.")

        def made(values):
            v = binned(c, places, at, f, values, cell)
            return v if void == "NONE" else averaged(v) if void == "SIMPLE" else bridged(v, f)
    else:
        if T.choice(more[0] if more else "LINEAR", "LINEAR", "NATURAL_NEIGHBOR") != "LINEAR":
            cannot("LasDatasetToRaster with the interpolation method NATURAL_NEIGHBOR")
        thin = T.choice(more[1] if len(more) > 1 else "NO_THINNING", "NO_THINNING", "WINDOW_SIZE")
        # Points a little outside the raster still have a say at its edge.
        rim = max(20 * c.spacing, 10 * f.cx)
        places = within(c, places, (f.x - rim, f.y - rim, f.right + rim, f.top + rim), None)
        if thin == "WINDOW_SIZE":
            rest = more[2:]
            pick = next((w for w in rest if not re.match(r"[\d.]", w)), "MAXIMUM")
            window = next((float(w) for w in rest if re.match(r"[\d.]", w)), 0)
            if not window > 0:
                raise ExecuteError("ERROR 000735: Resolution: a value is required to thin by window size.")
            heights = c.columns["intensity"][places].astype(float) if field == "INTENSITY" else c.at(2, places)
            places = places[thinned(c, places, heights, window, {"MIN": "MINIMUM", "MAX": "MAXIMUM", "CLOSEST": "CLOSEST_TO_MEAN"}.get(pick, pick))]
        if len(places) > MOST:
            raise ExecuteError("A triangulation takes up to %d million points here and this has %.1f million. Choose Window Size for the Thinning Type, a smaller extent, or Binning." % (MOST / 1e6, len(places) / 1e6))
        xy = np.column_stack([c.at(0, places), c.at(1, places)])
        x, y = f.centres()
        q = np.column_stack([np.tile(x, f.rows), np.repeat(y, f.cols)])
        made = lambda values: triangles(xy, values)(q).reshape(f.rows, f.cols)
    outside = None
    if c.clip is not None:
        shapely.prepare(c.clip)
        x, y = f.centres()
        outside = ~shapely.contains_xy(c.clip, np.tile(x, f.rows), np.repeat(y, f.cols)).reshape(f.rows, f.cols)

    def finished(values, kind=None):
        v = made(values)
        if outside is not None:
            v[outside] = np.nan
        return R.made(np.rint(v), f, True, kind) if whole or kind else R.made(v, f)
    if field == "RGB":
        out = R.stacked([finished(c.columns["rgb"][places * 3 + i].astype(float), "U8") for i in range(3)])
    else:
        out = finished(c.columns["intensity"][places].astype(float) if field == "INTENSITY" else c.at(2, places) * float(blank(z_factor) or 1))
    return R.put(out, out_raster)


@tool("management.LasPointStatsAsRaster")
def LasPointStatsAsRaster(in_las_dataset, out_raster, method="PULSE_COUNT", sampling_type="CELLSIZE", sampling_value=10):
    c = of(in_las_dataset)
    how = T.choice(method, "PULSE_COUNT", "POINT_COUNT", "PREDOMINANT_LAST_RETURN", "PREDOMINANT_CLASS", "INTENSITY_RANGE", "Z_RANGE")
    f = grid(c, T.choice(sampling_type, "CELLSIZE", "OBSERVATIONS"), sampling_value)
    # The pulses are counted by their last returns, whatever the filter.
    at, places = cells(c, numbers(c, {"returns": ["last"]} if how == "PULSE_COUNT" else None), f)
    size = f.rows * f.cols
    n = np.bincount(at, minlength=size)
    if how in ("PULSE_COUNT", "POINT_COUNT"):
        v = n.astype(float)
    elif how in ("INTENSITY_RANGE", "Z_RANGE"):
        of_all = c.columns["intensity"][places].astype(float) if how == "INTENSITY_RANGE" else c.at(2, places)
        v = (binned(c, places, at, f, of_all, "MAXIMUM") - binned(c, places, at, f, of_all, "MINIMUM")).ravel()
    else:
        if how == "PREDOMINANT_CLASS":
            codes = c.classes[places]
        else:
            last = (c.returns[places] & 15) == c.returns[places] >> 4
            at, codes = at[last], c.returns[places][last] & 15
        most, v = np.zeros(size, np.int64), np.full(size, np.nan)
        for code in np.unique(codes):  # of codes that are as many the lowest
            many = np.bincount(at[codes == code], minlength=size)
            v[many > most] = code
            most = np.maximum(most, many)
        n = most
    v[n == 0] = np.nan
    whole = how != "Z_RANGE"
    return R.put(R.made(v.reshape(f.rows, f.cols), f, whole), out_raster)


# --- datasets and layers


def merged(clouds, sr=None):
    """Clouds after each other as one, in the coordinate system asked for or the first one's."""
    sr = sr or clouds[0].sr
    first = clouds[0]
    alike = all(c.scale == first.scale and c.offset == first.offset and R.one_sr(c.sr, sr) for c in clouds)
    columns = {k: [] for k in COLUMNS if k != "rgb" or any("rgb" in c.columns for c in clouds)}
    files = []
    scale, offset = first.scale, first.offset
    if not alike:
        boxes = [R.moved_box(c.box, c.sr, sr) for c in clouds]
        scale = (1e-7, 1e-7, min(c.scale[2] for c in clouds)) if sr.type == "Geographic" else (min(0.01, *(min(c.scale[:2]) for c in clouds if not c.sr or c.sr.type != "Geographic")),) * 2 + (min(c.scale[2] for c in clouds),)
        offset = (np.floor(min(b[0] for b in boxes)), np.floor(min(b[1] for b in boxes)), 0.0)
    for c in clouds:
        whole = c
        if not alike:
            places = np.arange(c.count)
            got = [np.empty(c.count, np.int32) for _ in range(3)]
            there = None if R.one_sr(c.sr, sr) else pyproj.Transformer.from_crs(c.sr.crs, sr.crs, always_xy=True)
            for a in range(0, c.count, CHUNK):
                part = slice(a, a + CHUNK)
                xyz = [c.at(i, places[part]) for i in range(3)]
                if there:
                    xyz[:2] = there.transform(xyz[0], xyz[1])
                for i in range(3):
                    got[i][part] = np.rint((xyz[i] - offset[i]) / scale[i])
            whole = Cloud("", {**c.columns, "x": got[0], "y": got[1], "z": got[2]}, scale, offset, sr, [])
        start = 0
        for f in c.files:
            files.append(f if alike else {**f, **whole.corners(slice(start, start + f["count"]))})
            start += f["count"]
        for k in columns:
            columns[k].append(whole.columns.get(k) if k in whole.columns else np.zeros(c.count * 3, np.uint8))
    metres = next((c.metres for c in clouds if c.metres), None)
    return Cloud("", {k: v[0] if len(v) == 1 else np.concatenate(v) for k, v in columns.items()}, scale, offset, sr, files, None, metres)


def keep(c, out):
    """Keeps a cloud under a path, as a tool's output."""
    k = T.key(re.sub(r"(?i)\.lasd$", "", str(out)))
    if k.lower() in state.data and not env.overwriteOutput:
        raise ExecuteError("ERROR 000725: Output %s already exists" % out)
    c.path = k
    state.data[k.lower()] = c
    state.made(c)
    return T.Result(c.path)


def rows_of(value, width):
    return T.table_of(value, width) if blank(value) is not None else []


@tool("management.CreateLasDataset")
def CreateLasDataset(input, out_las_dataset, folder_recursion="NO_RECURSION", in_surface_constraints=None, spatial_reference=None, compute_stats="NO_COMPUTE_STATS", relative_paths="ABSOLUTE_PATHS", create_las_prj="NO_FILES", extent=None, boundary=None, add_only_contained_files="INTERSECTED_FILES"):
    clouds = [of(i) for i in T.listed(input)]
    if not clouds:
        raise ExecuteError("ERROR 000735: Input LAS Files: Value is required")
    sr = SpatialReference(spatial_reference) if blank(spatial_reference) is not None else None
    c = merged(clouds, sr)
    box, zone = area_of(c, extent, boundary)
    if box is not None or zone is not None:
        area = shapely.box(*box) if box is not None else zone
        area = area if zone is None or box is None else area & zone
        inside = area.contains if agreed(add_only_contained_files, "CONTAINED_FILES") else area.intersects
        fits = [bool(f["count"]) and bool(inside(shapely.box(*f["min"][:2], *f["max"][:2]))) for f in c.files]
        if not any(fits):
            raise ExecuteError("None of the files lies in the extent and boundary.")
        if not all(fits):
            c = c.part(np.flatnonzero(np.repeat(fits, [f["count"] for f in c.files])))
            c.files = [f for f, fit in zip(c.files, fits) if fit]
    zone = None
    for name, height, kind in rows_of(in_surface_constraints, 3):
        kind = re.sub(r"[_\s]", "", str(kind or "Hard_Clip")).upper()
        if kind not in ("HARDCLIP", "SOFTCLIP", "HARDERASE", "SOFTERASE"):
            cannot("CreateLasDataset with the surface feature type " + str(kind))
        d, ids = T.find(name)
        if d.shape != "Polygon":
            raise ExecuteError("%s has no polygons, which a clip or erase constraint needs." % d.name)
        shape = shapely.union_all(list(T.shapes(d, ids, c.sr).values()))
        zone = (zone if zone is not None else shape) & shape if kind.endswith("CLIP") else (zone if zone is not None else shapely.box(*c.box)) - shape
    c.clip = zone
    return keep(c, out_las_dataset)


RETURNS = {"LAST": "last", "FIRST_OF_MANY": "first-of-many", "LAST_OF_MANY": "last-of-many", "SINGLE": "single", "LAST RETURN": "last", "FIRST OF MANY": "first-of-many", "LAST OF MANY": "last-of-many", "SINGLE RETURN": "single"}


def several(value):
    return [v for v in (T.listed(value) if not isinstance(value, str) else re.split(r"[;,]", value)) if str(v).strip()] if blank(value) is not None else []


@tool("management.MakeLasDatasetLayer")
def MakeLasDatasetLayer(in_las_dataset, out_layer, class_code=None, return_values=None, no_flag="INCLUDE_UNFLAGGED", synthetic="INCLUDE_SYNTHETIC", keypoint="INCLUDE_KEYPOINT", withheld="EXCLUDE_WITHHELD", surface_constraints=None, overlap="INCLUDE_OVERLAP", min_height=None, max_height=None):
    if blank(surface_constraints) is not None:
        cannot("MakeLasDatasetLayer with a choice of surface constraints")
    c = of(in_las_dataset)
    out = Cloud(c.path, c.columns, c.scale, c.offset, c.sr, c.files, c.clip, c.metres)
    codes = sorted({int(float(str(v).split()[0])) for v in several(class_code)})
    returns = [RETURNS.get(str(v).strip().upper()) or int(re.match(r"\D*(\d+)", str(v))[1]) for v in several(return_values)]
    without = [name for name, value, yes, plain in (("none", no_flag, "INCLUDE_UNFLAGGED", True), ("synthetic", synthetic, "INCLUDE_SYNTHETIC", True), ("key", keypoint, "INCLUDE_KEYPOINT", True), ("withheld", withheld, "INCLUDE_WITHHELD", False), ("overlap", overlap, "INCLUDE_OVERLAP", True)) if not agreed(value, yes, plain)]
    heights = [None if blank(v) is None else tall(c, v) for v in (min_height, max_height)]
    out.filter = {**({"classes": codes} if codes else {}), **({"returns": returns} if returns else {}), **({"without": without} if without else {}), **({"heights": heights} if heights != [None, None] else {})}
    out.like = c.like or (None if any(c is d for d in state.created) else c.name)
    return keep(out, out_layer)


def tall(c, text):
    """A height such as "2 Meters", in the cloud's own units of height."""
    if isinstance(text, (int, float)) or re.fullmatch(r"\s*-?[\d.]+\s*(unknown)?\s*", str(text), re.I):
        return float(re.match(r"\s*-?[\d.]+", str(text))[0])
    xy = c.sr.metersPerUnit if c.sr and c.sr.type == "Projected" else 1
    return length_of(text, c.sr if c.sr and c.sr.type == "Projected" else None) * xy / (c.metres or xy)


@tool("ddd.ExtractLas")
def ExtractLas(in_las_dataset, target_folder=None, extent=None, boundary=None, process_entire_files="PROCESS_EXTENT", name_suffix=None, remove_vlr="MAINTAIN_VLR", rearrange_points="REARRANGE_POINTS", compute_stats="COMPUTE_STATS", out_las_dataset=None, compression="SAME_AS_INPUT", relative_paths="ABSOLUTE_PATHS"):
    c = of(in_las_dataset)
    box, zone = area_of(c, extent, boundary)
    places = numbers(c)
    if agreed(process_entire_files, "PROCESS_ENTIRE_FILES") and (box is not None or zone is not None):
        touched = np.zeros(c.count, bool)
        touched[within(c, places, box, zone)] = True
        ends = np.cumsum([0] + [f["count"] for f in c.files])
        whole = [bool(touched[a:b].any()) for a, b in zip(ends, ends[1:])]
        places = places[np.repeat(whole, np.diff(ends))[places]]
    else:
        places = within(c, places, box, zone)
    if not len(places):
        raise ExecuteError("No points lie in the extent and boundary and pass the filter.")
    out = c.part(places)
    suffix = str(blank(name_suffix) or "")
    out.files = [{**f, "name": re.sub(r"(?i)\.(la[sz]|zlas)$", "", f["name"]) + suffix + ".las"} for f in out.files if f["count"]]
    if blank(env.outputCoordinateSystem) is not None:
        out = merged([out], SpatialReference(env.outputCoordinateSystem))
    state.say(0, "%d of %d points extracted." % (len(places), c.count))
    return keep(out, blank(out_las_dataset) or c.name + "_extract")


@tool("conversion.ConvertLas")
def ConvertLas(in_las, target_folder=None, file_version="SAME_AS_INPUT", point_format=None, compression="NO_COMPRESSION", las_options="REARRANGE_POINTS", out_las_dataset=None, define_coordinate_system="NO_FILES", in_coordinate_system=None):
    clouds = [of(i) for i in T.listed(in_las)]
    if T.choice(compression, "NO_COMPRESSION", "SAME_AS_INPUT", "ZLAS", "LAZ", "EDITED_ZLAS_TO_NON_EDITED") != "NO_COMPRESSION":
        cannot("ConvertLas with the compression " + str(compression))
    c = merged(clouds)
    if T.choice(define_coordinate_system, "NO_FILES", "ALL_FILES", "FILES_MISSING_PROJECTION") == "ALL_FILES":
        c.sr = SpatialReference(in_coordinate_system)
    c.files = [{**f, "name": re.sub(r"(?i)\.(la[sz]|zlas)$", "", f["name"]) + ".las"} for f in c.files]
    return keep(c, blank(out_las_dataset) or clouds[0].name + "_las")


# --- what is in them


NTH = "First Second Third Fourth Fifth Sixth Seventh Eighth Ninth Tenth Eleventh Twelfth Thirteenth Fourteenth Fifteenth".split()
NAMES = {0: "Never Classified", 1: "Unassigned", 2: "Ground", 3: "Low Vegetation", 4: "Medium Vegetation", 5: "High Vegetation", 6: "Building", 7: "Low Point (Noise)", 8: "Model Key", 9: "Water", 10: "Rail", 11: "Road Surface", 12: "Overlap", 13: "Wire - Guard", 14: "Wire - Conductor",
         15: "Transmission Tower", 16: "Wire - Connector", 17: "Bridge Deck", 18: "High Noise", 19: "Overhead Structure", 20: "Ignored Ground", 21: "Snow", 22: "Temporal Exclusion"}


@tool("management.LasDatasetStatistics")
def LasDatasetStatistics(in_las_dataset, calculation_type="SKIP_EXISTING_STATS", out_file=None, summary_level="DATASET", delimiter="SPACE", decimal_separator="DECIMAL_POINT"):
    c = of(in_las_dataset)
    if blank(out_file) is None:
        note("The statistics of a LAS dataset are always up to date here: they are among its properties. Name a file to have them as text.")
        return T.Result(c.path)
    sep = "," if T.choice(delimiter, "SPACE", "COMMA") == "COMMA" else " "
    point = "," if T.choice(decimal_separator, "DECIMAL_POINT", "DECIMAL_COMMA") == "DECIMAL_COMMA" else "."
    head = ["File_Name", "Item", "Category", "Pt_Cnt", "Percent", "Z_Min", "Z_Max", "Intensity_Min", "Intensity_Max", "Synthetic_Pt_Cnt", "Key_Pt_Cnt", "Withheld_Pt_Cnt", "Overlap_Pt_Cnt"]
    lines, start = [head], 0
    parts = [(c.name, 0, c.count)]
    if T.choice(summary_level, "DATASET", "LAS_FILES") == "LAS_FILES":
        parts = []
        for f in c.files:
            parts.append((f["name"], start, start + f["count"]))
            start += f["count"]
    for name, a, b in parts:
        classes, returns, flags, z, light = (c.columns[k][a:b] for k in ("classes", "returns", "flags", "z", "intensity"))
        nth, many = returns & 15, returns >> 4
        groups = [("Return", NTH[i - 1], nth == i) for i in range(1, 16)] + [("Return", "Last", nth == many), ("Return", "Single", many == 1), ("Return", "First_of_Many", (nth == 1) & (many > 1)), ("Return", "Last_of_Many", (nth == many) & (many > 1))]
        groups += [("ClassCodes", "%d_%s" % (k, NAMES.get(k, "Reserved" if k < 64 else "User_Defined").replace(" ", "_")), classes == k) for k in np.unique(classes)]
        for item, category, mask in groups:
            n = int(mask.sum())
            if n:
                height = z[mask] * c.scale[2] + c.offset[2]
                lines.append([name, item, category, n, n / (b - a) * 100, height.min(), height.max(), light[mask].min(), light[mask].max(), *(int(((flags[mask] & bit) > 0).sum()) for bit in FLAGS.values())])
    text = lambda v: ("%.2f" % v).replace(".", point) if isinstance(v, float) else '"%s"' % v if isinstance(v, str) and sep in v else str(v)
    path = state.file(out_file)
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(sep.join(map(text, line)) for line in lines) + "\n")
    return T.Result(c.path)


@tool("ddd.PointFileInformation")
def PointFileInformation(input, out_feature_class, in_file_type="LAS", file_suffix=None, input_coordinate_system=None, folder_recursion="NO_RECURSION", extrude_geometry="NO_EXTRUSION", decimal_separator="DECIMAL_POINT", summarize_by_class_code="NO_SUMMARIZE", improve_las_point_spacing="LAS_SPACING"):
    if T.choice(in_file_type, "LAS", "XYZ", "XYZI", "GENERATE") != "LAS":
        cannot("PointFileInformation with the file format " + str(in_file_type))
    if agreed(extrude_geometry, "EXTRUSION"):
        cannot("PointFileInformation with extruded shapes")
    clouds = [of(i) for i in T.listed(input)]
    by_class = agreed(summarize_by_class_code, "SUMMARIZE")
    fields = [Field("FileName", "String", 255), *([Field("Class", "Integer")] if by_class else []), Field("Pt_Count", "Integer"), Field("Pt_Spacing", "Double"), Field("Z_Min", "Double"), Field("Z_Max", "Double")]
    out = T.new(out_feature_class, "Polygon", clouds[0].sr, fields)
    spacing = 0.0
    for c in clouds:
        start = 0
        for f in c.files:
            part = np.arange(start, start + f["count"])
            start += f["count"]
            for code in np.unique(c.classes[part]) if by_class else [None]:
                some = part if code is None else part[c.classes[part] == code]
                box = c.corners(some)
                w, h = box["max"][0] - box["min"][0], box["max"][1] - box["min"][1]
                spacing = (w * h / len(some)) ** 0.5 if len(some) else 0.0
                shape = _to(shapely.box(*box["min"][:2], *box["max"][:2]), c.sr, out.sr.crs) if not R.one_sr(c.sr, out.sr) else shapely.box(*box["min"][:2], *box["max"][:2])
                out.add({"FileName": f["name"], **({"Class": int(code)} if by_class else {}), "Pt_Count": len(some), "Pt_Spacing": spacing, "Z_Min": box["min"][2], "Z_Max": box["max"][2]}, shape)
    return T.Result(out.path, spacing)


TOGETHER = 3500  # points of one multipoint
FEATURES = 2_000_000  # points that a feature class holds in the page


@tool("ddd.LASToMultipoint")
def LASToMultipoint(input, out_feature_class, average_point_spacing, class_code=None, _return=None, attribute=None, input_coordinate_system=None, file_suffix=None, z_factor=1, folder_recursion="NO_RECURSION"):
    if blank(attribute) is not None:
        cannot("LASToMultipoint with attributes, which are kept as binary data")
    clouds = [of(i) for i in T.listed(input)]
    out = T.new(out_feature_class, "Multipoint", clouds[0].sr, [Field("PointCount", "Integer")])
    out.high = True
    codes = [int(float(v)) for v in several(class_code)]
    returns = [r for v in several(_return) for r in ([] if "ANY" in str(v).upper() or "ALL" in str(v).upper() else ["last"] if "LAST" in str(v).upper() else [int(re.sub(r"\D", "", str(v)))])]
    total = 0
    side = float(average_point_spacing) * TOGETHER ** 0.5
    for c in clouds:
        filter = {**({"classes": codes} if codes else {}), **({"returns": returns} if returns else {})}
        places = numbers(c, filter)
        total += len(places)
        if total > FEATURES:
            raise ExecuteError("This would be %d points, and a feature class holds up to %d million here. Choose class codes or return values, or use Extract LAS first." % (total, FEATURES / 1e6))
        x, y, z = c.at(0, places), c.at(1, places), c.at(2, places) * float(blank(z_factor) or 1)
        if not R.one_sr(c.sr, out.sr):
            x, y = pyproj.Transformer.from_crs(c.sr.crs, out.sr.crs, always_xy=True).transform(x, y)
        if not len(x):
            continue
        col, row = ((x - x.min()) // side).astype(np.int64), ((y - y.min()) // side).astype(np.int64)
        order = np.lexsort((col, row))
        new = np.flatnonzero(np.r_[True, (np.diff(col[order]) != 0) | (np.diff(row[order]) != 0)])
        for a, b in zip(new, [*new[1:], len(order)]):
            for s in range(a, b, TOGETHER):
                some = order[s:min(b, s + TOGETHER)]
                out.add({"PointCount": len(some)}, shapely.multipoints(np.column_stack([x[some], y[some], z[some]])))
    return T.Result(out.path)


# --- classes


def flagged(c, places, changes):
    """Sets and clears flags: synthetic, model key, withheld and overlap, in the order of the tools' tables."""
    for bit, how in zip(FLAGS.values(), changes):
        how = str(blank(how) or "NO_CHANGE").upper().replace(" ", "_")
        if how == "SET":
            c.flags[places] |= bit
        elif how == "CLEAR":
            c.flags[places] &= 255 - bit
        elif how not in ("NO_CHANGE", "KEEP"):
            raise ExecuteError("ERROR 000800: %s is not one of NO_CHANGE | SET | CLEAR" % how)


def told(c, before):
    """Says how many points of each class there are after a change."""
    now = np.bincount(c.classes, minlength=256)
    for code in np.flatnonzero(now != np.bincount(before, minlength=256)):
        state.say(0, "Class %d (%s): %d points" % (code, NAMES.get(code, "Reserved" if code < 64 else "User Defined"), now[code]))


def some_of(c, places, extent, boundary, entire):
    """The points a tool with a processing extent and boundary may change."""
    box, zone = area_of(c, extent, boundary)
    inside = within(c, places, box, zone)
    if not agreed(entire, "PROCESS_ENTIRE_FILES") or len(inside) == len(places):
        return inside
    ends = np.cumsum([f["count"] for f in c.files])
    return places[np.isin(np.searchsorted(ends, places, side="right"), np.unique(np.searchsorted(ends, inside, side="right")))]


@tool("ddd.ChangeLasClassCodes")
def ChangeLasClassCodes(in_las_dataset, class_codes, compute_stats="COMPUTE_STATS", extent=None, boundary=None, process_entire_files="PROCESS_EXTENT", update_pyramid="UPDATE_PYRAMID"):
    c = of(in_las_dataset)
    # Points hidden by a filter change as well.
    before, places = c.classes.copy(), some_of(c, np.arange(c.count), extent, boundary, process_entire_files)
    was = before[places]
    for current, new, *flags in rows_of(class_codes, 6):
        some = places if int(float(current)) == -1 else places[was == int(float(current))]
        if blank(new) is not None and str(new).upper() not in ("NO_CHANGE", "-1"):
            c.classes[some] = int(float(new))
        flagged(c, some, flags)
    c.dirty()
    told(c, before)
    return T.Result(in_las_dataset)


@tool("ddd.SetLasClassCodesUsingFeatures")
def SetLasClassCodesUsingFeatures(in_las_dataset, feature_class, compute_stats="COMPUTE_STATS", update_pyramid="UPDATE_PYRAMID"):
    c = of(in_las_dataset)
    before, passes = c.classes.copy(), numbers(c)
    for name, far, new, *flags in rows_of(feature_class, 7):
        d, ids = T.find(name)
        far = length_of(far, c.sr) if blank(far) is not None else 0
        shapes = list(T.shapes(d, ids, c.sr).values())
        zone = shapely.union_all(shapely.buffer(shapes, far) if far else shapes)
        some = within(c, passes, None, zone)
        if blank(new) is not None and str(new).upper().replace(" ", "_") != "NO_CHANGE":
            c.classes[some] = int(float(new))
        flagged(c, some, flags)
    c.dirty()
    told(c, before)
    return T.Result(in_las_dataset)


def ground_surface(c, places):
    """Heights of the ground from points, by the triangles between them; past them that of the nearest one."""
    from scipy.spatial import cKDTree
    if len(places) > MOST:
        window = c.spacing * (c.count / MOST) ** 0.5 * 1.5
        places = places[thinned(c, places, c.at(2, places), window, "MINIMUM")]
        note("The ground surface goes through the lowest ground point of each %.3g by %.3g square: there are more than %d million." % (window, window, MOST / 1e6))
    xy, z = np.column_stack([c.at(0, places), c.at(1, places)]), c.at(2, places)
    surface, origin = triangles(xy, z), xy.min(axis=0)
    near = None

    def heights(some):
        nonlocal near
        q = np.column_stack([c.at(0, some), c.at(1, some)])
        out = surface(q)
        lost = np.isnan(out)
        if lost.any():
            near = near or cKDTree(xy - origin)
            out[lost] = z[near.query(q[lost] - origin)[1]]
        return out
    return heights


# How much the ground may rise over a distance, and how far from the first guess a point of it may be, in metres.
METHODS = {"STANDARD": (0.15, 0.35), "CONSERVATIVE": (0.08, 0.2), "AGGRESSIVE": (0.35, 0.6)}
WINDOW = 18  # metres: half of the widest building that is taken away


def ground_of(c, places, method):
    """Which points are the ground: a surface of the lowest points is opened with ever wider windows, and what stands out
    above the slope that is allowed is taken away. After the Simple Morphological Filter of Pingel, Clarke and McBride (2013)."""
    from scipy.ndimage import distance_transform_edt, grey_closing, grey_opening, map_coordinates
    slope, near = METHODS[method]
    up = c.metres or c.sr.metersPerUnit  # metres in a unit of height
    along = c.sr.metersPerUnit
    side = max(1 / along, 1.5 * c.spacing)
    box = c.box
    f = R.framed(box, (side, side), c.sr)
    at, inside = cells(c, places, f)
    z = c.at(2, inside) * up
    low = binned(c, inside, at, f, z, "MINIMUM")
    step = side * along

    def whole(v):
        v = bridged(v, f)
        lost = np.isnan(v)
        return v[tuple(distance_transform_edt(lost, return_distances=False, return_indices=True))] if lost.any() else v
    full = whole(low)
    # Stray points far below the ground: a pit that is deeper than any slope.
    pits = grey_closing(full, (3, 3)) - full > 5 * step
    if pits.any():
        full = whole(np.where(pits, np.nan, low))
    last, stands = full, np.zeros(full.shape, bool)
    for r in range(1, max(1, int(np.ceil(WINDOW / step))) + 1):
        now = grey_opening(last, (2 * r + 1, 2 * r + 1))
        stands |= last - now > slope * r * step
        last = now
    ground = whole(np.where(stands | pits, np.nan, low))
    steep = np.hypot(*np.gradient(ground, step)) if min(ground.shape) > 1 else np.zeros(ground.shape)
    ok = np.empty(len(inside), bool)
    for a in range(0, len(inside), CHUNK):
        some = inside[a:a + CHUNK]
        where = [(f.top - c.at(1, some)) / f.cy - 0.5, (c.at(0, some) - f.x) / f.cx - 0.5]
        guess, rise = (map_coordinates(v, where, order=1, mode="nearest") for v in (ground, steep))
        ok[a:a + CHUNK] = np.abs(z[a:a + CHUNK] - guess) <= near + 1.25 * rise * (step / 2)
    return inside[ok]


def projected(c, name):
    if not c.sr or c.sr.type != "Projected":
        raise ExecuteError("%s needs a projected coordinate system. Extract LAS with the Output Coordinate System setting makes a LAS dataset in one." % name)


@tool("ddd.ClassifyLasGround")
def ClassifyLasGround(in_las_dataset, method="STANDARD", reuse_ground="RECLASSIFY_GROUND", dem_resolution=None, compute_stats="COMPUTE_STATS", extent=None, boundary=None, process_entire_files="PROCESS_EXTENT", update_pyramid="UPDATE_PYRAMID", algorithm="LATEST", classify_low_noise="NO_CLASSIFY_LOW_NOISE",
                      minimum_depth_below_ground=None, preserve_low_noise="PRESERVE_LOW_NOISE", classify_high_noise="NO_CLASSIFY_HIGH_NOISE", minimum_height_above_ground=None, preserve_high_noise="PRESERVE_HIGH_NOISE", classify_key_points="NO_CLASSIFY_KEY_POINTS", classification_type="Z_TOLERANCE", z_tolerance=None, window_size=None, window_size_method="AVERAGE"):
    c = of(in_las_dataset)
    projected(c, "Classify LAS Ground")
    how = T.choice(method, "STANDARD", "CONSERVATIVE", "AGGRESSIVE", "RECOVER_RIDGES", "MODEL_KEY")
    if how not in METHODS or agreed(classify_key_points, "CLASSIFY_KEY_POINTS"):
        cannot("ClassifyLasGround with %s" % (how if how not in METHODS else "model-key points"))
    before = c.classes.copy()
    fair = numbers(c, {"without": ["withheld", "overlap"]})
    area = some_of(c, fair, extent, boundary, process_entire_files)
    last = area[((c.returns[area] & 15) == c.returns[area] >> 4) & (c.classes[area] <= GROUND)]
    if not len(last):
        raise ExecuteError("There are no last returns of class 0, 1 or 2 to work on. Change LAS Class Codes can set all points to 1 first.")
    reuse = agreed(reuse_ground, "REUSE_GROUND")
    found = ground_of(c, last, how)
    if blank(dem_resolution) is not None:
        found = found[thinned(c, found, c.at(2, found), max(length_of(dem_resolution, c.sr), 0.3 / c.sr.metersPerUnit), "MINIMUM")]
    if not reuse:
        c.classes[area[before[area] == GROUND]] = 1
    c.classes[found] = GROUND
    for on, code, limit, keeps, sign in ((agreed(classify_low_noise, "CLASSIFY_LOW_NOISE"), LOW_NOISE, minimum_depth_below_ground, preserve_low_noise, -1), (agreed(classify_high_noise, "CLASSIFY_HIGH_NOISE"), HIGH_NOISE, minimum_height_above_ground, preserve_high_noise, 1)):
        if not on:
            continue
        if blank(limit) is None:
            raise ExecuteError("ERROR 000735: %s: Value is required" % ("Minimum Depth Below Ground" if sign < 0 else "Minimum Height Above Ground"))
        far = tall(c, limit)
        if not agreed(keeps, "PRESERVE_LOW_NOISE" if sign < 0 else "PRESERVE_HIGH_NOISE", True):
            c.classes[area[before[area] == code]] = 1
        heights = ground_surface(c, fair[c.classes[fair] == GROUND])
        for some in chunks(area[c.classes[area] <= 1]):
            c.classes[some[(c.at(2, some) - heights(some)) * sign >= far]] = code
    c.dirty()
    note("Classify LAS Ground: ArcGIS Pro’s way of finding the ground is not published. This one opens the surface of the lowest points with ever wider windows, so some points will differ.")
    told(c, before)
    return T.Result(in_las_dataset)


@tool("ddd.ClassifyLasByHeight")
def ClassifyLasByHeight(in_las_dataset, ground_source, height_classification, noise="NONE", compute_stats="COMPUTE_STATS", extent=None, process_entire_files="PROCESS_EXTENT", boundary=None, update_pyramid="UPDATE_PYRAMID", in_surface=None):
    c = of(in_las_dataset)
    source, noise = T.choice(ground_source, "GROUND", "MODEL_KEY", "SURFACE"), T.choice(noise, "NONE", "ALL_NOISE", "HIGH_NOISE", "LOW_NOISE")
    steps = [(int(float(code)), float(height)) for code, height in rows_of(height_classification, 2)]
    if not steps or [h for _, h in steps] != sorted({h for _, h in steps}):
        raise ExecuteError("The heights of the table have to rise from row to row.")
    before = c.classes.copy()
    fair = numbers(c, {"without": ["withheld", "overlap"]})
    if source == "SURFACE":
        from .heights import heights as over
        r = R.ras(in_surface)
        there = None if R.one_sr(r.sr, c.sr) else pyproj.Transformer.from_crs(c.sr.crs, r.sr.crs, always_xy=True)

        def ground(some):
            x, y = c.at(0, some), c.at(1, some)
            return over(r, np.column_stack(there.transform(x, y) if there else (x, y)))
    else:
        key = (c.classes[fair] == 8) | (c.flags[fair] & FLAGS["key"] > 0)
        base = fair[key if source == "MODEL_KEY" else key | (c.classes[fair] == GROUND)]
        if not len(base):
            raise ExecuteError(("%s has no model-key points." if source == "MODEL_KEY" else "%s has no points classified as ground. Use Classify LAS Ground first.") % c.name)
        ground = ground_surface(c, base)
    area = some_of(c, fair, extent, boundary, process_entire_files)
    tops = np.array([h for _, h in steps])
    codes = np.array([code for code, _ in steps], np.uint8)
    for some in chunks(area[c.classes[area] <= 1]):
        high = c.at(2, some) - ground(some)
        known = ~np.isnan(high)
        which = np.searchsorted(tops, np.where(known, high, 0))
        ok = known & (high >= 0) & (which < len(steps))
        c.classes[some[ok]] = codes[which[ok]]
        if noise in ("ALL_NOISE", "HIGH_NOISE"):
            c.classes[some[known & (high > tops[-1])]] = HIGH_NOISE
        if noise in ("ALL_NOISE", "LOW_NOISE"):
            c.classes[some[known & (high < 0)]] = LOW_NOISE
    c.dirty()
    told(c, before)
    return T.Result(in_las_dataset)
