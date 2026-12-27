"""The Spatial Analyst tools, with those of 3D Analyst that work on rasters.

In arcpy.sa and arcpy.ia a tool gives back a Raster. The same tool of 3D Analyst, in the old arcpy.gp and in a model takes
the path to write it to. `gives` registers both. The page reads the names from the two lists below.
"""
import inspect
import math
import re
import shlex

import numpy as np
import shapely

from . import core as T, grids
from .columns import natural
from .core import offer, tool
from .data import Extent, Field, SpatialReference, _to, length_of
from .raster import *  # noqa: F403  (the grid of a tool, sampling and map algebra)
from .raster import _divided, _floored, _known, _minus, _plus, _tested, _TEST, _times, _whole
from .state import ExecuteError, env, state

# In arcpy.sa and arcpy.ia.
SPATIAL = """
Abs ACos ACosH Aggregate ASin ASinH Aspect ATan ATan2 ATanH Basin BooleanAnd BooleanNot BooleanOr BooleanXOr BoundaryClean CellStatistics ClassifyRaster Combine Con Cos CosH CostAllocation
CostBackLink CostDistance CostPath CreateConstantRaster Curvature CutFill DistanceAccumulation DistanceAllocation Divide EqualTo EucAllocation EucDirection EucDistance EuclideanAllocation EuclideanDirection
EuclideanDistance Exp Exp10 Exp2 Expand ExtractByAttributes ExtractByMask Fill Float FlowAccumulation FlowDirection FlowDistance FlowLength FocalStatistics GreaterThan GreaterThanEqual Hillshade HillShade
Idw Int IsNull IsoClusterUnsupervisedClassification KernelDensity Kriging LessThan LessThanEqual LineDensity Ln Log10 Log2 MajorityFilter MaximumLikelihoodClassification Minus MLClassify Mod Negate Nibble NotEqual
OptimalPathAsRaster Pick Plus PointDensity Power RasterCalculator ReclassByTable Reclassify RegionGroup RescaleByFunction RoundDown RoundUp SegmentMeanShift SetNull Shrink Sin SingleOutputMapAlgebra SinH Slice Slope
SnapPourPoint Square SquareRoot StreamLink StreamOrder Tan TanH Times TopoToRaster Viewshed Visibility Watershed WeightedOverlay WeightedSum ZonalStatistics
""".split()
# Of these, in arcpy.ddd too.
THREE_D = "Aspect CutFill Divide Float Hillshade HillShade Idw Int Kriging Minus Plus ReclassByTable Reclassify Slice Slope Times TopoToRaster Viewshed Visibility ZonalStatistics".split()


def gives(at, *names, out="out_raster"):
    """Registers a tool that gives a Raster under its name and `names`, and its older form with the path `out` at place `at`."""
    def keep(f):
        given = list(inspect.signature(f).parameters.values())
        # Scripts leave the path out where nothing has to follow it, and take the name ArcGIS gives back.
        must = any(p.default is p.empty for p in given[at:])
        given.insert(at, inspect.Parameter(out, inspect.Parameter.POSITIONAL_OR_KEYWORD, default=inspect.Parameter.empty if must else None))

        def classic(*a):
            a = list(a)
            path = a.pop(at)
            return put(f(*a), path or scratch())
        classic.__name__, classic.__signature__ = f.__name__, inspect.Signature(given)
        every = (f.__name__, *names)
        tool(*("gp." + n for n in every), *("ddd." + n for n in every if n in THREE_D))(classic)
        return tool(*("sa." + n for n in every), *("ia." + n for n in every))(f)
    return keep


# --- every cell on its own


def alone(name, f, whole=None):
    def run(in_raster_or_constant):
        return local(f, in_raster_or_constant, whole=whole)
    run.__name__ = name
    gives(1)(run)


def paired(name, f, whole=None):
    def run(in_raster_or_constant1, in_raster_or_constant2):
        return local(f, in_raster_or_constant1, in_raster_or_constant2, whole=whole)
    run.__name__ = name
    gives(2)(run)


for _n, _f, _w in (("Float", lambda x: x, False), ("Int", np.trunc, True), ("Abs", np.abs, None), ("Negate", np.negative, None), ("Square", np.square, None), ("SquareRoot", np.sqrt, False), ("RoundDown", np.floor, False),
                   ("RoundUp", np.ceil, False), ("Exp", np.exp, False), ("Exp2", np.exp2, False), ("Exp10", lambda x: 10.0 ** x, False), ("Ln", np.log, False), ("Log2", np.log2, False), ("Log10", np.log10, False),
                   ("Sin", np.sin, False), ("Cos", np.cos, False), ("Tan", np.tan, False), ("ASin", np.arcsin, False), ("ACos", np.arccos, False), ("ATan", np.arctan, False), ("SinH", np.sinh, False), ("CosH", np.cosh, False), ("TanH", np.tanh, False), ("ASinH", np.arcsinh, False), ("ACosH", np.arccosh, False), ("ATanH", np.arctanh, False), ("BooleanNot", lambda x: _known(x == 0, x), True)):
    alone(_n, _f, _w)
for _n, _f, _w in (("Plus", np.add, None), ("Minus", np.subtract, None), ("Times", np.multiply, None), ("Power", np.power, None), ("Mod", np.fmod, None), ("ATan2", np.arctan2, False)):
    paired(_n, _f, _w)
for _n, _t in _TEST.items():
    paired(_n, lambda a, b, _t=_t: _known(_t(a, b), a, b), True)


@gives(2)
def Divide(in_raster_or_constant1, in_raster_or_constant2):
    """Two whole numbers divide to a whole one, unlike the / operator."""
    a, b = in_raster_or_constant1, in_raster_or_constant2
    w = _whole(a, b)
    return local(lambda x, y: np.where(y == 0, np.nan, np.trunc(np.divide(x, y)) if w else np.divide(x, y)), a, b, whole=w)


