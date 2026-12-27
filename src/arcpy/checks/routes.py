"""Checks of routes and events, of shapes from tables and of points along lines, with places worked out by hand."""
import math

import arcpy
import numpy as np
import pyproj
import shapely
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import LineString, MultiLineString, Point, box

CHECKS = []
X, Y = 1_000_000, 500_000
way = lambda *at: LineString([(X + x, Y + y) for x, y in at])


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def marks(name):
    """The corners of each route: x, y and measure."""
    return [[(round(p.X - X, 6), round(p.Y - Y, 6), round(p.M, 6)) for part in g for p in part] for g, in arcpy.da.SearchCursor(name, ["SHAPE@"])]


@check
def routes_by_length():
    # Two pieces that meet, the second drawn the other way round, and a line 30 m further on.
    load("project.gdb/roads", [(way((0, 0), (100, 0)), {"R": "a", "L": 1.0}), (way((100, 50), (100, 0)), {"R": "a", "L": 2.0}), (way((100, 80), (100, 100)), {"R": "a", "L": 5.0}), (way((0, 0), (0, 10)), {"R": "", "L": 0.0})])
    arcpy.lr.CreateRoutes("roads", "R", "r1", "LENGTH", coordinate_priority="LOWER_LEFT")
    ok("one route, without a line that has no id", rows("r1", "R") == [("a",)] and [f.name for f in arcpy.ListFields("r1")] == ["OBJECTID", "Shape", "R", "Shape_Length"])
    ok("from the corner on, without the gap", marks("r1") == [[(0, 0, 0), (100, 0, 100), (100, 50, 150), (100, 80, 150), (100, 100, 170)]], marks("r1"))
    arcpy.CreateRoutes_lr("roads", "R", "r2", "LENGTH", "", "", "UPPER_RIGHT", 2, 10, "NO_IGNORE")
    ok("from the other corner, with the gap, times 2 and 10 more", marks("r2") == [[(100, 100, 10), (100, 80, 50), (100, 50, 110), (100, 0, 210), (0, 0, 410)]], marks("r2"))
    arcpy.lr.CreateRoutes("roads", "R", "r3", "ONE_FIELD", "L", coordinate_priority="LOWER_LEFT")
    ok("by a field", marks("r3") == [[(0, 0, 0), (100, 0, 1), (100, 50, 3), (100, 80, 3), (100, 100, 8)]], marks("r3"))
    d, g = arcpy.Describe("r1"), next(arcpy.da.SearchCursor("r1", ["SHAPE@"]))[0]
    ok("what says that it has measures", d.hasM and not arcpy.Describe("roads").hasM and g.hasM and (g.firstPoint.M, g.lastPoint.M) == (0, 170))
    arcpy.management.CopyFeatures("r1", "r4")
    arcpy.management.Project("r1", "r5", arcpy.SpatialReference(4326))
    ok("copies keep them", marks("r4") == marks("r1") and [p.M for g, in arcpy.da.SearchCursor("r5", ["SHAPE@"]) for part in g for p in part] == [0, 100, 150, 150, 170])


