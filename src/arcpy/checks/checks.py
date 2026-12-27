"""Checks of the arcpy stand-in with numbers worked out by hand. No test runner is needed:

    python3 src/arcpy/checks/checks.py      (needs shapely and pyproj; scipy and rasterio for the rasters)

checks.test.ts runs the same checks in Pyodide, with every package.
"""
import importlib.util
import json
import math
import os
import sys
import tempfile
import traceback

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../python"))
sys.dont_write_bytecode = True
os.chdir(tempfile.mkdtemp())

import calls  # noqa: E402
import directs  # noqa: E402
import habits  # noqa: E402
import heights3d  # noqa: E402
import large  # noqa: E402
import models  # noqa: E402
import published  # noqa: E402
import run  # noqa: E402

CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def near(a, b, by=1e-6):
    assert abs(a - b) <= by * max(1, abs(b)), "%r is not %r" % (a, b)


def box(x, y, w, h):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]]}


def layer(name, rows, epsg=3005, fields=None):
    """rows: (geometry, properties)"""
    kinds = {int: "Long", float: "Double", str: "Text"}
    fields = fields or [{"name": k, "type": kinds[type(v)]} for k, v in rows[0][1].items()]
    return {"name": name, "epsg": epsg, "fields": fields, "features": [{"type": "Feature", "id": i + 1, "geometry": g, "properties": p} for i, (g, p) in enumerate(rows)]}


# Two 100 m squares side by side, and one that covers half of each and 50 m above them.
X, Y = 1_000_000, 500_000
BLOCKS = layer("My blocks", [(box(X, Y, 100, 100), {"KIND": "A", "VOL": 10}), (box(X + 100, Y, 100, 100), {"KIND": "B", "VOL": 30})])
ZONE = layer("Zone", [(box(X + 50, Y + 50, 100, 100), {"ZONE": "Z", "KIND": "old"})])
PLOTS = layer("Plots", [({"type": "Point", "coordinates": [X + x, Y + y]}, {"N": n}) for n, (x, y) in enumerate([(10, 10), (90, 50), (150, 50), (500, 500)], 1)])
ROAD = layer("Road", [({"type": "LineString", "coordinates": [[X, Y + 50], [X + 200, Y + 50]]}, {"ROAD": "R1"})])


def script(code, *values, layers=(BLOCKS, ZONE, PLOTS, ROAD), epsg=3005, tool=None, params=None, files=None, **more):
    params = params or [{"name": "p%d" % i, "type": "GPString", "direction": "Input", "value": v} for i, v in enumerate(values)]
    job = {"files": {"tool.py": code, **(files or {})}, "main": "tool.py", "tool": tool, "epsg": epsg, "layers": list(layers), "params": params, **more}
    return json.loads(run.start(json.dumps(job)))


def made(code, *values, **more):
    r = script("import arcpy\n" + code, *values, **more)
    assert r["ok"], r["messages"]
    return r["outputs"][-1]


def area(out):
    from shapely.geometry import shape
    return [shape(f["geometry"]).area for f in out["features"]]


def rows(out, *names):
    return [tuple(f["properties"][n] for n in names) for f in out["features"]]


def fails(code, *words, **more):
    r = script("import arcpy\n" + code, **more)
    text = " | ".join(t for _, t in r["messages"])
    assert not r["ok"], r
    for w in words:
        assert w in text, "%r is not in %r" % (w, text)
    return r


@check
def buffer_of_points_is_a_circle():
    out = made('arcpy.analysis.Buffer("Plots", "b", "20 Meters")')
    near(area(out)[0], math.pi * 400, 2e-4)
    assert rows(out, "N", "BUFF_DIST", "ORIG_FID")[0] == (1, 20.0, 1)
    near(area(made('arcpy.Buffer_analysis("Plots", "b", "0.02 Kilometers", "", "", "ALL")'))[0], math.pi * 400 * 4, 2e-4)
    # A road 200 m long with flat ends: 200 x 40.
    near(area(made('arcpy.analysis.Buffer("Road", "b", 20, line_end_type="FLAT")'))[0], 8000)
    # Outside only: the square's 20 m border, 4 x 100 x 20 and a circle in the corners.
    near(area(made('arcpy.analysis.Buffer("My blocks", "b", "20 Meters", "OUTSIDE_ONLY")'))[0], 8000 + math.pi * 400, 1e-4)


@check
def buffer_in_degrees_is_measured_on_the_ground():
    points = layer("P", [({"type": "Point", "coordinates": [-123.0, 49.0]}, {"N": 1})], epsg=4326)
    code = 'arcpy.analysis.Buffer("P", "b", "1 Kilometers")\nwith arcpy.da.SearchCursor("b", ["SHAPE@", "BUFF_DIST"]) as c:\n  g, d = next(c)\n  print(round(g.getArea("GEODESIC", "SQUAREMETERS")), d)'
    r = script("import arcpy\n" + code, layers=[points], epsg=4326)
    a, d = r["messages"][-1][1].split()
    near(float(a), math.pi * 1e6, 2e-4)
    assert float(d) == 1000
    fails('arcpy.analysis.Buffer("P", "b", 5)', "unit", layers=[points], epsg=4326)
    # And with GEODESIC on projected data the size on the ground, not on the flat: Albers is true to area.
    near(area(made('arcpy.analysis.Buffer("Plots", "b", "100 Meters", method="GEODESIC")'))[0], math.pi * 1e4, 1e-3)


