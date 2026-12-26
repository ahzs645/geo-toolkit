"""Rasters from shapes and shapes from rasters, and the raster tools of Data Management."""
import functools
import inspect
import math
import re

import numpy as np
import pyproj
import shapely

from . import core as T, grids
from .core import tool
from .data import Extent, Field, Layer, SpatialReference, _to, only
from .raster import *  # noqa: F403  (the grid of a tool, sampling and map algebra)
from .state import ExecuteError, env, state


# --- shapes to rasters


def kept(v, f, whole, names, field, out):
    r = made(v, f, whole)
    if names:
        by = {n: t for t, n in names.items()}
        r.fields.append(Field(field, "String"))
        for row in r.rows.values():
            row[field] = by[row["Value"]]
    return put(r, out)


@tool("conversion.PolygonToRaster")
def PolygonToRaster(in_features, value_field, out_rasterdataset, cell_assignment="CELL_CENTER", priority_field="NONE", cellsize=None, build_rat="BUILD"):
    d, g, sr = features(in_features)
    f = plan(g, cellsize, sr)
    value, whole, names, field = valued(d, list(g), value_field)
    first = blank(priority_field) and str(priority_field).upper() != "NONE" and str(priority_field)
    rank = {i: float(d.get(i, first) or 0) if first else 0.0 for i in g}
    how = chosen(cell_assignment, "CELL_CENTER")
    out = np.full((f.rows, f.cols), np.nan)
    order = sorted((i for i in g if i in value), key=lambda i: (rank[i], -i))
    if how == "CELL_CENTER":
        for i in order:  # the last one drawn stays: highest priority, then lowest FID
            r, c = cells(g[i], f)
            out[r, c] = value[i]
    elif how in ("MAXIMUM_AREA", "MAXIMUM_COMBINED_AREA"):
        if first:
            cannot("PolygonToRaster with %s and a priority field" % how)
        groups = {}
        for i in sorted(order):
            groups.setdefault(value[i] if how == "MAXIMUM_COMBINED_AREA" else i, []).append(i)
        best, covered = np.zeros(out.shape), np.zeros(out.shape)
        for members in groups.values():
            got = np.zeros(out.shape) if len(members) > 1 else None
            for i in members:
                r, c, a = grids.coverage(g[i], f.x, f.top, f.cx, f.cy, f.rows, f.cols)
                s = np.s_[r:r + a.shape[0], c:c + a.shape[1]]
                covered[s] += a
                if got is not None:
                    got[s] += a
            if got is not None:
                s, a = np.s_[:, :], got
            more = a > best[s] + 1e-9
            best[s] = np.where(more, a, best[s])
            out[s] = np.where(more, value[members[0]], out[s])
        # The winner has to cover at least as much of the cell as nothing does.
        out[best < 1 - covered - 1e-9] = np.nan
    else:
        raise ExecuteError("Unknown cell assignment: %s" % cell_assignment)
    return kept(out, f, whole, names, field, out_rasterdataset)


@tool("conversion.PolylineToRaster")
def PolylineToRaster(in_features, value_field, out_rasterdataset, cell_assignment="MAXIMUM_LENGTH", priority_field="NONE", cellsize=None, build_rat="BUILD"):
    how = chosen(cell_assignment, "MAXIMUM_LENGTH")
    if how not in ("MAXIMUM_LENGTH", "MAXIMUM_COMBINED_LENGTH"):
        raise ExecuteError("Unknown cell assignment type: %s" % cell_assignment)
    d, g, sr = features(in_features)
    f = plan(g, cellsize, sr)
    value, whole, names, field = valued(d, list(g), value_field)
    rank = {} if blank(priority_field) is None or str(priority_field).upper() == "NONE" else valued(d, list(g), priority_field)[0]
    # The highest priority above 0 counts first, then the length in the cell. Lines counted together share both.
    lines = {}
    for i in sorted(value):
        key = max(0, rank.get(i, 0)), value[i], i if how == "MAXIMUM_LENGTH" else 0
        lines.setdefault(key, []).append(grids.lengths(g[i], f.x, f.top, f.cx, f.cy, f.rows, f.cols))
    out, best, first = np.full((f.rows, f.cols), np.nan), np.zeros((f.rows, f.cols)), np.zeros((f.rows, f.cols))
    for (over, v, _), parts in lines.items():
        at, where = np.unique(np.concatenate([r * f.cols + c for r, c, _ in parts]), return_inverse=True)
        n = np.bincount(where, np.concatenate([n for *_, n in parts]), len(at)) if len(at) else np.empty(0)
        r, c = np.divmod(at, f.cols)
        more = (n > 0) & ((over > first[r, c]) | (over == first[r, c]) & (n > best[r, c] + 1e-9 * f.cx))
        r, c, n = r[more], c[more], n[more]
        best[r, c], out[r, c], first[r, c] = n, v, over
    return kept(out, f, whole, names, field, out_rasterdataset)


