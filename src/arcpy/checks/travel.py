"""Checks of the distance tools against straight lines, small grids worked out by hand and another way to the same number."""
import itertools
import math

import arcpy
import numpy as np
import shapely
from arcpy import grids, raster as R
from arcpy.data import SpatialReference
from arcpy.sa import *  # noqa: F403
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import LineString, Point, box

CHECKS = []
N = np.nan
X, Y = 1_200_000, 480_000


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def put(name, values, cell=10):
    v = np.array(values, float)
    f = R.Frame(X, Y, cell, cell, *v.shape, SpatialReference(3005))
    R.put(R.made(v, f, (np.nan_to_num(v) % 1 == 0).all()), "project.gdb/" + name)


@check
def straight_to_the_nearest_source():
    """By trying every source for every cell."""
    rng = np.random.default_rng(3)
    v = np.full((23, 31), N)
    at = rng.choice(v.size, 9, replace=False)
    v.flat[at] = rng.integers(1, 6, 9)
    put("src", v)
    r, c = np.divmod(at, 31)
    y, x = np.indices(v.shape)
    d = np.hypot((y[..., None] - r) * 10, (x[..., None] - c) * 10)
    best = d.min(-1)
    got = EucAllocation("src", None, None, None, None, "far", "way").nan()
    ok("distance", np.allclose(arcpy.Raster("far").nan(), best, atol=1e-3) and np.allclose(EucDistance("src", 90).nan(), np.where(best > 90, N, best), atol=1e-3, equal_nan=True))
    ok("one of the nearest", all(got[i, j] in v.flat[at[d[i, j] < best[i, j] + 1e-6]] for i, j in np.ndindex(v.shape)))
    way = np.radians(arcpy.Raster("way").nan())
    there = np.rint(y - best / 10 * np.cos(way)).astype(int), np.rint(x + best / 10 * np.sin(way)).astype(int)
    ok("direction", not np.isnan(v[there]).any() and same(EucDirection("src").nan(), np.degrees(way)) and (arcpy.Raster("way").nan()[best == 0] == 0).all())
    put("east", [[1, N, N], [N, N, N]])
    ok("compass", same(EucDirection("east").nan(), [[0, 270, 270], [360, 315, 360 - math.degrees(math.atan2(2, 1))]]), EucDirection("east").nan())


@check
def cost_from_cell_to_cell():
    """A step costs the mean of its two cells, times the square root of 2 at corners."""
    q = math.sqrt(2)
    put("cost", [[1, 1, 4], [5, 2, 4], [5, N, 3]], 1)
    put("src", [[7, N, N], [N, N, N], [N, N, N]], 1)
    far = CostDistance("src", "cost", None, "link").nan()
    ok("cost", same(far, [[0, 1, 3.5], [3, 1.5 * q, 1 + 2.5 * q], [5 * q, N, 4 * q]]), far)
    ok("links", same(arcpy.Raster("link").nan(), [[0, 5, 5], [7, 6, 6], [8, N, 6]]), arcpy.Raster("link").nan())
    ok("allocation", same(CostAllocation("src", "cost").nan(), [[7, 7, 7], [7, 7, 7], [7, N, 7]]))
    ok("most", same(CostDistance("src", "cost", 3).nan(), [[0, 1, N], [3, 1.5 * q, N], [N, N, N]]))
    put("zero", [[1, 0]], 1)
    stops(lambda: CostDistance("src", "zero"), arcpy.ExecuteError, "cost")