@check
def a_run_works_in_a_system_without_a_number():
    # South America Albers, true to area, which has no EPSG number. Its result says what it was made in.
    import pyproj
    from pyproj import Transformer
    albers = pyproj.CRS.from_user_input("ESRI:102033").to_wkt("WKT1_ESRI")
    road = layer("Way", [({"type": "Point", "coordinates": [-63.0, -10.8]}, {"N": 1})], epsg=4326)
    r = script('import arcpy\narcpy.analysis.Buffer("Way", "b", "5.5 Kilometers")\nprint(arcpy.Describe("b").spatialReference.name)', layers=[road], epsg=32720, wkt=albers)
    out = r["outputs"][-1]
    assert r["messages"][-1][1].startswith("South_America_Albers"), r["messages"]
    assert out["epsg"] == 4326 and "Albers" in out["wkt"]
    from shapely.geometry import shape
    from shapely.ops import transform
    there = Transformer.from_crs(4326, pyproj.CRS.from_user_input(out["wkt"]), always_xy=True).transform
    near(transform(there, shape(out["features"][0]["geometry"])).area, math.pi * 5500**2, 2e-4)
    assert "wkt" not in made('arcpy.analysis.Buffer("Plots", "b", "20 Meters")')


@check
def rings_do_not_overlap():
    out = made('arcpy.analysis.MultipleRingBuffer("Plots", "r", [10, 20], "Meters")')
    assert rows(out, "distance") == [(10.0,), (20.0,)]
    near(area(out)[1], 4 * math.pi * 300, 5e-4)


@check
def overlays_cut_and_carry_attributes():
    out = made('arcpy.analysis.Intersect(["My blocks", "Zone"], "i")')
    assert [round(a) for a in area(out)] == [2500, 2500]
    assert rows(out, "FID_My_blocks", "KIND", "VOL", "FID_Zone", "ZONE", "KIND_1") == [(1, "A", 10, 1, "Z", "old"), (2, "B", 30, 1, "Z", "old")]
    out = made('arcpy.analysis.Union(["My blocks", "Zone"], "u")')
    assert sorted((a, round(s)) for (a, s) in zip([r[0] + r[1] for r in rows(out, "KIND", "ZONE")], area(out))) == [("A", 7500), ("AZ", 2500), ("B", 7500), ("BZ", 2500), ("Z", 5000)]
    assert (-1, "", 0) in rows(out, "FID_My_blocks", "KIND", "VOL")
    assert sorted(round(a) for a in area(made('arcpy.analysis.Erase("My blocks", "Zone", "e")'))) == [7500, 7500]
    assert sorted(round(a) for a in area(made('arcpy.analysis.Clip("My blocks", "Zone", "e")'))) == [2500, 2500]
    assert sorted(round(a) for a in area(made('arcpy.analysis.Identity("My blocks", "Zone", "e")'))) == [2500, 2500, 7500, 7500]
    out = made('arcpy.analysis.Intersect("Road #;Zone #", "i", "ONLY_FID")')
    assert out["shape"] == "Polyline" and rows(out, "FID_Road", "FID_Zone") == [(1, 1)] and len(out["fields"]) == 2


@check
def union_of_three_and_of_one():
    out = made('arcpy.analysis.Union("My blocks;Zone;Plate", "u", "ONLY_FID")', layers=[BLOCKS, ZONE, layer("Plate", [(box(X, Y, 200, 200), {"P": 1})])])
    assert [f["name"] for f in out["fields"]] == ["FID_My_blocks", "FID_Zone", "FID_Plate"]
    near(sum(area(out)), 40000)
    # Overlapping squares of one layer: the shared 50 x 100 comes twice, with each one's values.
    twice = layer("Twice", [(box(X, Y, 100, 100), {"N": 1}), (box(X + 50, Y, 100, 100), {"N": 2})])
    out = made('arcpy.analysis.Union("Twice", "u")', layers=[twice])
    assert sorted(round(a) for a in area(out)) == [5000] * 4 and sorted(rows(out, "N")) == [(1,), (1,), (2,), (2,)]
    ring = {"type": "Polygon", "coordinates": [box(X, Y, 100, 100)["coordinates"][0], box(X + 40, Y + 40, 20, 20)["coordinates"][0]]}
    out = made('arcpy.analysis.Union("Ring", "u", gaps="NO_GAPS")', layers=[layer("Ring", [(ring, {"N": 1})])])
    assert sorted((n, round(a)) for (n,), a in zip(rows(out, "FID_Ring"), area(out))) == [(-1, 400), (1, 9600)]


