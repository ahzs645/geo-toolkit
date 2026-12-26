"""Checks of small tools that published toolboxes call: weighted neighbourhoods, moved rasters, simpler lines, counted values."""
import arcpy
import numpy as np
import run
from arcpy.sa import *  # noqa: F403
from calls import CHECKS as ALREADY, check as fresh, stops
from rasters import A, N, cells, grid, ok, rows, same, shapes
from shapely.geometry import LineString, Polygon, box

CHECKS = []


def check(f):
    CHECKS.append(fresh(f))
    ALREADY.pop()
    return f


def kernel(name, text):
    with open(name, "w") as f:
        f.write(text)
    return name


@check
def weights():
    """The cells and kernels of Esri's page on the types of neighborhood."""
    grid("esri", [[4, 6, 7], [6, 7, 8], [4, 5, 6]])
    near = kernel("near.txt", "3 3\n0 .5 0\n.5 2 .5\n0 .5 0\n")
    middle = lambda hood, stat: FocalStatistics("esri", hood, stat).nan()[1, 1]
    ok("weighted mean", same(middle(NbrWeight(near), "MEAN"), 6.625), middle(NbrWeight(near), "MEAN"))
    ok("weighted deviation", same(middle(NbrWeight(near), "STD"), 0.85696, 1e-5), middle(NbrWeight(near), "STD"))
    slope = "3 3; -1 -2 -1; 0 0 0; 1 2 1"
    ok("weighted sum", middle(NbrWeight(slope), "SUM") == -3)
    ok("as text", middle("WEIGHT near.txt", "MEAN") == 6.625)
    stops(lambda: middle(NbrWeight(near), "MAXIMUM"), arcpy.ExecuteError, "Mean, Standard deviation and Sum")
    stops(lambda: middle(NbrWeight("none.txt"), "SUM"), arcpy.ExecuteError, "does not exist")
    stops(lambda: middle(NbrWeight("3 3; 1 2"), "SUM"), arcpy.ExecuteError, "width and a height")
    ok("an irregular neighbourhood", middle(NbrIrregular("3 3; 1 0 1; 0 0 0; 1 0 1"), "SUM") == 4 + 7 + 4 + 6)
    grid("nine", A)
    ok("a wedge to the north-east", same(FocalStatistics("nine", NbrWedge(1.5, 0, 90, "CELL"), "SUM").nan(), [[3, 5, 3], [12, 16, 9], [24, 28, 15]]), FocalStatistics("nine", NbrWedge(1.5, 0, 90, "CELL"), "SUM").nan())


@check
def moved():
    grid("a", A)
    arcpy.management.Shift("a", "b", "15", "-5")
    r = arcpy.Raster("b")
    ok("the cells stay, the corner moves", same(r.nan(), A) and (r.extent.XMin, r.extent.YMin) == (15, -5), r.extent)
    arcpy.management.Shift("a", "c", 12, 27, "a")
    ok("onto the cells of another", (arcpy.Raster("c").extent.XMin, arcpy.Raster("c").extent.YMin) == (10, 30))


@check
def by_a_table():
    grid("a", A)
    arcpy.management.CreateTable("project.gdb", "remap")
    for n in ("low", "high", "to_"):
        arcpy.management.AddField("remap", n, "LONG")
    with arcpy.da.InsertCursor("remap", ["low", "high", "to_"]) as c:
        for row in ((1, 3, 10), (3, 6, 20)):
            c.insertRow(row)
    ok("ranges", same(ReclassByTable("a", "remap", "low", "high", "to_", "NODATA").nan(), [[10, 10, 10], [20, 20, 20], [N, N, N]]))
    ok("the rest stays", same(ReclassByTable("a", "remap", "low", "high", "to_").nan()[2], [7, 8, 9]))


