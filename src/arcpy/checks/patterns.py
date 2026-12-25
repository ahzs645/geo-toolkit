"""Checks of the Spatial Statistics tools and of bounding shapes, against numpy's covariances and groups made by hand."""
import math

import numpy as np
import shapely
from shapely.geometry import Point, Polygon

import arcpy
from arcpy.clusters import dbscan, hdbscan
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from travel import X, Y

CHECKS = []


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def leaning(n=400, seed=2):
    some = np.random.default_rng(seed)
    a, t = some.normal(0, 1, (n, 2)) * [300, 80], math.radians(30)
    # The long way runs 30 degrees from north towards east.
    xy = np.column_stack([a[:, 0] * math.sin(t) + a[:, 1] * math.cos(t), a[:, 0] * math.cos(t) - a[:, 1] * math.sin(t)]) + [X, Y]
    w = some.integers(1, 5, n).astype(float)
    load("project.gdb/herd", [(Point(p), {"w": k, "season": i % 2 + 1}) for i, (p, k) in enumerate(zip(xy, w.tolist()))])
    return xy, w


@check
def spread_of_points():
    xy, w = leaning()
    arcpy.stats.DirectionalDistribution("herd", "e1", "1_STANDARD_DEVIATION")
    (x, y, a, b, turned, g), = rows("e1", "CenterX", "CenterY", "XStdDist", "YStdDist", "Rotation", "SHAPE@AREA")
    values, vectors = np.linalg.eigh(np.cov(xy.T, bias=True))
    long = vectors[:, 1]
    ok("middle", same([x, y], xy.mean(0)))
    ok("axes", same([a, b], np.sqrt(values[::-1] * 2), 1e-6), (a, b))
    ok("direction", same(turned, math.degrees(math.atan2(long[0], long[1])) % 180, 1e-6) and 25 < turned < 35, turned)
    ok("area", abs(g / (math.pi * a * b) - 1) < 1e-3)
    for n, share in ((1, 0.632), (2, 0.982)):
        arcpy.stats.DirectionalDistribution("herd", "e", "%d_STANDARD_DEVIATION%s" % (n, "S" if n > 1 else ""))
        (e,), = rows("e", "SHAPE@")
        shape = Polygon([(p.X, p.Y) for p in e.getPart(0)])
        held = shapely.contains_xy(shape, xy).mean()
        ok("holds", abs(held - share) < 0.05, held)
    arcpy.stats.DirectionalDistribution("herd", "by", "2_STANDARD_DEVIATIONS", "w", "season")
    got = rows("by", "season", "XStdDist")
    want = [math.sqrt(np.linalg.eigvalsh(np.cov(xy[k::2].T, aweights=w[k::2], bias=True))[1] * 2) * 2 for k in (0, 1)]
    ok("by season and weight", [r[0] for r in got] == [1, 2] and same([r[1] for r in got], want, 1e-6), got)
    arcpy.stats.MeanCenter("herd", "mid", "w", "season", "w")
    want = [(k + 1, *np.average(xy[k::2], axis=0, weights=w[k::2]), np.average(w[k::2], weights=w[k::2])) for k in (0, 1)]
    ok("mean center", same(rows("mid", "season", "XCoord", "YCoord", "w"), want, 1e-6))
    arcpy.stats.StandardDistance("herd", "far", "2_STANDARD_DEVIATIONS")
    ok("standard distance", same(rows("far", "StdDist"), [[2 * math.sqrt(((xy - xy.mean(0)) ** 2).sum(1).mean())]], 1e-6))


