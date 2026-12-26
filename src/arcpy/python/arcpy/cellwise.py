"""Spatial Analyst tools on whole rasters: statistics across several, sums, curvature, and what tidies up classes. The methods are in grids.py."""
import re

import numpy as np

from . import core as T, grids
from .core import offer
from .data import Field
from .raster import *  # noqa: F403
from .spatial import gives, percentile, surface
from .state import ExecuteError


def _several(items):
    return list(items) if isinstance(items, (list, tuple)) else T.listed(items) if isinstance(items, str) and ";" in items else [items]


@gives(1)
def CellStatistics(in_rasters_or_constants, statistics_type="MEAN", ignore_nodata="DATA", process_as_multiband="SINGLE_BAND", percentile_value=90, percentile_interpolation_type="AUTO_DETECT"):
    if chosen(process_as_multiband, "SINGLE_BAND") != "SINGLE_BAND":
        cannot("CellStatistics with MULTI_BAND")
    how, between = chosen(statistics_type, "MEAN"), chosen(percentile_interpolation_type, "AUTO_DETECT")
    if how not in grids.STATISTICS:
        cannot("CellStatistics with %s" % how)
    got = [operand(x) for x in _several(in_rasters_or_constants)]
    # Every band of a raster counts as a raster.
    bands = [(v, w, b) for v, w, r in got for b in ([None] if r is None else r.bands())]
    rasters = [b for _, _, b in bands if b is not None]
    if not rasters:
        raise ExecuteError("Cell Statistics needs at least one raster.")
    f = analysis(rasters)
    whole = all(w if b is None else b.isInteger for _, w, b in bands)
    if how in ("VARIETY", "MAJORITY", "MINORITY") and not whole:
        raise ExecuteError("ERROR 010157: %s needs rasters of whole numbers." % how.capitalize())
    near = between == "NEAREST" or between == "AUTO_DETECT" and whole
    p, skip, out = percentile(percentile_value), agreed(ignore_nodata, "DATA", True), np.empty((f.rows, f.cols))
    all_ = [np.broadcast_to(float(v), out.shape) if b is None else sample(b, f) for v, _, b in bands]
    for a, b in grids.blocks(f.rows, max(1, int(1e7 / (f.cols * len(all_))))):
        out[a:b] = grids.together(np.stack([v[a:b] for v in all_], -1), how, skip, p, near)
    return made(masked(out, f), f, whole and (how in grids.STAYS_WHOLE or how == "PERCENTILE" and near))


class WSTable:
    def __init__(self, weightedSumTable):
        self.weightedSumTable = [list(r) for r in weightedSumTable]


offer("sa.WSTable", WSTable)


@gives(1)
def WeightedSum(in_rasters):
    rows = in_rasters.weightedSumTable if isinstance(in_rasters, WSTable) else in_rasters if isinstance(in_rasters, list) else T.table_of(in_rasters, 3)
    rows = [(ras(name), field, 1.0 if blank(weight) is None else float(weight)) for name, field, weight in rows]
    if not rows:
        raise ExecuteError("Weighted Sum needs at least one raster.")
    f = analysis([r for r, *_ in rows])
    total = np.zeros((f.rows, f.cols))
    for r, field, weight in rows:
        total += by_field(r, sample(r, f), field) * weight
    return made(masked(total, f), f)


@gives(1, out="out_curvature_raster")
def Curvature(in_raster, z_factor=1, out_profile_curve_raster=None, out_plan_curve_raster=None):
    z, f = surface(in_raster)
    zf = 1.0 if blank(z_factor) is None else float(z_factor)
    bend = lambda kind: made(masked(grids.curvature(z, f.cx, f.cy, kind, zf), f), f)
    for path, kind in ((out_profile_curve_raster, "PROFILE"), (out_plan_curve_raster, "PLANFORM")):
        if blank(path) is not None:
            put(bend(kind), path)
    return bend("STANDARD")


# --- areas of equal value


def _classes(item):
    r = ras(item)
    if not r.isInteger:
        raise ExecuteError("ERROR 010157: This tool takes a raster of whole numbers.")
    f = analysis([r])
    return masked(sample(r, f), f), f, r