@tool("conversion.PointToRaster")
def PointToRaster(in_features, value_field, out_rasterdataset, cell_assignment="MOST_FREQUENT", priority_field="NONE", cellsize=None, build_rat="BUILD"):
    d, g, sr = features(in_features)
    f = plan(g, cellsize, sr)
    value, whole, names, field = valued(d, list(g), value_field)
    how = chosen(cell_assignment, "MOST_FREQUENT")
    if blank(priority_field) and str(priority_field).upper() != "NONE":
        cannot("PointToRaster with a priority field")
    found = {}
    for i in sorted(value):
        for r, c in zip(*cells(g[i], f)):
            found.setdefault((r, c), []).append(value[i])
    out = np.full((f.rows, f.cols), np.nan)
    pick = {"MOST_FREQUENT": lambda v: max(dict.fromkeys(v), key=v.count), "SUM": sum, "MEAN": lambda v: sum(v) / len(v), "MINIMUM": min, "MAXIMUM": max, "RANGE": lambda v: max(v) - min(v), "COUNT": len}
    if how not in pick:
        cannot("PointToRaster with %s" % how)
    for (r, c), v in found.items():
        out[r, c] = pick[how](v)
    return kept(out, f, how == "COUNT" or whole and how != "MEAN", names if how == "MOST_FREQUENT" else None, field, out_rasterdataset)


@tool("conversion.FeatureToRaster")
def FeatureToRaster(in_features, field, out_raster, cell_size=None):
    shape = T.find(in_features)[0].shape
    return (PolygonToRaster if shape == "Polygon" else PolylineToRaster if shape == "Polyline" else PointToRaster)(in_features, field, out_raster, cellsize=cell_size)


# --- rasters to shapes


def viewed(item):
    """A raster on the grid the Extent and Snap Raster settings ask of a conversion."""
    state.windowed = True
    r = ras(item)
    if set_extent(r.sr) is None:
        return r, r.nan(), r.frame
    old, env.cellSize = env.cellSize, None
    was, env.outputCoordinateSystem = env.outputCoordinateSystem, None
    try:
        f = analysis([r])
    finally:
        env.cellSize, env.outputCoordinateSystem = old, was
    return r, sample(r, f), f


def simpler(shapes, cell):
    note("Simplified outlines follow the cells to within about a cell. ArcGIS does not publish its way of smoothing them, so its corners differ a little.")
    return list(shapely.coverage_simplify(shapes, cell))


@tool("conversion.RasterToPoint")
def RasterToPoint(in_raster, out_point_features, raster_field="Value"):
    """A point in the middle of every cell with a value, row by row from the top left."""
    r, v, f = viewed(in_raster)
    X, Y = np.meshgrid(*f.centres())
    known = ~np.isnan(v)
    src = None if str(blank(raster_field) or "Value").upper() == "VALUE" else r.field(str(raster_field))
    field = Field("grid_code", "Integer" if r.isInteger else "Single") if src is None or src.type in ("Integer", "SmallInteger") else src.copy()
    if src is not None:
        look = {row["Value"]: row[src.name] for row in r.rows.values()}
    out = T.new(out_point_features, "Point", f.sr, [Field("pointid", "Integer"), field])
    for n, (x, y, z) in enumerate(zip(X[known].tolist(), Y[known].tolist(), v[known].tolist()), 1):
        out.add({"pointid": n, field.name: look[int(z)] if src is not None else int(z) if r.isInteger else z}, shapely.Point(x, y))
    return T.Result(out.path)


