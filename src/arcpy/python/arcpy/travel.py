"""The distance tools of Spatial Analyst: how far, at what cost, to which source and by which way. The methods are in grids.py."""
import functools
import math

import numpy as np
import shapely

from . import core as T, grids
from .core import tool
from .data import Field
from .raster import *  # noqa: F403
from .spatial import gives
from .state import ExecuteError, env

WHOLE = ("Integer", "SmallInteger", "BigInteger", "OID")


def sources(item, cell, like=None, field=None):
    """The values of the source cells (NaN: not a source) and their grid, from features or from a raster's valid cells."""
    r = ras(item, False)
    if r is not None:
        f = analysis([r] + (like or []), cell, joined="MAXOF" if not like else "MINOF")
        return by_field(r, sample(r, f), field), f, r
    g = features(item)[1]
    if not g:
        raise ExecuteError("ERROR 010151: The source has no features.")
    f = analysis(like, cell) if like else plan(g, cell, out_sr(T.find(item)[0].sr))
    return marked(item, field, f), f, None


def marked(item, field, f):
    """The cells that features touch, with their value. Without a field, the first of whole numbers counts, or the row's own number."""
    d, g = placed(item, f.sr)
    name = field if blank(field) is not None else next((x.name for x in d.fields if x.type in WHOLE), "OBJECTID")
    value = valued(d, list(g), name)[0]
    out = np.full((f.rows, f.cols), np.nan)
    for i in sorted(value, reverse=True):
        out[cells(g[i], f)] = value[i]
    return out


def _straight(in_source_data, maximum_distance, cell_size, distance_method, barriers, like=None, field=None):
    if chosen(distance_method, "PLANAR") != "PLANAR" or any(blank(b) is not None for b in barriers):
        cannot("a straight distance with the GEODESIC method or barriers. Distance Accumulation goes round barriers")
    v, f, r = sources(in_source_data, cell_size, like, field)
    if np.isnan(v).all():
        raise ExecuteError("ERROR 010151: No source cells inside the extent.")
    far, row, col = grids.nearest(~np.isnan(v), f.cx, f.cy)
    beyond = far > float(maximum_distance) if blank(maximum_distance) is not None else np.zeros(far.shape, bool)
    cut = lambda a: masked(np.where(beyond, np.nan, a), f)
    return v, f, r, far, row, col, cut


def _keep(out, v, f):
    if blank(out) is not None:
        put(made(v, f), out)


@gives(1, "EuclideanDistance", out="out_distance_raster")
def EucDistance(in_source_data, maximum_distance=None, cell_size=None, out_direction_raster=None, distance_method="PLANAR", in_barrier_data=None, out_back_direction_raster=None):
    _, f, _, far, row, col, cut = _straight(in_source_data, maximum_distance, cell_size, distance_method, (in_barrier_data, out_back_direction_raster))
    _keep(out_direction_raster, cut(grids.bearing(row, col, f.cx, f.cy)), f)
    return made(cut(far), f)


@gives(1, "EuclideanDirection", out="out_direction_raster")
def EucDirection(in_source_data, maximum_distance=None, cell_size=None, out_distance_raster=None, distance_method="PLANAR", in_barrier_data=None, out_back_direction_raster=None):
    _, f, _, far, row, col, cut = _straight(in_source_data, maximum_distance, cell_size, distance_method, (in_barrier_data, out_back_direction_raster))
    _keep(out_distance_raster, cut(far), f)
    return made(cut(grids.bearing(row, col, f.cx, f.cy)), f)


@gives(1, "EuclideanAllocation", out="out_allocation_raster")
def EucAllocation(in_source_data, maximum_distance=None, in_value_raster=None, cell_size=None, source_field=None, out_distance_raster=None, out_direction_raster=None, distance_method="PLANAR", in_barrier_data=None, out_back_direction_raster=None):
    v, f, r, far, row, col, cut = _straight(in_source_data, maximum_distance, cell_size, distance_method, (in_barrier_data, out_back_direction_raster), field=source_field)
    if blank(in_value_raster) is not None:
        other = ras(in_value_raster)
        v = np.where(np.isnan(v), np.nan, sample(other, f))
    elif r is not None and not r.isInteger and blank(source_field) is None:
        raise ExecuteError("ERROR 010151: A source raster of real numbers needs an input value raster of whole ones.")
    _keep(out_distance_raster, cut(far), f)
    _keep(out_direction_raster, cut(grids.bearing(row, col, f.cx, f.cy)), f)
    return made(cut(v[row, col]), f, True)


