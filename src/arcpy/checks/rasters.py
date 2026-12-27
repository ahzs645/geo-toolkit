"""Checks of the raster tools on small made-up grids whose answers are known. checks.py runs them where SciPy and rasterio
are installed, as they are in checks.test.ts."""
import base64
import json
import math
import re
import sys

import arcpy
import numpy as np
import shapely
from arcpy import env, raster as R
from arcpy.raster import Frame, made
from arcpy.sa import *  # noqa: F403  (as scripts write it)
from arcpy.state import state
from calls import CHECKS as ALREADY, check as fresh, load, stops
from shapely.geometry import LineString, Point, box

CHECKS, COUNT = [], [0]
N = np.nan
A = np.array([[1, 2, 3], [4, 5, 6], [7, 8, 9]])
F = np.array([[1., N, 3], [4, 0, 6], [7, 8, 9.5]])
B = np.arange(100).reshape(10, 10)
M = np.full((10, 10), N)  # the part of B under the two polygons of `areas`
M[5:, :5], M[6:, 5:] = B[5:, :5], B[6:, 5:]


def check(f):
    CHECKS.append(fresh(f))
    ALREADY.pop()
    return f


def ok(name, good, got=""):
    COUNT[0] += 1
    assert good, "%s %s" % (name, got)


def same(a, b, t=1e-5):
    return np.shape(a) == np.shape(b) and np.allclose(np.asarray(a, float), np.asarray(b, float), atol=t, equal_nan=True)


def grid(name, values, cell=10, x=0):
    return R.load("project.gdb/" + name, (np.asarray(values), x, 0, cell), 3005)


def cells(name):
    return arcpy.Raster(name).nan()


def shapes(name, *rows):
    load("project.gdb/" + name, list(rows))


def rows(name, *fields):
    return [tuple(r) for r in arcpy.da.SearchCursor(name, list(fields))]


def areas():
    shapes("areas", (box(0, 0, 50, 50), {"v": 5, "t": "x"}), (box(50, 0, 100, 44), {"v": 7, "t": "y"}))


def plane():
    """Rises 3 to the east and 4 to the north over each 10 m."""
    y, x = np.mgrid[0:6, 0:7]
    return grid("plane", 3. * x - 4. * y + 100)


