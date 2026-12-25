"""Checks of the tools that follow water, against small grids worked out by hand and walks from cell to cell."""
import math
import random

import arcpy
import numpy as np
from arcpy import env, grids, raster as R
from arcpy.data import SpatialReference
from arcpy.sa import *  # noqa: F403
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import Point

CHECKS = []
N = np.nan
STEP = {1: (0, 1), 2: (1, 1), 4: (1, 0), 8: (1, -1), 16: (0, -1), 32: (-1, -1), 64: (-1, 0), 128: (-1, 1)}


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def put(name, values, cell=10):
    R.load("project.gdb/" + name, (np.array(values, float), 1_200_000, 480_000, cell), 3005)


# Two streams meet in the middle and leave at the bottom; a third joins further down.
#   0 1 2 3 4
CODES = [[4, 0, 0, 0, 4],
         [2, 0, 0, 0, 8],
         [0, 2, 0, 8, 0],
         [0, 0, 4, 0, 4],
         [0, 0, 4, 8, 16],
         [0, 0, 4, 0, 0]]
CODES[3][4], CODES[4][4], CODES[4][3] = 4, 16, 8


@check
def flow_length_by_hand():
    d = math.sqrt(200)
    put("dir", [[N if not x else x for x in r] for r in CODES])
    down = FlowLength("dir").nan()
    # (0,0) down, right-down, right-down, down, down to the last cell; the way out of the raster does not count.
    ok("downstream", abs(down[0, 0] - (10 + 2 * d + 20)) < 1e-4 and down[5, 2] == 0 and abs(down[3, 4] - (20 + d)) < 1e-4, down)
    up = FlowLength("dir", "UPSTREAM").nan()
    ok("upstream", up[0, 0] == 0 and abs(up[3, 2] - (10 + 2 * d)) < 1e-4 and abs(up[5, 2] - (30 + 2 * d)) < 1e-4, up)
    put("w", np.arange(1, 31).reshape(6, 5))
    # Each step costs its length times the mean of its two cells: 1-6, 6-12, 12-18, 18-23, 23-28.
    got = FlowLength("dir", "DOWNSTREAM", "w").nan()[0, 0]
    ok("weight", abs(got - (10 * 3.5 + d * 9 + d * 15 + 10 * 20.5 + 10 * 25.5)) < 1e-3, got)


@check
def streams_by_hand():
    put("dir", [[N if not x else x for x in r] for r in CODES])
    put("stream", [[1 if x else N for x in r] for r in CODES])
    ok("Strahler", same(StreamOrder("stream", "dir").nan(), [[1, N, N, N, 1], [1, N, N, N, 1], [N, 1, N, 1, N], [N, N, 2, N, 1], [N, N, 2, 1, 1], [N, N, 2, N, N]]), StreamOrder("stream", "dir").nan())
    ok("Shreve", same(StreamOrder("stream", "dir", "SHREVE").nan()[3:, 2], [2, 2, 3]))
    link = StreamLink("stream", "dir").nan()
    groups = {tuple(map(tuple, np.argwhere(link == k))) for k in np.unique(link[~np.isnan(link)])}
    ok("links", groups == {((0, 0), (1, 0), (2, 1)), ((0, 4), (1, 4), (2, 3)), ((3, 2), (4, 2)), ((3, 4), (4, 3), (4, 4)), ((5, 2),)}, link)
    StreamLink("stream", "dir").save("link")
    StreamToFeature("link", "dir", "lines", "NO_SIMPLIFY")
    got = rows("lines", "arcid", "grid_code", "from_node", "to_node", "SHAPE@LENGTH")
    ok("lines", len(got) == 4 and all(r[1] == link[tuple(at)] for r, at in zip(got, [(0, 0), (0, 4), (3, 2), (3, 4)])), got)
    ok("nodes", got[0][3] == got[1][3] == got[2][2] and got[2][3] == got[3][3] and abs(got[0][4] - 10 - 2 * math.sqrt(200)) < 1e-6, got)
    first = [r[0].firstPoint for r in arcpy.da.SearchCursor("lines", ["SHAPE@"])]
    ok("downstream", all(p.Y > r[0].lastPoint.Y for p, r in zip(first, arcpy.da.SearchCursor("lines", ["SHAPE@"]))))