@gives(1)
def RegionGroup(in_raster, number_neighbors="FOUR", zone_connectivity="WITHIN", add_link="ADD_LINK", excluded_value=None):
    v, f, _ = _classes(in_raster)
    within = chosen(zone_connectivity, "WITHIN") != "CROSS"
    used = ~np.isnan(v)
    left = used & (v == float(excluded_value)) if blank(excluded_value) is not None else np.zeros(v.shape, bool)
    used &= ~left
    zone, codes = np.unique(np.where(used, v, 0), return_inverse=True)
    codes = np.where(used, codes.reshape(v.shape) + 1 if within else 1, 0)
    label = grids.regions(codes, chosen(number_neighbors, "FOUR") == "EIGHT")
    got, first, back, count = np.unique(label[used], return_index=True, return_inverse=True, return_counts=True)
    rank = np.empty(len(got), int)
    rank[np.argsort(first)] = np.arange(1, len(got) + 1)  # numbered as they turn up from left to right, top to bottom
    out = np.where(left, 0.0, np.nan)
    out[used] = rank[back]
    r = made(out, f, True)
    if within and agreed(add_link, "ADD_LINK", True) and len(got) <= 1_000_000:
        rows = {}
        if left.any():
            rows[1] = {"Value": 0, "Count": float(left.sum()), "LINK": int(float(excluded_value)), "SHAPE": None}
        links = v[used][first]
        for k in np.argsort(first):
            rows[len(rows) + 1] = {"Value": int(rank[k]), "Count": float(count[k]), "LINK": int(links[k]), "SHAPE": None}
        r.table = ([Field("Value", "Integer"), Field("Count", "Double"), Field("LINK", "Integer")], rows)
    return r


@gives(1)
def BoundaryClean(in_raster, sort_type="NO_SORT", number_of_runs="TWO_WAY"):
    v, f, _ = _classes(in_raster)
    how = chosen(sort_type, "NO_SORT")
    if how not in ("NO_SORT", "DESCEND", "ASCEND"):
        raise ExecuteError("Unknown sort type: %s" % sort_type)
    zone, back, count = np.unique(v[~np.isnan(v)], return_inverse=True, return_counts=True)
    order = np.arange(len(zone)) if how == "NO_SORT" else np.lexsort((zone, count if how == "DESCEND" else -count))
    first = np.empty(len(zone), int)
    first[order] = np.arange(1, len(zone) + 1)
    rank = np.zeros(v.shape, int)
    rank[~np.isnan(v)] = first[back]
    rank = grids.boundary_clean(rank, chosen(number_of_runs, "TWO_WAY") != "ONE_WAY")
    return made(masked(np.concatenate([[np.nan], zone[order]])[rank], f), f, True)


@gives(1)
def MajorityFilter(in_raster, number_neighbors="FOUR", majority_definition="MAJORITY"):
    v, f, _ = _classes(in_raster)
    got = grids.majority(v, chosen(number_neighbors, "FOUR") == "EIGHT", chosen(majority_definition, "MAJORITY") == "HALF")
    return made(masked(got, f), f, True)


def _grown(how, in_raster, number_cells, zone_values, method):
    v, f, _ = _classes(in_raster)
    n = float(number_cells)
    if n < 1 or n != int(n):
        raise ExecuteError("The number of cells has to be a whole number above 0.")
    zones = [float(z) for z in _several(zone_values) if blank(z) is not None]
    if not zones:
        raise ExecuteError("ERROR 000735: Zone values: Value is required")
    if chosen(method, "MORPHOLOGICAL") not in ("MORPHOLOGICAL", "DISTANCE"):
        raise ExecuteError("Unknown method: %s" % method)
    return made(masked(how(v, zones, int(n), chosen(method, "MORPHOLOGICAL") == "DISTANCE"), f), f, True)


@gives(3)
def Expand(in_raster, number_cells, zone_values, expand_method="MORPHOLOGICAL"):
    return _grown(grids.expand, in_raster, number_cells, zone_values, expand_method)