@tool("conversion.RasterToPolygon", "ddd.RasterToPolygon")
def RasterToPolygon(in_raster, out_polygon_features, simplify="SIMPLIFY", raster_field="Value", create_multipart_features="SINGLE_OUTER_PART", max_vertices_per_feature=None):
    r, v, f = viewed(in_raster)
    if not r.isInteger:
        raise ExecuteError("ERROR 000863: Invalid GP data type. Raster to Polygon needs whole numbers: run Int first.")
    name = str(blank(raster_field) or "Value")
    known = ~np.isnan(v)
    values = np.unique(v[known]).astype(np.int64)
    codes = np.full(v.shape, -1, np.int64)
    codes[known] = np.searchsorted(values, v[known])
    if name.upper() == "VALUE":
        tags, field = {i: int(x) for i, x in enumerate(values)}, Field("gridcode", "Integer")
    else:  # areas of the same field value join up
        src = r.field(name)
        row = {x["Value"]: x[src.name] for x in r.rows.values()}
        names = {}
        turn = np.array([names.setdefault(row[int(x)], len(names)) for x in values], np.int64)
        codes[known] = turn[codes[known]]
        whole = src.type in ("Integer", "SmallInteger")
        tags, field = {n: t for t, n in names.items()}, Field("gridcode", "Integer") if whole else src.copy()
    which, shapes = grids.polygons(codes, f.x, f.top, f.cx, f.cy) if known.any() else ([], [])
    if shapes and agreed(simplify, "SIMPLIFY", True):
        shapes = simpler(shapes, max(f.cx, f.cy))
    out = T.new(out_polygon_features, "Polygon", f.sr, [Field("Id", "Integer"), field])
    items = [(int(k), g) for k, g in zip(which, shapes)]
    if agreed(create_multipart_features, "MULTIPLE_OUTER_PART"):
        groups = {}
        for k, g in items:
            groups.setdefault(k, []).append(g)
        items = [(k, shapely.multipolygons(g) if len(g) > 1 else g[0]) for k, g in groups.items()]
    for n, (k, g) in enumerate(items, 1):
        g = only(g if g.is_valid else shapely.make_valid(g), 2)
        if g is not None:
            out.add({"Id": n, field.name: tags[k]}, g)
    return T.Result(out.path)


@tool("conversion.RasterToPolyline", "ddd.RasterToPolyline")
def RasterToPolyline(in_raster, out_polyline_features, background_value="ZERO", minimum_dangle_length=0, simplify="SIMPLIFY", raster_field="Value"):
    from scipy.ndimage import binary_erosion
    r, v, f = viewed(in_raster)
    if not r.isInteger:
        raise ExecuteError("ERROR 000863: Invalid GP data type. Raster to Polyline needs whole numbers: run Int first.")
    on = ~np.isnan(v)
    if chosen(background_value, "ZERO") == "ZERO":
        on &= np.nan_to_num(v) > 0
    if on.any() and binary_erosion(np.pad(on, 1), np.ones((3, 3))).any():
        cannot("RasterToPolyline on areas three or more cells wide (its thinning is not published)")
    if str(blank(raster_field) or "Value").upper() != "VALUE":
        cannot("RasterToPolyline with another field than Value")
    lines = grids.thin_lines(on, v, f.x, f.top, f.cx, f.cy)
    least = float(blank(minimum_dangle_length) or 0)
    if least:
        cannot("RasterToPolyline with a minimum dangle length")
    out = T.new(out_polyline_features, "Polyline", f.sr, [Field("arcid", "Integer"), Field("grid_code", "Integer"), Field("from_node", "Integer"), Field("to_node", "Integer")])
    nodes, several = {}, False
    for n, g in enumerate(lines, 1):
        xy = shapely.get_coordinates(g)
        got = v[np.floor((f.top - xy[:, 1]) / f.cy).astype(int), np.floor((xy[:, 0] - f.x) / f.cx).astype(int)]
        several |= got.min() != got.max()
        ends = [nodes.setdefault((round(x, 6), round(y, 6)), len(nodes) + 1) for x, y in (xy[0], xy[-1])]
        if agreed(simplify, "SIMPLIFY", True):
            g = g.simplify(0.5 * max(f.cx, f.cy))
            note("Simplified lines follow the cell centres to within half a cell. ArcGIS does not publish its way of smoothing them, so its corners differ a little.")
        out.add({"arcid": n, "grid_code": int(np.max(got)), "from_node": ends[0], "to_node": ends[1]}, g)
    if several:
        note("RasterToPolyline: lines run through cells of different values; grid_code holds the highest along each line. Do not read other meaning into it.")
    return T.Result(out.path)