@check
def pour_points():
    put("dir", [[N if not x else x for x in r] for r in CODES])
    X, Y = 1_200_000, 480_000
    load("project.gdb/pour", [(Point(X + 25, Y + 5), {"name": "low", "code": 7.9}), (Point(X + 5, Y + 45), {"name": "high", "code": 3.0})])
    ok("the first field of numbers, cut to whole", same(Watershed("dir", "pour").nan(), [[3, N, N, N, 7], [3, N, N, N, 7], [N, 7, N, 7, N], [N, N, 7, N, 7], [N, N, 7, 7, 7], [N, N, 7, N, N]]), Watershed("dir", "pour").nan())
    stops(lambda: Watershed("dir", "pour", "name"), arcpy.ExecuteError, "numbers")
    load("project.gdb/bare", [(Point(X + 25, Y + 5), {"name": "low"}), (Point(X + 5, Y + 45), {"name": "high"})])
    ok("else the number of the row", set(np.unique(Watershed("dir", "bare").nan())[:2]) == {1, 2})
    put("flow", [[9, 1, 1, 1, 1], [1, 1, 8, 1, 1], [1, 5, 1, 1, 1], [1, 1, 1, 1, 1], [1, 1, 1, 6, 1], [1, 1, 1, 1, 1]])
    load("project.gdb/one", [(Point(X + 15, Y + 35), {"code": 4})])  # row 2, column 1
    where = lambda reach: tuple(map(int, np.argwhere(~np.isnan(SnapPourPoint("one", "flow", reach, "code").nan()))[0]))
    ok("snapped", where(0) == where(9) == where(10) == (2, 1) and where(15) == (1, 2) and where(23) == (0, 0), (where(0), where(10), where(15), where(23)))
    put("two", [[N, N, N, N, N], [N, N, N, N, N], [N, 2, 3, N, N], [N] * 5, [N] * 5, [N] * 5])
    got = SnapPourPoint("two", "flow", 15).nan()
    ok("the last of two stays", np.argwhere(~np.isnan(got)).tolist() == [[1, 2]] and got[1, 2] == 3, got)


def walk(code, r, c):
    """Every cell from here to the end of its path."""
    path = [(r, c)]
    while int(code[r, c]) in STEP:
        dr, dc = STEP[int(code[r, c])]
        r, c = r + dr, c + dc
        if not (0 <= r < code.shape[0] and 0 <= c < code.shape[1]) or not code[r, c]:
            break
        path.append((r, c))
    return path


@check
def the_same_as_walking():
    """On rough ground with holes, every tool gives what following each cell's water one step at a time gives."""
    rng = np.random.default_rng(4)
    z = np.add.outer(np.arange(40) * 0.4, np.abs(np.arange(55) - 25) * 0.2) + rng.random((40, 55)) * 4
    z[10:14, 20:24] = N
    z = grids.fill(z)
    code = grids.flow_direction(z, 10, 10)
    put("dir", np.where(code == 0, N, code))
    w = rng.random(z.shape).astype(np.float32)
    put("w", w)
    paths = {(r, c): walk(code, r, c) for r in range(40) for c in range(55) if code[r, c]}
    step = lambda a, b: 10 * math.hypot(a[0] - b[0], a[1] - b[1])
    down, cost, up = np.full(z.shape, N), np.full(z.shape, N), np.where(code == 0, N, 0.0)
    for at, path in paths.items():
        far = [0]
        for a, b in zip(path, path[1:]):
            far.append(far[-1] + step(a, b))
        down[at] = far[-1]
        cost[at] = sum(step(a, b) * (w[a] + w[b]) / 2 for a, b in zip(path, path[1:]))
        for f, b in zip(far, path):
            up[b] = max(up[b], f)
    ok("downstream", np.allclose(FlowLength("dir").nan(), down, atol=1e-2, equal_nan=True))
    ok("weighted", np.allclose(FlowLength("dir", "DOWNSTREAM", "w").nan(), cost, atol=1e-2, equal_nan=True))
    ok("upstream", np.allclose(FlowLength("dir", "UPSTREAM").nan(), up, atol=1e-2, equal_nan=True))
    basin = Basin("dir").nan()
    ends = {at: path[-1] for at, path in paths.items()}
    ok("basins", len({(ends[at], basin[at]) for at in ends}) == len(set(ends.values())) == len(np.unique(basin[code > 0])) and np.isnan(basin[code == 0]).all())
    on = FlowAccumulation("dir").nan() > 8
    put("stream", np.where(on, 1, N))
    into = {at: [] for at in ends}
    for at, path in paths.items():
        if on[at] and len(path) > 1:
            into[path[1]].append(at)
    strahler, shreve = {}, {}
    for at in sorted((a for a in ends if on[a]), key=lambda a: up[a]):
        s = sorted((strahler[b] for b in into[at]), reverse=True)
        strahler[at] = 1 if not s else s[0] + (len(s) > 1 and s[1] == s[0])
        shreve[at] = sum(shreve[b] for b in into[at]) or 1
    a, b = StreamOrder("stream", "dir").nan(), StreamOrder("stream", "dir", "SHREVE").nan()
    ok("Strahler", max(strahler.values()) > 2 and all(a[at] == v for at, v in strahler.items()) and (~np.isnan(a)).sum() == len(strahler))
    ok("Shreve", all(b[at] == v for at, v in shreve.items()))
    seeds = random.Random(2).sample(sorted(ends), 12)
    pour = np.full(z.shape, N)
    for k, at in enumerate(seeds):
        pour[at] = k + 1
    put("pour", pour)
    want = {at: next((pour[b] for b in path if not np.isnan(pour[b])), N) for at, path in paths.items()}
    got = Watershed("dir", "pour").nan()
    ok("watershed", all(got[at] == v or np.isnan(v) and np.isnan(got[at]) for at, v in want.items()))