@gives(3)
def Shrink(in_raster, number_cells, zone_values, shrink_method="MORPHOLOGICAL"):
    return _grown(grids.shrink, in_raster, number_cells, zone_values, shrink_method)


@gives(2)
def Nibble(in_raster, in_mask_raster, nibble_values="ALL_VALUES", nibble_nodata="PRESERVE_NODATA", in_zone_raster=None):
    r = ras(in_raster)
    f = analysis([r])
    v = masked(sample(r, f), f)
    hole = np.isnan(sample(ras(in_mask_raster), f))
    source = ~hole if agreed(nibble_values, "ALL_VALUES", True) else ~hole & ~np.isnan(v)
    if not agreed(nibble_nodata, "PROCESS_NODATA", False):
        hole &= ~np.isnan(v)
    if blank(in_zone_raster) is None:
        parts = [np.ones(v.shape, bool)]
    else:
        zone = sample(ras(in_zone_raster), f)
        parts = [zone == z for z in np.unique(zone[hole & ~np.isnan(zone)])]
    out = v.copy()
    for part in parts:
        at = hole & part
        if at.any() and (source & part).any():
            _, row, col = grids.nearest(source & part, f.cx, f.cy)
            out[at] = v[row[at], col[at]]
    return made(masked(out, f), f, r.isInteger)


@gives(2)
def Aggregate(in_raster, cell_factor, aggregation_type="SUM", extent_handling="EXPAND", ignore_nodata="DATA"):
    r = ras(in_raster)
    f, k = analysis([r]), int(float(cell_factor))
    how = chosen(aggregation_type, "SUM")
    if k < 2 or k != float(cell_factor):
        raise ExecuteError("The cell factor has to be a whole number above 1.")
    if how not in ("SUM", "MAXIMUM", "MEAN", "MEDIAN", "MINIMUM"):
        raise ExecuteError("Unknown aggregation type: %s" % aggregation_type)
    v = masked(sample(r, f), f)
    if agreed(extent_handling, "EXPAND", True):
        v = np.pad(v, ((-f.rows % k, 0), (0, -f.cols % k)), constant_values=np.nan)
    else:
        v = v[f.rows % k:, :f.cols - f.cols % k]
    if not v.size:
        raise ExecuteError("The raster is smaller than one of the larger cells.")
    rows, cols = v.shape[0] // k, v.shape[1] // k
    v = v.reshape(rows, k, cols, k).transpose(0, 2, 1, 3).reshape(rows, cols, k * k)
    out = grids.together(v, how, agreed(ignore_nodata, "DATA", True))
    return made(out, f._replace(cx=f.cx * k, cy=f.cy * k, rows=rows, cols=cols), r.isInteger and how in grids.STAYS_WHOLE)


@gives(1)
def Combine(in_rasters):
    given = [ras(x) for x in _several(in_rasters)]
    rasters = [b for r in given for b in r.bands()]
    called = [(r.name or "raster") + ("_%d" % k if r.more else "") for r in given for k in range(1, r.bandCount + 1)]
    f = analysis(rasters)
    v = np.stack([np.trunc(masked(sample(r, f), f)) for r in rasters], -1).reshape(-1, len(rasters))
    known = ~np.isnan(v).any(1)
    each, first, back, count = np.unique(v[known], axis=0, return_index=True, return_inverse=True, return_counts=True)
    rank = np.empty(len(each), int)
    rank[np.argsort(first)] = np.arange(1, len(each) + 1)
    out = np.full(len(v), np.nan)
    out[known] = rank[back.ravel()]
    r = made(out.reshape(f.rows, f.cols), f, True)
    names = []
    for x in called:
        name = base = re.sub(r"\W", "_", x)
        k = 0
        while name.upper() in ("VALUE", "COUNT", *(n.upper() for n in names)):
            k += 1
            name = "%s_%d" % (base, k)
        names.append(name)
    rows = {int(rank[i]): {"Value": int(rank[i]), "Count": float(count[i]), **{n: int(x) for n, x in zip(names, each[i])}, "SHAPE": None} for i in np.argsort(first)}
    r.table = ([Field("Value", "Integer"), Field("Count", "Double")] + [Field(n, "Integer") for n in names], rows)
    return r