def _isolines(in_raster, out, levels, zf, kind="CONTOUR"):
    if chosen(kind, "CONTOUR") != "CONTOUR":
        cannot("Contour with the type %s" % kind)
    r = ras(in_raster)
    f = analysis([r])
    z = sample(r, f, "BILINEAR") * zf
    low, high = np.nanmin(z), np.nanmax(z)
    levels = levels(low, high) if callable(levels) else levels
    if len(levels) > 5000:
        raise ExecuteError("That is %d contour levels: use a larger interval." % len(levels))
    o = T.new(out, "Polyline", f.sr, [Field("Id", "Integer"), Field("Contour", "Double")])
    for n, (level, g) in enumerate(grids.contours(z, f.x, f.top, f.cx, f.cy, [x for x in levels if low <= x <= high]), 1):
        o.add({"Id": n, "Contour": float(level)}, g)
    return T.Result(o.path)


@tool("sa.Contour", "ddd.Contour")
def Contour(in_raster, out_polyline_features, contour_interval, base_contour=0, z_factor=1, contour_type="CONTOUR", max_vertices_per_feature=None):
    step, base = float(contour_interval), float(blank(base_contour) or 0)
    if step <= 0:
        raise ExecuteError("The contour interval has to be above 0.")
    return _isolines(in_raster, out_polyline_features, lambda low, high: [base + k * step for k in range(math.ceil((low - base) / step - 1e-9), math.floor((high - base) / step + 1e-9) + 1)], float(blank(z_factor) or 1), contour_type)


@tool("sa.ContourList", "ddd.ContourList")
def ContourList(in_raster, out_polyline_features, contour_values):
    v = contour_values if isinstance(contour_values, (list, tuple)) else re.split(r"[;\s]+", str(contour_values).strip())
    return _isolines(in_raster, out_polyline_features, sorted({float(x) for x in v}), 1.0)


@tool("ddd.RasterDomain")
def RasterDomain(in_raster, out_feature_class, out_geometry_type):
    r, v, f = viewed(in_raster)
    known = ~np.isnan(v)
    # Joined through the centres of the outer cells: each square of four valid centres belongs to it.
    q = known[:-1, :-1] & known[1:, :-1] & known[:-1, 1:] & known[1:, 1:]
    _, shapes = grids.polygons(np.where(q, 0, -1), f.x + f.cx / 2, f.top - f.cy / 2, f.cx, f.cy) if q.any() else (0, [])
    g = shapely.simplify(shapely.multipolygons(shapes), 0) if len(shapes) > 1 else shapes[0] if shapes else None
    line = chosen(out_geometry_type, "POLYGON") != "POLYGON"
    out = T.new(out_feature_class, "Polyline" if line else "Polygon", f.sr, [])
    if g is not None:
        out.add({}, g.boundary if line else g)
    return T.Result(out.path)


# --- managing rasters


def on_bands(f):
    """A tool on one band that does the same to each band of a raster."""
    names = inspect.signature(f)

    @functools.wraps(f)
    def run(*a, **k):
        given = names.bind(*a, **k)
        r = ras(given.arguments["in_raster"])
        if not r.more:
            return f(*a, **k)
        out = next(n for n in names.parameters if n.startswith("out_raster"))
        path, done = given.arguments.get(out), []
        for b in r.bands():
            given.arguments.update({"in_raster": b, out: scratch()})
            done.append(ras(f(*given.args, **given.kwargs)))
            del state.data[done[-1].path.lower()]
        return put(stacked(done, r.named), path)
    return run


def typed(v, r_whole, pixel, source_kind=None):
    """An array for a pixel type. Real numbers put into a whole type are rounded."""
    pixel = chosen(pixel, "")
    if not pixel:
        return v, r_whole, source_kind
    if pixel not in PIXELS:
        raise ExecuteError("Unknown pixel type: %s" % pixel)
    kind = PIXELS[pixel][0]
    if kind[0] == "F":
        return v, False, kind
    if not r_whole and not np.array_equal(np.floor(v), v, equal_nan=True):
        note("Heights with decimals were rounded to whole numbers for the pixel type %s. Esri does not say whether it rounds or cuts, so a cell can differ by 1." % pixel)
        v = np.floor(v + 0.5)
    return v, True, kind


def replaced(r, cell, how, sr=None):
    """A raster on a new cell size (and coordinate system), with the Extent and Snap Raster settings."""
    sr = sr or out_sr(r.sr)
    e = set_extent(sr)
    f = framed(e if isinstance(e, tuple) else moved_box(r.frame.box, r.sr, sr), cell, sr, rounding=not isinstance(e, tuple))
    return sample(r, f, how), f