@check
def cost_paths():
    put("cost", np.ones((5, 5)))
    put("src", [[N] * 5] * 4 + [[N, N, 1, N, N]])
    CostDistance("src", "cost").save("far")
    CostBackLink("src", "cost").save("link")
    put("to", [[4, N, N, N, 5], [N] * 5, [N] * 5, [N] * 5, [N] * 5])
    got = CostPath("to", "far", "link", "EACH_ZONE").nan()
    ok("ends", got[4, 2] == 1 and {got[0, 0], got[0, 4]} == {3, 4} and (got > 0).sum() == 7 and got[3, 2] == 2, got)
    put("fdir", [[4, 4, 4], [4, 8, 4], [1, 255, 16]])
    put("all", np.ones((3, 3)))
    put("two", [[1, 2, N], [N] * 3, [N] * 3])
    got = CostPath("two", "all", "fdir", "EACH_ZONE").nan()
    ok("flow directions", same(got, [[3, 4, N], [3, 4, N], [2, 1, N]]), got)
    got = OptimalPathAsRaster("two", "all", "fdir").nan()
    ok("how many paths", same(got, [[1, 1, N], [1, 1, N], [2, 2, N]]), got)
    OptimalPathAsLine("two", "all", "fdir", "lines")
    ok("as lines", [round(r[0], 6) for r in rows("lines", "SHAPE@LENGTH")] == [30, round(20 + 10 * math.sqrt(2), 6)], rows("lines", "SHAPE@LENGTH"))


@check
def allocation_by_cost():
    """Over even ground each cell goes to the nearest source, and with dearer ground to the one its path back leads to."""
    load("project.gdb/wells", [(Point(X + 55, Y + 55), {"name": "a", "no": 8}), (Point(X + 335, Y + 255), {"name": "b", "no": 9}), (Point(X + 85, Y + 355), {"name": "c", "no": 4})])
    rng = np.random.default_rng(1)
    cost = 1 + rng.random((40, 40)) * 3
    cost[18, 5:30] = N
    put("even", np.ones((40, 40)))
    put("cost", cost)
    got = DistanceAllocation("wells", None, None, "even").nan()
    want = EucAllocation(R.made(np.where(np.isnan(marks(40, 40)), N, marks(40, 40)), R.ras("even").frame, True)).nan()
    ok("even ground", (got != want).mean() < 0.01 and set(np.unique(got)) == {4, 8, 9}, (got != want).sum())
    got = DistanceAllocation("wells", None, None, "cost", None, None, None, None, "far", "back", "origin").nan()
    ok("the same distance", same(arcpy.Raster("far").nan(), DistanceAccumulation("wells", None, None, "cost").nan()))
    source = ~np.isnan(marks(40, 40))
    off = 0
    for r in range(0, 40, 3):
        for c in range(0, 40, 3):
            if not np.isnan(cost[r, c]):
                x, y = grids.trace_back(arcpy.Raster("back").nan(), arcpy.Raster("far").nan(), source, r, c, 10, 10)[-1]
                off += marks(40, 40)[int(y), int(x)] != got[r, c]
    ok("follows the way back", off <= 3, off)
    # Steps between neighbours only are never shorter than Esri's newer way, and at most 8 percent longer on even ground.
    a, b = CostDistance("wells", "even").nan(), DistanceAccumulation("wells", None, None, "even").nan()
    ok("the older tools go in steps", (a >= b - 1e-3).all() and (a <= b * 1.0824 + 1e-3).all())
    put("wall", np.where(np.arange(40)[:, None] == 20, 0, N) * np.where(np.arange(40) < 30, 1, N))
    far = DistanceAccumulation("wells", "wall", None, "even").nan()
    ok("barriers", np.isnan(far).sum() == 30 and far[21, 20] > b[21, 20] + 20 and far[5, 5] == b[5, 5], far[21])


def marks(rows_, cols):
    v = np.full((rows_, cols), N)
    v[34, 5], v[14, 33], v[4, 8] = 8, 9, 4
    return v


