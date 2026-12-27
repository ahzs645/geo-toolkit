"""Checks of what real scripts lean on: the forms their layers, dates, tables and paths come in, and what is handed over
when they do not reach their end. checks.py runs them together with its own."""
import json

import run
from arcpy import modeltools as tools

X, Y = 1_000_000, 500_000
CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def layer(name, *rows, **types):
    fields = {k: types.get(k) or {int: "Long", float: "Double", str: "Text"}[type(v)] for k, v in (rows[0][1] if rows else {}).items()}
    return {"name": name, "epsg": 3005, "fields": [{"name": k, "type": t} for k, t in fields.items()], "features": [{"id": i, "geometry": g, "properties": p} for i, (g, p) in enumerate(rows, 1)]}


def line(*points, many=False):
    at = [[X + x, Y + y] for x, y in points]
    return {"type": "MultiLineString", "coordinates": [at]} if many else {"type": "LineString", "coordinates": at}


def box(x, y, w, h):
    return {"type": "Polygon", "coordinates": [[[X + a, Y + b] for a, b in ((x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y))]]}


BLOCKS = layer("Blocks", (box(0, 0, 100, 100), {"NAME": "one"}), (box(200, 0, 100, 100), {"NAME": "two"}))
ZONE = layer("Zone", (box(50, 0, 100, 100), {"KIND": "x"}))


def start(code, *layers, params=(), tool=None):
    job = {"files": {"t.py": "import arcpy\n" + code}, "main": "t.py", "tool": tool, "epsg": 3005, "layers": list(layers), "params": [{"direction": "Input", **p} for p in params]}
    return json.loads(run.start(json.dumps(job)))


def says(code, *layers, **more):
    r = start(code, *layers, **more)
    assert r["ok"], r["messages"]
    return [t for _, t in r["messages"]]


@check
def a_multipart_shape_of_one_part_is_that_part():
    code = """
for g, in arcpy.da.SearchCursor("L", ["SHAPE@"]):
    p = g.queryPointAndDistance(arcpy.Point(1000000 + 30, 500000 + 4))
    print(g.segmentAlongLine(10, 25).length, g.segmentAlongLine(0.5, 1, True).length, g.positionAlongLine(40).firstPoint.X - 1000000, g.measureOnLine(arcpy.Point(1000000 + 30, 500000)), p[1], p[2], p[3], g.partCount, g.isMultipart)
print(arcpy.Describe("P").shapeType, [xy[0] - 1000000 for xy, in arcpy.da.SearchCursor("P", ["SHAPE@XY"])])"""
    points = layer("P", ({"type": "MultiPoint", "coordinates": [[X + 7, Y]]}, {}))
    said = [says(code, layer("L", (line((0, 0), (100, 0), many=many), {})), points) for many in (False, True)]
    assert said[0] == said[1] == ["15.0 50.0 40.0 30.0 30.0 4.0 False 1 False", "Point [7.0]"], said


@check
def distances_run_on_over_the_parts_of_a_line():
    two = {"type": "MultiLineString", "coordinates": [[[X, Y], [X + 10, Y]], [[X + 20, Y], [X + 30, Y]]]}
    said = says('g, = next(arcpy.da.SearchCursor("L", ["SHAPE@"]))\ns = g.segmentAlongLine(5, 15)\nprint(s.length, s.partCount, s.lastPoint.X - 1000000, g.segmentAlongLine(12, 90).length)', layer("L", (two, {})))
    assert said == ["10.0 2 25.0 8.0"], said


@check
def a_day_with_the_z_of_a_time_is_a_date():
    rows = [(box(0, 0, 9, 9), {"D": d}) for d in ("2019-05-01Z", "2010-05-01Z", "2015-01-01T12:00:00Z")]
    code = """arcpy.management.MakeFeatureLayer("A", "x", "D >= date '2015-01-01'")
print(arcpy.management.GetCount("x")[0], [d for d, in arcpy.da.SearchCursor("A", ["D"])][0])"""
    assert says(code, layer("A", *rows)) == ["2 2019-05-01Z"]
    assert says(code, layer("A", *rows, D="Date")) == ["2 2019-05-01 00:00:00"]


