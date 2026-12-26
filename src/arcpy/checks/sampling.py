"""Checks of the tools on classes, zones and points against counting cell by cell and small grids worked out by hand."""
import math

import arcpy
import numpy as np

from arcpy.sa import *  # noqa: F403
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import LineString, Point, box
from travel import X, Y, put

CHECKS = []
N = np.nan


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


@check
def tabulated():
    rng = np.random.default_rng(5)
    c = rng.choice([1, 2, 7, N], (30, 40))
    z = rng.integers(3, 6, (30, 40))
    put("cls", c), put("zones", z)
    TabulateArea("zones", "Value", "cls", "Value", "t")
    names = [f.name for f in arcpy.ListFields("t")]
    ok("fields", names == ["OBJECTID", "Value", "VALUE_1", "VALUE_2", "VALUE_7"], names)
    want = [(k, *(100.0 * ((z == k) & (c == j)).sum() for j in (1, 2, 7))) for k in (3, 4, 5)]
    ok("area", rows("t", *names[1:]) == want, rows("t", *names[1:]))
    load("project.gdb/plots", [(box(X, Y, X + 100, Y + 100), {"name": "a"}), (box(X + 50, Y, X + 150, Y + 100), {"name": "b"}), (box(X + 990, Y, X + 999, Y + 5), {"name": "far"})])
    TabulateArea("plots", "name", "cls", "Value", "t2", None, "CLASSES_AS_ROWS")
    want = [(n, j, float((c[20:, s] == j).sum()), 100.0 * (c[20:, s] == j).sum()) for n, s in (("a", np.s_[0:10]), ("b", np.s_[5:15])) for j in (1, 2, 7)]
    ok("rows, of features that overlap", rows("t2", "name", "Value", "COUNT", "AREA") == want, rows("t2", "name", "Value", "COUNT", "AREA"))
    TabulateArea("zones", "Value", "plots", "name", "t3", 5)
    got = rows("t3", "Value", "a", "b")
    ok("features as classes", got == [(k, 100.0 * (z[20:, :10] == k).sum(), 100.0 * (z[20:, 5:15] == k).sum()) for k in (3, 4, 5)], got)
    with arcpy.EnvManager(cellSize=5):
        TabulateArea("plots", "name", "plots", "name", "t5")
    ok("features in features", rows("t5", "name", "a", "b")[:2] == [("a", 10000, 5000), ("b", 5000, 10000)], rows("t5"))
    arcpy.management.Project("plots", "plots84", arcpy.SpatialReference(4326))
    TabulateArea("plots84", "name", "cls", "Value", "t4")
    ok("zones in another system", rows("t4", "VALUE_1") == [(100.0 * (c[20:, s] == 1).sum(),) for s in (np.s_[0:10], np.s_[5:15])], rows("t4", "VALUE_1"))


@check
def values_on_points():
    put("v", [[1.5, 2.5], [N, 4]]), put("k", [[3, 4], [5, N]])
    load("project.gdb/p", [(Point(X + 4, Y + 16), {"id": 1}), (Point(X + 11, Y + 9), {"id": 2}), (Point(X + 2, Y + 2), {"id": 3}), (Point(X + 50, Y), {"id": 4})])
    ExtractValuesToPoints("p", "v", "out")
    ok("cell", rows("out", "id", "RASTERVALU") == [(1, 1.5), (2, 4), (3, None), (4, None)], rows("out", "id", "RASTERVALU"))
    ExtractValuesToPoints("p", "v", "out2", "INTERPOLATE")
    # At 0.6 of the way right and 0.6 down between the centres; the cell without a value does not count.
    ok("between cells", same([r[0] for r in rows("out2", "RASTERVALU")][:2], [1.5, (0.16 * 1.5 + 0.24 * 2.5 + 0.36 * 4) / 0.76]), rows("out2", "RASTERVALU"))
    ExtractMultiValuesToPoints("p", [["v", "height"], ["k", "kind"], ["k", "kind"]])
    ok("several", rows("p", "height", "kind", "kind_1") == [(1.5, 3, 3), (4, None, None), (None, 5, 5), (None, None, None)] and [f.type for f in arcpy.ListFields("p")][-3:] == ["Single", "Integer", "Integer"], rows("p", "height", "kind"))
    arcpy.management.Project("p", "p84", arcpy.SpatialReference(4326))
    ExtractMultiValuesToPoints("p84", "k again;v")
    ok("points in another system", rows("p84", "again", "v") == [(3, 1.5), (None, 4), (5, None), (None, None)], rows("p84", "again", "v"))
    ExtractValuesToPoints("p", RegionGroup("k"), "out3", "NONE", "ALL")
    ok("the table of the raster", rows("out3", "RASTERVALU", "LINK") == [(1, 3), (None, None), (3, 5), (None, None)], rows("out3", "RASTERVALU", "LINK"))
    RegionGroup("k").save("regions")
    arcpy.conversion.ExportTable("regions", "listed", "Value > 1")
    ok("exported", rows("listed", "Value", "Count", "LINK") == [(2, 1, 4), (3, 1, 5)], rows("listed", "Value", "Count", "LINK"))


