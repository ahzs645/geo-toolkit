"""Checks of tools run by name, as a form asks for them, and of what a run on the project itself says it changed.
checks.py runs them together with its own."""
import base64
import io
import json
import math
import zipfile

import run

X, Y = 1_000_000, 500_000
CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def layer(name, *rows, table=False, **more):
    kinds = {int: "Long", float: "Double", str: "Text"}
    fields = [{"name": k, "type": kinds[type(v)]} for k, v in rows[0][1].items()]
    return {"name": name, "epsg": 3005, "fields": fields, **({"table": True} if table else {}), "features": [{"id": i, "geometry": g, "properties": p} for i, (g, p) in enumerate(rows, 1)], **more}


def box(x, y, w, h):
    return {"type": "Polygon", "coordinates": [[[X + a, Y + b] for a, b in ((x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y))]]}


def point(x, y):
    return {"type": "Point", "coordinates": [X + x, Y + y]}


BLOCKS = layer("Blocks", (box(0, 0, 100, 100), {"KIND": "A", "VOL": 10}), (box(100, 0, 100, 100), {"KIND": "B", "VOL": 30}))
ZONES = layer("Zones", (box(0, 0, 150, 100), {"ZONE": "west"}), (box(150, 0, 50, 100), {"ZONE": "east"}))
PLOTS = layer("Plots", (point(10, 10), {"N": 1}), (point(90, 50), {"N": 2}), (point(170, 50), {"N": 3}), (point(500, 500), {"N": 4}))
XY = layer("Sites", (None, {"NAME": "a", "X": -123.5, "Y": 49.5}), (None, {"NAME": "b", "X": 2000.0, "Y": 49.5}), table=True)


def call(tool, layers, settings=None, epsg=3005, **values):
    """Runs a tool on the project. Names that start with "out" are outputs, and numbers go as numbers."""
    params = [{"name": n, "type": "GPDouble" if isinstance(v, float) else "GPFeatureLayer" if not n.lower().startswith("out") else "DEFeatureClass", "direction": "Output" if n.lower().startswith("out") and n not in ("out_units", "out_coor_system", "out_path", "out_name") else "Input", "multiple": isinstance(v, list), "value": str(v) if isinstance(v, float) else v} for n, v in values.items()]
    return json.loads(run.start(json.dumps({"files": {}, "epsg": epsg, "layers": layers, "params": params, "live": True, "call": {"tool": tool, "settings": settings or {}}})))


def good(*args, **more):
    r = call(*args, **more)
    assert r["ok"], r["messages"]
    return r


def rows(out, *names):
    return [tuple(f["properties"][n] for n in names) for f in out["features"]]


@check
def a_tool_run_by_name_gives_its_output_and_leaves_the_rest():
    r = good("analysis.Select", [BLOCKS], in_features="Blocks", out_feature_class="Big", where_clause="VOL > 20")
    assert [d["name"] for d in r["outputs"]] == ["Big"] and rows(r["outputs"][0], "KIND") == [("B",)]
    assert r["changes"] == [] and r["messages"] == []
    r = good("management.GetCount", [{**PLOTS, "selected": [0, 2]}], in_rows="Plots")
    assert r["values"] == ["2"] and r["messages"] == [[0, "Row Count = 2"]] and r["outputs"] == []
    r = good("management.CreateFeatureclass", [], out_path="project.gdb", out_name="Empty", geometry_type="POINT", spatial_reference="3005")
    assert r["outputs"][0]["name"] == "Empty" and r["outputs"][0]["shape"] == "Point"
    r = call("analysis.Select", [BLOCKS], in_features="Blocks", out_feature_class="Big", where_clause="NOPE > 20")
    assert not r["ok"] and r["changes"] == []


@check
def settings_count_for_one_run():
    out = good("management.CopyFeatures", [BLOCKS], {"outputCoordinateSystem": "26910"}, in_features="Blocks", out_feature_class="c")["outputs"][0]
    assert "UTM zone 10N" in out["crs"]
    out = good("management.CopyFeatures", [BLOCKS], {"extent": "%d %d %d %d" % (X + 120, Y, X + 300, Y + 50)}, in_features="Blocks", out_feature_class="c")["outputs"][0]
    assert rows(out, "KIND") == [("B",)]
    # In degrees, with their system after them: near the origin of BC Albers, 1 000 000 is 126 degrees west.
    degrees = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'
    for left, kinds in ((-126.001, [("A",)]), (-126.0000001, [("A",)]), (-125.9985, [("B",)])):
        out = good("management.CopyFeatures", [BLOCKS], {"extent": "%s 49 %s 49.6 %s" % (left, left + 0.0005 + (0.0008 if left < -126.0005 else 0), degrees)}, in_features="Blocks", out_feature_class="c")["outputs"][0]
        assert rows(out, "KIND") == kinds, (left, rows(out, "KIND"))