@check
def fields_that_ask_for_a_domain_come_without_it():
    said = says("""
arcpy.management.CopyFeatures("Blocks", "C")
arcpy.management.AddFields("C", [["A", "TEXT", "Alias", "20", "", "Kinds"], ["B", "DOUBLE", "", "", "", "", 8, 2]])
arcpy.management.AddField("C", "D", "SHORT", field_domain="Codes")
print([(f.name, f.type, f.aliasName, f.length, f.precision, f.scale) for f in arcpy.ListFields("C")[3:6]])""", BLOCKS)
    assert said[0] == "The geodatabase has no domain named Kinds. The field A was added without it." and "Codes" in said[1]
    assert said[2] == "[('A', 'String', 'Alias', 20, 0, 0), ('B', 'Double', 'B', 8, 8, 2), ('D', 'SmallInteger', 'D', 2, 0, 0)]", said


@check
def lines_of_one_layer_meet_in_points():
    roads = layer("Roads", (line((0, 0), (100, 0)), {"R": 1}), (line((20, -10), (20, 10), (60, 10), (60, 0)), {"R": 2}), (line((500, 0), (600, 0)), {"R": 3}))
    code = """arcpy.analysis.Intersect(["Roads"], "I", "ALL", 0, "POINT")
print([(r, f, sorted((p.X - 1000000, p.Y - 500000) for p in g)) for r, f, g in arcpy.da.SearchCursor("I", ["R", "FID_Roads", "SHAPE@"])])"""
    got = says(code, roads)
    # Road 2 crosses road 1 at 20 and ends on it at 60; road 3 meets neither.
    assert got == ["[(1, 1, [(20.0, 0.0), (60.0, 0.0)]), (2, 2, [(20.0, 0.0), (60.0, 0.0)])]"], got
    r = start(code, layer("Roads", (line((0, 0), (100, 0)), {"R": 1}), (line((50, 0), (150, 0)), {"R": 2})))
    assert not r["ok"] and "run together" in r["messages"][0][1]


@check
def a_tolerance_of_zero_is_none():
    r = start('arcpy.analysis.Intersect(["Blocks", "Zone"], "I", "ALL", 0)\narcpy.analysis.Union(["Blocks", "Zone"], "U", "ALL", "0 Meters")', BLOCKS, ZONE)
    assert r["ok"] and [len(o["features"]) for o in r["outputs"]] == [1, 4], r["messages"]
    r = start('arcpy.analysis.Intersect(["Blocks", "Zone"], "I", "ALL", "2 Meters")', BLOCKS, ZONE)
    assert not r["ok"] and "cluster_tolerance = 2 Meters" in r["messages"][0][1]


@check
def a_layer_is_described_by_its_data():
    said = says("""
arcpy.management.CopyFeatures("Blocks", "Data")
arcpy.management.MakeFeatureLayer("Data", "Shown")
arcpy.analysis.Union(["Shown", "Zone"], "U")
d = arcpy.Describe("Shown")
print(d.name, d.nameString, "FID_" + d.name in [f.name for f in arcpy.ListFields("U")], d.attributeRules)""", BLOCKS, ZONE)
    assert said == ["Data Shown True []"], said


@check
def a_box_for_data_gives_paths_and_one_for_a_layer_gives_layers():
    code = 'for i in range(3):\n    v = arcpy.GetParameter(i)\n    print([type(x).__name__ for x in v] if isinstance(v, list) else type(v).__name__, arcpy.GetParameterAsText(i))\nprint("lock" in arcpy.GetParameter(0)[0], arcpy.management.GetCount(arcpy.GetParameterAsText(0).split(";")[0])[0])'
    params = [{"name": "a", "type": "DEFeatureClass", "multiple": True, "value": ["Blocks", "Zone"]}, {"name": "b", "type": "GPFeatureLayer", "multiple": True, "value": ["Blocks"]}, {"name": "c", "type": "DEFeatureClass", "value": "Zone"}]
    assert says(code, BLOCKS, ZONE, params=params) == ["['Path', 'Path'] project.gdb/Blocks;project.gdb/Zone", "['Layer'] Blocks", "Path project.gdb/Zone", "True 2"]
    # Selected rows are kept to.
    some = {**BLOCKS, "selected": [1]}
    assert says("print(arcpy.management.GetCount(arcpy.GetParameterAsText(0))[0])", some, params=[{"name": "a", "type": "DEFeatureClass", "value": "Blocks"}]) == ["1"]