@check
def dissolve_and_statistics():
    three = layer("T", [(box(X + 100 * n, Y, 100, 100), {"K": k, "V": v}) for n, (k, v) in enumerate([("a", 1.0), ("a", 3.0), ("b", 8.0)])])
    out = made('arcpy.management.Dissolve("T", "d", "K", [["V", "SUM"], ["V", "MEAN"], ["K", "COUNT"]])', layers=[three])
    assert rows(out, "K", "SUM_V", "MEAN_V", "COUNT_K") == [("a", 4.0, 2.0, 2), ("b", 8.0, 8.0, 1)] and [round(a) for a in area(out)] == [20000, 10000]
    out = made('arcpy.Statistics_analysis("T", "s", "V SUM;V STD;V MEDIAN;K CONCATENATE", "", "-")', layers=[three])
    (total, spread, middle, text, n), = rows(out, "SUM_V", "STD_V", "MEDIAN_V", "CONCATENATE_K", "FREQUENCY")
    assert out["shape"] is None and (total, middle, text, n) == (12.0, 3.0, "a-a-b", 3)
    near(spread, math.sqrt((9 + 1 + 16) / 2))
    fails('arcpy.analysis.Statistics("T", "s", "K SUM")', "needs a number field", layers=[three])


@check
def spatial_join_counts_and_merges():
    out = made('arcpy.analysis.SpatialJoin("My blocks", "Plots", "j")')
    assert rows(out, "Join_Count", "TARGET_FID", "KIND", "N") == [(2, 1, "A", 1), (1, 2, "B", 3)]
    out = made('arcpy.analysis.SpatialJoin("My blocks", "Plots", "j", "JOIN_ONE_TO_MANY")')
    assert rows(out, "TARGET_FID", "JOIN_FID") == [(1, 1), (1, 2), (2, 3)]
    out = made('''m = arcpy.FieldMappings()
m.addTable("My blocks")
f = arcpy.FieldMap()
f.addInputField("Plots", "N")
f.mergeRule = "Sum"
o = f.outputField
o.name = "TOTAL"
f.outputField = o
m.addFieldMap(f)
arcpy.analysis.SpatialJoin("My blocks", "Plots", "j", "JOIN_ONE_TO_ONE", "KEEP_ALL", m)''')
    assert rows(out, "KIND", "TOTAL") == [("A", 3), ("B", 3)]
    out = made('arcpy.analysis.SpatialJoin("Plots", "My blocks", "j", match_option="CLOSEST", distance_field_name="FAR")')
    near(rows(out, "FAR")[3][0], math.hypot(300, 400))
    assert rows(out, "KIND")[3] == ("B",)


@check
def field_maps_as_a_model_keeps_them():
    text = 'KIND \\"KIND\\" true true false 255 Text 0 0,First,#,My blocks,KIND,0,254;HALF \\"HALF\\" true true false 8 Double 0 0,First,#,My blocks,VOL,-1,-1'
    out = made('arcpy.conversion.ExportFeatures("My blocks", "e", "VOL > 10", field_mapping="%s")' % text)
    assert rows(out, "KIND", "HALF") == [("B", 30.0)] and [f["name"] for f in out["fields"]] == ["KIND", "HALF"]


@check
def selections_limit_the_tools():
    assert rows(made('''l = arcpy.management.MakeFeatureLayer("My blocks", "l", "VOL >= 10")
arcpy.management.SelectLayerByAttribute(l, "NEW_SELECTION", "KIND = 'B' AND VOL BETWEEN 20 AND 40")
print(arcpy.management.GetCount("l")[0])
arcpy.management.CopyFeatures("l", "c")'''), "KIND") == [("B",)]
    out = made('arcpy.management.SelectLayerByLocation("Plots", "WITHIN_A_DISTANCE", "Road", "40 Meters")\narcpy.management.CopyFeatures("Plots", "c")')
    assert rows(out, "N") == [(1,), (2,), (3,)]  # the edge of the distance counts: plot 1 is 40 m from the road
    out = made('arcpy.management.SelectLayerByLocation("My blocks", "SHARE_A_LINE_SEGMENT_WITH", "Zone")\narcpy.management.SelectLayerByAttribute("My blocks", "SWITCH_SELECTION")\narcpy.management.CopyFeatures("My blocks", "c")')
    assert len(out["features"]) == 2  # they overlap the zone but share no edge with it


@check
def fields_are_calculated():
    out = made('''arcpy.management.CopyFeatures("My blocks", "c")
arcpy.management.AddField("c", "HA", "DOUBLE")
arcpy.management.CalculateField("c", "HA", "!shape.area@hectares!", "PYTHON3")
arcpy.management.CalculateField("c", "TAG", "f(!KIND!, !VOL!)", "PYTHON3", "def f(k, v):\\n  return k + str(v * 2)")
arcpy.CalculateField_management("c", "OLD", '[KIND] & "-" & [VOL]', "VB")
arcpy.management.CalculateGeometryAttributes("c", [["EDGE", "PERIMETER_LENGTH"]], "KILOMETERS")''')
    assert rows(out, "TAG", "OLD") == [("A20", "A-10"), ("B60", "B-30")]
    near(rows(out, "HA")[0][0], 1)
    near(rows(out, "EDGE")[0][0], 0.4)
    fails('arcpy.management.CalculateField("My blocks", "VOL", "IIf($feature.VOL > 1, 1, 2)", "ARCADE")', "ARCADE")
    fails('arcpy.management.CalculateField("My blocks", "VOL", "DateDiff([KIND], 1)", "VB")', "VBScript")


