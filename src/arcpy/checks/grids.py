"""Checks of the grid methods against answers worked out another way: by hand, a plain search, shapely or GDAL's outlines."""
import heapq
import math
from collections import Counter

import numpy as np
import shapely
from arcpy import grids as G

CHECKS, COUNT, N = [], [0], np.nan
R, C = np.mgrid[0:6, 0:7]
PLANE = 100 + 3.0 * C - 4.0 * R  # over 10 m, up 3 to the east and down 4 to the south


def check(f):
    CHECKS.append(f)
    return f


def ok(name, good, got=""):
    COUNT[0] += 1
    assert good, "%s %s" % (name, got)


def near(a, b, t=1e-4):
    return abs(a - b) <= t


@check
def slope_and_aspect():
    ok("a slope worked by hand", near(G.slope(np.array([[50, 45, 50], [30, 30, 30], [8, 10, 10.]]), 5, 5)[1, 1], math.degrees(math.atan(math.hypot(3.8, .05)))))
    ok("the outer ring is NoData", np.isnan(G.slope(PLANE, 10, 10)).sum() == 22)
    ok("a plane of 50 %", np.allclose(G.slope(PLANE, 10, 10, True)[1:-1, 1:-1], 50))
    ok("which faces 216.87", np.allclose(G.aspect(PLANE)[1:-1, 1:-1], 180 + math.degrees(math.atan2(3, 4))))
    for name, z, bearing in (("north", 4. * R, 0), ("east", -4. * C, 90), ("south", -4. * R, 180), ("west", 4. * C, 270)):
        ok("facing " + name, np.allclose(G.aspect(z)[2, 2] % 360, bearing))
    ok("flat is -1", G.aspect(np.ones((3, 3)))[1, 1] == -1)
    z = PLANE.copy()
    z[0, 0] = N
    p = PLANE
    x, y = (p[0, 2] + 2 * p[1, 2] + p[2, 2]) - (2 * p[1, 0] + p[2, 0]) * 4 / 3, (p[2, 0] + 2 * p[2, 1] + p[2, 2]) - (2 * p[0, 1] + p[0, 2]) * 4 / 3
    ok("one neighbour without data", near(G.slope(z, 10, 10, True)[1, 1], 100 * math.hypot(x / 80, y / 80), 1e-3))
    z[0, 1] = N
    ok("two of them", np.isnan(G.slope(z, 10, 10)[1, 1]))
    r, c = np.mgrid[0:41, 0:41]
    cone = 100 - np.hypot(r - 20, c - 20)
    s, a = G.slope(cone, 1, 1), G.aspect(cone)
    ok("a cone is 45 degrees steep", near(s[10, 10], 45, .2) and near(s[20, 8], 45, .2))
    ok("and faces outwards", near(a[10, 30], 45, .01) and near(a[30, 30], 135, .01) and near(a[30, 10], 225, .01) and near(a[10, 10], 315, .01))


@check
def light():
    ok("on flat ground", G.hillshade(np.ones((3, 3)), 1, 1)[1, 1] == 180)
    normal = np.array([-.3, -.4, 1]) / math.sqrt(1.25)
    high = math.radians(45)
    sun = np.array([math.sin(math.radians(315)) * math.cos(high), math.cos(math.radians(315)) * math.cos(high), math.sin(high)])
    ok("on a slope", G.hillshade(PLANE, 10, 10)[2, 2] == math.floor(255 * max(0, normal @ sun) + .5))


def flood(z):
    """Sinks filled with a plain queue, from the edge inwards."""
    out, queue, seen = np.full(z.shape, N), [], np.isnan(z)
    rows, cols = z.shape
    for r in range(rows):
        for c in range(cols):
            if not seen[r, c] and any(not (0 <= r + i < rows and 0 <= c + j < cols) or np.isnan(z[r + i, c + j]) for i, j in G.STEPS):
                heapq.heappush(queue, (z[r, c], r, c))
    for _, r, c in queue:
        seen[r, c] = True
    while queue:
        v, r, c = heapq.heappop(queue)
        out[r, c] = v
        for i, j in G.STEPS:
            a, b = r + i, c + j
            if 0 <= a < rows and 0 <= b < cols and not seen[a, b]:
                seen[a, b] = True
                heapq.heappush(queue, (max(v, z[a, b]), a, b))
    return out