@check
def map_algebra():
    a, f = grid("a", A), grid("f", F)
    ok("whole numbers stay whole", (a + 1).isInteger and same((a + 1).nan(), A + 1))
    ok("/ divides", not (a / 2).isInteger and same((a / 2).nan(), A / 2))
    ok("Divide cuts whole numbers", same(Divide(a, 5).nan(), A // 5) and Divide(a, 5).isInteger)
    ok("division by 0 is NoData", same((1 / f).nan(), [[1, N, 1 / 3], [.25, N, 1 / 6], [1 / 7, .125, 1 / 9.5]]))
    ok("NoData spreads", same((a + f).nan(), A + F))
    ok("comparing", same((a > 4).nan(), (A > 4) * 1) and same((f >= 6).nan(), [[0, N, 0], [0, 0, 1], [1, 1, 1]]))
    ok("and, or, not", same(((a > 2) & (a < 6)).nan(), ((A > 2) & (A < 6)) * 1) and same((~(a > 2)).nan(), (A <= 2) * 1))
    ok("the number first", same((10 - a).nan(), 10 - A) and same((2 ** a).nan(), 2.0 ** A))
    ok("Int cuts", same(Int(made(np.array([[1.9, -1.9]]), Frame(0, 0, 1, 1, 1, 2, None))).nan(), [[1, -1]]))
    ok("32-bit floats", Float(a).pixelType == "F32" and (a * 0.1).v.dtype == np.float32)
    ok("IsNull", same(IsNull(f).nan(), np.isnan(F) * 1))
    ok("Con", same(Con(IsNull(f), 99, f).nan(), np.where(np.isnan(F), 99, F)) and same(Con(a, 1, 0, "VALUE > 4 AND VALUE <> 6").nan(), ((A > 4) & (A != 6)) * 1))
    ok("Con without else", same(Con(a > 4, a).nan(), np.where(A > 4, A, N)) and Con(a > 4, a).isInteger)
    ok("Con on NoData", np.isnan(Con(f, 1, 2).nan()[0, 1]) and Con(f, 1, 2).nan()[1, 1] == 2)
    ok("Con by name", same(Con("a", "a", 0, '"Value" >= 8').nan(), np.where(A >= 8, A, 0)))
    ok("SetNull", same(SetNull(a == 5, a).nan(), np.where(A == 5, N, A)) and same(SetNull("a", 1, "VALUE < 5").nan(), np.where(A < 5, N, 1)))
    ok("a raster is not None", (a == None) is False)  # noqa: E711
    grid("one", [[1, 2, 3]]), grid("fives", [[5, 5, 5]])
    ok("Pick", same(Pick("one", ["fives", 7]).nan(), [[5, 7, N]]))


@check
def saved_rasters_and_their_tables():
    a = grid("a", A)
    (a * 2).save("double")
    ok("save", arcpy.Exists("double") and same(cells("double"), A * 2) and arcpy.ListRasters("d*") == ["double"] and "double" not in arcpy.ListTables())
    env.overwriteOutput = False
    stops(lambda: a.save("double"), arcpy.ExecuteError, "000725")
    env.overwriteOutput = True
    d = arcpy.Describe("double")
    ok("Describe", (d.dataType, d.meanCellWidth, d.extent.XMax, d.spatialReference.factoryCode, d.pixelType) == ("RasterDataset", 10, 30, 3005, "S32"))
    arcpy.management.Copy("double", "again")
    arcpy.management.AddField("again", "e", "DOUBLE")
    arcpy.management.CalculateField("again", "e", "!VALUE! * 0.5")
    ok("a field of the table", rows("again", "VALUE", "COUNT", "e")[:2] == [(2, 1.0, 1.0), (4, 1.0, 2.0)] and not arcpy.Raster("double").has("e"))
    arcpy.analysis.Statistics("a", "sums", "VALUE MEAN; VALUE MAX")
    ok("statistics of the table", rows("sums", "MEAN_Value", "MAX_Value") == [(5.0, 9)])
    arcpy.management.Delete("double")
    ok("deleted", not arcpy.Exists("double"))
    more = a + 1
    ok("a temporary raster by its path", same(IsNull(str(more)).nan(), A * 0))


@check
def classes():
    a, s = grid("a", A), grid("s", [[0., 10, 10.5], [30, 45, N]])
    ok("a shared end goes to the lower range", same(Reclassify(s, "VALUE", RemapRange([[0, 10, 1], [10, 30, 2], [30, 90, 3]])).nan(), [[1, 1, 2], [2, 3, N]]))
    ok("rows as one text each", same(Reclassify(s, "VALUE", RemapRange([["0, 10, 1"], ["10, 90, 2"]])).nan(), [[1, 1, 2], [2, 2, N]]))
    ok("other values stay", same(Reclassify(s, "VALUE", RemapRange([[0, 10, 1], ["NODATA", "NODATA", 0]])).nan(), [[1, 1, 10], [30, 45, 0]]))
    ok("other values go", same(Reclassify(s, "VALUE", "0 10 1;30 30 NODATA", "NODATA").nan(), [[1, 1, N], [N, N, N]]))
    ok("single values as text", same(Reclassify(s, "VALUE", "10 7;NODATA NODATA", "NODATA").nan(), [[N, 7, N], [N, N, N]]))
    ok("single values", same(Reclassify(a, "Value", RemapValue([[1, 11], [9, 99]]), "NODATA").nan(), np.where(A == 1, 11, np.where(A == 9, 99, N))))
    ground = np.arange(1000.).reshape(20, 50)
    grid("ground", ground)
    z = Slice("ground", 100, "EQUAL_AREA").nan()
    ok("Slice into equal areas", same(np.unique(z, return_counts=True)[1], np.full(100, 10)) and z[0, 0] == 1 and z[-1, -1] == 100 and (ground[z == 40].min(), ground[z == 40].max()) == (390, 399))
    ok("Slice into equal intervals", same(np.unique(Slice("ground", 3, "EQUAL_INTERVAL").nan(), return_counts=True)[1], [334, 333, 333], 1))
    ok("Slice at natural breaks", same(Slice(grid("groups", [[1, 2, 9, 10], [30, 31, N, 2]]), 3, "NATURAL_BREAKS", 5).nan(), [[5, 5, 6, 6], [7, 7, N, 5]]))
    # Many values: two heaps, 0 to 1 and 5 to 6, part between them.
    heaps = np.concatenate([np.linspace(0, 1, 6000), np.linspace(5, 6, 4000)]).reshape(100, 100)
    ok("natural breaks of many values", same(Slice(grid("heaps", heaps), 2, "NATURAL_BREAKS").nan(), np.where(heaps > 3, 2, 1)))
    Slice(grid("steps", [[1, 1, 1, 2]]), 4, "EQUAL_AREA")
    ok("Slice says when ties leave zones empty", any(level == 1 and "may place such ties" in text for level, text in state.messages))


@check
def surfaces():
    plane()
    slope = Slope("plane", "PERCENT_RISE").nan()
    ok("slope", same(slope[1:-1, 1:-1], np.full((4, 5), 50)) and np.isnan(slope[0]).all())
    ok("aspect", same(Aspect("plane").nan()[2, 2], 180 + math.degrees(math.atan2(3, 4)), 1e-3))
    arcpy.ddd.Slope("plane", "s1", "DEGREE")
    arcpy.Slope_3d("plane", "s2", "DEGREE")
    arcpy.gp.Slope_sa("plane", "s3", "DEGREE")
    ok("the older forms", all(same(cells(k)[2, 2], math.degrees(math.atan(.5)), 1e-4) for k in ("s1", "s2", "s3")))
    stops(lambda: Slope("plane", "DEGREE", 1, "GEODESIC"), word="GEODESIC")


@check
def settings():
    big = grid("big", B)
    areas()
    with arcpy.EnvManager(extent=arcpy.Extent(20, 30, 60, 70)):
        w = big + 0
    ok("extent", (w.width, w.height, w.extent.XMin, w.extent.YMin) == (4, 4, 20, 30) and same(w.nan(), B[3:7, 2:6]))
    with arcpy.EnvManager(extent="23 34 57 66", snapRaster="big"):
        w = big + 0
    ok("snap raster", (w.extent.XMin, w.extent.YMin, w.extent.XMax, w.extent.YMax) == (20, 30, 60, 70))
    with arcpy.EnvManager(cellSize=5):
        w = big + 0
    ok("cell size", (w.width, w.height) == (20, 20) and same(w.nan(), np.kron(B, np.ones((2, 2)))))
    ok("where both are", (big + grid("a", A)).width == 3 and same((big + arcpy.Raster("a")).nan(), B[7:, :3] + A))
    with arcpy.EnvManager(mask="areas"):
        w = big + 0
    ok("mask", same(w.nan(), M))
    with arcpy.EnvManager(cellAlignment="ALIGN_WITH_PROCESSING_EXTENT"):
        stops(lambda: big + 0, word="cellAlignment")


@check
def cutting_out():
    grid("big", B)
    areas()
    e = ExtractByMask("big", "areas")
    ok("by mask", (e.width, e.height) == (10, 5) and same(e.nan(), M[5:]) and e.isInteger)
    ok("outside it", same(ExtractByMask("big", "areas", "OUTSIDE").nan(), np.where(np.isnan(M), B, N)))
    ok("by value", same(ExtractByAttributes("big", "VALUE = 40").nan(), np.where(B == 40, 40, N)))
    arcpy.management.Clip("big", "23 34 57 66", "c1")
    ok("Clip", same(cells("c1"), B[3:7, 2:6]))
    arcpy.Clip_management("big", "#", "c2", "areas", "", "ClippingGeometry", "NO_MAINTAIN_EXTENT")
    ok("Clip by shapes", same(cells("c2"), M[5:]))
    arcpy.management.Clip("big", None, "c4", "areas", None, "true", "true")
    ok("Clip as a model has it", same(cells("c4"), M[5:]))
    arcpy.management.Clip("big", "22 33 58 63", "c5", maintain_clipping_extent="MAINTAIN_EXTENT")
    e = arcpy.Describe("c5").extent
    ok("Clip that keeps the extent", same(cells("c5"), B[4:7, 2:6]) and (e.XMin, e.YMin, e.XMax, e.YMax) == (22, 33, 58, 63), e)
    arcpy.analysis.Clip("areas", "areas", "c3")
    ok("the Clip of features is another", arcpy.Describe("c3").shapeType == "Polygon")


@check
def shapes_to_cells():
    areas()
    arcpy.conversion.PolygonToRaster("areas", "v", "p1", "CELL_CENTER", "", 10)
    ok("polygons by centre", same(cells("p1")[0], [5] * 5 + [N] * 5) and same(cells("p1")[1], [5] * 5 + [7] * 5))
    arcpy.PolygonToRaster_conversion("areas", "t", "p2", "MAXIMUM_AREA", "", 20)
    ok("text values", rows("p2", "Value", "t") == [(1, "x"), (2, "y")])
    grid("big", B)
    with arcpy.EnvManager(extent="big"):
        arcpy.conversion.PolygonToRaster("areas", "v", "p3", "MAXIMUM_AREA", "", 20)
    ok("polygons by area", same(cells("p3")[3], [5, 5, 5, 7, 7]) and np.isnan(cells("p3")[1]).all() and same(cells("p3")[2], [5, 5, N, N, N]))
    shapes("spots", (Point(5, 5), {"v": 5}), (Point(6, 6), {"v": 9}), (Point(7, 7), {"v": 9}), (Point(95, 95), {"v": 2}))
    arcpy.conversion.PointToRaster("spots", "v", "p4", "MOST_FREQUENT", "", 10)
    ok("points", cells("p4")[-1, 0] == 9 and np.sum(arcpy.Raster("p4").known) == 2)


@check
def cells_to_shapes():
    areas()
    p = plane()
    arcpy.conversion.PolygonToRaster("areas", "v", "both", "CELL_CENTER", "", 10)
    arcpy.conversion.RasterToPolygon("both", "back", "NO_SIMPLIFY", "VALUE")
    ok("polygons", dict(rows("back", "gridcode", "SHAPE@AREA")) == {5: 2500.0, 7: 2000.0})
    stops(lambda: arcpy.conversion.RasterToPolygon("plane", "zz"), arcpy.ExecuteError, "000863")
    arcpy.conversion.RasterToPoint(grid("holes", F), "dots")
    dots = rows("dots", "pointid", "SHAPE@X", "SHAPE@Y", "grid_code")
    ok("points in the middles of cells with a value", dots[:3] == [(1, 5, 25, 1), (2, 25, 25, 3), (3, 5, 15, 4)] and len(dots) == 8, dots)
    arcpy.conversion.RasterToPolygon("both", "simple")
    ok("simplified outlines say so", any(level == 1 and "ArcGIS does not publish" in text for level, text in state.messages))
    ContourList("plane", "c1", [101, 105])
    ok("contours of a list", {v for v, in rows("c1", "Contour")} == {101.0, 105.0})
    arcpy.ddd.Contour(p, "c2", 2)
    ok("contours lie on the plane", all(abs(.3 * x - 4 * ((60 - y) / 10 - .5) - 1.5 + 100 - v) < 1e-6 for v, g in rows("c2", "Contour", "SHAPE@") for x, y in shapely.get_coordinates(g.shape)))
    arcpy.RasterDomain_3d("both", "domain", "POLYGON")
    ok("domain", rows("domain", "SHAPE@AREA") == [(40 * 40 + 50 * 30,)])
    with arcpy.EnvManager(outputCoordinateSystem=arcpy.SpatialReference(26910)):
        arcpy.conversion.RasterToPolygon("both", "utm", "NO_SIMPLIFY")
    ok("outlines in another system", arcpy.Describe("utm").spatialReference.factoryCode == 26910 and abs(arcpy.Describe("utm").extent.XMin - next(arcpy.da.SearchCursor("areas", ["SHAPE@"], "v = 5", arcpy.SpatialReference(26910)))[0].extent.XMin) < 1)


@check
def managing():
    f, big = grid("f", F), grid("big", B)
    grid("a", A), grid("high", np.full((3, 3), 1000.6), x=20), plane()
    arcpy.management.MosaicToNewRaster("a;high", "project.gdb", "m1", "", "32_BIT_FLOAT", 10, 1, "FIRST")
    ok("mosaic, the first on top", same(cells("m1"), np.hstack([A, np.full((3, 2), 1000.6)]), 1e-3))
    arcpy.management.MosaicToNewRaster(["a", "high"], "project.gdb", "m2", "", "16_BIT_UNSIGNED", 10, 1, "MEAN")
    ok("mosaic of means, whole", same(cells("m2")[0], [1, 2, 502, 1001, 1001]) and arcpy.Raster("m2").pixelType == "U16")
    arcpy.management.MosaicToNewRaster(["a", "high"], "project.gdb", "m3", "", None, 10, 1, "LAST")
    ok("8 bits hold up to 255", np.isnan(cells("m3")[0, 4]))
    arcpy.management.Resample("plane", "r", 5, "BILINEAR")
    r = arcpy.Raster("r")
    ok("Resample", (r.width, r.extent.XMin) == (14, 0) and same(r.nan()[5, 5], .3 * 27.5 - 1.5 - .4 * 27.5 + 2 + 100, 1e-4), r.nan()[5, 5])
    arcpy.management.ProjectRaster("big", "p", arcpy.SpatialReference(26910), "NEAREST", 10)
    ok("ProjectRaster", arcpy.Describe("p").spatialReference.factoryCode == 26910)
    about = lambda k: arcpy.management.GetRasterProperties("f", k)[0]  # noqa: E731
    ok("properties", [about(k) for k in ("MAXIMUM", "COLUMNCOUNT", "CELLSIZEX", "VALUETYPE", "ANYNODATA")] == ["9.5", "3", "10", "9", "1"])
    ok("to NumPy", same(arcpy.RasterToNumPyArray(f, nodata_to_value=-1), np.where(np.isnan(F), -1, F)) and same(arcpy.RasterToNumPyArray(big, arcpy.Point(20, 30), 4, 3), B[4:7, 2:6]))
    n = arcpy.NumPyArrayToRaster(np.array([[1, 0], [3, 4]]), arcpy.Point(100, 200), 5, 5, 0)
    ok("from NumPy", n.extent.XMax == 110 and np.isnan(n.nan()[0, 1]) and n.isInteger)
    back = R.load("project.gdb/back", R.geotiff(f))
    ok("a GeoTIFF there and back", same(back.nan(), F) and arcpy.Describe("back").spatialReference.factoryCode == 3005)


@check
def zones_and_neighbours():
    big = grid("big", B)
    areas()
    arcpy.sa.ZonalStatisticsAsTable("areas", "t", "big", "z1", "DATA", "ALL")
    z = {r[0]: r[1:] for r in rows("z1", "t", "COUNT", "AREA", "MEAN", "MIN", "STD")}
    ok("by polygons", same(z["x"], [25, 2500, B[5:, :5].mean(), 50, B[5:, :5].std()]) and same(z["y"], [20, 2000, B[6:, 5:].mean(), 65, B[6:, 5:].std()]), z)
    arcpy.conversion.PolygonToRaster("areas", "v", "both", "CELL_CENTER", "", 10)
    ZonalStatisticsAsTable("both", "VALUE", "big", "z2", "", "MEAN")
    ok("by a raster", same([v for v, in rows("z2", "MEAN")], [B[5:, :5].mean(), B[6:, 5:].mean()]))
    ok("neighbours", same(FocalStatistics(big, NbrRectangle(3, 3, "CELL"), "MEAN").nan()[4, 4], B[3:6, 3:6].mean()) and same(FocalStatistics(big, "Rectangle 3 3 CELL", "SUM").nan()[0, 0], B[:2, :2].sum()))


@check
def water():
    y, x = np.mgrid[0:20, 0:11]
    grid("valley", np.abs(x - 5) * 5. - y + 100.)  # runs south, down the middle
    acc = FlowAccumulation(FlowDirection(Fill("valley")))
    ok("all water ends in the valley", acc.nan()[-1, 5] == 219 and acc.nan()[:, 5].argmax() == 19)
    stream = Con(acc, 1, None, "VALUE > 50")
    arcpy.conversion.RasterToPolyline(stream, "lines", "NODATA", 0, "NO_SIMPLIFY")
    ok("the stream as a line", all(abs(px - 55) < 1e-9 for g, in rows("lines", "SHAPE@") for px, _ in shapely.get_coordinates(g.shape)))
    ok("height above it", same(FlowDistance(stream, "valley", FlowDirection("valley"), "VERTICAL").nan()[15, 5], 0))


@check
def distance():
    grid("big", B), grid("f", F), grid("cost", np.full((10, 10), 2.))
    shapes("spots", (Point(5, 5), {"v": 5}), (Point(95, 95), {"v": 2}))
    with arcpy.EnvManager(extent="big"):
        e = EucDistance("spots", None, 10).nan()
    ok("straight", same(e[0, 0], 90) and same(e[5, 5], math.hypot(50, 40)))
    ok("from every valid cell", e[0, 9] == 0 and same(EucDistance(IsNull("f")).nan(), np.zeros((3, 3))))
    shapes("from_", (Point(5, 5), {"v": 1})), shapes("to", (Point(95, 5), {"v": 3})), shapes("line", (LineString([(0, 50), (100, 50)]), {"v": 1}))
    far = DistanceAccumulation("from_", "", "", "cost", "", "", "", "", "way")
    ok("by cost", same(far.nan()[-1, 9], 180) and cells("way")[-1, 9] == 270)
    arcpy.sa.OptimalPathAsLine("to", far, "way", "path", "v", "BEST_SINGLE")
    ok("the cheapest way", same(rows("path", "DestID", "PathCost", "SHAPE@LENGTH"), [(3, 180, 90)]))
    with arcpy.EnvManager(extent="big"):
        d = LineDensity("line", None, 10, 20, "SQUARE_MAP_UNITS").nan()
    ok("density of lines", same(d[4, 5], 2 * math.sqrt(400 - 25) / (math.pi * 400), 1e-7))


@check
def sight():
    wall = np.zeros((9, 9))
    wall[:, 4] = 5
    grid("wall", wall)
    shapes("eye", (Point(5, 45), {"v": 1}))
    v = Viewshed("wall", "eye").nan()
    ok("hidden behind a wall", v[4, 3] == 1 and v[4, 4] == 1 and (v[:, 5:] == 0).all())
    arcpy.Visibility_3d("wall", "eye", "seen", "", "OBSERVERS", "NODATA", 1, "FLAT_EARTH", 0.13, "", "", "20 Meters")
    ok("over it from 20 m", cells("seen")[4, 8] == 1 and np.isnan(cells("seen")[4, 5]) and rows("seen", "OBS1") == [(1,)])


@check
def expressions():
    grid("a", A), grid("f", F)
    arcpy.gp.RasterCalculator_sa('Con(IsNull("f"), 0, "a" * 2)', "r1")
    ok("RasterCalculator", same(cells("r1"), np.where(np.isnan(F), 0, A * 2)))
    # The function of arcpy.sa takes a list of rasters and a name for each.
    ok("RasterCalculator with names", same(RasterCalculator(["a", "f"], ["x", "y"], "x * y + 1").nan(), A * F + 1))
    ok("RasterCalculator, one raster", same(RasterCalculator(["a"], ["x"], "(x / 4) * 100").nan(), A * 25))
    # On another grid: 20 m cells that start 10 m to the right of a's 10 m cells.
    grid("wide", np.array([[1.0, 2.0], [3.0, 4.0]]), cell=20, x=10)
    first = RasterCalculator(["a", "wide"], ["x", "y"], "x + y")
    ok("the first one's grid", (first.meanCellWidth, first.width) == (10, A.shape[1]) and np.isnan(first.nan()[:, 0]).all(), first.nan())
    ok("the last one's", RasterCalculator(["a", "wide"], ["x", "y"], "y * 1", "LastOf", "LastOf").meanCellWidth == 20)
    arcpy.gp.SingleOutputMapAlgebra_sa("INT(([a] * 3.5) DIV 2)", "r2")
    ok("the old map algebra", same(cells("r2"), np.trunc(A * 1.75)))
    ok("which cuts whole numbers", same(SingleOutputMapAlgebra("[a] DIV 2").nan(), A // 2) and same(SingleOutputMapAlgebra("SQR(SIN([a] DIV 57.29577951))").nan(), np.sin(np.radians(A)) ** 2, 1e-6))


@check
def heights_and_smoothing():
    grid("big", B), plane(), areas()
    shapes("one", (Point(5, 5), {"v": 1})), shapes("line", (LineString([(0, 50), (100, 50)]), {"v": 1}))
    arcpy.InterpolateShape_3d("plane", "one", "high")
    arcpy.AddZInformation_3d("high", "Z")
    ok("height of a point", same(rows("high", "Z", "SHAPE@Z"), [(80, 80)], 1e-4))
    arcpy.ddd.StackProfile("line", "big", "profile")
    t = rows("profile", "FIRST_DIST", "FIRST_Z", "SEC_DIST", "SRC_NAME")
    ok("a profile", len(t) == 10 and same([r[0] for r in t], np.arange(10) * 10) and t[3][3] == "big" and same(t[3][1], (B[4, 2] + B[4, 3] + B[5, 2] + B[5, 3]) / 4))
    shapes("round", (Point(0, 0).buffer(100), {"k": 1}))
    arcpy.cartography.SmoothPolygon("round", "smooth", "PAEK", "20 Meters")
    ok("smoothing keeps a circle", abs(rows("smooth", "SHAPE@AREA")[0][0] / (math.pi * 1e4) - 1) < 2e-3)
    ok("smoothing says it is not Esri's", any(level == 1 and "PAEK" in text for level, text in state.messages))
    arcpy.cartography.SmoothPolygon("areas", "joined", "PAEK", "30 Meters")
    g = [g.shape for g, in rows("joined", "SHAPE@")]
    ok("neighbours stay joined", len(g) == 2 and g[0].intersection(g[1]).area < 1e-6 and shapely.union_all(g).geom_type == "Polygon")


@check
def what_stays_out():
    grid("cost", np.full((10, 10), 2.))
    for name in ("PathDistance", "PathAllocation", "VfLinear"):
        stops(lambda: getattr(arcpy.sa, name)("one", "cost"), word="sa." + name)
    stops(lambda: arcpy.conversion.MultipatchToRaster("a", "b"), word="MultipatchToRaster")
    with arcpy.EnvManager(extent=arcpy.Extent(0, 0, 100000, 100000), cellSize=10):
        stops(lambda: arcpy.Raster("cost") + 1, arcpy.ExecuteError, "100 million cells")
    R.counted(4_000_000)
    ok("no word below 4 million cells", not state.messages)
    R.counted(4_000_001), R.counted(5_000_000)
    ok("one above", [level for level, _ in state.messages] == [1] and "Cancel" in state.messages[0][1])


@check
def older_scripts():
    import arcgisscripting
    gp = arcgisscripting.create(9.3)
    shapes("spots", (Point(5, 5), {"v": 5}), (Point(95, 95), {"v": 2}))
    gp.OverWriteOutput = 1
    cursor = gp.searchcursor("spots", "", "", "", "v A")
    got, row = [], cursor.next()
    while row:
        got.append((row.v, row.getValue("V"), row.shape.firstPoint.X))
        row = cursor.next()
    ok("the cursors of ArcGIS 9", got == [(2, 2, 95.0), (5, 5, 5.0)], got)
    changes = arcpy.UpdateCursor("spots")
    for row in changes:
        row.v = row.v * 10
        changes.updateRow(row)
    new = arcpy.InsertCursor("spots")
    row = new.newRow()
    row.v, row.shape = 7, arcpy.Point(1, 2)
    new.insertRow(row)
    ok("and their changes", rows("spots", "v", "SHAPE@XY") == [(50, (5.0, 5.0)), (20, (95.0, 95.0)), (7, (1.0, 2.0))])
    from arcpy import legacy
    now = dict(legacy.BEFORE)
    exec(legacy.compiled('a = 7 / 2, 7 / 2.0, round(2.5)\nb = 9\nb /= 2\ntry:\n  raise ValueError, "no"\nexcept ValueError, e:\n  c = str(e) <> "no"\nif 0: print "x"', "old.py"), now)
    ok("Python 2 divides whole numbers", (now["a"], now["b"], now["c"]) == ((3, 3.5, 3.0), 4, False))
    gp.Select_analysis("spots", "few", "v > 10")
    ok("tools in any case", int(gp.getcount_management("few").getOutput(0)) == 2)
    # A tool by its name alone, while only one toolbox has it. Clip is in two, for shapes and for rasters.
    gp.Merge(["few", "few"], "both")
    gp.Delete("few")
    ok("without a toolbox", int(gp.GetCount("both").getOutput(0)) == 4 and not arcpy.Exists("few"))
    stops(lambda: gp.Clip("both", "both", "c"), word="analysis, management")
    grid("ones", np.ones((3, 3)))
    ok("Pick without a path to write to", same(ras_of(arcpy.gp.Pick_sa("ones", ["ones", "ones"])), np.ones((3, 3))))


def ras_of(result):
    return R.ras(result).nan()


@check
def a_folder_asked_for_in_a_window():
    import tkinter
    import tkinter.filedialog
    from tkinter import filedialog
    root = tkinter.Tk()
    root.withdraw()
    ok("the folder of the run", filedialog.askdirectory(parent=root, title="Where to?") == "out" and "Where to?" in state.messages[-1][1])
    stops(lambda: tkinter.filedialog.askopenfilename(), word="askopenfilename")


@check
def the_extent_of_a_raster_limits_tools_on_shapes():
    grid("r", np.arange(100.).reshape(10, 10))
    shapes("two", (box(20, 20, 60, 60), {"v": 1}), (box(500, 0, 550, 50), {"v": 2}))
    for e in ("r", arcpy.Raster("r"), arcpy.Describe("r").extent):
        env.extent = e
        arcpy.analysis.Buffer("two", "near", "1 Meters")
        ok("Buffer", rows("near", "v") == [(1,)], rows("near", "v"))
        arcpy.ddd.InterpolateShape("r", "two", "high")
        ok("InterpolateShape", rows("high", "v") == [(1,)], rows("high", "v"))


@check
def a_shape_is_no_raster():
    shape = arcpy.Polygon(arcpy.Array([arcpy.Point(0, 0), arcpy.Point(9, 0), arcpy.Point(9, 9)]))
    arcpy.Describe(shape)
    arcpy.management.CopyFeatures([shape], "one")
    ok("and asking is no missing call", not state.missing and not R.is_raster(shape), state.missing)


@check
def long_lists_in_a_query():
    from arcpy import sql
    test = sql.where("v IN (%s)" % ", ".join(map(str, range(20000))))
    ok("numbers", [test(lambda n, v=v: v) for v in (3, 3.0, "3", 20000, 2.5, None)] == [True, True, True, False, False, False])
    ok("text", [sql.where("v NOT IN ('a', '7')")(lambda n, v=v: v) for v in ("a", "b", 7, None)] == [False, True, False, False])
    ok("mixed", [sql.where("v IN (1, 'b', NULL, -2)")(lambda n, v=v: v) for v in (1, "b", -2, "c")] == [True, True, True, False])


@check
def a_raster_opened_by_a_path_elsewhere():
    import run
    given = {"name": "t1 dem", "data": base64.b64encode(R.geotiff(grid("d", B))).decode()}
    code = 'import arcpy\nfor t in ("t1", "t2"):\n  p = "/maps/" + t + "-dem.asc"\n  if arcpy.Exists(p):\n    print(arcpy.Raster(p).maximum)\n    arcpy.management.CopyRaster(p, "copy")\n  else: print(t + " is not there")'
    out = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [], "rasters": [given], "params": []})))
    said = [t for _, t in out["messages"]]
    ok("the project's raster", out["ok"] and "99.0" in said and "t2 is not there" in said and sum("takes the place" in t for t in said) == 1, said)
    ok("its cells", [o["name"] for o in out["outputs"]] == ["copy"] and out["outputs"][0]["raster"]["high"] == 99)
    # A project name cannot begin with a digit, so two files can end up with names the script does not know.
    other = base64.b64encode(R.geotiff(grid("e", B + 1))).decode()
    given = [{"name": "a_dem", "file": "81a-dem", "data": given["data"]}, {"name": "a_dem_2", "file": "82a-dem", "data": other}]
    out = json.loads(run.start(json.dumps({"files": {"t.py": code.replace("t1", "82a")}, "main": "t.py", "epsg": 3005, "layers": [], "rasters": given, "params": []})))
    ok("by its file's name", [t for _, t in out["messages"] if re.fullmatch(r"[\d.]+", t)] == ["100.0"], out["messages"])