def _spread(tool_, in_source_data, in_barrier_data, in_cost_raster, source_field, lacking, distance_method, horizontal_factor):
    """What Distance Accumulation and Distance Allocation work out together."""
    for what, v in lacking:
        if blank(v) is not None:
            cannot("%s with %s" % (tool_, what))
    if chosen(distance_method, "PLANAR") != "PLANAR":
        cannot(tool_ + " with the GEODESIC method")
    if blank(horizontal_factor):
        note(tool_ + ": a horizontal factor does nothing without a horizontal raster.")
    cost = ras(in_cost_raster) if blank(in_cost_raster) is not None else None
    value, f, _ = sources(in_source_data, cost if cost is not None and blank(env.cellSize) is None else None, [cost] if cost is not None else None, source_field)
    v = masked(sample(cost, f) if cost is not None else np.ones(value.shape), f)
    if blank(in_barrier_data) is not None:
        v[burnt(in_barrier_data, f)] = np.nan
    on = ~np.isnan(value)
    if not (on & ~np.isnan(v)).any():
        raise ExecuteError("ERROR 010151: No source cells on valid cost cells.")
    return value, f, grids.accumulate(on, v, f.cx, f.cy, roots=True)


def _origin(out, root, f):
    if blank(out) is not None:
        row, col = np.divmod(np.maximum(root, 0), f.cols)
        put(made(np.where(root < 0, np.nan, grids.bearing(row, col, f.cx, f.cy)), f), out)


def _not_here(in_surface_raster, in_vertical_raster, in_horizontal_raster, out_source_location_raster, source_initial_accumulation, source_maximum_accumulation, source_cost_multiplier):
    return (("a surface raster", in_surface_raster), ("a vertical raster", in_vertical_raster), ("a horizontal raster", in_horizontal_raster), ("a source location raster", out_source_location_raster),
            ("a source initial accumulation", source_initial_accumulation), ("a source maximum accumulation", source_maximum_accumulation), ("a source cost multiplier", source_cost_multiplier))


@gives(1, out="out_distance_accumulation_raster")
def DistanceAccumulation(in_source_data, in_barrier_data=None, in_surface_raster=None, in_cost_raster=None, in_vertical_raster=None, vertical_factor=None, in_horizontal_raster=None, horizontal_factor=None, out_back_direction_raster=None,
                         out_source_direction_raster=None, out_source_location_raster=None, source_initial_accumulation=None, source_maximum_accumulation=None, source_cost_multiplier=None, source_direction=None, distance_method="PLANAR"):
    lacking = _not_here(in_surface_raster, in_vertical_raster, in_horizontal_raster, out_source_location_raster, source_initial_accumulation, source_maximum_accumulation, source_cost_multiplier)
    _, f, (far, back, root) = _spread("DistanceAccumulation", in_source_data, in_barrier_data, in_cost_raster, None, lacking, distance_method, horizontal_factor)
    _keep(out_back_direction_raster, back, f)
    _origin(out_source_direction_raster, root, f)
    return made(far, f)


@gives(1, out="out_distance_allocation_raster")
def DistanceAllocation(in_source_data, in_barrier_data=None, in_surface_raster=None, in_cost_raster=None, in_vertical_raster=None, vertical_factor=None, in_horizontal_raster=None, horizontal_factor=None, out_distance_accumulation_raster=None,
                       out_back_direction_raster=None, out_source_direction_raster=None, out_source_location_raster=None, source_field=None, source_initial_accumulation=None, source_maximum_accumulation=None, source_cost_multiplier=None, source_direction=None, distance_method="PLANAR"):
    lacking = _not_here(in_surface_raster, in_vertical_raster, in_horizontal_raster, out_source_location_raster, source_initial_accumulation, source_maximum_accumulation, source_cost_multiplier)
    value, f, (far, back, root) = _spread("DistanceAllocation", in_source_data, in_barrier_data, in_cost_raster, source_field, lacking, distance_method, horizontal_factor)
    _keep(out_distance_accumulation_raster, far, f)
    _keep(out_back_direction_raster, back, f)
    _origin(out_source_direction_raster, root, f)
    return made(np.where(root < 0, np.nan, value.ravel()[root]), f, True)