@check
def groups_of_points():
    some = np.random.default_rng(3)
    parts = [some.normal((0, 0), 10, (60, 2)), some.normal((300, 0), 10, (50, 2)), some.normal((0, 400), 40, (70, 2)), [(2000, 2000), (-900, 700), (900, -900)]]
    xy = np.concatenate(parts)
    want = np.repeat([1, 2, 3, -1], [60, 50, 70, 3])
    ok("one distance", (dbscan(xy[:110], 25, 5) == want[:110]).all())
    # By the definition, pair by pair.
    d = np.hypot(*(xy[:, None] - xy).transpose(2, 0, 1))
    for reach, least in ((15, 5), (30, 8), (60, 12)):
        near = d <= reach
        core = near.sum(1) >= least
        joined = np.linalg.matrix_power((near & core & core[:, None]).astype(float) + np.eye(len(xy)), 128) > 0
        got = dbscan(xy, reach, least)
        ok("the same groups", (joined[np.ix_(core, core)] == (got[core][:, None] == got[core])).all())
        ok("the same noise", ((got < 0) == ~(near & core).any(1)).all())
    g, firm, odd, heart = hdbscan(xy, 10)
    ok("each group its own distance", all((g[want == k] == k).mean() > 0.85 for k in (1, 2, 3)) and (g[-3:] == -1).all() and g.max() == 3, np.unique(g, return_counts=True))
    ok("how firmly", firm.max() == 1 and firm.min() >= 0 and (firm[g < 0] == 0).all() and odd[-3:].min() > 0.8 and all(heart[g == k].any() for k in (1, 2, 3)))
    same_place = np.repeat([[0.0, 0], [50, 0], [3, 40]], 12, 0)
    ok("points in one place", (hdbscan(same_place, 5)[0] == np.repeat([1, 2, 3], 12)).all())
    load("project.gdb/seen", [(Point(p + [X, Y]), {"v": 1}) for p in xy])
    arcpy.stats.DensityBasedClustering("seen", "found", "HDBSCAN", 10)
    ok("table", [f.name for f in arcpy.ListFields("found")][2:] == ["SOURCE_ID", "CLUSTER_ID", "COLOR_ID", "PROB", "OUTLIER", "EXEMPLAR"], [f.name for f in arcpy.ListFields("found")])
    ok("counted", "Number of clusters: 3" in arcpy.GetMessages())
    colours = {r for r in rows("found", "CLUSTER_ID", "COLOR_ID")}
    ok("colours", len({c for _, c in colours}) == 4 and (-1, -1) in colours, colours)
    arcpy.stats.DensityBasedClustering("seen", "found2", "DBSCAN", 5, "15 Meters")
    ok("by a distance", [r[0] for r in rows("found2", "CLUSTER_ID")] == dbscan(xy + [X, Y], 15, 5).tolist())
    core = np.sort(np.sort(d, 1)[:, 4])
    arcpy.stats.DensityBasedClustering("seen", "found3", "DBSCAN", 5)
    ok("the default distance", [r[0] for r in rows("found3", "CLUSTER_ID")] == dbscan(xy, core[math.ceil(len(xy) * 0.99) - 1], 5).tolist())
    stops(lambda: arcpy.stats.DensityBasedClustering("seen", "x", "OPTICS", 5), Exception, "OPTICS")


@check
def bounds_of_points():
    load("project.gdb/five", [(Point(X + x, Y + y), {"k": k}) for x, y, k in ((0, 0, "a"), (4, 0, "a"), (4, 3, "a"), (0, 3, "a"), (1, 1, "b"))])
    arcpy.management.MinimumBoundingGeometry("five", "hull", "CONVEX_HULL", mbg_fields_option="MBG_FIELDS")
    ok("points get one for all", same(rows("hull", "SHAPE@AREA", "MBG_Width", "MBG_Length"), [(12, 3, 5)]))
    arcpy.management.MinimumBoundingGeometry("five", "box", "RECTANGLE_BY_AREA", "ALL", None, "MBG_FIELDS")
    ok("a rectangle", same(rows("box", "MBG_Width", "MBG_Length", "MBG_Orientation"), [(3, 4, 90)]))
    arcpy.management.MinimumBoundingGeometry("five", "round", "CIRCLE", "ALL", None, "MBG_FIELDS")
    ok("a circle", same(rows("round", "MBG_Diameter"), [(5,)], 1e-3))