@gives(1)
def IsNull(in_raster):
    r = ras(in_raster)
    f = analysis([r])
    return made(masked(np.isnan(sample(r, f)).astype(float), f), f, True)


@gives(2)
def Con(in_conditional_raster, in_true_raster_or_constant, in_false_raster_or_constant=None, where_clause=None):
    items = [in_conditional_raster, in_true_raster_or_constant] + ([in_false_raster_or_constant] if blank(in_false_raster_or_constant) is not None else [])
    test = ras(in_conditional_raster)
    got = [operand(x) for x in items]
    f = analysis([r for _, _, r in got if r is not None])
    a = [v if r is None else sample(r, f) for v, _, r in got]
    yes = query(a[0], where_clause, test) if blank(where_clause) else a[0] != 0
    out = np.where(np.isnan(a[0]), np.nan, np.where(yes, a[1], a[2] if len(a) > 2 else np.nan))
    return made(masked(out, f), f, all(w if r is None else r.isInteger for _, w, r in got[1:]))


@gives(2)
def SetNull(in_conditional_raster, in_false_raster_or_constant, where_clause=None):
    test, other = ras(in_conditional_raster), operand(in_false_raster_or_constant)
    f = analysis([test] + ([other[2]] if other[2] is not None else []))
    a, b = sample(test, f), other[0] if other[2] is None else sample(other[2], f)
    yes = query(a, where_clause, test) if blank(where_clause) else a != 0
    out = np.where(np.isnan(a) | yes, np.nan, b)
    return made(masked(out, f), f, other[1] if other[2] is None else other[2].isInteger)


@gives(2)
def Pick(in_position_raster, in_rasters_or_constants):
    items = in_rasters_or_constants if isinstance(in_rasters_or_constants, (list, tuple)) else T.listed(in_rasters_or_constants)
    def f(p, *v):
        p = np.trunc(p)
        out = np.full(np.shape(p), np.nan)
        for i, x in enumerate(v, 1):
            out = np.where(p == i, x, out)
        return out
    return local(f, in_position_raster, *items, whole=all(_whole(i) for i in items))


# --- surfaces


def surface(item, cell=None, kind="BILINEAR"):
    """The heights and their grid. The mask is for the output: ArcGIS uses the heights around it, too."""
    r = ras(item)
    f = analysis([r], cell)
    if f.sr and f.sr.type == "Geographic":
        note("The elevation data is in degrees, so slopes and shading mix degrees with metres. Project it first.")
    return sample(r, f, kind), f


@gives(1)
def Slope(in_raster, output_measurement="DEGREE", z_factor=1, method="PLANAR", z_unit="METER", analysis_target_device=None):
    if chosen(method, "PLANAR") != "PLANAR":
        cannot("Slope with the GEODESIC method")
    z, f = surface(in_raster)
    return made(masked(grids.slope(z, f.cx, f.cy, chosen(output_measurement, "DEGREE").startswith("PERCENT"), float(blank(z_factor) or 1)), f), f)


@gives(1)
def Aspect(in_raster, method="PLANAR", z_unit="METER", project_geodesic_azimuths=None, analysis_target_device=None):
    if chosen(method, "PLANAR") != "PLANAR":
        cannot("Aspect with the GEODESIC method")
    z, f = surface(in_raster)
    # Square cells are assumed by the method; unequal ones would need their own lengths.
    if abs(f.cx - f.cy) > 1e-6 * f.cx:
        cannot("Aspect on cells that are not square")
    return made(masked(grids.aspect(z), f), f)


@gives(1, "HillShade")
def Hillshade(in_raster, azimuth=315, altitude=45, model_shadows="NO_SHADOWS", z_factor=1):
    z, f = surface(in_raster)
    num = lambda v, d: d if blank(v) is None else float(v)
    sun = f.cx, f.cy, num(azimuth, 315), num(altitude, 45), num(z_factor, 1)
    shade = grids.hillshade(z, *sun)
    if agreed(model_shadows, "SHADOWS"):
        shade[grids.shadows(z, *sun) & ~np.isnan(shade)] = 0
    return made(masked(shade, f), f, True, "U8")


# --- classes and classes of values


class RemapRange:
    def __init__(self, remapTable): self.table = [[str(v) if isinstance(v, T.Result) else v for v in r] for r in remapTable]


class RemapValue(RemapRange):
    pass


offer("sa.RemapRange", RemapRange)
offer("sa.RemapValue", RemapValue)