@check
def a_value_table_is_rows():
    box_of = lambda value: [{"name": "t", "type": "GPValueTable", "value": value}]
    code = """
class T(object):
    def getParameterInfo(self):
        p = arcpy.Parameter(name="t", displayName="t", datatype="GPValueTable", direction="Input")
        p.columns = %s
        return [p]
    def execute(self, parameters, messages):
        print(parameters[0].values, parameters[0].valueAsText)"""
    assert says(code % '[["Field", "Name"]]', params=box_of("NAME"), tool="T") == ["[['NAME']] NAME"]
    assert says(code % '[["GPString", "Name"]]', params=box_of("The name;Other"), tool="T") == ["[['The name'], ['Other']] 'The name';Other"]
    assert says(code % '[["Field", "Name"], ["GPLong", "Times"]]', params=box_of("NAME 2;'My field' 3"), tool="T") == ["[['NAME', 2], ['My field', 3]] NAME 2;'My field' 3"]
    assert says("t = arcpy.GetParameter(0)\nprint(t.rowCount, t.getValue(1, 0), arcpy.GetParameterAsText(0))", params=box_of("A 1;B 2")) == ["2 B A 1;B 2"]


@check
def what_only_concerns_the_map_is_left_out():
    r = start("""
arcpy.ClearWorkspaceCache_management()
arcpy.management.CopyFeatures("Blocks", "C")
arcpy.management.ApplySymbologyFromLayer("C", "style.lyrx")
arcpy.SetParameterSymbology(0, "style.lyrx")
try:
    arcpy.mp.ArcGISProject("CURRENT")
except Exception:
    print("no map")
print(getattr(arcpy.Describe("C"), "connectionString", "none"))""", BLOCKS)
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["C"], r["messages"]
    said = [t for s, t in r["messages"] if s == 1]
    assert [t.split(" was ")[0] for t in said] == ["management.ApplySymbologyFromLayer", "SetParameterSymbology", "arcpy.mp.ArcGISProject", "Describe.connectionString"], said


@check
def what_was_made_before_the_end_is_handed_over():
    before = 'import os\narcpy.management.CopyFeatures("Blocks", "C")\nopen(os.path.join("out", "a.txt"), "w").write("a")\n'
    for after, words in (("raise ValueError('stop')", "ValueError: stop"), ("arcpy.AddError('bad')", "bad"), ("try:\n    arcpy.management.CreateTopology('x', 'y')\nexcept Exception:\n    pass", "may be incomplete")):
        r = start(before + after, BLOCKS)
        assert not r["ok"] and [o["name"] for o in r["outputs"]] == ["C"] and [f["name"] for f in r["files"]] == ["a.txt"], r
        assert any(s == 2 and words in t for s, t in r["messages"]), r["messages"]


@check
def fields_of_a_joined_layer_are_found_with_or_without_their_table():
    said = says("""
print([r for r in arcpy.da.SearchCursor("J", ["ROADS.WIDTH", "WIDTH", "LEFT.ID"], "ROADS.WIDTH > 3")])
arcpy.management.CalculateField("J", "WIDTH", "!ROADS.WIDTH! * 2")
print([v for v, in arcpy.da.SearchCursor("J", ["J.ROADS.WIDTH"])])
try:
    arcpy.da.SearchCursor("J", ["ID"])
except Exception as e:
    print(e)""", layer("J", (box(0, 0, 9, 9), {"ROADS.WIDTH": 3, "LEFT.ID": 1, "RIGHT.ID": 5}), (box(9, 0, 9, 9), {"ROADS.WIDTH": 4, "LEFT.ID": 2, "RIGHT.ID": 6})))
    assert said[:2] == ["[(4, 4, 2)]", "[6, 8]"] and "ID" in said[2], said
    dotted = layer("J", (box(0, 0, 100, 100), {"ROADS.WIDTH": 3}))
    said = says("""
arcpy.analysis.Buffer("J", "B", "5 Meters")
arcpy.analysis.Intersect(["J", "Zone"], "I")
arcpy.analysis.Clip("J", "Zone", "C")
print([[f.name for f in arcpy.ListFields(n) if "WIDTH" in f.name] for n in "BIC"])""", dotted, ZONE)
    assert said == ["[['ROADS_WIDTH'], ['ROADS_WIDTH'], ['ROADS_WIDTH']]"], said


