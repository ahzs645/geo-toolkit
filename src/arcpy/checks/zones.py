"""Checks of the tools that put shapes on a raster: zones, extraction and sums over cells."""
import arcpy
import numpy as np
import shapely
from arcpy import env
from arcpy.data import SpatialReference, _to
from arcpy.sa import *  # noqa: F403  (as scripts write it)
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, grid, ok, rows, same
from arcpy import raster as R
from shapely.geometry import LineString, Point, box

CHECKS = []
N = np.nan


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def moved(name, epsg, *shapes):
    """Shapes of BC Albers written in another system, with vertices added so that straight sides stay so."""
    there = SpatialReference(epsg)
    load("project.gdb/" + name, [(_to(shapely.segmentize(g, 5), SpatialReference(3005), there.crs), v) for g, v in shapes], epsg)


@check
def zones_in_another_system():
    """A raster in Kentucky's feet or BC Albers with zones in degrees, UTM or its own system gives the same numbers."""
    X, Y = 1_200_000, 480_000
    v = np.arange(100.0).reshape(10, 10)
    R.load("project.gdb/v", (v, X, Y, 10), 3005)
    blocks = [(box(X + 1, Y + 51, X + 49, Y + 99), {"k": "nw"}), (box(X + 51, Y + 1, X + 99, Y + 49), {"k": "se"})]
    nw, se = v[:5, :5], v[5:, 5:]
    for epsg in (3005, 4326, 32610, 3857, 4269):
        moved("zones", epsg, *blocks)
        ZonalStatisticsAsTable("zones", "k", "v", "t", "DATA", "MEAN")
        ok("table %d" % epsg, rows("t", "k", "COUNT", "AREA", "MEAN") == [("nw", 25, 2500, nw.mean()), ("se", 25, 2500, se.mean())], rows("t", "k", "COUNT", "AREA", "MEAN"))
        want = np.full((10, 10), N)
        want[:5, :5], want[5:, 5:] = nw.sum(), se.sum()
        ok("raster %d" % epsg, same(ZonalStatistics("zones", "k", "v", "SUM").nan(), want))
        ok("mask %d" % epsg, np.array_equal(~np.isnan(ExtractByMask("v", "zones").nan()), ~np.isnan(want)))
        env.mask = "zones"
        ok("mask setting %d" % epsg, np.array_equal(~np.isnan(Plus("v", 1).nan()), ~np.isnan(want)))
        env.mask = None
        arcpy.management.Clip("v", None, "cut", "zones", None, "ClippingGeometry")
        ok("clip %d" % epsg, np.nansum(arcpy.Raster("cut").nan()) == nw.sum() + se.sum())
        # From a point in that system, over a cost of 1 for each unit.
        moved("well", epsg, (Point(X + 5, Y + 5), {"n": 1}))
        far = DistanceAccumulation("well", None, None, CreateConstantRasterLike("v"))
        ok("distance %d" % epsg, abs(far.nan()[9, 9] - 90) < 1e-6 and abs(far.nan()[0, 0] - 90) < 1e-6, far.nan()[9])


def CreateConstantRasterLike(name):
    r = arcpy.Raster(name)
    return R.made(np.ones(r.v.shape), r.frame)


@check
def an_empty_date_is_no_value():
    """dBASE holds 00000000 for a date left empty."""
    import run
    import json
    row = {"type": "Feature", "id": 1, "geometry": {"type": "Point", "coordinates": [1_200_000, 480_000]}, "properties": {"SEEN": "0000-00-00", "MADE": "2020-05-01"}}
    job = {"files": {}, "epsg": 3005, "layers": [{"name": "Plots", "epsg": 3005, "fields": [{"name": "SEEN", "type": "Date"}, {"name": "MADE", "type": "Date"}], "features": [row]}], "params": [
        {"name": "in_features", "type": "Feature Layer", "direction": "Input", "value": "Plots"}, {"name": "out_feature_class", "type": "Feature Class", "direction": "Output", "value": "b"},
        {"name": "buffer_distance_or_field", "type": "Linear Unit", "direction": "Input", "value": "10 Meters"}], "call": {"tool": "analysis.Buffer", "settings": {}}}
    out = json.loads(run.start(json.dumps(job)))
    p = out["ok"] and out["outputs"][0]["features"][0]["properties"]
    ok("the buffer has none", p and p["SEEN"] is None and p["MADE"].startswith("2020-05-01"), out["messages"])