@gives(3)
def Reclassify(in_raster, reclass_field, remap, missing_values="DATA"):
    r = ras(in_raster)
    f = analysis([r])
    v = sample(r, f)
    if isinstance(remap, str):  # "0 10 1;10 90 2", "'open field' 9", as a form and a model keep it
        remap = [shlex.split(p) for p in remap.split(";") if p.strip()]
        remap = (RemapValue if all(len(p) == 2 for p in remap) else RemapRange)(remap)
    field = str(reclass_field).upper()
    if field != "VALUE":
        look = {row["Value"]: row[r.field(str(reclass_field)).name] for row in r.rows.values()}
        if any(isinstance(x, str) for x in look.values()):
            if not isinstance(remap, RemapValue):
                cannot("Reclassify of ranges of text")
            names = {str(a): i for i, a in enumerate(sorted(set(map(str, look.values()))))}
            u, back = np.unique(np.nan_to_num(v), return_inverse=True)
            v = np.where(np.isnan(v), np.nan, np.array([names.get(str(look.get(int(x))), -1) for x in u], float)[back].reshape(v.shape))
            remap = RemapValue([[names.get(str(a), a), b] for a, b in remap.table if str(a) in names or str(a).upper() == "NODATA"])
        else:
            u, back = np.unique(np.nan_to_num(v), return_inverse=True)
            v = np.where(np.isnan(v), np.nan, np.array([look.get(int(x), np.nan) for x in u], float)[back].reshape(v.shape))
    if isinstance(remap, RemapRange):
        rows = [row[0].replace(",", " ").split() if len(row) == 1 and isinstance(row[0], str) else row for row in remap.table]  # RemapRange([["0, 10, 1"]])
    else:
        raise ExecuteError("Reclassify needs a remap table.")
    value = lambda x: np.nan if isinstance(x, str) and x.strip("'\"").upper() == "NODATA" else float(x)
    out = np.full(v.shape, np.nan) if agreed(missing_values, "NODATA") else v.copy()
    done = np.zeros(v.shape, bool)
    ranges, empty = [], None
    for row in rows:
        if isinstance(row[0], str) and row[0].strip("'\"").upper() == "NODATA":
            empty = value(row[-1])
        elif len(row) == 2:
            hit = ~done & (v == float(row[0]))
            out[hit] = value(row[1])
            done |= hit
        else:
            ranges.append((float(row[0]), float(row[1]), value(row[2])))
    # Where two ranges share an end, it belongs to the lower one.
    with np.errstate(invalid="ignore"):
        for low, high, to in sorted(ranges, key=lambda x: x[:2]):
            hit = ~done & (v >= low) & (v <= high)
            out[hit] = to
            done |= hit
    if empty is not None:
        inside = np.isnan(v)
        out[inside] = empty
    if not np.array_equal(np.trunc(out), out, equal_nan=True):
        note("Reclassify gives whole numbers: values outside its table were cut to whole numbers.")
    return made(masked(np.trunc(out), f), f, True)


@gives(5)
def ReclassByTable(in_raster, in_remap_table, from_value_field, to_value_field, output_value_field, missing_values="DATA"):
    d, ids = T.find(in_remap_table)
    low, high, to = (d.field(str(n)).name for n in (from_value_field, to_value_field, output_value_field))
    rows = [[d.rows[i][low], d.rows[i][high], d.rows[i][to]] for i in ids]
    rows = [r for r in rows if None not in r]
    if not rows:
        raise ExecuteError("The remap table has no rows.")
    return Reclassify(in_raster, "VALUE", RemapRange(rows), missing_values)


@gives(1)
def Slice(in_raster, number_zones=None, slice_type="EQUAL_INTERVAL", base_output_zone=1, nodata_to_value=None, *more):
    if any(blank(x) for x in more) or blank(nodata_to_value):
        cannot("Slice with class intervals or a NoData value")
    r, n, how, base = ras(in_raster), int(number_zones), chosen(slice_type, "EQUAL_INTERVAL"), int(blank(base_output_zone) or 1)
    f = analysis([r])
    v = masked(sample(r, f), f)
    ok = ~np.isnan(v)
    if not ok.any():
        return made(v, f, True)
    if how == "EQUAL_INTERVAL":
        low, high = v[ok].min(), v[ok].max()
        zone = np.ceil((v - low) / ((high - low) or 1) * n).clip(1, n)
    elif how == "EQUAL_AREA":
        # Values from the lowest up, each zone closed once it holds its share. Equal values stay together.
        u, back, count = np.unique(v[ok], return_inverse=True, return_counts=True)
        below = np.cumsum(count) - count
        z = np.minimum(np.floor((below + (count - 1) / 2) * n / ok.sum()), n - 1) + 1
        zone = np.full(v.shape, np.nan)
        zone[ok] = z[back]
        empty = n - len(np.unique(z))
        if empty:
            note("Slice: %d of the %d zones are empty because many cells share the same height. ArcGIS may place such ties in a neighbouring zone." % (empty, n))
    elif how == "NATURAL_BREAKS":
        zone = np.where(ok, np.searchsorted(natural(v[ok], n), v) + 1.0, np.nan)
    else:
        cannot("Slice with the %s method" % how)
    return made(zone - 1 + base, f, True)


# --- neighbourhoods


class _Nbr:
    pass


