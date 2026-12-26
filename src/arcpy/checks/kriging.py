"""Checks of Kriging, against the equations written out for one cell at a time, and surfaces whose answer is known."""
import math

import numpy as np
from shapely.geometry import Point

import arcpy
from arcpy.kriging import SHAPES, fitted, semivariances
from arcpy.sa import Kriging, KrigingModelOrdinary, KrigingModelUniversal, RadiusFixed, RadiusVariable
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, same
from travel import X, Y

CHECKS = []


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def points(z=None, n=70, seed=3):
    """Points over 1000 by 600, with heights of a function, or of hills and noise."""
    some = np.random.default_rng(seed)
    x, y = some.uniform(0, 1000, n), some.uniform(0, 600, n)
    v = z(x, y) if z else 50 + 12 * np.sin(x / 140) * np.cos(y / 110) + some.normal(0, 1, n)
    load("project.gdb/wells", [(Point(X + a, Y + b), {"v": float(c), "name": "a"}) for a, b, c in zip(x, y, v)])
    return np.column_stack([x, y]), v


def centres(r):
    f = r.frame
    return np.stack(np.meshgrid(f.x - X + (np.arange(f.cols) + 0.5) * f.cx, f.top - Y - (np.arange(f.rows) + 0.5) * f.cy), -1)


def by_hand(xy, z, at, gamma, near, many, degree=0):
    """One cell: its points, the matrix, the value and the variance."""
    away = np.hypot(*(xy - at).T)
    use = np.argsort(away)[:many]
    use = use[away[use] <= near]
    n, some = len(use), xy[use] / 1000
    trend = lambda p: [1, *([p[0], p[1]] if degree else []), *([p[0] ** 2, p[0] * p[1], p[1] ** 2] if degree > 1 else [])]
    t = np.array([trend(p) for p in some]).reshape(n, -1)
    a = np.zeros((n + t.shape[1],) * 2)
    for i in range(n):
        for j in range(n):
            a[i, j] = gamma(math.dist(xy[use[i]], xy[use[j]]))
    a[:n, n:], a[n:, :n] = t, t.T
    b = np.array([*(gamma(d) for d in away[use]), *trend(at / 1000)])
    w = np.linalg.solve(a, b)
    return w[:n] @ z[use], w @ b


@check
def every_model_solves_its_equations():
    xy, z = points()
    formula = {
        "SPHERICAL": lambda h: 3 + 140 * (1.5 * h / 300 - 0.5 * (h / 300) ** 3 if h < 300 else 1),
        "CIRCULAR": lambda h: 3 + 140 * (1 - 2 / math.pi * math.acos(h / 300) + 2 * h / (math.pi * 300) * math.sqrt(1 - (h / 300) ** 2) if h < 300 else 1),
        "EXPONENTIAL": lambda h: 3 + 140 * (1 - math.exp(-h / 300)),
        "GAUSSIAN": lambda h: 3 + 140 * (1 - math.exp(-(h / 300) ** 2)),
        "LINEAR": lambda h: 3 + 140 * min(h / 300, 1),
    }
    for kind, f in [*formula.items(), ("LINEARDRIFT", formula["LINEAR"]), ("QUADRATICDRIFT", formula["LINEAR"])]:
        gamma = lambda h: f(h) if h > 0 else 0
        degree = {"LINEARDRIFT": 1, "QUADRATICDRIFT": 2}.get(kind, 0)
        model = (KrigingModelUniversal if degree else KrigingModelOrdinary)(kind, 20, 300, 140, 3)
        r = Kriging("wells", "v", model, 40, RadiusVariable(12), "memory/sure")
        p, v = centres(r), arcpy.Raster("memory/sure").nan()
        for i, j in ((0, 0), (7, 11), (r.height - 1, r.width - 2), (3, 20)):
            want = by_hand(xy, z, p[i, j], gamma, 1e9, 12, degree)
            ok("%s %d %d" % (kind, i, j), abs(r.nan()[i, j] - want[0]) < 1e-4 and abs(v[i, j] - want[1]) < 1e-3, (r.nan()[i, j], v[i, j], want))


@check
def the_radius_decides_which_points_count():
    xy, z = points()
    gamma = lambda h: 100 * min(h / 400, 1)
    model = "Linear 20 400 100 0"
    r = Kriging("wells", "v", model, 40, "FIXED 130")
    away = np.hypot(*np.moveaxis(centres(r)[:, :, None] - xy, -1, 0))
    ok("no points, no value", ((away <= 130).any(2) == ~np.isnan(r.nan())).all() and np.isnan(r.nan()).any())
    for i, j in np.argwhere(~np.isnan(r.nan()))[::37]:
        ok("fixed", abs(r.nan()[i, j] - by_hand(xy, z, centres(r)[i, j], gamma, 130, 70)[0]) < 1e-4)
    least = Kriging("wells", "v", model, 40, RadiusFixed(130, 5)).nan()
    ok("the radius grows", not np.isnan(least).any())
    i, j = np.argwhere((away <= 130).sum(2) < 5)[4]
    ok("to the nearest five", abs(least[i, j] - by_hand(xy, z, centres(r)[i, j], gamma, 1e9, 5)[0]) < 1e-4)
    everyone = Kriging("wells", "v", model, 40, "VARIABLE 70").nan()
    ok("all points", abs(everyone[5, 5] - by_hand(xy, z, centres(r)[5, 5], gamma, 1e9, 70)[0]) < 1e-4)