@check
def flow():
    chance = np.random.default_rng(1)
    good = True
    for t in range(60):
        z = chance.integers(0, 9 if t % 2 else 1000, (chance.integers(3, 25), chance.integers(3, 25))).astype(float)
        if t % 3 == 0:
            z[chance.random(z.shape) < .08] = N
        good &= np.array_equal(G.fill(z), flood(z), equal_nan=True)
    ok("Fill is the plain search, on 60 random grids", good)
    r, c = np.mgrid[0:6, 0:5]
    valley = 10 * abs(c - 2) + (6 - r) * 1.0
    d = G.flow_direction(valley, 1, 1)
    ok("a valley runs south", (d[:, 2] == 4).all())
    ok("and collects the 29 other cells", G.flow_accumulation(d)[-1, 2] == 29)
    down = G.flow_distance(d, c == 2, valley, 1, 1, True)
    ok("height above the stream", near(down[2, 1], valley[2, 1] - valley[3, 2]) or near(down[2, 1], valley[2, 1] - valley[2, 2]))
    z = G.fill(chance.random((60, 70)) * 20)
    d = G.flow_direction(z, 10, 10)
    acc, to = G.flow_accumulation(d), G.downstream(d)
    ok("no water is lost", near(np.sum((acc.ravel() + 1)[to < 0]), z.size))
    ok("each cell has one direction", np.isin(d, [1 << k for k in range(8)]).all())
    count = np.zeros(to.size)
    for i in range(to.size):
        j = to[i]
        while j >= 0:
            count[j] += 1
            j = to[j]
    ok("accumulation is following each cell down", np.array_equal(acc.ravel(), count))
    ok("never uphill", (z.ravel()[to[to >= 0]] <= z.ravel()[to >= 0]).all())


@check
def polygons_and_lines_on_cells():
    chance = np.random.default_rng(2)
    x, y = np.meshgrid(2 + 1.5 * (np.arange(16) + .5), 18 - (np.arange(14) + .5))
    boxes = shapely.box(x - .75, y - .5, x + .75, y + .5)
    for _ in range(30):
        p = shapely.Polygon(chance.random((12, 2)) * [30, 20]).buffer(0)
        inside, share = np.zeros((14, 16), bool), np.zeros((14, 16))
        inside[G.cells_by_centre(p, 2, 18, 1.5, 1.0, 14, 16)] = True
        r, c, a = G.coverage(p, 2, 18, 1.5, 1.0, 14, 16)
        share[r:r + a.shape[0], c:c + a.shape[1]] = a
        ok("centres as in shapely", np.array_equal(inside, shapely.contains_xy(p, x, y)))
        ok("shares as in shapely", np.allclose(share, shapely.area(shapely.intersection(p, boxes)) / 1.5, atol=1e-9))
    line, got = shapely.LineString(chance.random((9, 2)) * [30, 20]), np.zeros((14, 16))
    r, c, length = G.lengths(line, 2, 18, 1.5, 1.0, 14, 16)
    got[r, c] = length
    ok("line lengths as in shapely", np.allclose(got, shapely.length(shapely.intersection(line, boxes))))


@check
def outlines_of_cells():
    from rasterio.features import shapes
    from rasterio.transform import from_origin
    chance = np.random.default_rng(3)
    for _ in range(25):
        v = chance.integers(-1, 3, (chance.integers(1, 30), chance.integers(1, 30)))
        values, polygons = G.polygons(v, 100, 500, 2, 3)
        theirs = [(int(k), shapely.geometry.shape(g)) for g, k in shapes(v.astype("int32"), v >= 0, 4, from_origin(100, 500, 2, 3))]
        about = lambda pairs: sorted((int(k), round(p.area, 6), round(p.length, 6)) for k, p in pairs)  # noqa: E731
        ok("as GDAL's", about(zip(values, polygons)) == about(theirs))
        ok("valid, over the same cells", all(map(shapely.is_valid, polygons)) and all(
            shapely.union_all([p for q, p in zip(values, polygons) if q == k]).equals(shapely.union_all([p.buffer(0) for q, p in theirs if q == k])) for k in set(values)))