@check
def changes_of_a_layer_come_back_by_row():
    r = good("management.CalculateField", [{**BLOCKS, "selected": [1]}], in_table="Blocks", field="DOUBLE_VOL", expression="!VOL! * 2", field_type="DOUBLE")
    (c,) = r["changes"]
    assert r["outputs"] == [] and c["layer"] == "Blocks" and "selected" not in c
    assert [f["name"] for f in c["fields"]] == ["KIND", "VOL", "DOUBLE_VOL"]
    assert c["rows"] == [{"properties": {"KIND": "A", "VOL": 10, "DOUBLE_VOL": None}, "from": 0}, {"properties": {"KIND": "B", "VOL": 30, "DOUBLE_VOL": 60.0}, "from": 1}]
    # A new row has a shape and no place it came from.
    (c,) = good("management.Append", [PLOTS, layer("More", (point(1, 2), {"N": 9}))], inputs=["More"], target="Plots")["changes"]
    assert len(c["rows"]) == 5 and "geometry" not in c["rows"][0] and "from" not in c["rows"][4] and c["rows"][4]["geometry"]["coordinates"] == [X + 1, Y + 2]
    (c,) = good("management.DeleteFeatures", [{**PLOTS, "selected": [1]}], in_features="Plots")["changes"]
    assert [x["from"] for x in c["rows"]] == [0, 2, 3]
    (c,) = good("management.Delete", [PLOTS, BLOCKS], in_data=["Plots"])["changes"]
    assert c == {"layer": "Plots", "deleted": True}
    # A run in another system leaves the layer in its own, and does not repeat shapes that stayed.
    (c,) = good("management.AddField", [BLOCKS], epsg=32610, in_table="Blocks", field_name="NOTE", field_type="TEXT")["changes"]
    assert "epsg" not in c and "geometry" not in c["rows"][0]
    (c,) = good("management.Append", [PLOTS, layer("More", (point(1, 2), {"N": 9}))], epsg=32610, inputs=["More"], target="Plots")["changes"]
    x, y = c["rows"][4]["geometry"]["coordinates"]
    assert abs(x - X - 1) < 0.001 and abs(y - Y - 2) < 0.001
    # The same numbers in another system are other places.
    (c,) = good("management.DefineProjection", [PLOTS], in_dataset="Plots", coor_system="32610")["changes"]
    assert c["epsg"] == 4326 and "UTM zone 10N" in c["crs"] and all(-140 < f["geometry"]["coordinates"][0] < -110 for f in c["rows"])


@check
def selections_come_back_by_row():
    (c,) = good("management.SelectLayerByLocation", [BLOCKS, PLOTS], in_layer=["Plots"], overlap_type="WITHIN", select_features="Blocks")["changes"]
    assert c == {"layer": "Plots", "selected": [0, 1, 2]}
    (c,) = good("management.SelectLayerByAttribute", [{**PLOTS, "selected": [0]}], in_layer_or_view="Plots", selection_type="CLEAR_SELECTION")["changes"]
    assert c == {"layer": "Plots", "selected": None}
    (c,) = good("management.SelectLayerByAttribute", [{**PLOTS, "selected": [0]}], in_layer_or_view="Plots", selection_type="ADD_TO_SELECTION", where_clause="N >= 3")["changes"]
    assert c["selected"] == [0, 2, 3]