@check
def a_raster_tool_runs_by_its_name_and_form():
    import run
    # The ground rises 1 for each 10 across: a slope of 10 percent, facing west.
    given = [{"name": "dem", "data": base64.b64encode(R.geotiff(grid("d", [[float(c) for c in range(6)]] * 5))).decode()}]
    ask = lambda call, *params: json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [], "rasters": given, "live": True, "call": {"tool": call}, "params": [{"name": n, "type": t, "direction": "Output" if n.startswith("out_") else "Input", "value": v} for n, t, v in params]})))
    out = ask("sa.Slope", ("in_raster", "Raster Layer", "dem"), ("out_raster", "Raster Dataset", "steep"), ("output_measurement", "String", None))
    assert out["ok"], out["messages"]
    out = ask("sa.Slope", ("in_raster", "Raster Layer", "dem"), ("out_raster", "Raster Dataset", "steep"), ("output_measurement", "String", "PERCENT_RISE"))
    (made,) = out["outputs"]
    assert made["name"] == "steep" and abs(made["raster"]["low"] - 10) < 1e-4 and abs(made["raster"]["high"] - 10) < 1e-4
    out = ask("sa.Contour", ("in_raster", "Raster Layer", "dem"), ("out_polyline_features", "Feature Class", "lines"), ("contour_interval", "Double", "2"))
    assert out["ok"] and sorted(f["properties"]["Contour"] for f in out["outputs"][0]["features"]) == [2, 4], out["messages"]
    out = json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [], "rasters": given, "params": [], "lines": 'd = arcpy.da.Describe("dem")\nd["meanCellWidth"], d["width"], d["bandCount"]'})))
    assert out["messages"] == [[0, "(10.0, 6, 1)"]], out["messages"]


