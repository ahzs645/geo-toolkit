"""Checks of the tools that make new shapes and turn fields around, against shapes made by hand."""
import datetime
import math

import numpy as np
from shapely.geometry import LineString, Point, Polygon, box

import arcpy
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from travel import X, Y

CHECKS = []
man = arcpy.management


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def at(*xy):
    return [(X + x, Y + y) for x, y in xy]


@check
def fishnets():
    load("project.gdb/land", [(box(X, Y, X + 100, Y + 45), {"v": 1})])
    man.CreateFishnet("net", None, None, 20, 10, None, None, None, "LABELS", "land", "POLYGON")
    ok("cells of a size", len(rows("net", "SHAPE@AREA")) == 25 and same(rows("net", "SHAPE@AREA"), [[200]] * 25))
    ok("labels", same(rows("net_label", "SHAPE@X", "SHAPE@Y")[:2], [at((10, 5))[0], at((30, 5))[0]]))
    man.CreateFishnet("net2", "0 0", "0 10", 0, 0, 3, 4, "8 9", "NO_LABELS")
    ok("cells by their number", len(rows("net2", "SHAPE@LENGTH")) == 9 and same(sorted(r[0] for r in rows("net2", "SHAPE@LENGTH")), [8] * 4 + [9] * 5) and not arcpy.Exists("net2_label"))
    man.CreateFishnet("net3", "0 0", "10 10", 2, 2, 1, 1, "", "NO_LABELS", None, "POLYGON")
    (e,), = rows("net3", "SHAPE@")
    ok("turned to the right", same([e.extent.XMin, e.extent.YMin, e.extent.XMax, e.extent.YMax], [0, -math.sqrt(2), 2 * math.sqrt(2), math.sqrt(2)]))


@check
def tessellations():
    window = arcpy.Extent(X, Y, X + 1000, Y + 700, spatial_reference=arcpy.SpatialReference(3005))
    for kind, sides in (("HEXAGON", 6), ("TRANSVERSE_HEXAGON", 6), ("SQUARE", 4), ("DIAMOND", 4), ("TRIANGLE", 3)):
        man.GenerateTessellation("tiles", window, kind, "2 Hectares" if kind == "SQUARE" else "5000 SquareMeters")
        import shapely
        from arcpy.core import find
        g = np.array([r["SHAPE"] for r in find("tiles")[0].rows.values()], object)
        all_ = shapely.union_all(g)
        ok(kind + " size", same(shapely.area(g), np.full(len(g), 20000 if kind == "SQUARE" else 5000), 1e-3))
        ok(kind + " covers", shapely.box(X, Y, X + 1000, Y + 700).difference(all_.buffer(1e-6)).area < 1e-3 and abs(all_.area - shapely.area(g).sum()) < 1, all_.area)
        ok(kind + " corners", {len(s.exterior.coords) - 1 for s in g} == {sides})
        ids = [r[0] for r in rows("tiles", "GRID_ID")]
        ok(kind + " names", ids[:2] == ["A-1", "A-2"] and len(set(ids)) == len(ids), ids[:3])
        arcpy.management.Delete("tiles")


@check
def random_points():
    load("project.gdb/parks", [(Polygon(at((0, 0), (100, 0), (0, 100))), {"n": 40}), (box(X + 500, Y, X + 600, Y + 50), {"n": 7})])
    load("project.gdb/trails", [(LineString(at((0, 0), (300, 400))), {"n": 1})])
    with arcpy.EnvManager(randomGenerator="5 ACM599"):
        man.CreateRandomPoints("project.gdb", "r1", "parks", None, "n", "4 Meters")
        man.CreateRandomPoints("project.gdb", "r2", "parks", None, "n", "4 Meters")
    p = np.array(rows("r1", "SHAPE@X", "SHAPE@Y"))
    ok("as many as the field says", [r[0] for r in rows("r1", "CID")].count(1) == 40 and len(p) == 47)
    ok("within", all(x - X + y - Y <= 100 and x >= X and y >= Y for x, y in p[:40]) and (p[40:, 0] >= X + 500).all())
    d = np.hypot(*(p[:40, None] - p[None, :40]).transpose(2, 0, 1)) + np.eye(40) * 99
    ok("apart", d.min() >= 4, d.min())
    ok("the same with the same seed", rows("r1", "SHAPE@X") == rows("r2", "SHAPE@X"))
    man.CreateRandomPoints("project.gdb", "r3", "trails", None, 25)
    ok("along a line", all(abs((x - X) * 4 - (y - Y) * 3) < 1e-3 for x, y in rows("r3", "SHAPE@X", "SHAPE@Y")) and len(rows("r3", "CID")) == 25)
    man.CreateRandomPoints("project.gdb", "r4", None, "0 0 10 10", 5, None, "MULTIPOINT", 2)
    ok("in an extent, by twos", [r[0].pointCount for r in rows("r4", "SHAPE@")] == [2, 2, 1])
    man.CreateRandomPoints("project.gdb", "r5", None, "0 0 10 10", 500, "4 Meters")
    ok("no more than fit", 2 < len(rows("r5", "CID")) < 20)