@check
def statistics_of_cells():
    """Each cell by itself, with numpy."""
    rng = np.random.default_rng(8)
    v = rng.integers(0, 5, (12, 9, 5)).astype(float)
    v[rng.random(v.shape) < 0.2] = N
    for k in range(5):
        put("r%d" % k, v[..., k])
    names = ["r%d" % k for k in range(5)]

    def often(x, least):
        u, c = np.unique(x, return_counts=True)
        return u[np.argmin(c) if least else np.argmax(c)]
    plain = {"MEAN": np.mean, "SUM": np.sum, "STD": np.std, "MEDIAN": np.median, "RANGE": np.ptp, "MAXIMUM": np.max, "MINIMUM": np.min, "VARIETY": lambda x: len(np.unique(x)), "MAJORITY": lambda x: often(x, False), "MINORITY": lambda x: often(x, True), "PERCENTILE": lambda x: np.sort(x)[math.floor(0.3 * (len(x) - 1) + 0.5)]}
    for how, f in plain.items():
        want = np.array([[f(c[~np.isnan(c)]) if (~np.isnan(c)).any() else N for c in row] for row in v])
        ok(how, same(CellStatistics(names, how, "DATA", None, 30).nan(), want))
    ok("with NoData", same(CellStatistics(";".join(names), "SUM", "NODATA").nan(), np.sum(v, -1)))
    ok("linear percentile", same(CellStatistics(names, "PERCENTILE", "DATA", None, 30, "LINEAR").nan(), np.nanpercentile(v, 30, axis=-1)))
    ok("a number", same(CellStatistics(["r0", 9], "MAXIMUM").nan(), np.full((12, 9), 9)))
    ok("weighted sum", same(WeightedSum(WSTable([["r0", "VALUE", 0.25], ["r1", "VALUE", -2]])).nan(), v[..., 0] / 4 - 2 * v[..., 1]) and same(WeightedSum("r0 Value 0.25;r1 Value -2").nan(), v[..., 0] / 4 - 2 * v[..., 1]))
    # The cell's own value wins among equals.
    put("t", [[1, 1, 2], [2, 2, 1], [3, 1, 2]])
    got = FocalStatistics("t", None, "MAJORITY").nan()
    ok("majority around", got[1, 1] == 2 and got[0, 0] == 1 and got[1, 2] == 1, got)
    got = FocalStatistics("t", None, "PERCENTILE", "DATA", 50).nan()
    ok("percentile around", got[1, 1] == 2 and got[0, 0] in (1, 2), got)


@check
def areas_of_equal_value():
    put("a", [[1, 1, 2, 2], [2, 1, 1, 2], [2, 2, N, 1], [1, 2, 9, 9]])
    r = RegionGroup("a")
    ok("four", same(r.nan(), [[1, 1, 2, 2], [3, 1, 1, 2], [3, 3, N, 4], [5, 3, 6, 6]]), r.nan())
    r.save("regions")
    ok("link", rows("regions", "Value", "Count", "LINK") == [(1, 4, 1), (2, 3, 2), (3, 4, 2), (4, 1, 1), (5, 1, 1), (6, 2, 9)], rows("regions", "Value", "Count", "LINK"))
    ok("eight", same(RegionGroup("a", "EIGHT").nan(), [[1, 1, 2, 2], [3, 1, 1, 2], [3, 3, N, 1], [4, 3, 5, 5]]))
    r = RegionGroup("a", "FOUR", "CROSS", "ADD_LINK", 2)
    ok("across values", same(r.nan(), [[1, 1, 0, 0], [0, 1, 1, 0], [0, 0, N, 2], [3, 0, 2, 2]]) and len(r.fields) == 2, r.nan())