class NbrRectangle(_Nbr):
    def __init__(self, width=3, height=3, units="CELL"): self.width, self.height, self.units = width, height, str(units).upper()

    def cells(self, f):
        k = (1, 1) if self.units != "MAP" else (f.cx, f.cy)
        w, h = max(1, int(round(float(self.width) / k[0]))), max(1, int(round(float(self.height) / k[1])))
        return np.ones((h, w), bool), ((h + 1) // 2 - 1, (w + 1) // 2 - 1)


class NbrCircle(_Nbr):
    inner = 0

    def __init__(self, radius=3, units="CELL"): self.radius, self.units = radius, str(units).upper()

    def cells(self, f):
        k = (1, 1) if self.units != "MAP" else (f.cx, f.cy)
        n, m = int(float(self.radius) / k[1] + 1e-9), int(float(self.radius) / k[0] + 1e-9)
        y, x = np.mgrid[-n:n + 1, -m:m + 1]
        d = np.hypot(x * k[0], y * k[1])
        return (d <= float(self.radius) + 1e-9) & (d >= float(self.inner) - 1e-9), (n, m)


class NbrAnnulus(NbrCircle):
    def __init__(self, innerRadius=1, outerRadius=3, units="CELL"): self.inner, self.radius, self.units = innerRadius, outerRadius, str(units).upper()


class NbrWedge(_Nbr):
    def __init__(self, radius=3, start_angle=0, end_angle=90, units="CELL"): self.radius, self.startAngle, self.endAngle, self.units = radius, start_angle, end_angle, str(units).upper()

    def cells(self, f):
        foot, at = NbrCircle(self.radius, self.units).cells(f)
        y, x = np.indices(foot.shape)
        # Counterclockwise from the x-axis, which points right; rows go down.
        turn = np.degrees(np.arctan2((at[0] - y) * f.cy, (x - at[1]) * f.cx))
        a, b = float(self.startAngle), float(self.endAngle)
        wide = 360 if b - a >= 360 else (b - a) % 360
        inside = (turn - a + 1e-9) % 360 <= wide + 2e-9
        inside[at] = True
        return foot & inside, at


class NbrIrregular(_Nbr):
    """The cells that a text file marks: its first line has the width and height, the others a number for each cell."""
    def __init__(self, inKernelFile): self.inKernelFile = inKernelFile

    @property
    def kernel(self):
        text = str(self.inKernelFile)
        # Published scripts also give the lines themselves, with semicolons between them.
        if ";" not in text:
            from .imagery import written
            with open(written(text), encoding="utf-8-sig", errors="replace") as file:
                text = file.read()
        try:
            w, h, *all = (float(x) for x in text.replace(";", " ").split())
            return np.array(all).reshape(int(h), int(w))
        except ValueError:
            raise ExecuteError("The kernel file has to start with a width and a height, and to hold a number for each cell of them") from None

    def cells(self, f):
        k = self.kernel
        return k != 0, ((k.shape[0] - 1) // 2, (k.shape[1] - 1) // 2)


class NbrWeight(NbrIrregular):
    pass


offer("sa.NbrRectangle", NbrRectangle)
offer("sa.NbrCircle", NbrCircle)
offer("sa.NbrAnnulus", NbrAnnulus)
offer("sa.NbrWedge", NbrWedge)
offer("sa.NbrIrregular", NbrIrregular)
offer("sa.NbrWeight", NbrWeight)


def percentile(value):
    p = 90.0 if blank(value) is None else float(value)
    if not 0 <= p <= 100:
        raise ExecuteError("The percentile value has to be from 0 to 100.")
    return p


def neighbourhood(n):
    if isinstance(n, _Nbr):
        return n
    if blank(n) is None:
        return NbrRectangle()
    w = str(n).split()
    kind = w[0].upper()
    if kind == "RECTANGLE":
        return NbrRectangle(*w[1:])
    if kind == "CIRCLE":
        return NbrCircle(*w[1:])
    if kind == "ANNULUS":
        return NbrAnnulus(*w[1:])
    if kind == "WEDGE":
        return NbrWedge(*w[1:])
    if kind in ("IRREGULAR", "WEIGHT") and len(w) > 1:
        return (NbrWeight if kind == "WEIGHT" else NbrIrregular)(str(n).split(None, 1)[1].strip("'\""))
    cannot("the %s neighbourhood" % w[0])


@gives(1)
def FocalStatistics(in_raster, neighborhood=None, statistics_type="MEAN", ignore_nodata="DATA", percentile_value=90, percentile_interpolation_type="AUTO_DETECT"):
    r = ras(in_raster)
    f = analysis([r])
    how, between = chosen(statistics_type, "MEAN"), chosen(percentile_interpolation_type, "AUTO_DETECT")
    if how not in grids.STATISTICS:
        cannot("FocalStatistics with %s" % how)
    if how in ("VARIETY", "MAJORITY", "MINORITY") and not r.isInteger:
        raise ExecuteError("ERROR 010157: %s needs a raster of whole numbers." % how.capitalize())
    near = between == "NEAREST" or between == "AUTO_DETECT" and r.isInteger
    near_by = neighbourhood(neighborhood)
    foot, at = near_by.cells(f)
    if foot.sum() > 2500:
        cannot("FocalStatistics with a neighbourhood of over 2500 cells")
    if isinstance(near_by, NbrWeight):
        if how not in ("MEAN", "STD", "SUM"):
            raise ExecuteError("A weight neighborhood takes the statistics Mean, Standard deviation and Sum.")
        weights = near_by.kernel
        # Negative weights only count in sums.
        v = grids.weighted(masked(sample(r, f), f), weights if how == "SUM" else np.maximum(weights, 0), at, how, not agreed(ignore_nodata, "DATA", True))
        return made(masked(v, f), f, r.isInteger and how == "SUM" and np.array_equal(weights, np.trunc(weights)))
    v = grids.focal(masked(sample(r, f), f), foot, at, how, not agreed(ignore_nodata, "DATA", True), percentile(percentile_value), near)
    return made(masked(v, f), f, r.isInteger and (how in grids.STAYS_WHOLE or how == "PERCENTILE" and near))


# --- cutting out


@gives(2)
def ExtractByMask(in_raster, in_mask_data, extraction_area="INSIDE", analysis_extent=None):
    r = ras(in_raster)
    if blank(analysis_extent) is not None:
        old, env.extent = env.extent, analysis_extent
        try:
            return ExtractByMask(r, in_mask_data, extraction_area)
        finally:
            env.extent = old
    if r.more:
        return each_band(r, lambda b: ExtractByMask(b, in_mask_data, extraction_area))
    m = ras(in_mask_data, False)
    inside = chosen(extraction_area, "INSIDE") == "INSIDE"
    sr = out_sr(r.sr)
    if m is not None:
        f = analysis([r, m] if inside else [r], cell=r if blank(env.cellSize) is None else None)
    else:
        d, ids = T.find(in_mask_data)
        g = list(T.shapes(d, ids, sr).values())
        if not g:
            raise ExecuteError("ERROR 010151: The mask has no features.")
        f = analysis([r], box=tuple(shapely.total_bounds(g)) if inside else None)
    keep = burnt(in_mask_data, f)
    v = np.where(keep if inside else ~keep, sample(r, f), np.nan)
    if np.isnan(v).all():
        note("ExtractByMask: no cell centre lies inside the mask, so the result is all NoData.")
    return made(masked(v, f), f, r.isInteger, r.pixelType)


@gives(2)
def ExtractByAttributes(in_raster, where_clause):
    r = ras(in_raster)
    f = analysis([r])
    v = sample(r, f)
    return made(masked(np.where(query(v, where_clause, r), v, np.nan), f), f, r.isInteger, r.pixelType)


@gives(0)
def CreateConstantRaster(constant_value, data_type="INTEGER", cell_size=None, extent=None):
    whole = chosen(data_type, "INTEGER") == "INTEGER"
    old = env.extent
    try:
        if blank(extent) is not None:
            env.extent = extent
        sr = SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem else getattr(env.extent, "spatialReference", None)
        e = set_extent(sr)
    finally:
        env.extent = old
    cell = cell_of(cell_size) or cell_of(env.cellSize)
    if e is None:
        raise ExecuteError("CreateConstantRaster needs an extent.")
    f = framed(e, cell or ((e[2] - e[0]) / 250,) * 2, sr)
    return made(masked(np.full((f.rows, f.cols), float(int(float(constant_value)) if whole else float(constant_value))), f), f, whole)


# --- water


@gives(1, out="out_surface_raster")
def Fill(in_surface_raster, z_limit=None):
    if blank(z_limit) is not None:
        cannot("Fill with a z limit")
    r = ras(in_surface_raster)
    f = analysis([r])
    v = masked(sample(r, f, "BILINEAR"), f)
    return made(grids.fill(v) if not np.isnan(v).all() else v, f, r.isInteger)


@gives(1, out="out_flow_direction_raster")
def FlowDirection(in_surface_raster, force_flow="NORMAL", out_drop_raster=None, flow_direction_type="D8"):
    if chosen(flow_direction_type, "D8") != "D8":
        cannot("FlowDirection with the %s method" % flow_direction_type)
    r = ras(in_surface_raster)
    f = analysis([r])
    z = masked(sample(r, f, "BILINEAR"), f)
    code = grids.flow_direction(z, f.cx, f.cy, agreed(force_flow, "FORCE"))
    if blank(out_drop_raster) is not None:
        # The largest drop over distance, in percent.
        to, flat = grids.downstream(code), z.ravel()
        far = np.zeros(flat.size)
        for k, (a, b) in enumerate(grids.STEPS):
            far[code.ravel() == 1 << k] = math.hypot(a * f.cy, b * f.cx)
        put(made(np.where(to >= 0, (flat - flat[to]) / np.maximum(far, 1e-9) * 100, np.where(np.isnan(flat), np.nan, 0)).reshape(z.shape), f), out_drop_raster)
    lost = int(np.sum((code > 0) & ((code & (code - 1)) != 0)))
    if lost:
        note("FlowDirection: %d cells are in sinks with no way out, so water stops there. Run Fill on the elevation first." % lost)
    return made(np.where(code == 0, np.nan, code), f, True, "U8" if code.max() < 255 else "S16")


@gives(1, out="out_accumulation_raster")
def FlowAccumulation(in_flow_direction_raster, in_weight_raster=None, data_type="FLOAT", flow_direction_type="D8"):
    if chosen(flow_direction_type, "D8") != "D8":
        cannot("FlowAccumulation with the %s method" % flow_direction_type)
    r = ras(in_flow_direction_raster)
    w = ras(in_weight_raster) if blank(in_weight_raster) is not None else None
    f = analysis([r] + ([w] if w is not None else []))
    code = np.nan_to_num(masked(sample(r, f), f)).astype(np.int32)
    v = grids.flow_accumulation(code, None if w is None else sample(w, f))
    return made(v, f, chosen(data_type, "FLOAT") == "INTEGER")


@gives(2)
def FlowDistance(in_stream_raster, in_surface_raster, in_flow_direction_raster=None, distance_type="VERTICAL", flow_direction_type="D8", statistics_type="MINIMUM"):
    if chosen(flow_direction_type, "D8") != "D8":
        cannot("FlowDistance with the %s method" % flow_direction_type)
    s, z = ras(in_stream_raster), ras(in_surface_raster)
    if blank(in_flow_direction_raster) is None:
        cannot("FlowDistance without a flow direction raster (it then follows every way down)")
    d = ras(in_flow_direction_raster)
    f = analysis([s, z, d])
    code = np.nan_to_num(masked(sample(d, f), f)).astype(np.int32)
    stream = np.nan_to_num(sample(s, f))
    if (s.nan() == 0).any():
        note("FlowDistance: cells of value 0 in the stream raster count as no stream. Esri's reference does not say what it does with them.")
    # Water that ends in a sink is measured to the sink, as the reference says.
    v = grids.flow_distance(code, (stream > 0) | (code & (code - 1) != 0) & (code > 0), sample(z, f, "BILINEAR"), f.cx, f.cy, chosen(distance_type, "VERTICAL") == "VERTICAL")
    return made(masked(v, f), f)


# --- zones


def zones_on(item, field, f):
    """The cells of each zone on a grid by its value, and the field of the zones. Features may share cells."""
    zr, groups = ras(item, False), {}
    if zr is not None:
        if not zr.isInteger:
            raise ExecuteError("ERROR 010157: %s holds decimal numbers, and zones and classes are whole ones." % (zr.name or "The raster"))
        z = sample(zr, f)
        src = zr.field(str(field))
        tag = {x["Value"]: x[src.name] for x in zr.rows.values()}
        order = np.argsort(z, axis=None, kind="stable")
        s = z.ravel()[order]
        n = int(np.sum(~np.isnan(s)))
        cut = np.flatnonzero(np.diff(s[:n])) + 1
        for part in np.split(order[:n], cut):
            if len(part):
                groups.setdefault(tag[int(z.ravel()[part[0]])], []).append(part)
        field = src.copy()
    else:
        d, g = placed(item, f.sr)
        src = next((x for x in d.all_fields() if x.name.upper() == str(field).upper()), None) or d.field(str(field))
        for i, x in g.items():
            a, b = cells(x, f)
            if len(a):
                groups.setdefault(d.get(i, src.name), []).append(a * f.cols + b)
        field = Field("OBJECTID_1", "Integer") if src.type == "OID" else src.copy()
    return {k: np.unique(np.concatenate(groups[k])) for k in sorted(groups, key=lambda x: (x is None, x)) if k is not None}, field


def zone_grid(item, r, cell=None):
    """The grid to count zones on: that of the raster `r`, where the zones are, in the system of the raster whatever the zones are in."""
    zr = ras(item, False)
    if zr is not None:
        return analysis([r, zr], cell if blank(cell) is not None else r if blank(env.cellSize) is None else None)
    g = placed(item, out_sr(r.sr))[1]
    if not g:
        raise ExecuteError("ERROR 010151: The zones have no features.")
    return analysis([r], cell, box=tuple(shapely.total_bounds(list(g.values()))))


def _zones(in_zone_data, zone_field, r):
    """The cells of each zone by its value, the values of `r` there, their frame and the field of the zones."""
    f = zone_grid(in_zone_data, r)
    groups, field = zones_on(in_zone_data, zone_field, f)
    return groups, masked(sample(r, f), f), f, field


def _often(x, least):
    u, c = np.unique(x, return_counts=True)
    return u[np.argmin(c) if least else np.argmax(c)]


ZONAL = {"MIN": np.min, "MAX": np.max, "RANGE": np.ptp, "MEAN": np.mean, "STD": np.std, "SUM": np.sum, "MEDIAN": np.median, "VARIETY": lambda x: len(np.unique(x)), "MAJORITY": lambda x: _often(x, False), "MINORITY": lambda x: _often(x, True)}
WHOLE = ("MIN", "MAX", "RANGE", "MAJORITY", "MINORITY")


def _summed(groups, v, ignore_nodata):
    """The values of each zone, but for zones that have none."""
    for k, at in groups.items():
        x = v.ravel()[at]
        none = np.isnan(x)
        if none.all() or none.any() and not agreed(ignore_nodata, "DATA", True):
            continue
        yield k, at, x[~none]


@tool("sa.ZonalStatisticsAsTable", "ddd.ZonalStatisticsAsTable")
def ZonalStatisticsAsTable(in_zone_data, zone_field, in_value_raster, out_table, ignore_nodata="DATA", statistics_type="ALL", *more):
    if any(blank(x) and str(x).upper() not in ("CURRENT_SLICE", "ARITHMETIC", "90", "AUTO_DETECT") for x in more):
        cannot("ZonalStatisticsAsTable with percentiles, circular or multidimensional options")
    r = ras(in_value_raster)
    how = chosen(statistics_type, "ALL")
    names = {"ALL": ["MIN", "MAX", "RANGE", "MEAN", "STD", "SUM"] + (["VARIETY", "MAJORITY", "MINORITY", "MEDIAN"] if r.isInteger else ["MEDIAN"]), "MEAN": ["MEAN"], "MIN_MAX": ["MIN", "MAX"], "MIN_MAX_MEAN": ["MIN", "MAX", "MEAN"], "MAXIMUM": ["MAX"], "MINIMUM": ["MIN"],
             "SUM": ["SUM"], "STD": ["STD"], "RANGE": ["RANGE"], "MEAN_STD": ["MEAN", "STD"], "MEDIAN": ["MEDIAN"], "MAJORITY": ["MAJORITY"], "MINORITY": ["MINORITY"], "VARIETY": ["VARIETY"]}.get(how)
    if not names:
        cannot("ZonalStatisticsAsTable with %s" % statistics_type)
    groups, v, f, field = _zones(in_zone_data, zone_field, r)
    rows = [{field.name: k, "COUNT": len(x), "AREA": len(x) * f.cx * f.cy, **{n: float(ZONAL[n](x)) for n in names}} for k, _, x in _summed(groups, v, ignore_nodata)]
    if len(rows) < len(groups):
        note("ZonalStatisticsAsTable: some zones hold no cell with a value and are left out.")
    out = T.new(out_table, None, None, [field, Field("COUNT", "Double"), Field("AREA", "Double")] + [Field(n, "Integer" if n == "VARIETY" or r.isInteger and n in WHOLE else "Double") for n in names])
    for row in rows:
        out.add(row)
    return T.Result(out.path)


@gives(3)
def ZonalStatistics(in_zone_data, zone_field, in_value_raster, statistics_type="MEAN", ignore_nodata="DATA", *more):
    if any(blank(x) and str(x).upper() not in ("CURRENT_SLICE", "ARITHMETIC", "90", "AUTO_DETECT") for x in more):
        cannot("ZonalStatistics with percentiles, circular or multidimensional options")
    r = ras(in_value_raster)
    how = chosen(statistics_type, "MEAN")
    name = {"MAXIMUM": "MAX", "MINIMUM": "MIN"}.get(how, how)
    if name not in ZONAL:
        cannot("ZonalStatistics with %s" % statistics_type)
    groups, v, f, _ = _zones(in_zone_data, zone_field, r)
    out = np.full(v.size, np.nan)
    for _, at, x in _summed(groups, v, ignore_nodata):
        out[at] = ZONAL[name](x)
    return made(masked(out.reshape(v.shape), f), f, name == "VARIETY" or r.isInteger and name in WHOLE)


# --- sight


def observers(item, sr):
    d, ids = T.find(item)
    for i, g in T.shapes(d, ids, sr).items():
        look = {x.name.upper(): d.get(i, x.name) for x in d.fields}
        for x, y in shapely.get_coordinates(g):
            yield x, y, look


def _seen(z, f, x, y, look, zf, curve):
    c, r = (x - f.x) / f.cx - 0.5, (f.top - y) / f.cy - 0.5
    n = lambda k, d: d if look.get(k) is None else float(look[k])
    ground = n("SPOT", None)
    if ground is None:
        r0, c0 = int(math.floor(r)), int(math.floor(c))
        got = [(z[a, b], (1 - abs(r - a)) * (1 - abs(c - b))) for a in (r0, r0 + 1) for b in (c0, c0 + 1) if 0 <= a < f.rows and 0 <= b < f.cols and not np.isnan(z[a, b])]
        got = [(a, w) for a, w in got if w > 1e-12]
        if not got:
            return np.zeros(z.shape, bool)
        ground = sum(a * w for a, w in got) / sum(w for _, w in got)
    else:
        ground *= zf
    near, far = n("RADIUS1", 0.0), n("RADIUS2", math.inf)
    if near < 0 or far < 0:
        flat, near, far = True, abs(near), abs(far)
    else:
        flat = near == 0 and far == math.inf
    return grids.sight(z, f.cx, f.cy, c, r, ground + n("OFFSETA", 1.0) * 1.0, n("OFFSETB", 0.0), (near, far), flat, (n("AZIMUTH1", 0.0), n("AZIMUTH2", 360.0)), (n("VERT1", 90.0), n("VERT2", -90.0)), curve)


def _bend(correction, k):
    on = agreed(correction, "CURVED_EARTH")
    return (1 - (0.13 if blank(k) is None else float(k))) / 12740000 if on else None


@gives(2)
def Viewshed(in_raster, in_observer_features, z_factor=1, curvature_correction="FLAT_EARTH", refractivity_coefficient=0.13):
    zf = float(blank(z_factor) or 1)
    r = ras(in_raster)
    f = analysis([r])
    z = masked(sample(r, f, "BILINEAR"), f) * zf
    out = np.zeros(z.shape)
    for x, y, look in observers(in_observer_features, f.sr):
        out += _seen(z, f, x, y, look, zf, _bend(curvature_correction, refractivity_coefficient))
    return made(np.where(np.isnan(z), np.nan, out), f, True)


@gives(2)
def Visibility(in_raster, in_observer_features, out_agl_raster=None, analysis_type="FREQUENCY", nonvisible_cell_value="ZERO", z_factor=1, curvature_correction="FLAT_EARTH", refractivity_coefficient=0.13, surface_offset=None,
               observer_elevation=None, observer_offset=None, inner_radius=None, outer_radius=None, horizontal_start_angle=None, horizontal_end_angle=None, vertical_upper_angle=None, vertical_lower_angle=None):
    if blank(out_agl_raster) is not None:
        cannot("Visibility with an above ground level raster")
    zf, r, how = float(blank(z_factor) or 1), ras(in_raster), chosen(analysis_type, "FREQUENCY")
    f = analysis([r])
    z = masked(sample(r, f, "BILINEAR"), f) * zf
    given = {"OFFSETB": surface_offset, "SPOT": observer_elevation, "OFFSETA": observer_offset, "RADIUS1": inner_radius, "RADIUS2": outer_radius, "AZIMUTH1": horizontal_start_angle, "AZIMUTH2": horizontal_end_angle, "VERT1": vertical_upper_angle, "VERT2": vertical_lower_angle}
    seen = []
    for x, y, look in observers(in_observer_features, f.sr):
        mine = dict(look)
        for k, v in given.items():
            if blank(v) is None:
                continue
            try:
                mine[k] = float(v)
            except ValueError:
                if re.match(r"\s*-?[\d.]", str(v)):
                    mine[k] = length_of(v, f.sr)
                elif str(v).upper() in look:
                    mine[k] = look[str(v).upper()]
                else:
                    raise ExecuteError("ERROR 000728: Field %s does not exist within table" % v)
        seen.append(_seen(z, f, x, y, mine, zf, _bend(curvature_correction, refractivity_coefficient)))
    none = np.nan if agreed(nonvisible_cell_value, "NODATA") else 0.0
    if how == "FREQUENCY":
        total = np.sum(seen, 0, dtype=float)
        return made(np.where(np.isnan(z), np.nan, np.where(total == 0, none, total)), f, True)
    if how != "OBSERVERS":
        raise ExecuteError("Unknown analysis type: %s" % analysis_type)
    if len(seen) > 16:
        raise ExecuteError("ERROR 010158: Visibility by observer takes at most 16 observers.")
    v = np.zeros(z.shape)
    for k, s in enumerate(seen):
        v += s * 2.0 ** k
    out = made(np.where(np.isnan(z), np.nan, np.where(v == 0, none, v)), f, True)
    for k in range(len(seen)):
        out.fields.append(Field("OBS%d" % (k + 1), "Integer"))
        for row in out.rows.values():
            row["OBS%d" % (k + 1)] = row["Value"] >> k & 1
    return out


# --- expressions


def _worked_out(expression, names):
    space = {n[3:]: T.TOOLS[n.lower()] for n in T.NAMES if n.startswith("sa.")}
    space.update(names, math=math)
    try:
        code = compile(str(expression).strip(), "expression", "eval")
    except SyntaxError as e:
        raise ExecuteError("ERROR 000539: Invalid expression: %s" % e.msg)
    got = eval(code, space)
    if not isinstance(got, Raster):
        raise ExecuteError("ERROR 000539: The expression does not give a raster.")
    return got


@gives(1, out="output_raster")
def RasterCalculator(expression):
    """The Python expression of the tool; a raster's name stands in quotes."""
    text, items = str(expression), []
    def stand(m):
        r = ras(m[2], False)
        if r is None:
            return m[0].replace("\\", "\\\\")
        items.append(Raster(r))
        return "_r[%d]" % (len(items) - 1)
    text = re.sub(r"""(["'])(.*?)\1""", stand, text)
    return _worked_out(text, {"_r": items})


@tool("sa.RasterCalculator", "ia.RasterCalculator")
def _calculated(rasters=None, input_names=None, expression=None, extent_type="FirstOf", cellsize_type="FirstOf"):
    """Map algebra on a list of rasters, each under a name of its own. One expression alone is the older form, above."""
    if rasters is None or expression is None:
        return RasterCalculator(expression if rasters is None else rasters)
    items, names = [Raster(ras(r)) for r in (T.listed(rasters) if isinstance(rasters, (list, tuple, str)) else [rasters])], T.listed(input_names)
    if len(items) != len(names):
        raise ExecuteError("RasterCalculator has %d rasters and %d names." % (len(items), len(names)))
    first, frames = items[0].frame, [r.frame for r in items]
    where, size = chosen(extent_type, "FIRSTOF"), chosen(cellsize_type, "FIRSTOF")
    sizes = [(f.cx + f.cy) / 2 for f in frames]
    if where not in ("FIRSTOF", "INTERSECTIONOF", "UNIONOF", "LASTOF") or size not in ("FIRSTOF", "MINOF", "MAXOF", "MEANOF", "LASTOF"):
        cannot("RasterCalculator with %s and %s" % (extent_type, cellsize_type))
    if all(first.same(f) for f in frames):
        return _worked_out(expression, dict(zip(names, items)))
    boxes = np.array([moved_box(f.box, f.sr, first.sr) for f in frames])
    box = {"FIRSTOF": boxes[0], "LASTOF": boxes[-1], "UNIONOF": [*boxes[:, :2].min(0), *boxes[:, 2:].max(0)], "INTERSECTIONOF": [*boxes[:, :2].max(0), *boxes[:, 2:].min(0)]}[where]
    if box[0] >= box[2] or box[1] >= box[3]:
        raise ExecuteError("The rasters of RasterCalculator do not overlap.")
    settings = {"extent": Extent(*map(float, box), first.sr), "cellSize": {"FIRSTOF": sizes[0], "LASTOF": sizes[-1], "MINOF": min(sizes), "MAXOF": max(sizes), "MEANOF": sum(sizes) / len(sizes)}[size], "snapRaster": items[-1 if where == "LASTOF" else 0]}
    before = {k: getattr(env, k) for k in settings}
    try:
        for k, v in settings.items():
            setattr(env, k, v)
        return _worked_out(expression, dict(zip(names, items)))
    finally:
        for k, v in before.items():
            setattr(env, k, v)


_GRID = {"SQR": "Square", "SQRT": "SquareRoot", "SIN": "Sin", "COS": "Cos", "TAN": "Tan", "ASIN": "ASin", "ACOS": "ACos", "ATAN": "ATan", "ATAN2": "ATan2", "INT": "Int", "FLOAT": "Float", "ABS": "Abs", "EXP": "Exp", "LN": "Ln", "LOG10": "Log10",
         "CON": "Con", "ISNULL": "IsNull", "SETNULL": "SetNull", "POW": "Power", "FLOOR": "RoundDown", "CEIL": "RoundUp"}


@gives(1)
def SingleOutputMapAlgebra(expression_string, in_data=None):
    """The map algebra of ArcInfo GRID that ArcGIS 9 used: + - * / DIV and comparisons on rasters and numbers. Angles are in radians."""
    import ast
    items = []
    def name(m):
        items.append(ras(m[1]))
        return "_r%d" % (len(items) - 1)
    text = re.sub(r"\[([^\]]+)\]", name, str(expression_string))
    text = re.sub(r"\bDIV\b", "/", text, flags=re.I)
    if re.search(r"[{}:;&|^~!=]|\*\*|\bMOD\b", re.sub(r"[<>=!]=", "", text)):
        cannot("this map algebra: %s" % expression_string)
    ops = {ast.Add: _plus, ast.Sub: _minus, ast.Mult: _times, ast.Div: Divide}
    tests = {ast.Gt: "GreaterThan", ast.GtE: "GreaterThanEqual", ast.Lt: "LessThan", ast.LtE: "LessThanEqual", ast.Eq: "EqualTo", ast.NotEq: "NotEqual"}

    def work(n):
        if isinstance(n, ast.Expression):
            return work(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return n.value
        if isinstance(n, ast.Name):
            return items[int(n.id[2:])] if re.fullmatch(r"_r\d+", n.id) else ras(n.id)
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.USub):
            x = work(n.operand)
            return -x
        if isinstance(n, ast.BinOp) and type(n.op) in ops:
            a, b = work(n.left), work(n.right)
            if all(isinstance(x, (int, float)) for x in (a, b)):
                return {ast.Add: a + b, ast.Sub: a - b, ast.Mult: a * b, ast.Div: b and (a / b if isinstance(a, float) or isinstance(b, float) else int(a / b))}[type(n.op)]
            return ops[type(n.op)](a, b)
        if isinstance(n, ast.Compare) and len(n.ops) == 1 and type(n.ops[0]) in tests:
            return _tested(tests[type(n.ops[0])])(work(n.left), work(n.comparators[0]))
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id.upper() in _GRID and not n.keywords:
            return T.TOOLS["sa." + _GRID[n.func.id.upper()].lower()](*map(work, n.args))
        cannot("this map algebra: %s" % expression_string)
    got = work(ast.parse(text.strip(), mode="eval"))
    if not isinstance(got, Raster):
        raise ExecuteError("The expression does not give a raster.")
    return got