@check
def from_lines():
    load("project.gdb/streets", [(LineString(at((-5, 0), (105, 0))), {"name": "south"}), (LineString(at((-5, 50), (105, 50))), {"name": "north"}), (LineString(at((0, -5), (0, 55))), {"name": "west"}), (LineString(at((100, -5), (100, 55))), {"name": "east"})])
    load("project.gdb/yard", [(box(X + 20, Y + 10, X + 40, Y + 30), {"kind": "a"}), (box(X + 40, Y + 10, X + 60, Y + 30), {"kind": "b"})])
    man.FeatureToPolygon("streets;yard", "blocks")
    ok("enclosed areas", same(sorted(r[0] for r in rows("blocks", "SHAPE@AREA")), [400, 400, 4200]))
    load("project.gdb/marks", [(Point(X + 5, Y + 5), {"use": "road"}), (Point(X + 30, Y + 20), {"use": "house"})])
    man.FeatureToPolygon("streets;yard", "blocks2", label_features="marks")
    ok("with labels", sorted(rows("blocks2", "SHAPE@AREA", "use"), key=str) == sorted([(4200.0, "road"), (400.0, "house"), (400.0, None)], key=str), rows("blocks2", "SHAPE@AREA", "use"))
    man.FeatureToLine("yard", "edges")
    got = sorted((round(a), k, f) for a, k, f in rows("edges", "SHAPE@LENGTH", "kind", "FID_yard"))
    ok("a shared edge comes for each", got == [(20, "a", 1), (20, "b", 2), (60, "a", 1), (60, "b", 2)], got)
    man.FeatureToLine("yard", "edges2", None, "NO_ATTRIBUTES")
    ok("or once", sorted(round(r[0]) for r in rows("edges2", "SHAPE@LENGTH")) == [20, 60, 60])
    man.FeatureToLine("streets", "cut")
    ok("cut where they cross", sorted((n, round(a)) for a, n in rows("cut", "SHAPE@LENGTH", "name")) == [(n, a) for n in ("east", "north", "south", "west") for a in ((5, 5, 100) if n in ("north", "south") else (5, 5, 50))])
    load("project.gdb/over", [(LineString(at((40, 5), (40, 35))), {"tag": "t"})])
    man.FeatureToLine("yard;over", "both")
    got = sorted(((round(a), i, j) for a, i, j in rows("both", "SHAPE@LENGTH", "FID_yard", "FID_over")))
    ok("from two layers", got == [(5, -1, 1), (5, -1, 1), (20, 1, 1), (20, 2, 1), (60, 1, -1), (60, 2, -1)], got)