@check
def a_run_on_rasters():
    import run
    r = grid("dem", B)
    given = {"name": "My dem", "data": base64.b64encode(R.geotiff(r)).decode()}
    code = 'import arcpy\nfrom arcpy.sa import *\ndem = Raster(arcpy.GetParameterAsText(0))\n(dem + 1).save("up")\nFloat(dem).save(r"C:\\maps\\real.tif")\narcpy.management.AddField(dem, "note", "TEXT")\nprint dem.height'
    job = {"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [], "rasters": [given], "params": [{"name": "d", "type": "GPRasterLayer", "direction": "Input", "value": "My dem"}]}
    out = json.loads(run.start(json.dumps(job)))
    ok("runs, also from Python 2", out["ok"] and out["messages"][0][1].startswith("This script is written for Python 2") and out["messages"][1][1] == "10", out["messages"])
    up, real, changed = out["outputs"]
    ok("what the page is told", (up["name"], up["shape"], real["name"], changed["name"], changed["edited"]) == ("up", "Raster", "real", "My_dem", True))
    ok("size and range", [up["raster"][k] for k in ("width", "height", "cellX", "low", "high", "whole")] == [10, 10, 10, 1, 100, True] and len(up["features"]) == 100 and not real["features"])
    ok("the file", same(R.load("x", base64.b64decode(up["raster"]["data"])).nan(), B + 1))
    ok("the input is spared", any("added the fields note" in text for _, text in out["messages"]))


@check
def rasters_in_a_folder():
    import run
    west, east = (base64.b64encode(R.geotiff(grid(n, np.full((2, 2), v), 10, x))).decode() for n, v, x in (("west", 4, 0), ("east", 6, 20)))
    code = """import arcpy
from arcpy import env
env.workspace = arcpy.GetParameter(0)
tiles = arcpy.ListRasters()
arcpy.AddMessage(str(tiles))
arcpy.MosaicToNewRaster_management(tiles, arcpy.GetParameter(1), "both", 3005, "16_BIT_UNSIGNED", 10, 1, "MEAN")
"""
    job = {"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [], "params": [{"name": "f", "type": "DEFolder", "direction": "Input", "value": "Tiles"}, {"name": "g", "type": "DEWorkspace", "direction": "Input", "value": "project.gdb"}],
           "beside": {"Tiles": {"west.tif": west, "east.tif": east, "bad.tif": base64.b64encode(b"no").decode(), "notes.txt": ""}}}
    out = json.loads(run.start(json.dumps(job)))
    ok("lists them", out["ok"] and [m for level, m in out["messages"] if not level] == ["['east.tif', 'west.tif']"], out["messages"])
    ok("says which it cannot read", [m.split(":")[0] for level, m in out["messages"] if level] == ["bad.tif could not be read as a raster"])
    ok("only the new one comes back", [o["name"] for o in out["outputs"]] == ["both"] and not out["files"], out["outputs"])
    ok("values", same(R.load("x", base64.b64decode(out["outputs"][0]["raster"]["data"])).nan(), [[4, 4, 6, 6]] * 2))


@check
def a_model_with_a_raster_step():
    import run
    r = plane()
    port = lambda name, out=False, ids=None, value=None: {"name": name, "out": out, "ids": ids, "value": value}  # noqa: E731
    model = {
        "variables": [{"id": "1", "value": "My plane", "type": "GPRasterLayer", "given": True}, {"id": "2", "value": "C:\\x.gdb\\steep"}, {"id": "3", "value": "%scratchGDB%\\two"}],
        "steps": [
            {"label": "Slope", "call": "sa.Slope", "ports": [port("in_raster", ids=["1"]), port("out_raster", True, ["2"]), port("output_measurement", value="PERCENT_RISE")]},
            {"label": "Times", "call": "sa.Times", "ports": [port("in_raster_or_constant1", ids=["2"]), port("in_raster_or_constant2", value="2"), port("out_raster", True, ["3"])]},
        ],
        "show": ["2", "3"],
    }
    job = {"files": {}, "model": model, "epsg": 3005, "layers": [], "rasters": [{"name": "My plane", "data": base64.b64encode(R.geotiff(r)).decode()}], "params": []}
    out = json.loads(run.start(json.dumps(job)))
    ok("a step writes to its path", out["ok"] and [(o["name"], round(o["raster"]["low"], 3), round(o["raster"]["high"], 3)) for o in out["outputs"]] == [("steep", 50, 50), ("two", 100, 100)], out["messages"])
    # What a step writes in a folder is there after the run, though the model does not mark it for the map.
    model["steps"].append({"label": "Raster To Other Format", "call": "conversion.RasterToOtherFormat", "ports": [port("Input_Rasters", ids=["3"]), port("Output_Workspace", value="C:\\maps"), port("Raster_Format", value="TIFF")]})
    model["show"] = []
    out = json.loads(run.start(json.dumps(job)))
    ok("a file in a folder", out["ok"] and [o["name"] for o in out["outputs"]] == ["two"], out["messages"])


@check
def deflated_files():
    """Unpacked here, as GDAL in the browser cannot. Where GDAL can write such files, it also reads the result."""
    if sys.platform == "emscripten":
        return
    from rasterio.io import MemoryFile
    from rasterio.transform import from_origin

    def packed(a, **k):
        with MemoryFile() as m:
            with m.open(driver="GTiff", width=a.shape[1], height=a.shape[0], count=1, dtype=a.dtype, crs="EPSG:3005", transform=from_origin(0, 300, 1, 1), compress="deflate", **k) as o:
                o.write(a, 1)
            return m.read()
    chance = np.random.default_rng(3)
    for kind in ("float32", "int16", "uint8", "float64"):
        a = (chance.random((300, 270)) * 200).astype(kind)
        real, wide = kind.startswith("f"), kind == "float64"
        for k in ({}, {} if wide else {"predictor": 2}, {"predictor": 3} if real else {}, {"tiled": True, "blockxsize": 64, "blockysize": 64, "predictor": 3 if wide else 2}, {"BIGTIFF": "YES"}, {"ENDIANNESS": "BIG", "predictor": 3 if real else 2}):
            with MemoryFile(R.inflated(packed(a, **k))) as m, m.open() as s:
                ok("%s %s" % (kind, k), (s.read(1) == a).all() and s.compression is None)


@check
def the_lists_the_page_reads():
    from arcpy.core import NAMES, TOOLS
    from arcpy.spatial import SPATIAL, THREE_D
    ok("sa", {"sa." + n.lower() for n in SPATIAL} <= set(TOOLS) and {"gp." + n.lower() for n in SPATIAL} == {n for n in TOOLS if n.startswith("gp.")})
    ok("ddd", {"ddd." + n.lower() for n in THREE_D} <= set(TOOLS) and set(THREE_D) <= set(SPATIAL))
    ok("names", all(n.lower() in TOOLS for n in NAMES) and "Con" in arcpy.sa.__all__ and arcpy.CheckExtension("Spatial") == "Available")