@check
def regions_are_joined_by_the_least_costly_network():
    """Against the cost from each region alone to all others, and the least network of those by trying every one of them."""
    rng = np.random.default_rng(6)
    cost = 1 + 4 * rng.random((60, 60)) ** 2
    cost[30, 8:50] = N
    zone = np.full((60, 60), N)
    for k, (r, c) in {3: (5, 5), 7: (8, 45), 9: (22, 22), 12: (45, 10), 15: (50, 48)}.items():
        zone[r:r + 6, c:c + 5] = k
    zone[50:52, 48:58] = 15
    put("cost", cost)
    put("zone", zone)
    OptimalRegionConnections("zone", "net", None, "cost", "every")
    net, every = (rows(p, "PATHID", "PATHCOST", "REGION1", "REGION2", "SHAPE@") for p in ("net", "every"))
    ids = [3, 7, 9, 12, 15]
    apart = {}
    for k in ids:
        far = DistanceAccumulation(R.made(np.where(zone == k, 1.0, N), R.ras("cost").frame, True), None, None, "cost").nan()
        apart.update({(k, q): np.nanmin(far[zone == q]) for q in ids})
    near = {(a, b): min(apart[a, b], apart[b, a]) for a, b in itertools.combinations(ids, 2)}
    joins = lambda ways: len({frozenset(g) for g in _groups(ids, ways)}) == 1
    best = min(sum(near[w] for w in ways) for ways in itertools.combinations(near, 4) if joins(ways))
    ok("four paths", len(net) == 4 and [r[0] for r in net] == [1, 2, 3, 4] and joins([(r[2], r[3]) for r in net]))
    ok("the least cost", abs(sum(r[1] for r in net) / best - 1) < 0.03, (sum(r[1] for r in net), best))
    ok("neighbours too", len(every) > 4 and {(r[2], r[3]) for r in net} <= {(r[2], r[3]) for r in every})
    for _, much, a, b, line in net:
        ok("%d to %d" % (a, b), abs(much / near[a, b] - 1) < 0.05, (much, near[a, b]))
        ends = [zone[int((R.ras("cost").frame.top - p.Y) / 10), int((p.X - X) / 10)] for p in (line.firstPoint, line.lastPoint)]
        ok("from the one to the other", ends == [a, b], ends)
    # Inside a region its paths meet in one place, so the lines are one piece; without that they stop at its edge.
    whole = shapely.union_all([shapely.from_wkt(r[4].WKT) for r in net])
    ok("one network", shapely.line_merge(whole).geom_type and len(shapely.get_parts(shapely.buffer(whole, 0.01))) == 1)
    OptimalRegionConnections("zone", "short", None, "cost", None, "PLANAR", "NO_CONNECTIONS")
    short = rows("short", "PATHCOST", "SHAPE@LENGTH")
    ok("at the edge", same([r[0] for r in short], [r[1] for r in net]) and sum(r[1] for r in short) < sum(r[4].length for r in net))


def _groups(ids, ways):
    group = {k: {k} for k in ids}
    for a, b in ways:
        group[a] |= group[b]
        for k in group[a]:
            group[k] = group[a]
    return group.values()


@check
def regions_on_even_ground():
    load("project.gdb/parks", [(box(X + x, Y + y, X + x + 100, Y + y + 100), {"name": "p", "no": 5}) for x, y in ((0, 0), (300, 0), (300, 500), (0, 500))])
    with arcpy.EnvManager(cellSize=10):
        OptimalRegionConnections("parks", "net")
        got = rows("net", "REGION1", "REGION2", "PATHCOST", "SHAPE@LENGTH")
        # From the middle of one edge cell to that of the other: a cell more than the gap.
        ok("straight", [tuple(r[:2]) for r in got] in ([(1, 2), (1, 4), (3, 4)], [(1, 2), (2, 3), (3, 4)]) and same(sorted(r[2] for r in got), [210, 210, 410]), got)
        load("project.gdb/river", [(box(X + 190, Y - 1000, X + 220, Y + 300), {"no": 1})])
        with arcpy.EnvManager(extent=arcpy.Extent(X, Y, X + 400, Y + 600)):
            OptimalRegionConnections("parks", "round", "river")
            ok("round a barrier", [tuple(r) for r in rows("round", "REGION1", "REGION2")] == [(1, 4), (2, 3), (3, 4)], rows("round", "REGION1", "REGION2", "PATHCOST"))
        load("project.gdb/wall", [(box(X + 150, Y - 100, X + 180, Y + 700), {"no": 1})])
        OptimalRegionConnections("parks", "apart", "wall")
        ok("two networks", len(rows("apart", "REGION1")) == 2 and "2 networks" in arcpy.GetMessages(1), arcpy.GetMessages(1))
    put("free", np.zeros((60, 40)))
    stops(lambda: CostConnectivity("parks", "free", "older"), arcpy.ExecuteError, "cells of 0")