# --- by which way


def _starts(in_destination_data, field, a, f, how):
    """The value of each destination cell, and the cells where the paths start."""
    r = ras(in_destination_data, False)
    zone = by_field(r, sample(r, f), field) if r is not None else marked(in_destination_data, field, f)
    reach = ~np.isnan(zone) & ~np.isnan(a)
    if not reach.any():
        note("No destination lies where a source can be reached, so there is no path.")
        return zone, []
    if how == "BEST_SINGLE":
        return zone, [np.argmin(np.where(reach, a, np.inf))]
    if how == "EACH_ZONE":
        return zone, [np.argmin(np.where(reach & (zone == k), a, np.inf)) for k in np.unique(zone[reach])]
    return zone, np.flatnonzero(reach)


def _way(path_type, default):
    how = chosen(path_type, default)
    if how not in ("BEST_SINGLE", "EACH_ZONE", "EACH_CELL"):
        raise ExecuteError("Unknown path type: %s" % path_type)
    return how


def _walks(tool_, starts, far, back, r, f, links=False, force=False):
    """Each path as the places it passes, in cells: x to the right and y down. By flow directions or links to neighbours, or by bearings."""
    known = r.v[r.known]
    linked = links and not force and r.isInteger and known.size and known.max() <= 8
    flows = r.isInteger and not linked and (force or known.size and known.max() <= 255)
    if linked or flows:
        code = np.nan_to_num(back).astype(np.int32)
        code = np.where((code >= 1) & (code <= 8), 1 << np.clip(code - 1, 0, 7), 0) if linked else code
        # A cell with nothing to go to still ends a path, so it has to count as part of the grid.
        to = grids.downstream(np.where((code == 0) & ~np.isnan(back), 255, code))
        for s in starts:
            path, seen = [int(s)], {int(s)}
            while to[path[-1]] >= 0 and int(to[path[-1]]) not in seen:
                path.append(int(to[path[-1]]))
                seen.add(path[-1])
            yield s, [(float(i % f.cols), float(i // f.cols)) for i in path]
        return
    for s in starts:
        y, x = divmod(int(s), f.cols)
        path = grids.trace_back(back, far, far == 0, y, x, f.cx, f.cy)
        if path is None:
            raise ExecuteError("%s: the back directions do not lead from row %d, column %d to a source." % (tool_, y, x))
        yield s, path


def _line(path, f):
    """A line on the map of the places a path passes."""
    xy = np.array(path)
    return shapely.simplify(shapely.linestrings(f.x + (xy[:, 0] + 0.5) * f.cx, f.top - (xy[:, 1] + 0.5) * f.cy), 1e-6 * f.cx)


@tool("sa.OptimalPathAsLine")
def OptimalPathAsLine(in_destination_data, in_distance_accumulation_raster, in_back_direction_raster, out_polyline_features, destination_field=None, path_type="EACH_ZONE", create_network_paths="DESTINATIONS_TO_SOURCES"):
    if chosen(create_network_paths, "DESTINATIONS_TO_SOURCES") not in ("DESTINATIONS_TO_SOURCES", "FALSE"):
        cannot("OptimalPathAsLine with network paths")
    far, back = ras(in_distance_accumulation_raster), ras(in_back_direction_raster)
    f, a = back.frame, sample(far, back.frame)
    zone, starts = _starts(in_destination_data, destination_field, a, f, _way(path_type, "EACH_ZONE"))
    out = T.new(out_polyline_features, "Polyline", f.sr, [Field("DestID", "Integer"), Field("PathCost", "Double")])
    for s, path in _walks("OptimalPathAsLine", starts, a, back.nan(), back, f):
        if len(path) > 1:
            out.add({"DestID": int(zone.flat[s]), "PathCost": float(a.flat[s])}, _line(path, f))
    return T.Result(out.path)


# --- a network between regions


def _crossings(own, v, far, f):
    """The cheapest way between each two regions whose allocations touch: its cost, and the cells on both sides of where they meet."""
    at, found = np.arange(own.size).reshape(own.shape), []
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a = slice(0, f.rows - dr), slice(max(-dc, 0), f.cols - max(dc, 0))
        b = slice(dr, f.rows), slice(max(dc, 0), f.cols - max(-dc, 0))
        meet = (own[a] != own[b]) & ~np.isnan(own[a]) & ~np.isnan(own[b])
        cost = far[a][meet] + far[b][meet] + math.hypot(dr * f.cy, dc * f.cx) * (v[a][meet] + v[b][meet]) / 2
        ends = np.stack([at[a][meet], at[b][meet]])
        turned = own[a][meet] > own[b][meet]
        ends[:, turned] = ends[::-1, turned]
        found.append((cost, *ends))
    cost, one, two = map(np.concatenate, zip(*found))
    order = np.lexsort((cost, own.ravel()[two], own.ravel()[one]))
    pairs = np.stack([own.ravel()[one], own.ravel()[two]])[:, order]
    first = np.ones(len(order), bool)
    first[1:] = (np.diff(pairs) != 0).any(0)
    return [(int(p), int(q), float(cost[i]), int(one[i]), int(two[i])) for p, q, i in zip(*pairs[:, first], order[first])]


def _spanning(ways):
    """The least costly of the ways that join all regions, without a ring."""
    up = {k: k for way in ways for k in way[:2]}

    def top(k):
        while up[k] != k:
            up[k] = k = up[up[k]]
        return k
    kept = []
    for way in sorted(ways, key=lambda way: way[2]):
        a, b = top(way[0]), top(way[1])
        if a != b:
            up[a] = b
            kept.append(way)
    return sorted(kept), len({top(k) for k in up})


def _joined(ends, zone, f):
    """Ways through each region from the places where paths enter it to one of those, the nearest to the middle of them."""
    ways = {}
    for k, cells_ in ends.items():
        cells_ = np.unique(cells_)
        if len(cells_) < 2:
            continue
        r, c = np.nonzero(zone == k)
        box = slice(r.min(), r.max() + 1), slice(c.min(), c.max() + 1)
        inside = zone[box] == k
        y, x = np.divmod(cells_, f.cols)
        y, x = y - r.min(), x - c.min()
        hub = np.argmin(np.hypot((x - x.mean()) * f.cx, (y - y.mean()) * f.cy))
        start = np.zeros(inside.shape, bool)
        start[y[hub], x[hub]] = True
        far, back = grids.accumulate(start, np.where(inside, 1.0, np.nan), f.cx, f.cy)[:2]
        for cell, i, j in zip(cells_, y, x):
            path = grids.trace_back(back, far, start, i, j, f.cx, f.cy) if far[i, j] > 0 else None
            if path:
                ways[int(cell)] = [(a + c.min(), b + r.min()) for a, b in path]
    return ways


def _connect(name, in_regions, out, in_barrier_data, cost, out_neighbor_paths, within):
    r = ras(in_regions, False)
    if r is not None and not r.isInteger:
        raise ExecuteError("ERROR 000864: %s: the regions have to be whole numbers." % name)
    zone, f, _ = sources(in_regions, cost if cost is not None and blank(env.cellSize) is None else None, [cost] if cost is not None else None, None if r is not None else "OBJECTID")
    v = masked(sample(cost, f) if cost is not None else np.ones(zone.shape), f)
    if blank(in_barrier_data) is not None:
        v[burnt(in_barrier_data, f)] = np.nan
    here = set(np.unique(zone[~np.isnan(zone)]).astype(int))
    lost = 0 if r is not None else len(set(features(in_regions)[1]) - here)
    if lost:
        note("%d regions hold no cell of their own and are left out. A smaller cell size keeps them." % lost)
    zone = np.where(np.isnan(v), np.nan, zone)
    if len(here) < 2:
        raise ExecuteError("%s needs two regions or more." % name)
    far, back, root = grids.accumulate(~np.isnan(zone), v, f.cx, f.cy, roots=True)
    own = np.where(root < 0, np.nan, zone.ravel()[np.maximum(root, 0)])
    ways = _crossings(own, v, far, f)
    kept, parts = _spanning(ways)
    parts += len(here - {k for way in ways for k in way[:2]})
    if parts > 1:
        note("Not every region can be reached from the others, so the lines make %d networks." % parts)
    straight = cost is None and not np.isnan(v).any()

    @functools.cache
    def half(k, start):
        """From a cell to its region, by cells of that region alone: the bearings of two regions can cross where they meet."""
        path = grids.trace_back(back, np.where(own == k, far, np.nan), zone == k, *divmod(start, f.cols), f.cx, f.cy)
        if path is None:
            raise ExecuteError("%s: the way to the region %d could not be followed." % (name, k))
        return path

    def write(path, ways):
        d = T.new(path, "Polyline", f.sr, [Field("PATHID", "Integer"), Field("PATHCOST", "Double"), Field("REGION1", "Integer"), Field("REGION2", "Integer")])
        halves, ends = [], {}
        for p, q, _, one, two in ways:
            both = half(p, one), half(q, two)
            halves.append(both)
            for k, path_ in zip((p, q), both):
                ends.setdefault(k, []).append(int(path_[-1][1]) * f.cols + int(path_[-1][0]))
        inner = _joined(ends, zone, f) if within else {}
        for n, ((p, q, cost_, _, _), (a, b)) in enumerate(zip(ways, halves), 1):
            if straight:
                a, b = a[-1:], b[-1:]
                cost_ = math.hypot((a[0][0] - b[0][0]) * f.cx, (a[0][1] - b[0][1]) * f.cy)
            whole = [*(inner.get(int(a[-1][1]) * f.cols + int(a[-1][0])) or [])[::-1], *a[::-1], *b, *(inner.get(int(b[-1][1]) * f.cols + int(b[-1][0])) or [])]
            d.add({"PATHID": n, "PATHCOST": cost_, "REGION1": p, "REGION2": q}, _line([s for i, s in enumerate(whole) if not i or s != whole[i - 1]], f))
        return d.path
    if blank(out_neighbor_paths) is not None:
        write(out_neighbor_paths, ways)
    return T.Result(write(out, kept))


@tool("sa.OptimalRegionConnections")
def OptimalRegionConnections(in_regions, out_feature_class, in_barrier_data=None, in_cost_raster=None, out_neighbor_paths=None, distance_method="PLANAR", connections_within_regions="GENERATE_CONNECTIONS"):
    if chosen(distance_method, "PLANAR") != "PLANAR":
        cannot("OptimalRegionConnections with the GEODESIC method")
    within = chosen(connections_within_regions, "GENERATE_CONNECTIONS")
    if within not in ("GENERATE_CONNECTIONS", "NO_CONNECTIONS"):
        raise ExecuteError("ERROR 000800: Connections within regions are GENERATE_CONNECTIONS or NO_CONNECTIONS.")
    return _connect("OptimalRegionConnections", in_regions, out_feature_class, in_barrier_data, ras(in_cost_raster) if blank(in_cost_raster) is not None else None, out_neighbor_paths, within == "GENERATE_CONNECTIONS")


@tool("sa.CostConnectivity")
def CostConnectivity(in_regions, in_cost_raster, out_feature_class, out_neighbor_paths=None):
    cost = ras(in_cost_raster)
    if (cost.nan() <= 0).any():
        raise ExecuteError("CostConnectivity: the cost raster has cells of 0 or less, where a path would cost nothing. Give them a small cost with Con first.")
    return _connect("CostConnectivity", in_regions, out_feature_class, None, cost, out_neighbor_paths, True)


def _passed(path, f):
    """The cells of a path, each once."""
    xy = np.rint(np.array(path)).astype(int)
    return np.unique(xy[:, 1] * f.cols + xy[:, 0])


@gives(3, out="out_path_accumulation_raster")
def OptimalPathAsRaster(in_destination_data, in_distance_accumulation_raster, in_back_direction_raster, destination_field=None, path_type="EACH_ZONE"):
    far, back = ras(in_distance_accumulation_raster), ras(in_back_direction_raster)
    f, a = back.frame, sample(far, back.frame)
    _, starts = _starts(in_destination_data, destination_field, a, f, _way(path_type, "EACH_ZONE"))
    count = np.zeros(f.rows * f.cols)
    for _, path in _walks("OptimalPathAsRaster", starts, a, back.nan(), back, f):
        count[_passed(path, f)] += 1
    return made(np.where(count > 0, count, np.nan).reshape(f.rows, f.cols), f, True)


# --- from cell to cell, as the older cost tools go


def _cost(name, in_source_data, in_cost_raster, maximum_distance, field, given):
    for v, plain in zip(given, (("1",), ("0",), ("0",), (), ("FROM_SOURCE",))):
        if blank(v) is not None and str(v).upper() not in plain and (not plain or not _is(v, plain[0])):
            cannot(name + " with a source multiplier, start cost, resistance rate, capacity or travel direction")
    cost = ras(in_cost_raster)
    value, f, _ = sources(in_source_data, None, [cost], field)
    v = masked(sample(cost, f), f)
    if (v <= 0).any():
        raise ExecuteError("%s: the cost raster has cells of 0 or less, where a path would cost nothing. Give them a small cost with Con first." % name)
    if not (~np.isnan(value) & ~np.isnan(v)).any():
        raise ExecuteError("ERROR 010151: No source cells on valid cost cells.")
    far, root, before = grids.cost_steps(~np.isnan(value), v, f.cx, f.cy, float(maximum_distance) if blank(maximum_distance) is not None else math.inf)
    # The neighbour that comes next, 1 for the right one and on clockwise to 8; 0 at a source.
    step = before - np.arange(before.size).reshape(before.shape)
    link = np.where(np.isnan(far), np.nan, 0.0)
    for k, (dr, dc) in enumerate(grids.STEPS):
        link[(before >= 0) & (step == dr * f.cols + dc)] = k + 1
    return value, f, far, root, link


def _is(v, plain):
    try:
        return float(v) == float(plain)
    except ValueError:
        return False


def _link(out, link, f):
    if blank(out) is not None:
        put(made(link, f, True, "U8"), out)


@gives(2, out="out_distance_raster")
def CostDistance(in_source_data, in_cost_raster, maximum_distance=None, out_backlink_raster=None, source_cost_multiplier=None, source_start_cost=None, source_resistance_rate=None, source_capacity=None, source_direction=None):
    _, f, far, _, link = _cost("CostDistance", in_source_data, in_cost_raster, maximum_distance, None, (source_cost_multiplier, source_start_cost, source_resistance_rate, source_capacity, source_direction))
    _link(out_backlink_raster, link, f)
    return made(far, f)


@gives(2, out="out_backlink_raster")
def CostBackLink(in_source_data, in_cost_raster, maximum_distance=None, out_distance_raster=None, source_cost_multiplier=None, source_start_cost=None, source_resistance_rate=None, source_capacity=None, source_direction=None):
    _, f, far, _, link = _cost("CostBackLink", in_source_data, in_cost_raster, maximum_distance, None, (source_cost_multiplier, source_start_cost, source_resistance_rate, source_capacity, source_direction))
    _keep(out_distance_raster, far, f)
    return made(link, f, True, "U8")


@gives(2, out="out_allocation_raster")
def CostAllocation(in_source_data, in_cost_raster, maximum_distance=None, in_value_raster=None, source_field=None, out_distance_raster=None, out_backlink_raster=None, source_cost_multiplier=None, source_start_cost=None,
                   source_resistance_rate=None, source_capacity=None, source_direction=None):
    value, f, far, root, link = _cost("CostAllocation", in_source_data, in_cost_raster, maximum_distance, source_field, (source_cost_multiplier, source_start_cost, source_resistance_rate, source_capacity, source_direction))
    if blank(in_value_raster) is not None:
        value = sample(ras(in_value_raster), f)
    _keep(out_distance_raster, far, f)
    _link(out_backlink_raster, link, f)
    return made(np.where(np.isnan(far), np.nan, value.ravel()[root]), f, True)


@gives(3)
def CostPath(in_destination_data, in_cost_distance_raster, in_cost_backlink_raster, path_type="EACH_CELL", destination_field=None, force_flow_direction_convention=None):
    far, back = ras(in_cost_distance_raster), ras(in_cost_backlink_raster)
    f, a = back.frame, sample(far, back.frame)
    _, starts = _starts(in_destination_data, destination_field, a, f, _way(path_type, "EACH_CELL"))
    out = np.zeros(f.rows * f.cols)
    # The end at the source is 1, the paths count from 3, and 2 is where some of them go together.
    for k, (_, path) in enumerate(_walks("CostPath", starts, a, back.nan(), back, f, True, agreed(force_flow_direction_convention, "FLOW_DIRECTION"))):
        at = _passed(path, f)
        out[at] = np.where(out[at] > 0, 2, k + 3)
        x, y = path[-1]
        out[int(y) * f.cols + int(x)] = 1
    return made(np.where(out > 0, out, np.nan).reshape(f.rows, f.cols), f, True)