@check
def surfaces_with_a_known_answer():
    # A trend comes back whole, also away from the points; ordinary kriging keeps an even value even.
    points(lambda x, y: 5 + 0.2 * x - 0.1 * y)
    r = Kriging("wells", "v", KrigingModelUniversal("LINEARDRIFT"), 40)
    x, y = np.moveaxis(centres(r), -1, 0)
    ok("a plane", same(r.nan(), 5 + 0.2 * x - 0.1 * y, 1e-3), np.abs(r.nan() - (5 + 0.2 * x - 0.1 * y)).max())
    points(lambda x, y: x * x / 1e4 - x * y / 2e4)
    r = Kriging("wells", "v", "QuadraticDrift", 40)
    ok("a bowl", same(r.nan(), x * x / 1e4 - x * y / 2e4, 1e-3))
    points(lambda x, y: x * 0 + 7)
    ok("a level", np.abs(Kriging("wells", "v", KrigingModelOrdinary(), 40).nan() - 7).max() < 1e-5)
    # On a point it is that point's value, and there is no doubt about it.
    load("project.gdb/five", [(Point(X + a, Y + b), {"v": c}) for a, b, c in ((5, 5, 1.0), (95, 5, 4.0), (45, 45, 9.0), (5, 95, 2.0), (95, 95, 6.0))])
    with arcpy.EnvManager(extent=arcpy.Extent(X, Y, X + 100, Y + 100)):
        r = Kriging("five", "v", "Spherical 10 80 5 1", 10, None, "memory/sure")
    ok("exact", abs(r.nan()[5, 4] - 9) < 1e-5 and abs(arcpy.Raster("memory/sure").nan()[5, 4]) < 1e-6 and arcpy.Raster("memory/sure").nan()[0, 5] > 1)


@check
def the_model_is_fitted_to_the_points():
    h, n = np.linspace(10, 500, 50), np.full(50, 40.0)
    for kind, shape in SHAPES.items():
        g = 4 + 30 * shape(h / 260)
        a, c, c0 = fitted(shape, h, g, n, [None] * 3)
        ok(kind, abs(a - 260) < 0.5 and abs(c - 30) < 0.05 and abs(c0 - 4) < 0.05, (a, c, c0))
        ok(kind + " held", abs(fitted(shape, h, g, n, [None, 30.0, 4.0])[0] - 260) < 0.5 and abs(fitted(shape, h, g, n, [260.0, None, 4.0])[1] - 30) < 1e-6)
    # Semivariances by hand, for points on a line.
    xy, z = np.column_stack([np.arange(9) * 10.0, np.zeros(9)]), np.array([1, 3, 2, 5, 4, 8, 7, 9, 6.0])
    h, g, n = semivariances(xy, z, 10.5)
    ok("lags", list(n) == [8, 7, 6] and same(h, [10, 20, 30], 1e-9) and same(g, [((z[k:] - z[:-k]) ** 2).mean() / 2 for k in (1, 2, 3)], 1e-9), (h, g, n))


@check
def a_few_points_far_apart():
    load("project.gdb/three", [(Point(X + a, Y + b), {"v": c}) for a, b, c in ((0, 0, 1.0), (1000, 0, 4.0), (500, 900, 9.0))])
    got = Kriging("three", "v", "Spherical", 50).nan()
    ok("between them", not np.isnan(got).any() and got.min() > 0.9 and got.max() < 9.1, (got.min(), got.max()))


@check
def what_cannot_be_kriged_is_said():
    points()
    ok("text", str(KrigingModelOrdinary("CIRCULAR", 20, None, 4)) == "Circular 20 # 4")
    stops(lambda: Kriging("wells", "v", "WAVY 20"), arcpy.ExecuteError, "000800")
    stops(lambda: Kriging("wells", "name", "Spherical"), arcpy.ExecuteError, "000728")
    stops(lambda: Kriging("wells", "v", "Spherical 20 -5 3 0"), arcpy.ExecuteError, "range")
    out = arcpy.gp.Kriging_sa("wells", "v", "memory/made", "Spherical", 40, "VARIABLE 12", "memory/doubt")
    ok("the form's call", arcpy.Exists("memory/made") and arcpy.Exists("memory/doubt"), out)