@check
def vertices():
    load("project.gdb/paths", [(LineString(at((0, 0), (10, 0), (30, 0))), {"n": 1}), (LineString(at((20, 0), (20, 12))), {"n": 2})])
    man.FeatureVerticesToPoints("paths", "p1")
    ok("all", [(n, i) for n, i in rows("p1", "n", "ORIG_FID")] == [(1, 1)] * 3 + [(2, 2)] * 2)
    want = {"MID": [(15, 0), (20, 6)], "START": [(0, 0), (20, 0)], "END": [(30, 0), (20, 12)], "BOTH_ENDS": [(0, 0), (30, 0), (20, 0), (20, 12)]}
    for how, xy in want.items():
        man.FeatureVerticesToPoints("paths", "p_" + how, how)
        ok(how, same(rows("p_" + how, "SHAPE@X", "SHAPE@Y"), at(*xy)))
    man.FeatureVerticesToPoints("paths", "p2", "DANGLE")
    ok("loose ends", same(rows("p2", "SHAPE@X", "SHAPE@Y", "DANGLE_LEN"), [(X, Y, 20), (X + 30, Y, 10), (X + 20, Y + 12, 12)]), rows("p2", "DANGLE_LEN"))
    load("project.gdb/lots", [(box(X, Y, X + 4, Y + 4), {"n": 1})])
    man.FeatureVerticesToPoints("lots", "p3")
    ok("a square starts and ends in one place", len(rows("p3", "n")) == 5)
    arcpy.edit.FlipLine("paths")
    ok("turned round", same([(r[0].firstPoint.X - X, r[0].lastPoint.X - X) for r in rows("paths", "SHAPE@")], [(30, 0), (20, 20)]))
    load("project.gdb/fixes", [(Point(X + x, Y), {"who": w, "t": t}) for x, w, t in ((0, "a", 3), (5, "a", 1), (9, "a", 2), (50, "b", 1), (60, "b", 2))])
    man.PointsToLine("fixes", "track", "who", "t", "NO_CLOSE", "TWO_POINT", "BOTH_ENDS", ["t"])
    ok("two by two", rows("track", "who", "START_t", "END_t", "SHAPE@LENGTH") == [("a", 1, 2, 4.0), ("a", 2, 3, 9.0), ("b", 1, 2, 10.0)], rows("track", "who", "START_t", "END_t", "SHAPE@LENGTH"))
    man.PointsToLine("fixes", "track2", "who", "t", "CLOSE", "CONTINUOUS", "START", ["t"])
    ok("closed", rows("track2", "who", "t", "SHAPE@LENGTH") == [("a", 1, 18.0), ("b", 1, 10.0)], rows("track2", "who", "t", "SHAPE@LENGTH"))


@check
def alike():
    load("project.gdb/wells", [(Point(X, Y), {"k": "a"}), (Point(X + 5, Y), {"k": "a"}), (Point(X + 0.0004, Y), {"k": "b"}), (Point(X + 5.3, Y), {"k": "a"})])
    man.FindIdentical("wells", "f1", ["k"])
    ok("by a field", rows("f1", "IN_FID", "FEAT_SEQ") == [(1, 1), (2, 1), (4, 1), (3, 2)])
    man.FindIdentical("wells", "f2", ["Shape"], output_record_option="ONLY_DUPLICATES")
    ok("by the place", rows("f2", "IN_FID", "FEAT_SEQ") == [(1, 1), (3, 1)])
    man.DeleteIdentical("wells", ["Shape"], "0.5 Meters", out_mapping_table="gone")
    ok("deleted", [r[0] for r in rows("wells", "OID@")] == [1, 2] and rows("gone", "IN_FID", "REPR_FID") == [(3, 1), (4, 2)])


@check
def turned_fields():
    load("project.gdb/counts", [(Point(X, Y), {"town": "A", "y1990": 5, "y2000": 7.5}), (Point(X + 1, Y), {"town": "B", "y1990": 1, "y2000": None})], y2000="Double")
    man.TransposeFields("counts", "y1990 1990;y2000 2000", "long", "Year", "Count", "town")
    ok("a row for each field", rows("long", "town", "Year", "Count") == [("A", "1990", "5"), ("A", "2000", "7.5"), ("B", "1990", "1"), ("B", "2000", None)], rows("long", "town", "Year", "Count"))
    man.TransposeFields("counts", [["y1990", None]], "long2", "Year", "Count", ["town", "Shape"])
    ok("with shapes", arcpy.Describe("long2").shapeType == "Point" and [r[0] for r in rows("long2", "Year")] == ["y1990"] * 2)