def method(how):
    how = chosen(how, "NEAREST")
    if how not in ("NEAREST", "BILINEAR", "CUBIC"):
        cannot("the %s resampling method" % how)
    return how


@tool("management.Resample")
@on_bands
def Resample(in_raster, out_raster, cell_size=None, resampling_type="NEAREST"):
    r = ras(in_raster)
    v, f = replaced(r, cell_of(cell_size) or (r.frame.cx, r.frame.cy), method(resampling_type))
    whole = r.isInteger
    if whole and method(resampling_type) != "NEAREST":
        v = np.floor(v + 0.5)
        note("Resample: whole-number heights stay whole numbers after blending. Run Float first to keep the decimals.")
    return put(made(v, f, whole, r.pixelType), out_raster)


@tool("management.Shift")
@on_bands
def Shift(in_raster, out_raster, x_value, y_value, in_snap_raster=None):
    r = ras(in_raster)
    f = r.frame
    x, y = f.x + float(x_value), f.y + float(y_value)
    if blank(in_snap_raster) is not None:
        to = ras(in_snap_raster).frame
        x, y = to.x + round((x - to.x) / f.cx) * f.cx, to.y + round((y - to.y) / f.cy) * f.cy
    return put(made(r.nan(), f._replace(x=x, y=y), r.isInteger, r.pixelType), out_raster)


@tool("management.ProjectRaster")
@on_bands
def ProjectRaster(in_raster, out_raster, out_coor_system, resampling_type="NEAREST", cell_size=None, geographic_transform=None, Registration_Point=None, in_coor_system=None, vertical=None):
    r = ras(in_raster)
    if blank(in_coor_system) and not (r.sr and r.sr.crs):
        r = Raster(r)
        r.sr = SpatialReference(in_coor_system)
    if not (r.sr and r.sr.crs):
        raise ExecuteError("ERROR 000365: The raster has no coordinate system.")
    if blank(Registration_Point) is not None:
        cannot("ProjectRaster with a registration point")
    sr = SpatialReference(out_coor_system)
    cell = cell_of(cell_size) or cell_of(env.cellSize, [r] if one_sr(sr, r.sr) else [])
    if cell is None:
        cannot("ProjectRaster without a cell size")
    old, env.outputCoordinateSystem = env.outputCoordinateSystem, None
    try:
        v, f = replaced(r, cell, method(resampling_type), sr)
    finally:
        env.outputCoordinateSystem = old
    if r.isInteger and method(resampling_type) != "NEAREST":
        v = np.floor(v + 0.5)
    return put(made(v, f, r.isInteger, r.pixelType), out_raster)


@tool("management.CopyRaster")
@on_bands
def CopyRaster(in_raster, out_rasterdataset, config_keyword=None, background_value=None, nodata_value=None, onebit_to_eightbit=None, colormap_to_RGB=None, pixel_type=None, scale_pixel_value=None, RGB_to_Colormap=None, format=None, transform=None, *_, **__):
    r = ras(in_raster)
    if scale_pixel_value is True or chosen(scale_pixel_value, "NONE") not in ("NONE", "FALSE"):
        cannot("CopyRaster with scaled pixel values")
    e = set_extent(out_sr(r.sr))
    if isinstance(e, tuple) or env.outputCoordinateSystem and not one_sr(out_sr(r.sr), r.sr):
        v, f = replaced(r, cell_of(env.cellSize, [r]) or (r.frame.cx, r.frame.cy), "NEAREST")
    elif not blank(pixel_type) and blank(nodata_value) is None and blank(background_value) is None:
        return put(r, out_rasterdataset)
    else:
        v, f = r.nan(), r.frame
    for given in (background_value, nodata_value):
        if blank(given) is not None:
            v[v == float(given)] = np.nan
    v, whole, kind = typed(v, r.isInteger, pixel_type, r.pixelType)
    return put(made(v, f, whole, kind), out_rasterdataset)