@check
def spatial_joins_that_stay_and_that_do_not():
    many = good("analysis.SpatialJoin", [BLOCKS, ZONES], target_features="Blocks", join_features="Zones", out_feature_class="j", match_option="LARGEST_OVERLAP")["outputs"][0]
    # Half of B lies in each zone; the first is kept. A lies in the west.
    assert rows(many, "KIND", "Join_Count", "ZONE")[0] == ("A", 1, "west")
    (c,) = good("management.AddSpatialJoin", [PLOTS, ZONES], target_features="Plots", join_features="Zones", match_option="WITHIN", permanent_join="PERMANENT_FIELDS")["changes"]
    assert [f["name"] for f in c["fields"]] == ["N", "Join_Count", "ZONE"]
    assert [tuple(x["properties"].values()) for x in c["rows"]] == [(1, 1, "west"), (2, 1, "west"), (3, 1, "east"), (4, 0, None)]
    renamed = 'WHERE_IT_IS "Where it is" true true false 255 Text 0 0,First,#,Zones,ZONE,-1,-1'
    (c,) = good("management.AddSpatialJoin", [PLOTS, ZONES], target_features="Plots", join_features="Zones", field_mapping=renamed, permanent_join="PERMANENT_FIELDS")["changes"]
    assert [f["name"] for f in c["fields"]] == ["N", "Join_Count", "WHERE_IT_IS"]
    # Without it the layer has a join to a table of its own, which goes with RemoveJoin.
    r = good("management.AddSpatialJoin", [PLOTS, ZONES], target_features="Plots", join_features="Zones")
    (join,) = r["changes"][0].pop("joins")
    table = join.pop("made")
    assert r["changes"] == [{"layer": "Plots"}] and join == {"field": "OBJECTID", "table": "Zones", "tableField": "TARGET_FID", "keep": True, "many": False}
    assert table["shape"] is None and rows(table, "TARGET_FID", "ZONE") == [(1, "west"), (2, "west"), (3, "east"), (4, None)]
    lines = 'import arcpy\\narcpy.management.AddSpatialJoin("Plots", "Zones", join_type="KEEP_COMMON")\\nprint([f.name for f in arcpy.ListFields("Plots")], arcpy.management.GetCount("Plots"))\\narcpy.management.RemoveJoin("Plots")\\nprint(arcpy.management.GetCount("Plots"))'
    r = json.loads(run.start(json.dumps({"files": {"t.py": lines.replace("\\n", "\n")}, "main": "t.py", "epsg": 3005, "layers": [PLOTS, ZONES], "params": []})))
    assert r["ok"] and [t for _, t in r["messages"]] == ["['OBJECTID', 'Shape', 'Plots.N', 'Zones.OBJECTID', 'Zones.Join_Count', 'Zones.TARGET_FID', 'Zones.ZONE'] 3", "4"], r["messages"]


@check
def intersections_are_tabulated_by_zone_and_class():
    out = good("analysis.TabulateIntersection", [BLOCKS, ZONES], in_zone_features="Zones", zone_fields="ZONE", in_class_features="Blocks", out_table="t", class_fields="KIND", sum_fields="VOL")["outputs"][0]
    # West is 150 x 100: all of A, and half of B with half of its 30. East is the other half of B.
    assert rows(out, "ZONE", "KIND", "VOL", "AREA") == [("east", "B", 15.0, 5000.0), ("west", "A", 10.0, 10000.0), ("west", "B", 15.0, 5000.0)]
    assert [round(p, 3) for (p,) in rows(out, "PERCENTAGE")] == [100, 66.667, 33.333]
    out = good("analysis.TabulateIntersection", [BLOCKS, ZONES], in_zone_features="Zones", zone_fields="ZONE", in_class_features="Blocks", out_table="t", out_units="HECTARES")["outputs"][0]
    assert rows(out, "ZONE", "AREA", "PERCENTAGE") == [("east", 0.5, 100.0), ("west", 1.5, 100.0)]
    # Of points the share is that of the class: three of the four plots lie in a zone.
    out = good("analysis.TabulateIntersection", [PLOTS, ZONES], in_zone_features="Zones", zone_fields="ZONE", in_class_features="Plots", out_table="t")["outputs"][0]
    assert rows(out, "ZONE", "PNT_COUNT", "PERCENTAGE") == [("east", 1, 25.0), ("west", 2, 50.0)]


@check
def a_table_with_coordinates_becomes_points():
    r = good("management.XYTableToPoint", [XY], in_table="Sites", out_feature_class="memory\\Sites", x_field="X", y_field="Y")
    (out,) = r["outputs"]
    assert out["name"] == "Sites" and out["epsg"] == 4326 and rows(out, "NAME") == [("a",)] and list(out["features"][0]["geometry"]["coordinates"]) == [-123.5, 49.5]
    assert r["messages"][0][0] == 1 and "WARNING" in r["messages"][0][1]
    assert "ERROR 000308" in call("management.XYTableToPoint", [XY], in_table="Sites", out_feature_class="p", x_field="NAME", y_field="Y")["messages"][-1][1]


@check
def the_narrowest_rectangle_lies_on_an_edge():
    # A triangle 6 wide and 4 high with sides of 5: it is 4 high on its base and 4.8 on a side, where the area is the same.
    three = layer("T", ({"type": "Polygon", "coordinates": [[[X, Y], [X + 6, Y], [X + 3, Y + 4], [X, Y]]]}, {"N": 1}))
    (out,) = good("management.MinimumBoundingGeometry", [three], in_features="T", out_feature_class="b", geometry_type="RECTANGLE_BY_WIDTH")["outputs"]
    a, b, c = out["features"][0]["geometry"]["coordinates"][0][:3]
    assert sorted((round(math.dist(a, b), 6), round(math.dist(b, c), 6))) == [4, 6]