@check
def contours():
    chance = np.random.default_rng(4)
    lines = G.contours(PLANE, 0, 60, 10, 10, [100.0, 103.0])
    ok("a plane has one straight line a level", len(lines) == 2 and all(near(100 + 3 * (x / 10 - .5) - 4 * ((60 - y) / 10 - .5), k, 1e-6) for k, g in lines for x, y in g.coords))
    r, c = np.mgrid[0:61, 0:61]
    lines = G.contours(100 - np.hypot(r - 30, c - 30), 0, 61, 1, 1, [80.0])
    ok("a cone has a ring", len(lines) == 1 and lines[0][1].is_ring and near(lines[0][1].length, 40 * math.pi, .3))
    edge = lambda x, y, n: min(abs(x - .5), abs(x - n + .5), abs(y - .5), abs(y - n + .5)) < 1e-9  # noqa: E731
    lines = G.contours(chance.random((40, 40)), 0, 40, 1, 1, [.5])
    ok("lines close or end at the edge", all(g.is_ring or edge(*g.coords[0], 40) and edge(*g.coords[-1], 40) for _, g in lines))
    lines = G.contours(chance.integers(0, 4, (30, 30)).astype(float), 0, 30, 1, 1, [2.0])
    ends = Counter((round(x, 9), round(y, 9)) for _, g in lines if not g.is_ring for x, y in (g.coords[0], g.coords[-1]))
    ok("also where cells lie on the level", all(k % 2 == 0 or edge(x, y, 30) for (x, y), k in ends.items()))


def spread(source, cost, cx, cy):
    """The cost of the way, by passing over the whole grid until nothing changes."""
    f = np.where(source, 0, np.inf)
    for _ in range(400):
        p, g = np.pad(f, 1, constant_values=np.inf), f.copy()
        at = lambda i, j: p[1 + i:p.shape[0] - 1 + i, 1 + j:p.shape[1] - 1 + j]  # noqa: E731
        for i, j in G.STEPS:
            g = np.minimum(g, at(i, j) + cost * math.hypot(i * cy, j * cx))
        for side in ((0, 1), (0, -1)):
            for up in ((1, 0), (-1, 0)):
                a, b = at(*side), at(*up)
                with np.errstate(all="ignore"):
                    k, m = 1 / cx ** 2 + 1 / cy ** 2, a / cx ** 2 + b / cy ** 2
                    root = m * m - k * (a * a / cx ** 2 + b * b / cy ** 2 - cost ** 2)
                    u = (m + np.sqrt(root)) / k
                    g = np.fmin(g, np.where((root >= 0) & (u >= a) & (u >= b), u, np.inf))
        g = np.where(source, 0, g)
        if np.allclose(g, f):
            break
        f = g
    return g


@check
def distance():
    r, c = np.mgrid[0:61, 0:61]
    source, even = np.zeros((61, 61), bool), np.hypot(r - 30, c - 30)
    source[30, 30] = True
    f, back = G.accumulate(source, np.ones((61, 61)), 1, 1)
    ok("exact along the axes", near(f[30, 60], 30) and near(f[0, 30], 30))
    ok("and the diagonals", near(f[0, 0], 30 * math.sqrt(2), 1e-6))
    ok("never short, at most 6 % over", (f >= even - 1e-9).all() and (f / np.maximum(even, 1)).max() < 1.06)
    ok("twice the cost", np.allclose(G.accumulate(source, np.full((61, 61), 2.), 1, 1)[0], 2 * f))
    ok("the way back", near(back[30, 40], 270) and near(back[30, 20], 90) and near(back[20, 30], 180) and near(back[40, 30], 360) and back[30, 30] == 0)
    wall = np.ones((61, 61))
    wall[10:51, 40] = N
    f, _ = G.accumulate(source, wall, 1, 1)
    ok("round a wall", np.isnan(f[30, 40]) and near(f[30, 50], 2 * math.hypot(21, 10), 1.6))
    cost, source = np.random.default_rng(5).random((25, 30)) * 9 + 1, np.zeros((25, 30), bool)
    source[3, 4] = source[20, 25] = True
    f, back = G.accumulate(source, cost, 2, 3)
    ok("by a random cost", np.allclose(f, spread(source, cost, 2, 3)))
    ways = [G.trace_back(back, f, source, r, c, 2, 3) for r in range(0, 25, 4) for c in range(0, 30, 5)]
    ok("each way ends at a source", all(w and w[-1] in ((4., 3.), (25., 20.)) for w in ways))


