"""Checks of the raster functions, and of rasters with several bands, by hand."""
import importlib
import json

import arcpy
import numpy as np
from arcpy import raster as R
from arcpy.core import TOOLS
from arcpy.state import ExecuteError, Unsupported, state
from calls import stops
from rasters import A, F, N, cells, check as fresh, grid, ok, plane, same, shapes
from rasters import CHECKS as TAKEN
from shapely.geometry import box

CHECKS = []
fn = importlib.import_module("arcpy.functions")


def check(f):
    fresh(f)
    CHECKS.append(TAKEN.pop())
    return f


def bands(name, *values):
    r = R.stacked([grid("%s_%d" % (name, i), v) for i, v in enumerate(values)])
    return R.put(r, "project.gdb/" + name)[0]


def inner(r):
    return r.nan()[1:-1, 1:-1]


@check
def several_bands():
    r = arcpy.Raster(bands("many", A, A * 2, F))
    ok("counted", r.bandCount == 3 and r.bandNames == ["Band_1", "Band_2", "Band_3"])
    ok("one by its path", same(arcpy.Raster("project.gdb/many/Band_2").nan(), A * 2))
    ok("as an array", same(np.nan_to_num(arcpy.RasterToNumPyArray(r, nodata_to_value=0)), np.nan_to_num([A, A * 2, F])))
    back = R.load("project.gdb/back", R.geotiff(r))
    ok("through a GeoTIFF", back.bandCount == 3 and all(same(a.nan(), b.nan()) for a, b in zip(back.bands(), r.bands())), back.pixelType)
    named = R.load("project.gdb/named", R.geotiff(R.stacked(r.bands(), ["Red", "Green", "NIR"])))
    ok("with its names", named.bandNames == ["Red", "Green", "NIR"] and same(named.getRasterBands("NIR").nan(), F))
    ok("made of an array", same(arcpy.NumPyArrayToRaster(np.stack([A, A + 1])).bands()[1].nan(), A + 1))
    arcpy.management.Clip("project.gdb/many", "10 0 30 20", "project.gdb/part")
    ok("clipped", same(arcpy.Raster("project.gdb/part/Band_2").nan(), [[10, 12], [16, 18]]) and arcpy.Raster("project.gdb/part").bandCount == 3)
    ok("counted by a tool", str(arcpy.management.GetRasterProperties("project.gdb/many", "BANDCOUNT")) == "3" and str(arcpy.management.GetRasterProperties("project.gdb/many", "MAXIMUM", "Band_2")) == "18")
    (r + 1).nan()
    ok("a tool says it takes one band", any("3 bands" in text for _, text in state.messages))