@check
def merged_rows_can_say_where_they_came_from():
    out = good("management.Merge", [PLOTS, layer("More", (point(1, 2), {"N": 9, "TAG": "x"}))], inputs=["Plots", "More"], output="m", add_source="ADD_SOURCE_INFO", field_match_mode="USE_FIRST_SCHEMA")["outputs"][0]
    assert [f["name"] for f in out["fields"]] == ["N", "MERGE_SRC"] and rows(out, "N", "MERGE_SRC")[3:] == [(4, "project.gdb/Plots"), (9, "project.gdb/More")]


@check
def lines_of_python_share_their_names():
    def say(text):
        return json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [BLOCKS, PLOTS], "params": [], "live": True, "lines": text})))
    assert say('arcpy.management.GetCount("Plots")')["messages"] == [[0, "<Result '4'>"]]
    assert say("x = 37\ny = 73")["messages"] == [] and say("x * y")["messages"] == [[0, "2701"]]
    r = say("X * y")
    assert not r["ok"] and "NameError: name 'X' is not defined. Did you mean: 'x'?" in r["messages"][0][1]
    assert [t for _, t in say("for c in [17, 19]:\n    print(c * 9 / 5 + 32)")["messages"]] == ["62.6", "66.2"]
    r = say('arcpy.env.workspace = "memory"\narcpy.management.SelectLayerByAttribute("Plots", "NEW_SELECTION", "N = 1")\nlyr = arcpy.management.MakeFeatureLayer("Blocks", "b", "VOL > 20")[0]')
    assert r["ok"] and r["changes"] == [{"layer": "Plots", "selected": [0]}], r
    r = say('arcpy.analysis.Buffer("b", "near", "10 Meters")\nprint(arcpy.env.workspace)')
    assert r["ok"] and [d["name"] for d in r["outputs"]] == ["near"] and r["messages"][-1] == [0, "memory"], r["messages"]
    assert say('arcpy.management.GetCount("near")')["messages"] == [[0, "<Result '1'>"]]
    say('arcpy.env.workspace = "project.gdb"')


@check
def describing_gives_a_dictionary_as_well():
    code = 'import arcpy\nd = arcpy.da.Describe("Blocks")\nprint(d["baseName"], d["shapeType"], d["dataType"], d["spatialReference"].factoryCode, d["OIDFieldName"], [f.name for f in d["fields"]][:3], d["FIDSet"], sorted(arcpy.da.Describe("project.gdb"))[0:2])'
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [{**BLOCKS, "selected": [1]}], "params": []})))
    assert r["ok"] and r["messages"][0][1].startswith("Blocks Polygon FeatureLayer 3005 OBJECTID ['OBJECTID', 'Shape', 'KIND'] [2]"), r["messages"]


@check
def a_new_geodatabase_has_a_folder_to_be_made_in():
    code = 'import arcpy, os\nat, name = os.path.split(arcpy.GetParameterAsText(0))\narcpy.management.CreateFileGDB(at, name)\narcpy.management.CopyFeatures("Blocks", os.path.join(at, name, "c"))'
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [BLOCKS], "params": [{"name": "g", "type": "DEWorkspace", "direction": "Output", "value": "New.gdb"}]})))
    assert r["ok"] and [(d["name"], d["place"]) for d in r["outputs"]] == [("c", "New.gdb")], r["messages"]


@check
def a_new_geodatabase_can_be_archived():
    code = '''import arcpy, os, zipfile
gdb, out = arcpy.GetParameterAsText(0), arcpy.GetParameterAsText(1)
arcpy.CreateFileGDB_management(*os.path.split(gdb))
arcpy.management.CopyFeatures("Blocks", os.path.join(gdb, "c"))
with zipfile.ZipFile(out, "w") as z:
    for f in os.listdir(gdb):
        z.write(os.path.join(gdb, f), os.path.join(os.path.basename(gdb), f))'''
    params = [{"name": n, "type": t, "direction": "Output", "value": v} for n, t, v in (("g", "DEWorkspace", "New.gdb"), ("z", "DEFile", "New.zip"))]
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [BLOCKS], "params": params})))
    # The page writes the geodatabase: here it is one small file, which is not offered by itself.
    assert r["ok"] and [f["name"] for f in r["files"]] == ["New.zip"], r["messages"]
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(r["files"][0]["data"]))) as z:
        assert z.namelist() == ["New.gdb/gdb"] and z.read("New.gdb/gdb") == b"geo-toolkit: the files of a geodatabase"
