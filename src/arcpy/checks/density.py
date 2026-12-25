"""Checks of the density and interpolation tools, against the same sums written out for every cell and point."""
import math

import numpy as np
from shapely.geometry import LineString, Point

import arcpy
from arcpy.sa import Idw, KernelDensity, LineDensity, NbrAnnulus, NbrCircle, NbrRectangle, PointDensity, RadiusFixed, RadiusVariable
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, same
from travel import X, Y

CHECKS = []


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def scattered(n=80, seed=4):
    some = np.random.default_rng(seed)
    xy = np.column_stack([some.uniform(0, 1000, n), some.uniform(0, 600, n)])
    w = some.integers(1, 9, n).astype(float)
    load("project.gdb/dots", [(Point(X + x, Y + y), {"v": float(k), "name": "a"}) for (x, y), k in zip(xy, w)])
    r = PointDensity("dots", None, 10)
    f = r.frame
    gx, gy = f.x - X + (np.arange(f.cols) + 0.5) * f.cx, f.top - Y - (np.arange(f.rows) + 0.5) * f.cy
    return xy, w, gx[None, :, None] - xy[:, 0], gy[:, None, None] - xy[:, 1]


@check
def kernels_of_points():
    xy, w, dx, dy = scattered()
    d = np.sqrt(dx ** 2 + dy ** 2)
    for radius in (15, 130, 900):
        k = np.where(d < radius, 3 / math.pi * (1 - (d / radius) ** 2) ** 2, 0) / radius ** 2 * 1e6
        ok("radius %d" % radius, same(KernelDensity("dots", "NONE", 10, radius).nan(), k.sum(2), 1e-9))
        ok("weighted %d" % radius, same(KernelDensity("dots", "v", 10, radius).nan(), (k * w).sum(2), 1e-9))
    e = KernelDensity("dots", None, 10, 60, "HECTARES", "EXPECTED_COUNTS").nan()
    ok("counts add up", abs(e.sum() - 80) < 4, e.sum())
    # The rule for the radius, by hand from Esri's formulas.
    for field, k in ((None, np.ones(80)), ("v", w)):
        away = np.hypot(*(xy - np.average(xy, axis=0, weights=k)).T)
        each = np.repeat(away, k.astype(int))
        r = 0.9 * min(math.sqrt((each ** 2).mean()), math.sqrt(1 / math.log(2)) * np.median(each)) * len(each) ** -0.2
        ok("default radius", same(KernelDensity("dots", field, 10).nan(), KernelDensity("dots", field, 10, r).nan(), 1e-9))
    stops(lambda: KernelDensity("dots", None, 10, 50, "FURLONGS"), arcpy.ExecuteError, "000800")


@check
def kernels_of_lines():
    line = np.array([[100, 100], [400, 300], [420, 300]], float)
    load("project.gdb/way", [(LineString(line + [X, Y]), {"v": 2.0})])
    with arcpy.EnvManager(extent=arcpy.Extent(X, Y, X + 600, Y + 500)):
        got = KernelDensity("way", "v", 20, 90)
        plain = LineDensity("way", None, 20, 90).nan()
    f = got.frame
    gx, gy = np.meshgrid(f.x - X + (np.arange(f.cols) + 0.5) * 20, f.top - Y - (np.arange(f.rows) + 0.5) * 20)
    want = np.zeros(gx.shape)
    for a, b in zip(line, line[1:]):
        n = 20000
        for x, y in a + (b - a) * ((np.arange(0, n, 20) + 10) / n)[:, None]:
            q = 1 - ((gx - x) ** 2 + (gy - y) ** 2) / 90 ** 2
            want += np.where(q > 0, q, 0) ** 2 * 3 / (math.pi * 90 ** 2) * math.dist(a, b) / 1000
    ok("the kernel along a line", same(got.nan(), want * 2 * 1000, 0.02), np.nanmax(np.abs(got.nan() - want * 2000)))
    ok("its volume is the length", abs(got.nan().sum() * 400 / 1000 / 2 - (math.hypot(300, 200) + 20)) < 1, got.nan().sum())
    ok("plain", np.nanmax(plain) < 2 * 90 / (math.pi * 90 ** 2) * 1000 * 1.2)


@check
def densities_of_points():
    xy, w, dx, dy = scattered()
    d = np.hypot(dx, dy)

    def want(inside, area, k=1):
        n = inside.sum(2)
        return np.where(n > 0, (inside * k).sum(2) / area, np.nan)

    ok("circle", same(PointDensity("dots", None, 10, NbrCircle(75, "MAP"), "SQUARE_METERS").nan(), want(d <= 75, math.pi * 75 ** 2), 1e-12))
    ok("by weight", same(PointDensity("dots", "v", 10, "Circle 6 CELL", "SQUARE_KILOMETERS").nan(), want(d <= 60, math.pi * 3600 / 1e6, w), 1e-9))
    # The outermost points lie on the edge of a cell, so just at the edge of a rectangle too.
    ok("rectangle", same(PointDensity("dots", None, 10, NbrRectangle(9, 5, "CELL"), "SQUARE_METERS").nan(), want((abs(dx) < 45 + 1e-6) & (abs(dy) < 25 + 1e-6), 4500), 1e-12))
    ok("ring", same(PointDensity("dots", None, 10, NbrAnnulus(50, 100, "MAP"), "SQUARE_METERS").nan(), want((d <= 100) & (d > 50), math.pi * 7500), 1e-12))


@check
def by_inverse_distance():
    xy, w, dx, dy = scattered()
    d = np.hypot(dx, dy)

    def want(use, power=2):
        k = np.where(use, 1 / d ** power, 0)
        with np.errstate(invalid="ignore"):
            return (k * w).sum(2) / k.sum(2)

    rank = np.argsort(np.argsort(d, 2), 2)
    ok("twelve nearest", same(Idw("dots", "v", 10).nan(), want(rank < 12), 1e-9))
    ok("within reach", same(Idw("dots", "v", 10, 3, RadiusVariable(5, 60)).nan(), want((rank < 5) & (d <= 60), 3), 1e-9))
    ok("a fixed circle", same(Idw("dots", "v", 10, 2, RadiusFixed(80)).nan(), want(d <= 80), 1e-9))
    ok("at least three", same(Idw("dots", "v", 10, 2, "FIXED 80 3").nan(), want((d <= 80) | (rank < 3)), 1e-9))
    load("project.gdb/two", [(Point(X + 5, Y + 5), {"v": 10.0}), (Point(X + 35, Y + 35), {"v": 20.0})])
    with arcpy.EnvManager(extent=arcpy.Extent(X, Y, X + 40, Y + 40)):
        e = Idw("two", "v", 10).nan()
    ok("on the points", same([e[3, 0], e[0, 3]], [10, 20]) and same(e[0, 0], 15))
    stops(lambda: Idw("dots", "name", 10), arcpy.ExecuteError, "000728")