@check
def cursors_read_and_write():
    r = script('''import arcpy
sr = arcpy.Describe("Plots").spatialReference
arcpy.management.CreateFeatureclass(arcpy.env.workspace, "lines", "POLYLINE", spatial_reference=sr)
arcpy.management.AddField("lines", "NAME", "TEXT", field_length=5)
with arcpy.da.SearchCursor("Plots", ["SHAPE@XY", "N"], "N < 3", sql_clause=(None, "ORDER BY N DESC")) as c:
    points = [row[0] for row in c]
with arcpy.da.InsertCursor("lines", ["SHAPE@", "NAME"]) as c:
    c.insertRow([arcpy.Polyline(arcpy.Array([arcpy.Point(*p) for p in points]), sr), "one"])
with arcpy.da.UpdateCursor("lines", ["NAME", "SHAPE@LENGTH"]) as c:
    for row in c:
        row[0] = str(round(row[1], 1))
        c.updateRow(row)
''')
    assert r["ok"], r["messages"]
    assert rows(r["outputs"][0], "NAME") == [(str(round(math.hypot(80, 40), 1)),)]
    fails('with arcpy.da.UpdateCursor("My blocks", "KIND") as c:\n  for r in c:\n    c.updateRow(["x" * 5000])', "does not fit")
    fails('for r in arcpy.da.SearchCursor("Plots", "SHAPE@JSON"): pass', "SHAPE@JSON")


@check
def geometry_answers():
    r = script('''import arcpy
sr = arcpy.SpatialReference(3005)
a = arcpy.Polygon(arcpy.Array([arcpy.Point(0, 0), arcpy.Point(0, 10), arcpy.Point(10, 10), arcpy.Point(10, 0)]), sr)
b = arcpy.PointGeometry(arcpy.Point(13, 14), sr)
line = arcpy.Polyline(arcpy.Array([arcpy.Point(0, 0), arcpy.Point(10, 0)]), sr)
print(a.area, a.length, a.distanceTo(b), a.buffer(1).contains(b), a.intersect(b.buffer(5.0001), 4).area < 0.01, a.firstPoint.X, line.positionAlongLine(0.5, True).firstPoint.X)
print(line.queryPointAndDistance(arcpy.Point(4, -3))[1:], sorted(p.X for p in a.getPart(0))[-1], line.angleAndDistanceTo and round(b.angleAndDistanceTo(arcpy.PointGeometry(arcpy.Point(13, 24), sr), "PLANAR")[1]))
''')
    assert [t for _, t in r["messages"]] == ["100.0 40.0 5.0 False True 0.0 5.0", "(4.0, 3.0, True) 10.0 10"], r["messages"]
    fails('g = next(arcpy.da.SearchCursor("My blocks", "SHAPE@"))[0]\ng.cut(g)', "Polygon.cut")


@check
def joins_splits_snaps_and_sorts():
    table = layer("Codes", [(None, {"CODE": "B", "LABEL": "bee", "VOL": 1})])
    table["table"] = True
    out = made('arcpy.management.CopyFeatures("My blocks", "c")\narcpy.management.JoinField("c", "KIND", "Codes", "CODE", ["LABEL", "VOL"])', layers=[BLOCKS, table])
    assert rows(out, "KIND", "VOL", "LABEL", "VOL_1") == [("A", 10, None, None), ("B", 30, "bee", 1)]
    out = made('arcpy.management.SplitLineAtPoint("Road", "Plots", "s", "5 Meters")')
    assert rows(out, "ORIG_FID", "ORIG_SEQ") == [(1, 1), (1, 2), (1, 3)]
    assert len(made('arcpy.management.SplitLineAtPoint("Road", "Plots", "s")')["features"]) == 2
    out = made('arcpy.management.CopyFeatures("Plots", "c")\narcpy.edit.Snap("c", [["Road", "END", "60 Meters"], ["Road", "EDGE", "45 Meters"]])')
    assert [f["geometry"]["coordinates"][0] - X for f in out["features"]] == [0, 90, 200, 500]
    assert rows(made('arcpy.management.Sort("My blocks", "s", [["VOL", "DESCENDING"]])'), "KIND") == [("B",), ("A",)]


@check
def coordinate_systems():
    out = made('arcpy.management.Project("Plots", "p", arcpy.SpatialReference(4326))')
    assert out["epsg"] == 4326 and -127 < out["features"][0]["geometry"]["coordinates"][0] < -125
    r = script('import arcpy\narcpy.env.outputCoordinateSystem = arcpy.SpatialReference(26910)\narcpy.management.CopyFeatures("Plots", "p")\nprint(arcpy.Describe("p").spatialReference.factoryCode, round(arcpy.Describe("p").extent.YMin) != 500010)')
    assert r["messages"][-1][1] == "26910 True", r["messages"]
    # As ArcGIS Pro writes them in models: with its own name for the method, and the number at the end.
    text = 'PROJCRS["NAD_1983_StatePlane_Oregon_North_FIPS_3601",BASEGEOGCRS["GCS_North_American_1983",DATUM["D_North_American_1983",ELLIPSOID["GRS_1980",6378137.0,298.257222101]]],CONVERSION["Lambert_Conformal_Conic",METHOD["Lambert_Conformal_Conic"]],CS[Cartesian,2],AXIS["Easting (X)",east],AXIS["Northing (Y)",north],LENGTHUNIT["Meter",1.0],ID["EPSG","32126"]]'
    r = script('import arcpy\nprint(arcpy.SpatialReference(%r).factoryCode)' % text)
    assert r["messages"][-1][1] == "32126", r["messages"]