@check
def a_layer_shows_the_data_that_took_its_place():
    r = start('arcpy.analysis.Buffer("Zone", "Blocks", "5 Meters")\nprint(arcpy.management.GetCount("Blocks")[0])', BLOCKS, ZONE)
    assert r["ok"] and r["messages"][0] == [0, "1"] and [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Blocks", 1)], r


@check
def a_place_on_another_computer_is_named_as_such():
    for code in (r'arcpy.management.CopyFeatures(r"Q:\made\up.gdb\Roads", "C")', r'open(r"\\made\up\list.csv")', r'open("Q:\\made\\list.csv")'):
        r = start(code)
        assert not r["ok"] and any("cannot be reached from here" in t for _, t in r["messages"]), r["messages"]
    assert not any("cannot be reached from here" in t for _, t in start('open("list.csv")')["messages"])


@check
def an_iterator_repeats_the_steps_of_its_model():
    port = lambda name, out=False, ids=None, value=None: {"name": name, "out": out, "ids": ids, "value": value}
    model = {
        "variables": [{"id": "all", "value": "POINT;POLYGON"}, {"id": "one"}, {"id": "2", "label": "Name"}, {"id": "3"}, {"id": "4"}],
        "steps": [
            {"label": "Each", "call": "mb.IterateMultivalue", "ports": [port("in_values", ids=["all"]), port("value", True, ["one"])]},
            {"label": "Parts", "call": "mb.ParsePathExt", "ports": [port("in_data_element", ids=["one"]), port("name", True, ["2"]), port("path", True, ["3"])]},
            {"label": "Create", "call": "management.CreateFeatureclass", "settings": {"outputCoordinateSystem": "3005"}, "ports": [port("out_path", value="%workspace%"), port("out_name", value="new_%Name%"), port("geometry_type", ids=["one"]), port("out_feature_class", True, ["4"])]},
        ],
        "show": ["3", "4"],
    }
    r = json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [], "params": [], "model": model})))
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["new_POINT", "new_POLYGON"], r["messages"]
    # Where a bare word lies is not known. That stops a step that asks for it, and no other.
    model["steps"][2]["ports"][0] = port("out_path", ids=["3"])
    r = json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": [], "params": [], "model": model})))
    assert not r["ok"] and any("the folder of POINT" in text for _, text in r["messages"]), r["messages"]


@check
def parse_path_takes_a_path_apart():
    parts = lambda *args: tuple(map(str, tools.ParsePathExt(*args).outputs))
    assert parts("C:\\1 Trees\\Old stand.shp") == ("C:\\1 Trees", "Old stand", "shp", "1 Trees")
    assert parts("C:\\1 Trees\\Old stand.shp", "true") == ("C:\\1 Trees", "Old_stand", "shp", "_1_Trees")