@check
def events_on_routes():
    load("project.gdb/line", [(way((0, 0), (100, 0), (100, 100)), {"ID": 7, "A": 1000.0, "B": 1400.0}), (way((0, 200), (50, 200)), {"ID": 8, "A": 50.0, "B": 0.0})])
    arcpy.lr.CreateRoutes("line", "ID", "routes", "TWO_FIELDS", "A", "B")
    ok("measures between two fields", marks("routes") == [[(0, 0, 1000), (100, 0, 1200), (100, 100, 1400)], [(0, 200, 50), (50, 200, 0)]], marks("routes"))
    load("project.gdb/signs", [(None, {"RT": 7.0, "M": 1100.0, "TO": 1300.0, "OFF": 5.0}), (None, {"RT": 7.0, "M": 1300.0, "TO": 1310.0, "OFF": -5.0}), (None, {"RT": 8.0, "M": 20.0, "TO": 40.0, "OFF": 5.0}), (None, {"RT": 8.0, "M": 51.0, "TO": 60.0, "OFF": 0.0})])
    at = lambda name: [None if xy is None else (round(xy[0] - X, 6), round(xy[1] - Y, 6)) for xy, in arcpy.da.SearchCursor(name, ["SHAPE@XY"])]
    arcpy.lr.MakeRouteEventLayer("routes", "ID", "signs", "RT POINT M", "ev")
    ok("points", at("ev") == [(50, 0), (100, 50), (30, 200), None], at("ev"))
    ok("with the fields of the table", rows("ev", "RT", "OFF")[1] == (7, -5) and arcpy.Describe("ev").shapeType == "Point")
    arcpy.lr.MakeRouteEventLayer("routes", "ID", "signs", "RT POINT M", "ev", "OFF", add_angle_field=True, angle_type="TANGENT")
    ok("to the left of the way the line runs", at("ev") == [(50, 5), (105, 50), (30, 205), None] and rows("ev", "LOC_ANGLE")[:3] == [(0,), (90,), (0,)], (at("ev"), rows("ev", "LOC_ANGLE")))
    arcpy.lr.MakeRouteEventLayer("routes", "ID", "signs", "RT POINT M", "ev", "OFF", "", "ANGLE_FIELD", "NORMAL", "ANGLE", "RIGHT")
    ok("to the right", at("ev")[:2] == [(50, -5), (95, 50)] and rows("ev", "LOC_ANGLE")[:2] == [(90,), (180,)], at("ev"))
    arcpy.lr.MakeRouteEventLayer("routes", "ID", "signs", "RT LINE M TO", "ev2")
    got = marks("ev2") if None not in [g for g, in arcpy.da.SearchCursor("ev2", ["SHAPE@"])] else 0
    got = [g and [(round(p.X - X, 6), round(p.Y - Y, 6), round(p.M, 6)) for p in g.getPart(0)] for g, in arcpy.da.SearchCursor("ev2", ["SHAPE@"])]
    ok("lines", got == [[(50, 0, 1100), (100, 0, 1200), (100, 50, 1300)], [(100, 50, 1300), (100, 55, 1310)], [(10, 200, 40), (30, 200, 20)], None], got)
    stops(lambda: arcpy.lr.MakeRouteEventLayer("line", "ID", "signs", "RT POINT M", "x"), arcpy.ExecuteError)  # lines have no measures of their own


@check
def lines_from_tables():
    load("project.gdb/ends", [(None, {"x": X + 0.0, "y": Y + 0.0, "u": X + 30.0, "v": Y + 40.0, "D": 100.0, "T": 90.0, "ID": "a"}), (None, {"x": X + 1.0, "y": Y + 0.0, "u": None, "v": 1.0, "D": 0.1, "T": 180.0, "ID": "b"})])
    arcpy.management.XYToLine("ends", "l1", "x", "y", "u", "v", "PLANAR", "ID", 3005)
    ok("planar", [g.length for g, in arcpy.da.SearchCursor("l1", ["SHAPE@"])] == [50] and [f.name for f in arcpy.ListFields("l1")][2:-1] == ["x", "y", "u", "v", "ID"], [f.name for f in arcpy.ListFields("l1")])
    arcpy.management.BearingDistanceToLine("ends", "l2", "x", "y", "D", "KILOMETERS", "T", "DEGREES", "PLANAR", None, 3005, "ATTRIBUTES")
    got = [(round(g.lastPoint.X - X, 6), round(g.lastPoint.Y - Y, 6), o) for g, o in arcpy.da.SearchCursor("l2", ["SHAPE@", "ORIG_FID"])]
    ok("by bearing", got == [(100_000, 0, 1), (1, -100, 2)], got)
    # One degree along the equator is a circle's 360th: 6378137 x pi / 180 = 111319.4908 m.
    load("project.gdb/far", [(None, {"x": 0.0, "y": 0.0, "u": 2.0, "v": 0.0, "D": 6378137 * math.pi / 180, "T": math.pi / 2})])
    arcpy.XYToLine_management("far", "l3", "x", "y", "u", "v")
    g = next(arcpy.da.SearchCursor("l3", ["SHAPE@"]))[0]
    ok("over the ground", abs(g.getLength("GEODESIC") - 222638.9816) < 1e-3 and g.pointCount == 6 and g.spatialReference.factoryCode == 4326, (g.getLength("GEODESIC"), g.pointCount))
    arcpy.management.BearingDistanceToLine("far", "l4", "x", "y", "D", "METERS", "T", "RADS")
    p = next(arcpy.da.SearchCursor("l4", ["SHAPE@"]))[0].lastPoint
    ok("a degree to the east", abs(p.X - 1) < 1e-9 and abs(p.Y) < 1e-9, (p.X, p.Y))
    stops(lambda: arcpy.management.XYToLine("far", "l5", "x", "y", "u", "v", "PLANAR"), arcpy.ExecuteError)  # degrees are no plane


