"""Checks of the distance tools against straight lines, small grids worked out by hand and another way to the same number."""
import math

import arcpy
import numpy as np
from arcpy import grids, raster as R
from arcpy.data import SpatialReference
from arcpy.sa import *  # noqa: F403
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import LineString, Point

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