@check
def layers_go_into_the_feature_dataset_a_tool_asks_for():
    code = '''import os
for group in arcpy.GetParameterAsText(0).split(";"):
    about = arcpy.Describe(group)
    print(about.dataType, about.baseName)
    arcpy.env.workspace = group
    for name in arcpy.ListFeatureClasses("", "Polygon"):
        arcpy.management.Dissolve(os.path.join(group, name), "project.gdb/" + name + "_one")'''
    group = {"name": "g", "type": "DEFeatureDataset", "multiple": True, "value": ["Blocks", "Zone"]}
    r = start(code, BLOCKS, ZONE, params=[group])
    assert r["ok"] and r["messages"] == [[0, "FeatureDataset Layers"]], r["messages"]
    assert [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Blocks_one", 1), ("Zone_one", 1)], r["outputs"]
    r = start("print(arcpy.GetParameterAsText(0), arcpy.Exists('Zone'))", BLOCKS, ZONE, params=[{**group, "multiple": False, "value": "Zone"}])
    assert r["messages"] == [[0, "project.gdb/Layers True"]], r["messages"]


@check
def a_connection_file_of_the_form_is_there():
    code = "import os\nprint(os.path.exists(arcpy.GetParameterAsText(0)), arcpy.Exists(arcpy.GetParameterAsText(0) + '/OFFICE.ZONE'))"
    assert says(code, ZONE, params=[{"name": "c", "type": "DERemoteDatabaseFolder", "value": "C:\\\\Links\\\\office.sde"}]) == ["True True"]


@check
def a_small_cluster_tolerance_is_passed_over_and_said():
    # Edges of a block 100 m wide can move by 0.1 m: at most 400 x 0.1 of its 10,000 square metres, 0.4 %.
    for call in ("gp.Clip_analysis('Blocks', 'Zone', 'c', .1)", "arcpy.analysis.Intersect(['Blocks', 'Zone'], 'c', 'ALL', '0.1 Meters')", "arcpy.Erase_analysis('Blocks', 'Zone', 'c', '10 Centimeters')"):
        r = start("import arcgisscripting\ngp = arcgisscripting.create(9.3)\n" + call, BLOCKS, ZONE)
        note = [t for s, t in r["messages"] if s == 1]
        assert r["ok"] and len(note) == 1 and "nothing was snapped together" in note[0] and "0.4 %" in note[0], r["messages"]
    # At 1 m it is 4 %, which could show; and lines that run nearer to each other than that it would make one.
    path = layer("Path", (line((0, 0), (500, 0)), {"N": 1}))
    for call, *layers in (("Clip('Blocks', 'Zone', 'c', 1)", BLOCKS, ZONE), ("Clip('Blocks', 'Zone', 'c', -.1)", BLOCKS, ZONE), ("Intersect(['Path', 'Way'], 'c', 'ALL', .001)", path, layer("Way", (line((0, 0), (500, 0.0008)), {"N": 1}))), ("Intersect(['Path', 'Way'], 'c', 'ALL', .001)", path, layer("Way", (line((0, 0.0008), (500, 0.0008)), {"N": 1})))):
        r = start("arcpy.analysis." + call, *layers)
        assert not r["ok"] and not r["outputs"] and "is not small against these layers" in r["messages"][0][1], r["messages"]
    assert start("arcpy.analysis.Clip('Path', 'Zone', 'c', .1)", path, ZONE)["ok"]


@check
def the_open_project_is_left_out_where_it_only_shows_things():
    show = """
aprx = arcpy.mp.ArcGISProject("CURRENT")
shown = aprx.activeMap
arcpy.management.CopyFeatures("Blocks", "C")
shown.addDataFromPath("C").transparency = 40
aprx.save()"""
    r = start(show, BLOCKS)
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["C"], r["messages"]
    assert [t.split(" was ")[0] for _, t in r["messages"]] == ["arcpy.mp.ArcGISProject" + more for more in ("", ".activeMap.addDataFromPath", ".activeMap.addDataFromPath.transparency", ".save")], r["messages"]
    # What it is asked, the script may work on: its layers, where it lies, whether there is a map.
    for ask, name in (("for l in shown.listLayers(): pass", ".activeMap.listLayers"), ("print(aprx.filePath)", ".filePath"), ("print(shown)", ".activeMap"), ("if shown: pass", ".activeMap"),
                      ("arcpy.management.Dissolve(shown.addDataFromPath('C'), 'D')", ".activeMap.addDataFromPath"), ("shown.definitionQuery = 'A = 1'", ".activeMap.definitionQuery"), ("arcpy.mp.ArcGISProject('C:/a.aprx')", "")):
        r = start(show + "\n" + ask, BLOCKS)
        assert not r["ok"] and any(s == 2 and t.startswith("arcpy.mp.ArcGISProject" + name) for s, t in r["messages"]), (ask, r["messages"])
    # A script with a way of its own to do without a project takes it, and one that only reports errors does not stop.
    assert says('''try:
    shown = arcpy.mp.ArcGISProject("CURRENT").activeMap
except Exception:
    shown = None
print(shown)''')[0] == "None"
    assert says('''try:
    shown = arcpy.mp.ArcGISProject("CURRENT").activeMap
    arcpy.management.CopyFeatures("Blocks", "C")
    print("copied")
except Exception as e:
    arcpy.AddError(str(e))''', BLOCKS)[0] == "copied"


@check
def exported_python_does_what_the_model_does():
    """The functions that stand in a model exported to Python, beside the tools they are for."""
    import pathlib
    import re
    text = (pathlib.Path(__file__).parents[1] / "model-builder/python-helpers.ts").read_text(encoding="utf-8")
    helpers = re.search(r"String\.raw`(.*?)`", text, re.S)[1]
    wells = layer("Wells", *[({"type": "Point", "coordinates": [X + n * 50, Y]}, {"KIND": k, "N": n}) for n, k in enumerate(["a", "b", "b", "it's"])])
    code = "import fnmatch, os, re\n" + helpers + """
print([(value, rows_in(some)) for some, value in row_groups("Wells", [("KIND", "")], False)], len(list(row_groups("Wells", [], False))))
print(field_values("Wells", "KIND", True, False, ""), field_names("Wells", ["TEXT"], "", []), [name for _, name in data_in("project.gdb", "FeatureClass", "Point", "w*", False)])
print(list(count_up(0, 1, 0.25)), several(["a;b", ["c"]]), is_true("False"), is_true(2), as_type("4.0", "Long"))
print(is_kind("Wells", ["FeatureClass"]), is_kind("Wells", ["Table"]), is_kind("Nothing", []), has_fields("Wells", "MUST_HAVE_ALL_FIELDS", ["kind", "x"]), has_fields("Wells", "MUST_HAVE_AT_LEAST_ONE_FIELD", ["kind", "x"]))
print(in_system("Wells", ["3005"]), in_system("Wells", ["Geographic"]), has_shape("Wells", ["POINT"]), rows_that_fit("Wells", "N > 1", False), rows_that_fit("Wells", "N > 1", True), selected_in("Wells"))
print(rows_that_lie("Wells", "INTERSECT", "Zone", None, False), rows_that_lie("Wells", "INTERSECT", "Zone", None, True), counted("IS_BETWEEN", 2, low=1, high=2), counted("ALL_SELECTED", 2, every=3))
print(value_is("B", "IS_EQUAL_TO_ANY", "STRING_CASE_INSENSITIVE", ["a", "b"]), value_is("5", "IS_BETWEEN_ANY", "DOUBLE", ["1", "4", "5", "6"]), value_is("10", "IS_GREATER_THAN", "AUTO", ["9"]), value_is("", "IS_EMPTY", "AUTO", []))
print(path_parts("C:/work/my roads.shp", True)[1:])
values_table("project.gdb/Found", ["x", 2])
print(field_values("Found", "Value", False, False, ""))
"""
    said = says(code, wells, ZONE)
    assert said == [
        """[('a', 1), ('b', 2), ("it's", 1)] 4""", """['a', 'b', "it's"] [('KIND', 1)] ['Wells']""", "[0, 0.25, 0.5, 0.75, 1] ['a', 'b', 'c'] False True 4", "True False False False True",
        "True False True 2 2 0", "3 1 True False", "True True True True", "('my_roads', 'shp', 'work')", "['x', '2']",
    ], said


@check
def a_script_can_go_into_its_geodatabase():
    code = 'import os\nos.chdir(os.path.dirname("project.gdb/Blocks"))\narcpy.management.CopyFeatures("Blocks", "b")\nprint(arcpy.Exists("b"))'
    r = start(code, BLOCKS)
    assert r["ok"] and r["messages"][-1][1].startswith("True"), r["messages"]


@check
def beside_the_geodatabase_is_the_folder_of_the_project():
    r = start('import os\nat = os.path.dirname(arcpy.Describe("Blocks").path)\narcpy.conversion.TableToTable("Blocks", at, "blocks.csv")\nprint(open("blocks.csv").read().split()[1])', BLOCKS)
    assert r["ok"] and "one" in r["messages"][-1][1] and [f["name"] for f in r["files"]] == ["blocks.csv"], r