@check
def surfaces():
    plane()
    ok("slope", same(inner(fn.Slope("plane")), np.full((4, 5), 26.565052), 1e-4))
    ok("percent", same(inner(fn.Slope("plane", "PERCENT_RISE", 2)), np.full((4, 5), 100), 1e-4))
    # 10 ^ 0.664 x 0.024 = 0.11072, so the ground is 1.11072 times as steep.
    ok("scaled", same(inner(fn.Slope("plane", "SCALED")), np.full((4, 5), np.degrees(np.arctan(0.5 * (1 + 10 ** 0.664 * 0.024)))), 1e-4))
    ok("up to the edge", same(fn.Slope("plane").nan(), np.full((6, 7), 26.565052), 1e-4) and same(fn.Aspect("plane").nan(), np.full((6, 7), 216.8699), 1e-3))
    ok("no edge", np.isnan(fn.Slope("plane", remove_edge_effect="true").nan()).sum() == 22)
    # It faces 216.87 degrees: cos 45 x cos 26.565 + sin 45 x sin 26.565 x cos(315 - 216.87) = 0.5877
    ok("hillshade", same(inner(fn.Hillshade("plane")), np.full((4, 5), 150)))
    r = fn.AspectSlope("plane")
    ok("aspect-slope", same(inner(r), np.full((4, 5), 36)))
    row = next(x for x in r.rows.values() if x["Value"] == 36)
    ok("its colours", (row["Red"], row["Green"], row["Blue"], row["ClassName"]) == (231, 111, 122, "Moderate slope to the southwest"), row)
    grid("flat", np.full((4, 4), 5.))
    ok("flat ground is one class", np.nanmin(inner(fn.AspectSlope("flat"))) == np.nanmax(fn.AspectSlope("flat").nan()) == 19)
    x = np.arange(-3, 4)
    grid("hump", np.tile(-1. * x ** 2, (5, 1)))
    ok("a hump", same(inner(fn.Curvature("hump")), np.full((3, 5), 2)))
    ok("along the slope", same(inner(fn.Curvature("hump", "PROFILE"))[:, 0], [-2] * 3) and same(inner(fn.Curvature("hump", "PLANFORM")), np.zeros((3, 5))))
    y, x = np.mgrid[-4:5, -4:5]
    grid("dome", 200. - x ** 2 - y ** 2)
    a, b, c = (fn.Curvature("dome", k).nan()[2, 6] for k in ("STANDARD", "PROFILE", "PLANFORM"))
    ok("standard is planform less profile", same([a, b, c], [4, -2, 2]), (a, b, c))
    grid("two", [[0., 100]])
    r = fn.ShadedRelief("two", "#ff0000,#0000ff")
    ok("a colour in three bands", r.bandCount == 3 and r.pixelType == "U8" and r.bandNames == ["Red", "Green", "Blue"])
    stops(lambda: fn.Hillshade("plane", "MULTIDIRECTIONAL"), Unsupported, "several directions")


@check
def pictures():
    grid("a", A)
    ok("sharpen", fn.Convolution("a").nan()[1, 1] == 5 * 2 - .25 * (2 + 4 + 6 + 8))
    ok("east", fn.Convolution("a", "GRADIENT_EAST").nan()[1, 1] == (1 + 8 + 7) - (3 + 12 + 9))
    ok("smooth", same(fn.Convolution("a", "SMOOTHING_3X3").nan()[1, 1], 5))
    ok("own", same(fn.Convolution("a", "USER_DEFINED", "0 0 0\n0 0 1\n0 0 0").nan(), [[2, 3, 3], [5, 6, 6], [8, 9, 9]]))
    stops(lambda: fn.Convolution("a", "USER_DEFINED", "1 2/3 4"), ExecuteError, "odd")
    ok("statistics", same(fn.Statistics("a", "MAXIMUM").nan(), [[5, 6, 6], [8, 9, 9], [8, 9, 9]]))
    grid("f", F)
    ok("only NoData", same(fn.Statistics("f", "MEAN", 3, 3, "true").nan(), [[1, (1 + 3 + 4 + 0 + 6) / 5, 3], [4, 0, 6], [7, 8, 9.5]]))
    ok("min max", same(fn.Stretch("a", "MINMAX").nan(), np.floor((A - 1) / 8 * 255 + .5)) and fn.Stretch("a", "MINMAX").pixelType == "U8")
    # The mean is 5 and the deviation 2.58199: one of them each way is 2.41801 to 7.58199.
    ok("deviations", same(fn.Stretch("a", "STDDEV", 0, 100, 1).nan(), [[0, 0, 11], [31, 50, 69], [89, 100, 100]]))
    ok("gamma", same(fn.Stretch("a", "MINMAX", 0, 100, use_gamma="true", gamma=2).nan()[0], np.floor(100 * np.sqrt([0, 1 / 8, 2 / 8]) + .5)))
    r = fn.AttributeTable("a", [["1", "low", "#ff0000"], ["9", "high", ""]])
    ok("a table", [(x["Value"], x["ClassName"], x["Red"], x["Blue"]) for x in r.rows.values() if x["ClassName"]] == [(1, "low", 255, 0), (9, "high", None, None)] and r.rows[1]["Count"] == 1)
    ok("gray", [x["Green"] for x in fn.Colormap("a", colormap="GRAY").rows.values()] == list(range(1, 10)))
    stops(lambda: fn.AttributeTable("f", [["1", "x", ""]]), ExecuteError, "whole")