@check
def what_is_not_there_stops_by_name():
    fails('arcpy.sa.PathDistance("dem", "cost")', "arcpy.sa.PathDistance")
    fails('arcpy.Clip_management("dem", "0 0 1 1", "out")', "ERROR 000732: Raster dem")  # the raster tool, not the overlay
    fails('arcpy.env.XYResolution = "1 Meters"\narcpy.management.CopyFeatures("Plots", "p")', "arcpy.env.XYResolution")
    fails('arcpy.env.nonsense = 1', "arcpy.env.nonsense")
    fails('arcpy.analysis.Buffer("Road", "b", "1 Meters", "LEFT")', "line_side = LEFT")
    fails('arcpy.analysis.Clip("Road", "Zone", "b", "5 Meters")', "cluster_tolerance")
    fails('arcpy.management.CopyFeatures("Plots", "p", made_up=1)', "made_up")
    # A script that catches every error does not end well either, and what it made is left out.
    fails('try:\n  arcpy.sa.PathDistance("dem", "cost")\nexcept Exception:\n  pass\narcpy.management.CopyFeatures("Plots", "p")', "arcpy.sa.PathDistance")


@check
def errors_name_the_line():
    r = fails('\nn = 1 / 0', "ZeroDivisionError", "Line 3 of tool.py: n = 1 / 0")
    assert [s for s, _ in r["messages"]] == [2, 2]
    fails('print "old" if', "SyntaxError", "Line 2 of tool.py")
    fails('import helper\nhelper.go()', "Line 2 of helper.py", files={"helper.py": "def go():\n  raise ValueError('no')\n"})
    fails('arcpy.management.CopyFeatures("Nowhere", "p")', "ERROR 000732", "Line 2")
    fails('arcpy.AddError("bad input")', "bad input")


@check
def inputs_stay_and_their_copies_say_so():
    r = script('import arcpy\narcpy.management.CalculateField("My blocks", "VOL", "!VOL! + 1")\narcpy.management.CopyFeatures("Plots", "memory/p")')
    assert [(o["name"], o["edited"]) for o in r["outputs"]] == [("My_blocks", True)] and rows(r["outputs"][0], "VOL") == [(11,), (31,)]
    r = script('import arcpy, sys\nopen("note.txt", "w").write("x")\nprint(sys.argv[1], arcpy.GetParameterAsText(0), arcpy.GetArgumentCount())', "hello")
    assert r["ok"] and r["messages"][0][1] == "hello hello 1" and r["files"] == [{"name": "note.txt", "data": "eA==", "working": True}]


PYT = '''import arcpy
class Toolbox(object):
    def __init__(self):
        self.tools = [Near]
class Near(object):
    def getParameterInfo(self):
        a = arcpy.Parameter("in_layer", "Layer", "Input", "GPFeatureLayer", "Required")
        b = arcpy.Parameter("far", "Far", "Input", "GPDouble", "Required")
        c = arcpy.Parameter("both", "Both", "Input", "GPBoolean", "Optional")
        c.value = True
        d = arcpy.Parameter("out", "Out", "Output", "DEFeatureClass", "Required")
        return [a, b, c, d]
    def execute(self, parameters, messages):
        messages.addMessage("%s %r %r" % (parameters[0].valueAsText, parameters[1].value * 2, parameters[2].value))
        arcpy.analysis.Buffer(parameters[0].value, parameters[3].valueAsText, parameters[1].value)
'''


@check
def the_projects_layers_are_never_touched():
    said = lambda r: " | ".join(t for s, t in r["messages"] if s == 1)
    # Everything in the workspace goes, the input included, after the result was written elsewhere.
    r = script('''import arcpy
arcpy.analysis.Buffer("Plots", "memory/b", 10)
for name in arcpy.ListFeatureClasses():
    arcpy.management.Delete(name)
arcpy.management.CopyFeatures("memory/b", "kept")''', layers=[PLOTS, BLOCKS])
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["kept"], r["messages"]
    assert 'would have deleted your input layer "Plots". This app kept it.' in said(r) and 'deleted your input layer "My blocks"' in said(r), r
    r = script('import arcpy\narcpy.management.DeleteFeatures("My blocks")')
    assert r["ok"] and not r["outputs"] and 'deleted every feature of your input layer "My blocks" (2)' in said(r), r
    r = script('import arcpy\narcpy.management.SelectLayerByAttribute("My blocks", "NEW_SELECTION", "VOL = 10")\narcpy.management.DeleteFeatures("My blocks")')
    assert rows(r["outputs"][0], "KIND") == [("B",)] and "deleted 1 of its 2 rows" in said(r)
    r = script('import arcpy\narcpy.management.AddField("My blocks", "HA", "DOUBLE")\narcpy.management.CalculateField("My blocks", "HA", "!shape.area@hectares!")')
    assert [(o["name"], o["edited"]) for o in r["outputs"]] == [("My_blocks", True)] and "added the fields HA" in said(r)
    assert [round(v, 6) for v, in rows(r["outputs"][0], "HA")] == [1, 1]
    r = script('import arcpy\narcpy.analysis.Buffer("Plots", "My_blocks", 10)')
    assert r["ok"] and len(r["outputs"]) == 1 and not r["outputs"][0]["edited"] and "would have replaced" in said(r)
    # It is said when the tool fails too: ArcGIS would have done it by then.
    r = script('import arcpy\narcpy.management.Delete("Plots")\n1 / 0')
    assert not r["ok"] and "would have deleted" in said(r)