@check
def cleaner_edges():
    """By hand: with the values as they are, a lone cell goes and a corner of a larger class stays."""
    a = np.full((7, 7), 1.0)
    a[2:5, 2:5], a[0, 6] = 5, 3
    put("a", a)
    once = BoundaryClean("a", "NO_SORT", "ONE_WAY").nan()
    ok("a square stays", same(once[2:5, 2:5], a[2:5, 2:5]) and same(once, a), once)
    small = np.full((7, 7), 4.0)
    small[3, 3], small[:, 0] = 2, 1
    put("b", small)
    got = BoundaryClean("b", "DESCEND", "ONE_WAY").nan()
    ok("a lone cell goes to the largest", got[3, 3] == 4 and (got[:, 0] == 4).all(), got)
    ok("and stays when the smallest go first", BoundaryClean("b", "ASCEND", "ONE_WAY").nan()[3, 3] == 2)
    ok("until the largest have their turn", BoundaryClean("b", "ASCEND").nan()[3, 3] == 4)
    ok("one class", same(BoundaryClean(CreateConstantRasterLike(3)).nan(), np.full((7, 7), 3)))


@check
def majorities():
    """Worked out by hand from the rule Esri gives: how many have to agree, and that they lie side by side."""
    a = np.full((5, 5), 1.0)
    a[2, 2] = 7
    put("a", a)
    ok("a lone cell goes", same(MajorityFilter("a").nan(), np.ones((5, 5))))
    a[1, 2], a[3, 2] = 2, 2
    put("a", a)
    ok("two opposite do not count as half", MajorityFilter("a", "FOUR", "HALF").nan()[2, 2] == 7)
    a[2, 1] = 2
    put("a", a)
    ok("three of four", MajorityFilter("a").nan()[2, 2] == 2 and MajorityFilter("a", "EIGHT").nan()[2, 2] == 7)
    b = np.array([[9, 5, 5], [5, 4, 4], [5, 4, 4.0]])
    put("b", b)
    ok("a corner needs both", MajorityFilter("b").nan()[0, 0] == 5 and MajorityFilter("b", "EIGHT").nan()[0, 0] == 9)
    half = np.array([[1, 1, 1], [1, 3, 2], [2, 2, 2.0]])
    put("c", half)
    ok("the smaller of two halves", MajorityFilter("c", "EIGHT", "HALF").nan()[1, 1] == 1)
    half[1, 1] = 2
    put("c", half)
    ok("its own half keeps it", MajorityFilter("c", "EIGHT", "HALF").nan()[1, 1] == 2)
    half[0, 0] = N
    put("c", half)
    ok("NoData stays", np.isnan(MajorityFilter("c").nan()[0, 0]))


@check
def grown_and_shrunk():
    a = np.full((9, 9), 1.0)
    a[4, 4], a[0, 0] = 5, N
    put("a", a)
    square = a.copy()
    square[2:7, 2:7] = 5
    ok("a square", same(Expand("a", 2, 5).nan(), square), Expand("a", 2, 5).nan())
    r, c = np.indices(a.shape)
    ok("a circle", same(Expand("a", 2, [5], "DISTANCE").nan(), np.where(np.hypot(r - 4, c - 4) <= 2, 5, a)))
    ok("over NoData, which stays put itself", Expand("a", 1, "1;8").nan()[0, 0] == 1 and Expand("a", 1, "5").nan()[0, 1] == 1)
    put("b", square)
    ok("and back", same(Shrink("b", 2, 5).nan(), a) and same(Shrink("b", 1, 5).nan(), Expand("a", 1, 5).nan()))
    far = Shrink("b", 2, 5, "DISTANCE").nan()
    ok("by distance", (far == 5).sum() == 1 and far[4, 4] == 5, far)
    two = np.full((6, 6), 5.0)
    two[:, 3:] = 6
    put("c", two)
    ok("zones that both shrink keep their border", same(Shrink("c", 1, [5, 6]).nan(), two) and (Shrink("c", 1, [5]).nan()[:, 2] == 6).all())
    lone = np.full((5, 5), 1.0)
    lone[2, 0], lone[1:4, 4] = 2, 3
    put("d", lone)
    ok("the nearest, of equals the larger", (Expand("d", 2, "2;3", "DISTANCE").nan()[2] == [2, 2, 3, 3, 3]).all())
    ok("a cell at a time, three against three: the smaller", Expand("d", 2, "2;3").nan()[2, 2] == 2)
    stops(lambda: Expand("a", 0, 5), arcpy.ExecuteError, "above 0")
    stops(lambda: Shrink("a", 1, ""), arcpy.ExecuteError, "000735")