@check
def values():
    grid("a", A)
    ok("a range ends before its end", same(fn.Remap("a", "1 4 10;4 4 20;5 9 NODATA").nan(), [[10, 10, 10], [20, N, N], [N, N, 9]]))
    ok("the row for cells without a value", same(fn.Remap(fn.Remap("a", "1 4 10;4 10 NODATA"), "10 10 1;NODATA 0").nan(), [[1] * 3, [0] * 3, [0] * 3]) and same(fn.Remap("a", "1 4 10;4 10 5;NODATA NODATA").nan(), [[10] * 3, [5] * 3, [5] * 3]))
    ok("others go", same(fn.Remap("a", "1 4 10", change_missing_to_nodata="true").nan(), [[10] * 3, [N] * 3, [N] * 3]))
    ok("others get a value", same(fn.Remap("a", "1 4 10", 0).nan(), [[10] * 3, [0] * 3, [0] * 3]))
    grid("r", [[-.2, .1, .5]])
    ok("decimals", same(fn.Remap("r", "-1.5 .099 1;.099 .269 2;.269 2 5").nan(), [[1, 2, 5]]) and fn.Remap("r", "-1.5 .099 1;.099 .269 2;.269 2 5").isInteger)
    bands("two", [[0, 0, 5, 8]], [[0, 1, 0, 17]])
    ok("any", same(fn.Mask("two", [["1", "0"], ["2", "0"]]).bands()[1].nan(), [[N, N, N, 17]]))
    ok("all", same(fn.Mask("two", [["1", "0"], ["2", "0"]], None, "MATCH_ALL").bands()[0].nan(), [[N, 0, 5, 8]]))
    ok("ranges", same(fn.Mask("two", None, [["1", "5", "10"], ["2", "1", "1"]]).bands()[0].nan(), [[N, 0, 5, 8]]))
    shapes("part", (box(0, 0, 20, 20), {"v": 1}))
    ok("clip", same(fn.Clip("a", "OUTSIDE", "part").nan(), [[4, 5], [7, 8]]) and same(fn.Clip("a", "INSIDE", "part").nan(), [[1, 2, 3], [N, N, 6], [N, N, 9]]))
    ok("clip by numbers", same(fn.Clip("a", "INSIDE", None, "0 0 20 20").nan(), [[1, 2, 3], [N, N, 6], [N, N, 9]]) and same(fn.Clip("a", extent="0 0 20 20").nan(), [[4, 5], [7, 8]]))