@check
def classes_of_values():
    v = [1, 2, 3, 4, 10, 11, 12, 50, 51, 100]
    load("project.gdb/tracts", [(Point(X + i, Y), {"v": float(x), "w": "xyz"[i % 3]}) for i, x in enumerate(v)])

    def of(name, *a):
        man.ReclassifyField("tracts", "v", *a, name)
        return [r[0] for r in rows("tracts", name + "_CLASS")]

    ok("quantile", of("q", "QUANTILE", 3, None, None, None, None) == [1, 1, 1, 1, 2, 2, 2, 3, 3, 3])
    ok("ranges", rows("tracts", "q_RANGE")[0][0] == "1 - 4" and rows("tracts", "q_RANGE")[-1][0] == "12 - 100")
    ok("equal", of("e", "EQUAL_INTERVAL", 3, None, None, None, "DESC") == [3] * 7 + [2, 2, 1])
    ok("defined", of("d", "DEFINED_INTERVAL", None, 25, None, None, None) == [1] * 7 + [2, 3 - 1, 4], rows("tracts", "d_CLASS"))
    # Every way to cut ten values into four runs, by brute force.
    from itertools import combinations
    best = min(combinations(range(1, 10), 3), key=lambda c: sum(np.var(p) * len(p) for p in np.split(np.array(v, float), c)))
    ok("natural breaks", of("n", "NATURAL_BREAKS", 4, None, None, None, None) == np.repeat([1, 2, 3, 4], np.diff([0, *best, 10])).tolist())
    m, s = np.mean(v), np.std(v)
    want = np.ceil((np.array(v) - m) / s).astype(int)
    ok("deviations", of("s", "STANDARD_DEVIATION", None, None, "ONE", None, None) == (want - want.min() + 1).tolist())
    man.ReclassifyField("tracts", "v", "MANUAL", None, None, None, "4 low;12 middle;51 high", None, "m")
    ok("by hand", [r[0] for r in rows("tracts", "m_CLASS")] == ["low"] * 4 + ["middle"] * 3 + ["high"] * 2 + ["-9999"])
    man.ReclassifyField("tracts", "w", "UNIQUE_VALUES", output_field_name="code")
    ok("words", [r[0] for r in rows("tracts", "code")][:4] == [1, 2, 3, 1])
    ok("geometric", (np.diff(of("g", "GEOMETRIC_INTERVAL", 3, None, None, None, None)) >= 0).all())
    stops(lambda: man.ReclassifyField("tracts", "w", "QUANTILE", 3), arcpy.ExecuteError, "Unique")


@check
def times_from_text():
    load("project.gdb/log", [(Point(X, Y), {"a": "03/09/2017 02:05 PM", "b": 20170309, "c": "2017-03-09T14:05:30.250+02:00", "d": "March 9, 2017", "e": 1489068300.0}), (Point(X, Y), {"a": "soon", "b": 20171301, "c": None, "d": "Mar 9", "e": 0.0})], c="String")
    t = datetime.datetime
    for field, form, want in (("a", "MM/dd/yyyy hh:mm tt", t(2017, 3, 9, 14, 5)), ("b", "yyyyMMdd", t(2017, 3, 9)), ("c", "yyyy-MM-ddTHH:mm:ss.s", t(2017, 3, 9, 12, 5, 30, 250000)), ("d", "1033;MMMM d, yyyy;AM;PM", t(2017, 3, 9)), ("e", "unix_s", t(2017, 3, 9, 14, 5))):
        man.ConvertTimeField("log", field, form, "t_" + field)
        got = [r[0] for r in rows("log", "t_" + field)]
        ok(form, got[0] == want and (field == "e" or got[1] is None), got)
    man.ConvertTimeField("log", "t_a", None, "month", "LONG", "MM")
    man.ConvertTimeField("log", "t_a", None, "said", "TEXT", "ddd d MMMM yyyy, h:mm tt")
    ok("written", rows("log", "month", "said")[0] == (3, "Thu 9 March 2017, 2:05 PM"), rows("log", "month", "said"))


@check
def shadows_of_hills():
    from travel import put
    from arcpy import grids
    # A wall 10 high, with the sun 45 degrees up in the west: 10 of ground behind it is dark.
    z = np.zeros((9, 40))
    z[:, 20] = 10
    put("wall", z, cell=1)
    dark = arcpy.RasterToNumPyArray(arcpy.sa.Hillshade("wall", 270, 45, "SHADOWS"), nodata_to_value=-1)[4]
    ok("behind the wall", dark[22:30].max() == 0 and dark[31] > 0 and dark[10] > 0, dark.tolist())
    # Against a line to the sun followed by hand from every cell.
    some = np.random.default_rng(4)
    from scipy.ndimage import gaussian_filter, map_coordinates
    hills = gaussian_filter(some.normal(size=(40, 50)), 2) * 60
    for bearing, up in ((315, 20), (100, 12), (200, 30), (0, 15), (47, 8)):
        got = grids.shadows(hills, 5, 5, bearing, up)
        dx, dy = math.sin(math.radians(bearing)), -math.cos(math.radians(bearing))
        k = np.arange(1, 60) / max(abs(dx), abs(dy))
        want = np.zeros(hills.shape, bool)
        for r, c in np.ndindex(hills.shape):
            line = map_coordinates(hills, [r + k * dy, c + k * dx], order=1, cval=-1e9)
            want[r, c] = (line > hills[r, c] + k * 5 * math.tan(math.radians(up))).any()
        ok("sun from %d" % bearing, (got != want).mean() < 0.003 and want.any(), (got != want).mean())