@check
def python_toolboxes_run():
    given = [("in_layer", "GPFeatureLayer", "Input", "Plots"), ("far", "GPDouble", "Input", "10"), ("both", "GPBoolean", "Input", None), ("out", "DEFeatureClass", "Output", "near")]
    r = script(PYT, tool="Near", params=[dict(zip(("name", "type", "direction", "value"), g)) for g in given])
    assert r["ok"], r["messages"]
    assert r["messages"][0][1] == "Plots 20.0 True" and r["outputs"][0]["name"] == "near" and r["calls"] == ["analysis.Buffer"]


@check
def models_run_step_by_step():
    port = lambda name, out=False, ids=None, value=None: {"name": name, "out": out, "ids": ids, "value": value}
    model = {
        "variables": [{"id": "1", "value": "Plots", "type": "GPFeatureLayer", "given": True}, {"id": "2", "value": "%scratchGDB%\\near"}, {"id": "3", "value": "20 Meters"}, {"id": "4"}, {"id": "5", "value": "C:\\x.gdb\\one"}],
        "steps": [
            {"label": "Buffer plots", "call": "analysis.Buffer", "ports": [port("in_features", ids=["1"]), port("out_feature_class", True, ["2"]), port("buffer_distance_or_field", ids=["3"])]},
            {"label": "Add a field", "call": "management.AddField", "ports": [port("in_table", ids=["2"]), port("field_name", value="T"), port("field_type", value="LONG"), port("out_table", True, ["4"])]},
            {"label": "Dissolve", "call": "management.Dissolve", "ports": [port("in_features", ids=["4"]), port("out_feature_class", True, ["5"])]},
        ],
        "show": ["5"],
    }
    r = script("", params=[], model=model)
    assert r["ok"], r["messages"]
    assert [o["name"] for o in r["outputs"]] == ["one"] and r["calls"] == ["analysis.Buffer", "management.AddField", "management.Dissolve"]
    near(area(r["outputs"][0])[0], 4 * math.pi * 400, 2e-4)
    model["variables"][1]["value"] = "%Name%_near"
    model["variables"].append({"id": "9", "label": "Name", "value": "%Head%x"})
    model["variables"].append({"id": "8", "label": "Head", "value": "x"})
    model["show"] = ["2"]
    r = script("", params=[], model=model)
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["xx_near"], r["messages"]
    model["variables"][-1]["value"] = "%Name%"
    r = script("", params=[], model=model)
    assert not r["ok"] and "names itself" in r["messages"][0][1]
    del model["variables"][-2:]
    r = script("", params=[], model=model)
    assert not r["ok"] and "%Name%" in r["messages"][0][1]


@check
def files_go_in_and_out():
    import base64
    kml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>D</name><Placemark><name>P</name><Point><coordinates>-128,54</coordinates></Point></Placemark></Document></kml>'
    params = [{"name": "in", "type": "DEFile", "direction": "Input", "value": "my place.kml"}, {"name": "out", "type": "DEFile", "direction": "Output", "value": "list.xlsx"}, {"name": "to", "type": "DEFolder", "direction": "Input", "value": "out"}]
    code = 'import arcpy\narcpy.conversion.KMLToLayer(arcpy.GetParameterAsText(0), "scratch", "k")\npoints = "scratch/k.gdb/Placemarks/Points"\narcpy.conversion.TableToExcel(points, arcpy.GetParameterAsText(1))\narcpy.conversion.FeatureClassToShapefile(points, arcpy.GetParameterAsText(2))\nopen(r"C:\\x\\log.txt", "w").write("done")'
    r = script(code, params=params, uploads={"my place.kml": base64.b64encode(kml.encode()).decode()})
    assert r["ok"], r["messages"]
    assert [f["name"] for f in r["files"]] == ["list.xlsx", "log.txt"] and base64.b64decode(r["files"][0]["data"])[:2] == b"PK" and "working" not in r["files"][0], [f["name"] for f in r["files"]]
    assert [(o["name"], o["features"][0]["properties"]["Name"]) for o in r["outputs"]] == [("Points", "P")]


def b64(text):
    import base64
    return base64.b64encode(text.encode()).decode()