@check
def ellipses_from_tables():
    load("project.gdb/e", [(None, {"x": X + 0.0, "y": Y + 0.0, "a": 200.0, "b": 100.0, "t": 90.0})])
    arcpy.management.TableToEllipse("e", "e1", "x", "y", "a", "b", "METERS", "t", "DEGREES", None, 3005, "NO_ATTRIBUTES", "POLYGON", "PLANAR")
    g = next(arcpy.da.SearchCursor("e1", ["SHAPE@"]))[0]
    ok("whole axes, turned to the east", abs(g.area - math.pi * 100 * 50) < 1 and same([g.extent.XMin - X, g.extent.XMax - X, g.extent.YMin - Y, g.extent.YMax - Y], [-100, 100, -50, 50], 1e-6), (g.area, g.extent.XMax - X))
    arcpy.management.TableToEllipse("e", "e2", "x", "y", "a", "a", "METERS", spatial_reference=3005)
    g = next(arcpy.da.SearchCursor("e2", ["SHAPE@"]))[0]
    lon, lat = pyproj.Transformer.from_crs(3005, 4269, always_xy=True).transform(X, Y)
    globe, there = pyproj.Geod(ellps="GRS80"), pyproj.Transformer.from_crs(3005, 4269, always_xy=True)
    far = [globe.inv(lon, lat, *there.transform(p.X, p.Y))[2] for p in g.getPart(0)]
    ok("a circle over the ground", g.type == "polyline" and max(abs(f - 100) for f in far) < 1e-4, (min(far), max(far)))


@check
def points_along_lines():
    load("project.gdb/w", [(way((0, 0), (100, 0)), {"N": "a", "D": 45.0, "S": "10; 5.5;200"}), (MultiLineString([way((0, 10), (30, 10)), way((50, 10), (80, 10))]), {"N": "b", "D": 0.0, "S": ""})])
    got = lambda name, *more: [(round(x - X, 6), *r) for (x, _), *r in arcpy.da.SearchCursor(name, ["SHAPE@XY", *more])]
    arcpy.management.GeneratePointsAlongLines("w", "p1", "DISTANCE", "40 Meters", Add_Chainage_Fields="ADD_CHAINAGE")
    ok("every 40 m, from part to part", got("p1", "N", "ORIG_FID", "ORIG_LEN", "ORIG_SEQ") == [(40, "a", 1, 40, 1), (80, "a", 1, 80, 2), (60, "b", 2, 40, 1)], got("p1", "N", "ORIG_LEN"))
    arcpy.management.GeneratePointsAlongLines("w", "p2", "PERCENTAGE", Percentage=40, Include_End_Points="END_POINTS")
    ok("at 40 and 80 percent, and the ends", got("p2") == [(0,), (40,), (80,), (100,), (0,), (24,), (68,), (80,)], got("p2"))
    arcpy.management.GeneratePointsAlongLines("w", "p3", "DISTANCE_FIELD", Distance_Field="D")
    arcpy.management.GeneratePointsAlongLines("w", "p4", "DISTANCE_FIELD", Distance_Field="S")
    ok("by a field of numbers or of text", got("p3") == [(45,), (90,)] and got("p4") == [(5.5,), (10,)], (got("p3"), got("p4")))
    load("project.gdb/sq", [(box(X, Y, X + 10, Y + 10), {})])
    arcpy.management.GeneratePointsAlongLines("sq", "p5", "DISTANCE", 10)
    ok("round a polygon", len(got("p5")) == 4)


@check
def events_by_place():
    load("project.gdb/crimes", [(Point(X + x, Y), {}) for x in (0, 5, 0, 0, 5, 9)])
    r = arcpy.stats.CollectEvents("crimes", "c")
    got = sorted((round(x - X), n) for (x, _), n in arcpy.da.SearchCursor("c", ["SHAPE@XY", "ICOUNT"]))
    ok("counted", got == [(0, 3), (5, 2), (9, 1)] and (r[1], r[2]) == ("ICOUNT", 3), got)
    load("project.gdb/xy", [(None, {"lon": -123.0, "lat": 49.0}), (None, {"lon": -124.0, "lat": 50.0})])
    arcpy.management.MakeXYEventLayer("xy", "lon", "lat", "events", arcpy.SpatialReference(4326))
    arcpy.management.CopyFeatures("events", "kept")
    ok("an event layer", [xy for xy, in arcpy.da.SearchCursor("kept", ["SHAPE@XY"])] == [(-123, 49), (-124, 50)])


@check
def the_project_is_told_that_measures_end():
    import habits
    road = habits.layer("Road", (habits.line((0, 0), (10, 0)), {"R": "a"}))
    r = habits.start('arcpy.lr.CreateRoutes("Road", "R", "routes")', road)
    ok("said, and drawn without them", r["ok"] and "measures (M) of routes end" in r["messages"][-1][1] and len(r["outputs"][0]["features"][0]["geometry"]["coordinates"][0]) == 2, r)