@check
def a_mask_is_for_the_output():
    from travel import put
    ground = np.random.default_rng(1).normal(size=(12, 15)).cumsum(0) * 3
    put("ground", ground)
    spot = np.full(ground.shape, np.nan)
    spot[4:8, 5:11] = 1
    put("spot", spot)
    whole = {f: arcpy.RasterToNumPyArray(getattr(arcpy.sa, f)("ground"), nodata_to_value=-99) for f in ("Slope", "Aspect", "Hillshade", "Curvature")}
    with arcpy.EnvManager(mask="spot"):
        for f, w in whole.items():
            r = getattr(arcpy.sa, f)("ground")
            got = arcpy.RasterToNumPyArray(r, nodata_to_value=-99)
            ok(f + " has every cell of the mask, by the heights around it", (got != -99).sum() == 24 and np.allclose(got[got != -99], w[4:8, 5:11].ravel()), got)


@check
def extents_with_their_system():
    # What the map shows, in degrees, as the forms give it.
    ll = arcpy.SpatialReference(4326)
    p = arcpy.PointGeometry(arcpy.Point(X, Y), arcpy.SpatialReference(3005)).projectAs(ll).firstPoint
    degrees = "%r %r %r %r %s" % (p.X, p.Y, p.X + 0.002, p.Y + 0.001, ll.exportToString())
    load("project.gdb/spot", [(box(X, Y, X + 5000, Y + 5000), {"v": 1})])
    with arcpy.EnvManager(extent=degrees):
        arcpy.conversion.PolygonToRaster("spot", "v", "cells", cellsize=10)
    e = arcpy.Raster("cells").extent
    ok("a raster over it", abs(e.XMin - X) < 15 and abs(e.YMin - Y) < 15 and 100 < e.XMax - e.XMin < 200, (e.XMin - X, e.XMax - X))
    man.GenerateTessellation("t9", degrees, "SQUARE", "1000 SquareMeters", arcpy.SpatialReference(3005))
    ok("shapes over it", all(abs(x - X) < 250 and abs(y - Y) < 250 for x, y in rows("t9", "SHAPE@X", "SHAPE@Y")))


@check
def a_raster_keeps_its_table_from_run_to_run():
    import base64
    import json

    import run
    from arcpy import raster as R
    from arcpy.data import SpatialReference
    r = R.made(np.array([[1.0, 1, 2], [1, 2, 2]]), R.Frame(X, Y, 10, 10, 2, 3, SpatialReference(3005)), True)
    given = {"name": "zones", "data": base64.b64encode(R.geotiff(r)).decode(), "table": {"fields": [{"name": "Value", "type": "Long"}, {"name": "Count", "type": "Double"}, {"name": "ZONE_CD", "type": "Text"}], "rows": [{"Value": 1, "Count": 3, "ZONE_CD": "R1"}, {"Value": 2, "Count": 3, "ZONE_CD": "C2"}]}}
    ask = lambda call, *params: json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [], "rasters": [given], "live": True, "call": {"tool": call}, "params": [{"name": n, "type": t, "direction": "Output" if n.startswith("out_") else "Input", "value": v} for n, t, v in params]})))
    out = ask("sa.ExtractByAttributes", ("in_raster", "GPRasterLayer", "zones"), ("where_clause", "GPSQLExpression", "ZONE_CD = 'C2'"), ("out_raster", "DERasterDataset", "c2"))
    ok("by a text", out["ok"] and [f["properties"]["Value"] for f in out["outputs"][0]["features"]] == [2] and out["outputs"][0]["features"][0]["properties"]["Count"] == 3, out["messages"])
    out = ask("conversion.RasterToPolygon", ("in_raster", "GPRasterLayer", "zones"), ("out_polygon_features", "DEFeatureClass", "p"), ("simplify", "GPBoolean", "NO_SIMPLIFY"), ("raster_field", "Field", "ZONE_CD"))
    ok("or as the field of polygons", out["ok"] and sorted(f["properties"]["ZONE_CD"] for f in out["outputs"][0]["features"]) == ["C2", "R1"], (out["messages"], [f["properties"] for o in out["outputs"] for f in o["features"]]))