@check
def nibbled():
    """Against looking for the nearest cell one by one."""
    rng = np.random.default_rng(8)
    v = rng.integers(1, 6, (12, 15)).astype(float)
    v[rng.random(v.shape) < 0.1] = N
    m = np.where(rng.random(v.shape) < 0.4, N, 1.0)
    z = np.where(np.arange(15) < 8, 1.0, 2.0) * np.ones((12, 1))
    put("v", v), put("m", m), put("z", z)
    for values, nodata, zone in ((v0, n0, z0) for v0 in ("ALL_VALUES", "DATA_ONLY") for n0 in ("PRESERVE_NODATA", "PROCESS_NODATA") for z0 in (None, "z")):
        got = Nibble("v", "m", values, nodata, zone).nan()
        for i, j in np.ndindex(v.shape):
            if not np.isnan(m[i, j]) or (nodata == "PRESERVE_NODATA" and np.isnan(v[i, j])):
                fine = same(got[i, j], v[i, j])
            else:
                near = {}
                for a, b in np.ndindex(v.shape):
                    if not np.isnan(m[a, b]) and (values == "ALL_VALUES" or not np.isnan(v[a, b])) and (not zone or z[a, b] == z[i, j]):
                        near.setdefault((a - i) ** 2 + (b - j) ** 2, []).append(v[a, b])
                fine = any(same(got[i, j], x) for x in near[min(near)])
            ok("%s %s %s at %d, %d" % (values, nodata, zone, i, j), fine)


def CreateConstantRasterLike(v):
    return Con(IsNull("a") == 0, v)


@check
def larger_cells():
    v = np.arange(1.0, 36).reshape(5, 7)
    v[4, 0] = N
    put("a", v)
    r = Aggregate("a", 2)
    ok("grows up and to the right", r.frame.rows == 3 and r.frame.cols == 4 and r.frame.x == X and r.frame.y == Y and r.nan()[2, 0] == v[3, 0] + v[3, 1] + v[4, 1] and r.nan()[0, 3] == 7, r.nan())
    r = Aggregate("a", 2, "MEAN", "TRUNCATE", "NODATA")
    ok("or shrinks", r.nan().shape == (2, 3) and np.isnan(r.nan()[1, 0]) and r.nan()[0, 0] == np.mean(v[1:3, :2]), r.nan())
    put("b", (np.arange(35).reshape(5, 7) % 2))
    c = Combine(["b", Int(Raster("a") > 20)])
    ok("combinations", c.nan()[0, 0] == 1 and np.isnan(c.nan()[4, 0]) and [f.name for f in c.fields][:3] == ["Value", "Count", "b"] and len(c.rows) == 4, c.rows)


@check
def curved():
    y, x = np.indices((9, 9)) * 10.0
    put("bowl", (x - 40) ** 2 / 100)
    ok("a trough", same(Curvature("bowl").nan()[1:-1, 1:-1], np.full((7, 7), -2)))
    Curvature("bowl", 2, "profile", "plan")
    ok("along and across", same(arcpy.Raster("profile").nan()[4, 6], 4) and same(arcpy.Raster("plan").nan()[4, 6], 0))