@tool("management.Clip")
@on_bands
def Clip(in_raster, rectangle=None, out_raster=None, in_template_dataset=None, nodata_value=None, clipping_geometry="NONE", maintain_clipping_extent="NO_MAINTAIN_EXTENT"):
    r = ras(in_raster)
    d = None
    if blank(in_template_dataset) is not None and str(in_template_dataset).upper() != "NONE":
        t = ras(in_template_dataset, False)
        if t is not None:
            box = moved_box(t.frame.box, t.sr, r.sr)
        else:
            d, ids = T.find(in_template_dataset)
            box = tuple(shapely.total_bounds(list(T.shapes(d, ids, r.sr).values())))
    elif blank(rectangle) is not None and str(rectangle) != "#":
        box = (rectangle.XMin, rectangle.YMin, rectangle.XMax, rectangle.YMax) if isinstance(rectangle, Extent) else tuple(float(x) for x in re.split(r"[\s,]+", str(rectangle).strip())[:4])
    else:
        raise ExecuteError("Clip needs a rectangle or a template.")
    a = r.frame
    c0, c1 = max(0, math.floor((box[0] - a.x) / a.cx + 1e-6)), min(a.cols, math.ceil((box[2] - a.x) / a.cx - 1e-6))
    r0, r1 = max(0, math.floor((a.top - box[3]) / a.cy + 1e-6)), min(a.rows, math.ceil((a.top - box[1]) / a.cy - 1e-6))
    if c1 <= c0 or r1 <= r0:
        raise ExecuteError("ERROR 001566: The clipping area does not meet the raster.")
    f = Frame(a.x + c0 * a.cx, a.top - r1 * a.cy, a.cx, a.cy, r1 - r0, c1 - c0, a.sr)
    v = r.nan()[r0:r1, c0:c1]
    if agreed(maintain_clipping_extent, "MAINTAIN_EXTENT") and max(abs(p - q) for p, q in zip(box, f.box)) > 1e-6 * a.cx:
        rows, cols = (max(1, math.floor(size / cell + 0.5)) for size, cell in ((box[3] - box[1], a.cy), (box[2] - box[0], a.cx)))
        f = Frame(box[0], box[1], (box[2] - box[0]) / cols, (box[3] - box[1]) / rows, rows, cols, a.sr)
        v = sample(r, f)
        note("Clip: to keep the clipping extent, its cells are resampled from the nearest ones to %.6g × %.6g. Esri does not say how many rows and columns it takes, so a cell can differ." % (f.cx, f.cy))
    if agreed(clipping_geometry, "CLIPPINGGEOMETRY"):
        if d is None:
            raise ExecuteError("Clip needs a feature class to clip by its shapes.")
        v = np.where(burnt(in_template_dataset, f), v, np.nan)
    return put(made(v, f, r.isInteger, r.pixelType), out_raster)


def _merged(rasters, f, how):
    """Rasters of one band put together on a grid, by what counts where they overlap."""
    boxes = [moved_box(r.frame.box, r.sr, f.sr) for r in rasters]
    out, n = np.full((f.rows, f.cols), np.nan), np.zeros((f.rows, f.cols), np.int32)
    for r, b in zip(rasters, boxes):
        c0, c1 = max(0, math.floor((b[0] - f.x) / f.cx)), min(f.cols, math.ceil((b[2] - f.x) / f.cx) + 1)
        r0, r1 = max(0, math.floor((f.top - b[3]) / f.cy)), min(f.rows, math.ceil((f.top - b[1]) / f.cy) + 1)
        if c1 <= c0 or r1 <= r0:
            continue
        v = sample(r, Frame(f.x + c0 * f.cx, f.top - r1 * f.cy, f.cx, f.cy, r1 - r0, c1 - c0, f.sr))
        s = np.s_[r0:r1, c0:c1]
        old, known = out[s], ~np.isnan(v)
        fresh = np.isnan(old)
        if how == "LAST":
            out[s] = np.where(known, v, old)
        elif how == "FIRST":
            out[s] = np.where(fresh, v, old)
        elif how == "MEAN":
            out[s] = np.where(known, np.where(fresh, v, old + v), old)
            n[s] += known
        elif how in ("MINIMUM", "MAXIMUM"):
            out[s] = (np.fmin if how == "MINIMUM" else np.fmax)(old, v)
        elif how == "SUM":
            out[s] = np.where(known, np.nan_to_num(old) + v, old)
        else:
            cannot("mosaics with the %s method" % how)
    if how == "MEAN":
        out = np.where(n > 0, out / np.maximum(n, 1), np.nan)
    return out


def _mosaic(items, f, how, bands, pixel, path):
    if any(len(r.bands()) != bands for r in items):
        raise ExecuteError("ERROR 000463: Every raster has to have the number of bands asked for, %d." % bands)
    out = []
    for each in zip(*(r.bands() for r in items)):
        v, whole, kind = typed(_merged(each, f, how), all(r.isInteger for r in each) and how != "MEAN", pixel)
        out.append(made(v, f, whole, kind))
    r = stacked(out, items[0].named)
    if path:
        return put(r, path)
    # Onto a raster that was never saved: the object itself takes the cells.
    to = items[0]
    to.v, to.known_, to.frame, to.pixelType, to.more, to.table = r.v, r.known_, r.frame, r.pixelType, list(r.more), None
    to.edits += 1
    return T.Result(to)