@check
def files_lie_beside_a_chosen_one_or_in_a_folder():
    code = """import arcpy, os
table, folder, other = [arcpy.GetParameterAsText(i) for i in range(3)]
near = os.path.dirname(table)
arcpy.AddMessage("%s %s" % (sorted(os.listdir(near)), open(os.path.join(near, "prices.csv")).read()))
arcpy.AddMessage("%s %s %s" % (sorted(os.listdir(folder)), os.path.basename(folder), arcpy.Exists(folder)))
arcpy.AddMessage("%s %s" % (other, os.listdir(other)))
open(os.path.join(folder, "new.txt"), "w").write("x")
"""
    params = [{"name": n, "type": t, "direction": "Input", "value": v} for n, t, v in (("t", "DEFile", "costs.csv"), ("f", "DEFolder", "Tiles"), ("o", "DEFolder", "out"))]
    more = dict(params=params, uploads={"costs.csv": b64("1")}, beside={"costs.csv": {"prices.csv": b64("2")}, "Tiles": {"a.txt": b64("3"), "b.txt": b64("4")}})
    r = script(code, **more)
    assert r["ok"] and [m for _, m in r["messages"]] == ["['costs.csv', 'prices.csv'] 2", "['a.txt', 'b.txt'] Tiles True", "out []"], r["messages"]
    # What the person gave does not come back as a result.
    assert [f["name"] for f in r["files"]] == ["new.txt"]
    del more["beside"]["costs.csv"]
    r = script(code, **more)
    assert not r["ok"] and any("looks for prices.csv there" in m for _, m in r["messages"]), r["messages"]


@check
def a_geodatabase_gets_the_name_a_person_gives():
    code = """import arcpy, os
gdb = arcpy.GetParameterAsText(0)
run = os.path.basename(gdb)[7:-4]
arcpy.AddMessage(open(os.path.join(os.path.dirname(os.path.normpath(gdb)), "Counts_%s.csv" % run)).read())
arcpy.env.workspace = gdb
arcpy.AddMessage(" ".join(sorted(arcpy.ListFeatureClasses())))
arcpy.management.CopyFeatures(os.path.join(gdb, "Zone"), "Zone_2")
arcpy.management.CopyFeatures("Zone", arcpy.GetParameterAsText(1))
"""
    params = [{"name": "g", "type": "DEWorkspace", "direction": "Input", "value": "Season_7.gdb"}, {"name": "o", "type": "DEFeatureClass", "direction": "Output", "value": "Again"}]
    r = script(code, params=params, workspace="Season_7.gdb", beside={"Season_7.gdb": {"Counts_7.csv": b64("cut")}})
    assert r["ok"] and [m for _, m in r["messages"]] == ["cut", "My_blocks Plots Road Zone"], r["messages"]
    assert [(o["name"], o["place"], "working" in o) for o in r["outputs"]] == [("Zone_2", "Season_7.gdb", True), ("Again", "Season_7.gdb", False)] and not r["files"]
    # The next run has the usual name again.
    assert script('import arcpy\narcpy.AddMessage(arcpy.env.workspace)')["messages"] == [[0, "project.gdb"]]
    r = script("", params=params, workspace="Season_7.gdb", beside={"Season_7.gdb": {"tool.py": b64("")}})
    assert not r["ok"] and "another file of this run" in r["messages"][0][1]


@check
def results_are_told_from_what_a_tool_leaves_behind():
    code = """import arcpy
arcpy.management.CreateFileGDB("out", "Trials.gdb"); arcpy.management.CreateFileGDB("out", "Final.gdb")
for name in ("a", "b"): arcpy.management.CopyFeatures("Zone", "out/Trials.gdb/" + name)
arcpy.management.CopyFeatures("Zone", "out/Final.gdb/best")
open("out/log.txt", "w").write("l"); open("out/costs.csv", "w").write("c")
arcpy.SetParameterAsText(0, "out/Final.gdb"); arcpy.SetParameterAsText(1, "out/costs.csv")
"""
    params = [{"name": n, "type": t, "direction": "Output", "value": None} for n, t in (("g", "DEWorkspace"), ("c", "DEFile"))]
    r = script(code, params=params)
    assert r["ok"], r["messages"]
    assert [(o["name"], o["place"], "working" in o) for o in r["outputs"]] == [("a", "Trials.gdb", True), ("b", "Trials.gdb", True), ("best", "Final.gdb", False)]
    assert [(f["name"], "working" in f) for f in r["files"]] == [("costs.csv", False), ("log.txt", True)]


@check
def a_layer_stands_in_for_one_at_a_fixed_path():
    code = r"""import arcpy, os
SOURCE = (r"\\server\maps"
          r"\Land.gdb")
RESULT = r"\\server\maps\Done.gdb"
ZONES = os.path.join(SOURCE, "Zone")
for path in (SOURCE, RESULT, ZONES): arcpy.AddMessage(str(arcpy.Exists(path)))
arcpy.management.CopyFeatures(ZONES, os.path.join(RESULT, "Copied"))
"""
    r = script(code)
    said = [m for level, m in r["messages"] if level == 1]
    assert r["ok"] and [m for level, m in r["messages"] if not level] == ["True"] * 3, r["messages"]
    assert len(said) == 2 and "\\\\server\\maps\\Done.gdb" in said[0] and "project.gdb/Zone takes the place of Zone in \\\\server\\maps\\Land.gdb" in said[1], said
    assert [(o["name"], o["place"]) for o in r["outputs"]] == [("Copied", "Done.gdb")]
    # Without the layer nothing is made up: the path is missing, as it was.
    r = script(code, layers=[ROAD])
    assert not r["ok"] and [m for level, m in r["messages"] if not level] == ["False"] * 3
    from fixed import geodatabases
    assert geodatabases("a = 'C:/x/one.gdb'\na = 'C:/x/two.gdb'\nimport os\nb = os.path.join(a, 'roads')\nc = 'local.gdb'") == {"C:/x/one.gdb": [], "C:/x/two.gdb": []}