@check
def work_on_bands():
    bands("b", [[2., 4, 0]], [[6., 4, 0]], [[1., 2, 3]])
    ok("extract", same([x.nan() for x in fn.ExtractBands("b", "3 1").bands()], [[[1, 2, 3]], [[2, 4, 0]]]))
    stops(lambda: fn.ExtractBands("b", "7"), ExecuteError, "no band 7")
    ok("composite", same([x.nan() for x in fn.CompositeBands(["b", "b"]).bands()][3], [[2, 4, 0]]))
    ok("NDVI by name", same(fn.BandArithmetic("b", "NDVI", "2 1").nan(), [[.5, 0, N]]))
    ok("NDVI as a byte", same(fn.NDVI("b", 1, 2).nan(), [[150, 100, N]]) and fn.NDVI("b", 1, 2).pixelType == "U8")
    ok("a formula", same(fn.BandArithmetic("b", "USER_DEFINED", "(B2 - B1)/2(B3 * B3)").nan(), [[2, 0, 0]]))
    ok("powers and signs", same(fn.BandArithmetic("b", "USER_DEFINED", "B1^2 + (-b3) * 0.5").nan(), [[3.5, 15, -1.5]]))
    ok("SAVI", same(fn.BandArithmetic("b", "SAVI", "2 1 0.5").nan(), [[4 / 8.5 * 1.5, 0, 0]]))
    stops(lambda: fn.BandArithmetic("b", "NBR", "2"), ExecuteError, "NIR, SWIR")
    stops(lambda: fn.BandArithmetic("b", "USER_DEFINED", "__import__('os')"), ExecuteError, "cannot be read")
    stops(lambda: fn.BandArithmetic("b", "USER_DEFINED", "B1 +"), ExecuteError, "cannot be read")
    ok("arithmetic", same(fn.Arithmetic("b", "2", "MULTIPLY").bands()[1].nan(), [[12, 8, 0]]))
    grid("a", A)
    grid("c", A[::-1])
    ok("cell statistics", same(fn.CellStatistics(["a", "c"], "RANGE").nan(), [[6] * 3, [0] * 3, [6] * 3]) and same(fn.CellStatistics(["a", "c"], "VARIETY").nan(), [[2] * 3, [1] * 3, [2] * 3]))
    ok("weighted sum", same(fn.WeightedSum([["a", "VALUE", "0.5"], ["c", "", "2"]]).nan(), A * .5 + A[::-1] * 2))


def step(tool, inputs=None, pixel=None, **values):
    kinds = {"raster": "Raster Layer", "dem": "Raster Layer", "rasters": "Raster Layer", "z_factor": "Double"}
    return {"tool": tool, "params": [{"name": k, "type": kinds.get(k, "String"), "value": v} for k, v in values.items()], "inputs": inputs or {}, "pixel": pixel}


@check
def chains():
    import run
    y, x = np.mgrid[0:6, 0:7]
    r = R.load("project.gdb/tmp", (3. * x - 4. * y + 100, 0, 0, 10), 3005)
    import base64
    data = base64.b64encode(R.geotiff(r)).decode()
    # "Slope" stands for a step in the outer function, and for a layer's own name in none.
    chain = step("functions.Remap", {"Slope_dem": step("functions.Slope", {"it": {"layer": "dem"}}, dem="it", z_factor="1")}, "U8", raster="Slope_dem", remap="0 20 1;20 30 2;30 90 3")
    job = {"files": {}, "main": "", "tool": None, "epsg": 3005, "layers": [], "rasters": [{"name": "dem", "data": data}], "live": True, "call": {"tool": "functions.Chain", "settings": {}},
           "params": [{"name": "raster_function", "type": "String", "direction": "Input", "value": json.dumps(chain)}, {"name": "out_raster_dataset", "type": "Raster Dataset", "direction": "Output", "value": "Steepness"}]}
    out = json.loads(run.start(json.dumps(job)))
    assert out["ok"], out["messages"]
    ok("one output", [o["name"] for o in out["outputs"]] == ["Steepness"], [o["name"] for o in out["outputs"]])
    got = R.load("project.gdb/got", base64.b64decode(out["outputs"][0]["raster"]["data"]))
    ok("worked out", got.pixelType == "U8" and (inner(got) == 2).all())
    job["params"][0]["value"] = json.dumps(step("functions.Slope", {"it": {"layer": "gone"}}, dem="it"))
    out = json.loads(run.start(json.dumps(job)))
    ok("a missing raster is named", not out["ok"] and any("gone" in m for _, m in out["messages"]), out["messages"])
    grid("a", A)
    ok("a name can mean two things", same(fn.worked(step("functions.Arithmetic", {"a": step("sa.Plus", in_raster_or_constant1="a", in_raster_or_constant2="1")}, raster="a", raster2="a", operation="MINUS")).nan(), A * 0))
    ok("pixel types", same(fn.recast(arcpy.Raster("a") * 100, "U8").nan(), np.minimum(A * 100, 255)))
    assert "functions.chain" in TOOLS and cells("a").shape == (3, 3)