def seen(z, ox, oy, height):
    """Sight to each cell on its own, along the line to it."""
    out = np.zeros(z.shape, bool)
    for r in range(z.shape[0]):
        for c in range(z.shape[1]):
            dx, dy = c - ox, r - oy
            steps, good = max(abs(dx), abs(dy)), True
            for k in range(1, int(steps)):
                x, y = ox + dx * k / steps, oy + dy * k / steps
                i, j = int(math.floor(y + 1e-9)), int(math.floor(x + 1e-9))
                fx, fy = x - j, y - i
                h = z[i, j] * (1 - fx) * (1 - fy) + (z[i, j + 1] * fx * (1 - fy) if fx > 1e-9 else 0) + (z[i + 1, j] * (1 - fx) * fy if fy > 1e-9 else 0)
                if (h - height) / math.hypot(x - ox, y - oy) > (z[r, c] - height) / math.hypot(dx, dy) + 1e-12:
                    good = False
                    break
            out[r, c] = good
    return out


@check
def sight():
    z = np.zeros((21, 21))
    z[10, 14] = 5
    ok("nothing behind a post", not G.sight(z, 1, 1, 10, 10, 2.0)[10, 15:].any())
    # The post stands 4 away and 3 above the eye, so what is 10 away has to reach 7.5 above it.
    z[10, 20] = 9.4
    ok("a tower of 9.4 m stays hidden", not G.sight(z, 1, 1, 10, 10, 2.0)[10, 20])
    z[10, 20] = 9.6
    ok("one of 9.6 m does not", G.sight(z, 1, 1, 10, 10, 2.0)[10, 20])
    z = np.random.default_rng(6).random((25, 31)) * 3
    ok("random ground, cell by cell", np.array_equal(G.sight(z, 1, 1, 12, 9, z[9, 12] + 1), seen(z, 12, 9, z[9, 12] + 1)))


@check
def density_and_neighbours():
    line = shapely.LineString([(0, 50), (100, 50)])
    d = G.line_density(np.array([line]), [1], 0, 100, 10, 10, 10, 10, 20)
    ok("the chord over the circle", near(d[4, 5], 2 * math.sqrt(400 - 25) / (math.pi * 400), 1e-9))
    ok("out of reach", np.isnan(d[0, 0]))
    ok("as in shapely", np.allclose(np.nan_to_num(d), [[line.intersection(shapely.Point(5 + 10 * c, 95 - 10 * r).buffer(20, 256)).length / (math.pi * 400) for c in range(10)] for r in range(10)], rtol=1e-3, atol=1e-6))
    z = np.random.default_rng(7).integers(0, 9, (9, 8)).astype(float)
    z[4, 4] = N
    p = np.pad(z, 3, constant_values=N)
    ok("a mean of 3 by 3", np.allclose(G.focal(z, np.ones((3, 3), bool), (1, 1), "MEAN"), [[np.nanmean(p[r + 2:r + 5, c + 2:c + 5]) for c in range(8)] for r in range(9)]))
    ok("a median of 4 by 4", np.allclose(G.focal(z, np.ones((4, 4), bool), (1, 1), "MEDIAN"), [[np.nanmedian(p[r + 2:r + 6, c + 2:c + 6]) for c in range(8)] for r in range(9)]))