@check
def python_takes_windows_paths():
    code = """import arcpy, os
os.makedirs(r"out\\deep\\er")
place = os.getcwd() + r"\\out\\deep"
with open(place + r"\\er\\one.txt", "w") as f: f.write("1")
arcpy.AddMessage(str([os.path.exists("out/deep/er/one.txt"), os.path.isdir(place), os.listdir(place), os.path.basename(place), os.path.isfile(place + r"\\none.txt")]))
os.rename(place + r"\\er\\one.txt", r"out\\two.txt")
arcpy.management.CreateDatabaseConnection("out", "Mine", "ORACLE")
os.remove(r"out\\Mine.sde")
"""
    r = script(code)
    assert r["ok"], r["messages"]
    assert r["messages"][0][1] == "[True, True, ['er'], 'deep', False]", r["messages"]
    assert [f["name"] for f in r["files"]] == ["two.txt"], r["files"]


@check
def the_lists_the_page_reads_are_true():
    import arcpy
    from arcpy.core import TOOLS
    assert not [n for n in arcpy.__all__ if n not in vars(arcpy)] and not [n for n in arcpy.da.__all__ if n not in vars(arcpy.da)]
    assert all("." in n for n in TOOLS)


@check
def tables_read_from_a_database_stand_apart_from_the_layers():
    """A script that copies a table under its own name finds its copy, not the whole table; an empty table keeps its kind of shape."""
    code = """
import arcpy, os
db = arcpy.GetParameterAsText(0)
assert arcpy.Exists(db)
gdb = arcpy.management.CreateFileGDB("out", "A1.gdb")[0]
table = os.path.join(db, "TREES.SET", "TREES.BLOCKS")
arcpy.env.workspace = gdb
for n in (1, 2):
    if arcpy.Exists("BLOCKS"):
        arcpy.management.Append(table, "BLOCKS", "", "", "", "SEQ = %d" % n)
    else:
        arcpy.analysis.Select(table, "BLOCKS", "SEQ = %d" % n)
print(arcpy.Describe(table).name, len(list(arcpy.da.SearchCursor("BLOCKS", ["SEQ"]))), len(list(arcpy.da.SearchCursor(table, ["SEQ"]))))
print(arcpy.Describe(db + "/TREES.ROADS").shapeType, arcpy.Exists(db + "/TREES.NOTES"), arcpy.Exists("ROADS"))
arcpy.env.workspace = db
print(len(list(arcpy.da.SearchCursor("TREES.NOTES", ["SEQ", "NOTE"]))))
arcpy.management.DeleteRows("TREES.NOTES")
"""
    tables = [
        layer("TREES.BLOCKS", [(box(X + n * 200, Y, 100, 100), {"SEQ": n}) for n in (1, 2, 3)]),
        {"name": "TREES.ROADS", "epsg": 3005, "shape": "Polyline", "fields": [{"name": "SEQ", "type": "Long"}], "features": []},
        {"name": "TREES.NOTES", "epsg": 3005, "table": True, "fields": [{"name": "SEQ", "type": "Long"}, {"name": "NOTE", "type": "Text"}], "features": [{"geometry": None, "properties": {"SEQ": 1, "NOTE": "a"}}]},
    ]
    r = script(code, layers=[], tables=tables, params=[{"name": "db", "type": "DEWorkspace", "direction": "Input", "value": r"C:\Links\trees.sde"}])
    text = "\n".join(m for _, m in r["messages"])
    assert r["ok"], text
    assert "TREES.BLOCKS 2 3" in text and "Polyline True False" in text, text
    assert "changed TREES.NOTES" in text and "nothing was written to the database" in text, text


bad = 0
CHECKS += calls.CHECKS + directs.CHECKS + habits.CHECKS + heights3d.CHECKS + large.CHECKS + models.CHECKS + published.CHECKS
if importlib.util.find_spec("scipy") and importlib.util.find_spec("rasterio"):
    import clouds
    import functions
    import grids
    import overlays
    import rasters
    import routes
    import sampling
    import several
    import surfaces
    import construct
    import density
    import kriging
    import images
    import patterns
    import travel
    import water
    import zones
    CHECKS += clouds.CHECKS + grids.CHECKS + rasters.CHECKS + routes.CHECKS + overlays.CHECKS + functions.CHECKS + zones.CHECKS + sampling.CHECKS + several.CHECKS + surfaces.CHECKS + travel.CHECKS + density.CHECKS + kriging.CHECKS + patterns.CHECKS + construct.CHECKS + water.CHECKS + images.CHECKS
else:
    print("ok   without the checks of rasters, which need scipy and rasterio")
for f in CHECKS:
    if len(sys.argv) > 1 and not any(a in f.__name__ for a in sys.argv[1:]):
        continue
    try:
        f()
        print("ok  ", f.__name__)
    except Exception:
        bad += 1
        print("FAIL", f.__name__)
        traceback.print_exc()
print("%d of %d checks failed" % (bad, len(CHECKS)) if bad else "all %d checks passed" % len(CHECKS))
sys.exit(bool(bad))