@check
def written_out():
    grid("f", [[1.5, N], [3, 4]])
    path = arcpy.conversion.RasterToASCII("f", "f.asc")[0]
    lines = open(path).read().split("\n")
    ok("the head", lines[:6] == ["ncols 2", "nrows 2", "xllcorner 0", "yllcorner 0", "cellsize 10", "NODATA_value -9999"], lines)
    ok("the cells", lines[6:8] == ["1.5 -9999", "3 4"], lines)
    arcpy.conversion.ASCIIToRaster(path, "back", "FLOAT")
    ok("and read again", same(cells("back"), [[1.5, N], [3, 4]]))


@check
def simpler():
    shapes("lines", (LineString([(0, 0), (50, 4), (100, 0), (150, 30), (200, 0)]), {"n": 1}), (LineString([(0, 50), (1, 52), (0, 50)]), {"n": 2}))
    arcpy.cartography.SimplifyLine("lines", "thin", "POINT_REMOVE", 5)
    ok("corners under the tolerance go", [(n, g.pointCount) for n, g in rows("thin", "n", "SHAPE@")] == [(1, 4)], rows("thin", "n", "SHAPE@"))
    ok("what collapsed is a point", rows("thin_Pnt", "InLine_FID") == [(2,)])
    shapes("wavy", (Polygon([(0, 0), (100, 0), (100, 50), (101, 60), (100, 100), (0, 100)]), {"n": 1}), (Polygon([(100, 0), (200, 0), (200, 100), (100, 100), (101, 60), (100, 50)]), {"n": 2}), (box(400, 0, 403, 3), {"n": 3}))
    arcpy.cartography.SimplifyPolygon("wavy", "plain", "POINT_REMOVE", 5, "50 SquareMeters")
    got = rows("plain", "n", "SHAPE@AREA")
    ok("neighbours stay joined, small ones go", sorted(got) == [(1, 10000), (2, 10000)], got)
    stops(lambda: arcpy.cartography.SimplifyLine("lines", "x", "BEND_SIMPLIFY", 5), Exception, "BEND_SIMPLIFY")


@check
def counted():
    shapes("trees", *((box(i, 0, i + 1, 2), {"kind": k, "age": a}) for i, (k, a) in enumerate([("fir", 10), ("pine", 5), ("fir", 30)])))
    arcpy.analysis.Frequency("trees", "often", "kind", "age")
    ok("how often, and the sums", rows("often", "FREQUENCY", "kind", "age") == [(2, "fir", 40), (1, "pine", 5)], rows("often", "FREQUENCY", "kind", "age"))
    arcpy.CalculateAreas_stats("trees", "sized")
    ok("areas", rows("sized", "kind", "F_AREA") == [("fir", 2), ("pine", 2), ("fir", 2)])
    shapes("bits", (LineString([(0, 0), (1, 0)]), {"n": 1}), (LineString([(1, 0), (2, 0)]), {"n": 1}), (LineString([(5, 0), (6, 0)]), {"n": 1}))
    arcpy.management.UnsplitLine("bits", "whole", "n")
    ok("lines that meet become one", sorted(g.length for g, in rows("whole", "SHAPE@")) == [1, 2])


@check
def called():
    """What fields and new feature classes are called goes back to the page with them."""
    shapes("trees", (box(0, 0, 1, 1), {"kind": "fir"}))
    out = arcpy.conversion.ExportFeatures("trees", "copied", field_mapping='tree_kind "Kind of tree" true true false 20 Text 0 0,First,#,trees,kind,0,20')[0]
    data = run.arcpy.core.state.data[out.lower()]
    ok("a field map's alias", [(f["name"], f.get("alias")) for f in run.dump(data)["fields"]] == [("tree_kind", "Kind of tree")], run.dump(data)["fields"])
    made = arcpy.management.CreateFeatureclass("memory", "roads", "POLYLINE", out_alias="Roads of the park")[0]
    ok("a feature class's own", run.dump(run.arcpy.core.state.data[made.lower()]).get("alias") == "Roads of the park")