@tool("management.MosaicToNewRaster")
def MosaicToNewRaster(input_rasters, output_location, raster_dataset_name_with_extension, coordinate_system_for_the_raster=None, pixel_type="8_BIT_UNSIGNED", cellsize=None, number_of_bands=1, mosaic_method="LAST", mosaic_colormap_mode="FIRST"):
    items = [ras(i) for i in (input_rasters if isinstance(input_rasters, (list, tuple)) else T.listed(input_rasters))]
    sr = SpatialReference(coordinate_system_for_the_raster) if blank(coordinate_system_for_the_raster) else items[0].sr
    cell = cell_of(cellsize) or (items[0].frame.cx, items[0].frame.cy)
    boxes = [moved_box(r.frame.box, r.sr, sr) for r in items]
    e = set_extent(sr)
    box = e if isinstance(e, tuple) else (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    first = items[0].frame
    f = framed(box, cell, sr, first if one_sr(first.sr, sr) and abs(first.cx - cell[0]) < 1e-9 * cell[0] else None)
    how = chosen(mosaic_method, "LAST")
    return _mosaic(items, f, how, int(number_of_bands), pixel_type or "8_BIT_UNSIGNED", str(output_location) + "/" + str(raster_dataset_name_with_extension))


@tool("management.Mosaic", fixed={"colormap": (), "onebit_to_eightbit": (), "mosaicking_tolerance": (), "MatchingMethod": ("NONE",)})
def Mosaic(inputs, target, mosaic_type="LAST", colormap="FIRST", background_value=None, nodata_value=None, onebit_to_eightbit=None, mosaicking_tolerance=None, MatchingMethod="NONE"):
    """Adds rasters to one that is there, which grows to hold them."""
    if blank(background_value) is not None or blank(nodata_value) is not None:
        cannot("Mosaic with a background or NoData value")
    to = ras(target)
    items = [to] + [ras(i) for i in (inputs if isinstance(inputs, (list, tuple)) else T.listed(inputs))]
    boxes = [moved_box(r.frame.box, r.sr, to.sr) for r in items]
    box = min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
    f, path = framed(box, (to.frame.cx, to.frame.cy), to.sr, to.frame), None if to.temporary else to.path
    before, env.overwriteOutput = env.overwriteOutput, True
    try:
        return _mosaic(items, f, chosen(mosaic_type, "LAST"), len(to.bands()), next(k for k, v in PIXELS.items() if v[0] == to.pixelType), path)
    finally:
        env.overwriteOutput = before


@tool("management.GetRasterProperties")
def GetRasterProperties(in_raster, property_type="MINIMUM", band_index=None):
    r, what = ras(in_raster), chosen(property_type, "MINIMUM")
    if blank(band_index) is not None:
        r = r.getRasterBands(band_index)
    f = r.frame
    got = {"MINIMUM": lambda: r.minimum, "MAXIMUM": lambda: r.maximum, "MEAN": lambda: r.mean, "STD": lambda: r.standardDeviation, "UNIQUEVALUECOUNT": lambda: len(np.unique(r.v[r.known])), "TOP": lambda: f.top, "LEFT": lambda: f.x, "RIGHT": lambda: f.right,
           "BOTTOM": lambda: f.y, "CELLSIZEX": lambda: f.cx, "CELLSIZEY": lambda: f.cy, "VALUETYPE": lambda: VALUETYPE[r.pixelType], "COLUMNCOUNT": lambda: f.cols, "ROWCOUNT": lambda: f.rows, "BANDCOUNT": lambda: r.bandCount,
           "ANYNODATA": lambda: int(not r.known.all()), "ALLNODATA": lambda: int(not r.known.any())}.get(what)
    if not got:
        cannot("GetRasterProperties %s" % what)
    v = got()
    if v is None:
        raise ExecuteError("ERROR 001100: The raster has no statistics: every cell is NoData.")
    return T.Result("%d" % v if float(v) == int(v) else repr(float(v)))


# Statistics and pyramids only speed up drawing.
@tool("management.CalculateStatistics", fixed={"ignore_values": (), "area_of_interest": ()})
def CalculateStatistics(in_raster_dataset, x_skip_factor=1, y_skip_factor=1, ignore_values=None, skip_existing="OVERWRITE", area_of_interest=None):
    return T.Result(ras(in_raster_dataset))


@tool("management.BuildPyramids")
def BuildPyramids(in_raster_dataset, pyramid_level=-1, SKIP_FIRST=None, resample_technique="NEAREST", compression_type="DEFAULT", compression_quality=75, skip_existing="OVERWRITE"):
    return T.Result(ras(in_raster_dataset))


@tool("management.BuildRasterAttributeTable")
def BuildRasterAttributeTable(in_raster, overwrite=None, *_):
    r = ras(in_raster)
    if not r.isInteger:
        raise ExecuteError("ERROR 000825: Only rasters of whole numbers have an attribute table.")
    r.rows
    return T.Result(in_raster)


@tool("management.MakeRasterLayer")
def MakeRasterLayer(in_raster, out_rasterlayer, where_clause=None, envelope=None, band_index=None):
    r = ras(in_raster)
    if blank(envelope) is not None:
        cannot("MakeRasterLayer with an extent")
    if r.path.lower() not in state.data:
        put(r, r.path)
        r = state.data[r.path.lower()]
    return T.Result(state.layer(Layer(str(out_rasterlayer), r, where_clause)))


@tool("conversion.RasterToASCII")
def RasterToASCII(in_raster, out_ascii_file):
    r = ras(in_raster)
    f, v = r.frame, r.nan()
    if abs(f.cx - f.cy) > 1e-6 * f.cx:
        cannot("RasterToASCII of cells that are not square")
    path = str(out_ascii_file) + ("" if re.search(r"\.(asc|txt)$", str(out_ascii_file), re.I) else ".asc")
    text = (lambda x: "%d" % x) if r.isInteger else (lambda x: "%.9g" % x)
    with open(state.file(path), "w", encoding="ascii") as file:
        file.write("ncols %d\nnrows %d\nxllcorner %.15g\nyllcorner %.15g\ncellsize %.15g\nNODATA_value -9999\n" % (f.cols, f.rows, f.x, f.y, f.cx))
        for row in v:
            file.write(" ".join("-9999" if math.isnan(x) else text(x) for x in row) + "\n")
    return T.Result(path)


@tool("conversion.ASCIIToRaster")
def ASCIIToRaster(in_ascii_file, out_raster, data_type="INTEGER"):
    from .imagery import written
    head, words = {}, []
    with open(written(in_ascii_file), encoding="utf-8-sig") as file:
        for line in file:
            some = line.split()
            if not words and len(some) == 2 and some[0][0].isalpha():
                head[some[0].lower()] = float(some[1])
            else:
                words += some
    try:
        rows, cols, size = int(head["nrows"]), int(head["ncols"]), head["cellsize"]
        v = np.array(words, float).reshape(rows, cols)
        x, y = (head[k + "corner"] if k + "corner" in head else head[k + "center"] - size / 2 for k in ("xll", "yll"))
    except (KeyError, ValueError, TypeError):
        raise ExecuteError("%s is not an ASCII raster: it has to start with ncols, nrows, xllcorner, yllcorner and cellsize, and to hold a number for each cell." % in_ascii_file) from None
    v[v == head.get("nodata_value", -9999)] = np.nan
    whole = chosen(data_type, "INTEGER") == "INTEGER"
    return put(made(np.trunc(v) if whole else v, Frame(x, y, size, size, rows, cols, SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem else SpatialReference()), whole), out_raster)


@tool("conversion.RasterToOtherFormat", "conversion.RasterToGeodatabase")
def RasterToOtherFormat(Input_Rasters, Output_Workspace, Raster_Format=None):
    ends = {"TIFF": ".tif", "ERDAS IMAGINE": ".img", "IMAGINE IMAGE": ".img", "PNG": ".png", "JPEG": ".jpg", "GRID": "", "ESRI GRID": "", None: "", "": ""}
    kind = chosen(Raster_Format, "")
    if kind not in ends:
        cannot("RasterToOtherFormat to %s" % Raster_Format)
    out = []
    for i in Input_Rasters if isinstance(Input_Rasters, (list, tuple)) else T.listed(Input_Rasters):
        r = ras(i)
        out.append(put(r, "%s/%s%s" % (Output_Workspace, re.sub(r"\.\w+$", "", r.path.rsplit("/", 1)[-1]), ends[kind]))[0])
    return T.Result(";".join(out))