@check
def on_a_scale():
    """The defaults that Esri's page about the functions gives for values from 0 to 500, and what the formulas say in some places."""
    x = np.linspace(0, 500, 11)
    put("x", [x])
    go = lambda t, a=1, b=10: RescaleByFunction("x", t, a, b).nan()[0]
    scaled = lambda y, a=1, b=10: a + (y - y.min()) * (b - a) / (y.max() - y.min())
    ok("exponential", same(go(TfExponential()), np.exp(x * math.log(10) / 500), 1e-5))
    ok("gaussian", same(go("GAUSSIAN 250 0.000147"), go(TfGaussian()), 2e-2) and same(go(TfGaussian())[[0, 5, 10]], [1, 10, 1]))
    ok("large", same(go(TfLarge()), scaled(1 / (1 + (np.maximum(x, 1e-9) / 250) ** -5.0)), 1e-5))
    ok("small", same(go(TfSmall()), scaled(1 / (1 + (x / 250) ** 5)), 1e-5))
    ok("linear", same(go(TfLinear()), 1 + x * 9 / 500, 1e-5) and same(go("LINEAR 450 # # # # #", 0, 1), np.clip((x - 450) / 50, 0, 1), 1e-5))
    ok("logarithm", same(go(TfLogarithm()), np.log(math.e + x * (math.exp(10) - math.e) / 500), 1e-5))
    b = math.log(99) / 250
    ok("logistic", same(go(TfLogisticGrowth()), scaled(100 / (1 + 99 * np.exp(-x * b))), 1e-5) and same(go(TfLogisticDecay()), go(TfLogisticGrowth(), 10, 1), 1e-5))
    ok("mean and deviation", same(go(TfMSLarge(), 10, 1), scaled(np.where(x > x.mean(), 1 - x.std() / (np.maximum(x - x.mean(), 0) + x.std()), 0), 10, 1), 1e-5))
    ok("near", same(go(TfNear()), scaled(1 / (1 + 36 / 250 ** 2 * (x - 250) ** 2)), 1e-5))
    ok("power", same(go(TfPower()), (x + 1) ** (math.log(10) / math.log(501)), 1e-5) and same(go(TfPower(None, None), 2, 10), scaled(x ** 2, 2, 10), 1e-5))
    ok("symmetric", same(go(TfSymmetricLinear()), 1 + 9 * (1 - np.abs(x - 250) / 250), 1e-5))
    got = go("MSSMALL 1 1 100 # 400 NoData")
    ok("thresholds", (got[:2] == 10).all() and np.isnan(got[9:]).all() and got[8] == 1 and got[2] == 10, got)
    stops(lambda: go("SQUARE"), arcpy.ExecuteError, "Unknown transformation")


@check
def rasters_put_together():
    put("a", [[1, 2], [3, 4]])
    arcpy.management.CopyRaster("a", "b")
    right = arcpy.NumPyArrayToRaster(np.array([[10, 20], [30, 40]]), arcpy.Point(X + 10, Y + 10), 10, 10)
    arcpy.management.DefineProjection(right, arcpy.SpatialReference(3005))
    right.save("c")
    want = {"LAST": [[N, 10, 20], [1, 30, 40], [3, 4, N]], "FIRST": [[N, 10, 20], [1, 2, 40], [3, 4, N]], "SUM": [[N, 10, 20], [1, 32, 40], [3, 4, N]], "MINIMUM": [[N, 10, 20], [1, 2, 40], [3, 4, N]], "MEAN": [[N, 10, 20], [1, 16, 40], [3, 4, N]]}
    for how, v in want.items():
        arcpy.management.MosaicToNewRaster("a;c", "project.gdb", "m_" + how, None, "16_BIT_SIGNED", None, 1, how)
        ok(how, same(arcpy.Raster("m_" + how).nan(), v), arcpy.Raster("m_" + how).nan())
    arcpy.management.Mosaic("c", "b", "FIRST")
    ok("the target grows", same(arcpy.Raster("b").nan(), want["FIRST"]) and arcpy.Raster("b").pixelType == arcpy.Raster("a").pixelType)
    loose = arcpy.Raster("a") * 1
    arcpy.management.Mosaic(right, loose, "SUM")
    ok("onto one that was never saved", same(loose.nan(), want["SUM"]) and same(arcpy.Raster("a").nan(), [[1, 2], [3, 4]]), loose.nan())
    load("project.gdb/roads", [(LineString([(X, Y + 15), (X + 20, Y + 15)]), {"kind": 1, "rank": 0}), (LineString([(X, Y + 12), (X + 14, Y + 12)]), {"kind": 2, "rank": 0}), (LineString([(X, Y + 11), (X + 19, Y + 11)]), {"kind": 2, "rank": 0}), (LineString([(X + 12, Y + 18), (X + 15, Y + 18)]), {"kind": 7, "rank": 3})])
    with arcpy.EnvManager(extent=arcpy.Extent(X, Y, X + 20, Y + 20)):
        for how, rank, v in (("MAXIMUM_LENGTH", None, [1, 1]), ("MAXIMUM_COMBINED_LENGTH", None, [2, 2]), ("MAXIMUM_LENGTH", "rank", [1, 7])):
            arcpy.conversion.PolylineToRaster("roads", "kind", "lines_" + str(len(how)) + str(rank), how, rank, 10)
            got = arcpy.Raster("lines_" + str(len(how)) + str(rank)).nan()
            ok(how, same(got, [v, [N, N]]), got)
