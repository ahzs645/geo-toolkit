"""Checks of what published toolboxes use besides tools: names a star import brings, a try around what ArcMap had, tables as
NumPy arrays, properties in any case. checks.py runs them together with its own."""
import json

import run
from habits import BLOCKS, X, Y, ZONE, layer, line, says, start

CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def last(code, *layers, **more):
    return says(code, *layers, **more)[-1]


@check
def a_star_import_brings_arcpy_sys_and_math():
    code = "del arcpy\nfrom arcpy.sa import *\nprint(sys.version_info[0], math.floor(2.5), arcpy.env.workspace)"
    assert last(code) == "3 2 project.gdb"
    assert last("print(arcpy.glob.glob('*.no'), arcpy.sys.version_info[0])") == "[] 3"


@check
def arcpy_mapping_is_missing_as_in_arcgis_pro():
    # A script for both ArcMap and Pro goes on without it, and its results count.
    assert last("try:\n    m = arcpy.mapping.MapDocument('CURRENT')\nexcept AttributeError:\n    print('Pro')") == "Pro"
    r = start("arcpy.mapping.MapDocument('CURRENT')")
    assert not r["ok"] and "ArcGIS Pro has arcpy.mp" in str(r["messages"]), r["messages"]
    # What Pro has and a run lacks still fails it, caught or not.
    assert not start("try:\n    arcpy.management.NoSuchTool()\nexcept Exception:\n    pass")["ok"]


@check
def an_infinite_value_does_not_lose_the_result():
    code = """
arcpy.management.CopyFeatures("Blocks", "out")
arcpy.management.AddField("out", "R", "DOUBLE")
with arcpy.da.UpdateCursor("out", ["OID@", "R"]) as rows:
    for i, _ in rows:
        rows.updateRow([i, float("inf") if i == 1 else 2.5])
"""
    r = start(code, BLOCKS)
    assert r["ok"], r["messages"]
    assert [f["properties"]["R"] for f in r["outputs"][-1]["features"]] == [None, 2.5]
    assert any("1 value of the field R is infinite" in t for _, t in r["messages"]), r["messages"]


@check
def a_module_from_elsewhere_in_the_import_is_found():
    import json
    import run
    files = {"box/main.py": "import deep.part, alone\nprint(deep.part.N, alone.N)", "lib/more/deep/__init__.py": "", "lib/more/deep/part.py": "N = 1", "other/alone.py": "N = 2"}
    r = json.loads(run.start(json.dumps({"files": files, "main": "box/main.py", "epsg": 3005, "layers": [], "params": []})))
    assert r["ok"] and r["messages"][-1][1] == "1 2", r["messages"]


@check
def describe_takes_names_in_any_case():
    assert last("d = arcpy.Describe('Blocks')\nprint(d.shapetype, d.SpatialReference.factoryCode, d.Extent.XMin)", BLOCKS) == "Polygon 3005 %.1f" % X
    assert last("print(arcpy.Describe(arcpy.env.workspace).extension, arcpy.Describe('scratch').extension == '')") == "gdb True"
    assert not start("arcpy.Describe('Blocks').noSuchThing", BLOCKS)["ok"]


@check
def an_extent_is_projected():
    from pyproj import Transformer
    code = "e = arcpy.Describe('Blocks').extent.projectAs(arcpy.SpatialReference(4326))\nprint(e.XMin, e.YMin, e.XMax, e.YMax, e.spatialReference.factoryCode)"
    *got, sr = map(float, last(code, BLOCKS).split())
    way = Transformer.from_crs(3005, 4326, always_xy=True)
    corners = [way.transform(X + x, Y + y) for x in (0, 300) for y in (0, 100)]
    want = [f(c[k] for c in corners) for f, k in ((min, 0), (min, 1), (max, 0), (max, 1))]
    assert sr == 4326 and all(abs(a - b) < 1e-7 for a, b in zip(got, want)), (got, want)


@check
def an_xy_tolerance_is_said_and_a_large_one_stops_an_overlay():
    clip = "arcpy.analysis.Clip('Blocks', 'Zone', 'out')"
    said = says("arcpy.env.XYTolerance = '0.01 Meters'\narcpy.management.CopyFeatures('Blocks', 'a')\n" + clip, BLOCKS, ZONE)
    assert sum("arcpy.env.XYTolerance = 0.01 Meters was not applied" in t for t in said) == 1, said
    assert not start("arcpy.env.XYTolerance = '20 Meters'\n" + clip, BLOCKS, ZONE)["ok"]


@check
def a_new_feature_class_takes_z_and_m_as_its_template():
    r = start("arcpy.management.CreateFeatureclass(arcpy.env.workspace, 'new', 'POLYGON', 'Blocks', 'SAME_AS_TEMPLATE', 'SAME_AS_TEMPLATE', 3005)\narcpy.management.Compact(arcpy.env.workspace)", BLOCKS)
    assert r["ok"] and [f["name"] for f in r["outputs"][-1]["fields"]] == ["NAME"], r["messages"]
    assert not start("arcpy.management.Compact('nothing.gdb')")["ok"]


@check
def workspaces_are_listed():
    code = "arcpy.management.CreateFileGDB('out', 'one.gdb')\narcpy.management.CreateFolder('out', 'sub')\narcpy.env.workspace = 'out'\nprint(arcpy.ListWorkspaces('*', 'FileGDB'), arcpy.ListWorkspaces(None, 'Folder'), arcpy.TestSchemaLock('Blocks'))"
    assert last(code, BLOCKS) == "['out/one.gdb'] ['out/sub'] True"


ROADS = layer("Roads", (line((0, 0), (30, 40)), {"NAME": "a", "N": 3, "L": 1.5}), (line((0, 0), (10, 0), (10, 5)), {"NAME": "bc", "N": None, "L": None}), N="Long", L="Double")


@check
def tables_become_arrays_and_come_back():
    head = "import numpy as np\nda = arcpy.da\n"
    code = head + "a = da.FeatureClassToNumPyArray('Roads', ['OID@', 'SHAPE@LENGTH', 'NAME', 'L'])\nprint(a.dtype.names, [k.str for k in (a.dtype[0], a.dtype[1], a.dtype[3])], a['SHAPE@LENGTH'].sum(), a['NAME'].tolist(), a['L'].tolist())"
    assert last(code, ROADS) == "('OID@', 'SHAPE@LENGTH', 'NAME', 'L') ['<i4', '<f8', '<f8'] 65.0 ['a', 'bc'] [1.5, nan]"
    # A whole number has no null in an array.
    assert not start(head + "da.TableToNumPyArray('Roads', 'N')", ROADS)["ok"]
    assert last(head + "print(da.TableToNumPyArray('Roads', 'N', skip_nulls=True)['N'].tolist(), da.TableToNumPyArray('Roads', ('NAME', 'N'), null_value={'N': -9})['N'].tolist())", ROADS) == "[3] [3, -9]"
    assert last(head + "a = da.FeatureClassToNumPyArray('Roads', ['OID@', 'SHAPE@XY', 'SHAPE@X'], explode_to_points=True)\nprint(a['OID@'].tolist(), (a['SHAPE@XY'] - [%d, %d]).tolist()[-1], a['SHAPE@X'][1] - %d)" % (X, Y, X), ROADS) == "[1, 1, 2, 2, 2] [10.0, 5.0] 30.0"
    back = head + "a = np.array([(1, 2.5, 'x'), (2, float('nan'), 'yz')], dtype=[('A', '<i4'), ('B b', '<f8'), ('C', '<U4')])\nda.NumPyArrayToTable(a, 'project.gdb/back')"
    r = start(back)
    out = r["outputs"][-1]
    assert r["ok"] and [(f["name"], f["type"]) for f in out["fields"]] == [("A", "Integer"), ("B_b", "Double"), ("C", "String")], (r["messages"], out["fields"])
    assert [tuple(f["properties"].values()) for f in out["features"]] == [(1, 2.5, "x"), (2, None, "yz")], out["features"]
    assert not start(back + "\nda.NumPyArrayToTable(a, 'project.gdb/back')")["ok"]
    r = start(head + "a = np.array([(5, %d, %d)], dtype=[('N', '<i2'), ('X', '<f8'), ('Y', '<f8')])\nda.NumPyArrayToFeatureClass(a, 'pts', ('X', 'Y'), arcpy.SpatialReference(3005))" % (X, Y))
    assert r["ok"] and r["outputs"][-1]["features"][0]["geometry"]["coordinates"] == [X, Y] and r["outputs"][-1]["features"][0]["properties"] == {"N": 5}, r
    assert last(head + "a = np.array([('bc', 7)], dtype=[('K', '<U4'), ('W', '<i4')])\narcpy.management.CopyFeatures('Roads', 'o')\nda.ExtendTable('o', 'NAME', a, 'K')\nprint([r for r in da.SearchCursor('o', ['NAME', 'W'])])", ROADS) == "[('a', None), ('bc', 7)]"


TOOL = "import arcpy\narcpy.AddMessage(arcpy.GetParameterAsText(1))"
CHECKER = """import os
class ToolValidator:
    def __init__(self):
        self.params = arcpy.GetParameterInfo()
    def updateParameters(self):
        if self.params[0].value and not self.params[1].altered:
            self.params[1].value = os.path.join("out", "Clip.zip")
        return
    def updateMessages(self):
        if int(arcpy.management.GetCount(self.params[0].value)[0]) < 5:
            self.params[0].%s
        return
"""


def with_checks(code, output=None):
    import json
    import run
    params = [{"name": "Zones", "type": "GPFeatureLayer", "direction": "Input", "value": "Blocks"}, {"name": "Out", "type": "DEFile", "direction": "Output", "value": output}]
    return json.loads(run.start(json.dumps({"files": {"b/main.py": TOOL, "b/check.py": code}, "main": "b/main.py", "validation": "b/check.py", "epsg": 3005, "layers": [BLOCKS], "params": params})))


@check
def validation_code_runs_before_the_tool():
    r = with_checks(CHECKER % 'setWarningMessage("Few features")')
    assert r["ok"] and [1, "Zones: Few features"] in r["messages"] and r["messages"][-1][1] == "out/Clip.zip", r["messages"]
    # A value that was given stays.
    assert with_checks(CHECKER % "clearMessage()", "mine.zip")["messages"][-1][1] == "out/mine.zip"
    r = with_checks(CHECKER % 'setErrorMessage("Too few")')
    assert not r["ok"] and r["messages"][-1][1] == "Failed to execute. Parameters are not valid.", r["messages"]
    # Code that fails, or asks for what is not here, does not take the tool with it.
    r = with_checks(CHECKER % "value = arcpy.management.NoSuchTool()")
    assert r["ok"] and "validation code stopped at line 11" in r["messages"][0][1] and r["messages"][-1][1] == "", r["messages"]


@check
def a_python_toolbox_checks_its_parameters_too():
    import json
    import run
    code = """import arcpy
class Toolbox:
    pass
class Small:
    def getParameterInfo(self):
        return [arcpy.Parameter(name="n", displayName="Number", datatype="GPLong", parameterType="Required", direction="Input")]
    def updateMessages(self, parameters):
        if parameters[0].value > 5:
            parameters[0].setIDMessage("ERROR", 854, "5")
    def execute(self, parameters, messages):
        messages.addMessage("ran")
"""
    def ran(n): return json.loads(run.start(json.dumps({"files": {"a.pyt": code}, "main": "a.pyt", "tool": "Small", "epsg": 3005, "layers": [], "params": [{"name": "n", "type": "GPLong", "direction": "Input", "value": n}]})))
    assert ran("3")["ok"]
    r = ran("8")
    assert not r["ok"] and r["messages"][0] == [2, "Number: ERROR 000854 5"], r["messages"]


@check
def heights_can_be_asked_for():
    r = start('arcpy.env.outputZFlag = "Enabled"\narcpy.management.CopyFeatures("Blocks", "out")', BLOCKS)
    assert r["ok"] and any(level == 1 and "outputZFlag" in text for level, text in r["messages"]), r["messages"]


@check
def a_parameter_the_tool_does_not_have_is_an_error():
    r = start("print(arcpy.GetParameterAsText(0))\narcpy.GetParameterAsText(1)", params=[{"name": "a", "type": "GPString", "value": "x"}])
    assert not r["ok"] and "parameter 1, and the tool has 1" in str(r["messages"]), r["messages"]


@check
def the_open_project_has_a_folder_and_a_geodatabase():
    code = """
project = arcpy.mp.ArcGISProject("CURRENT")
arcpy.env.workspace = project.defaultGeodatabase
print(arcpy.ListFeatureClasses(), os.path.isdir(project.homeFolder))"""
    assert "['Blocks'] True" in says("import os" + code, BLOCKS)


@check
def lines_split_at_points_whatever_the_xy_tolerance():
    code = 'arcpy.env.XYTolerance = "1 Meters"\narcpy.management.SplitLineAtPoint("Path", "At", "out", "1 Meters")\nprint([round(l) for l, in arcpy.da.SearchCursor("out", ["SHAPE@LENGTH"])])'
    at = layer("At", ({"type": "Point", "coordinates": [X + 30, Y + 0.5]}, {}), ({"type": "Point", "coordinates": [X + 60, Y + 5]}, {}))
    assert "[30, 70]" in says(code, layer("Path", (line((0, 0), (100, 0)), {})), at)


@check
def numbers_alone_in_map_algebra_stay_numbers():
    assert "10.0 6 1.0" in says("from arcpy.sa import *\nprint(Float(10), Times(2, 3), Cos(0))")
    assert "ERROR" not in str(says("arcpy.env.XYTolerance = '1 Meters'\narcpy.analysis.SpatialJoin('Path', 'Way', 'out', search_radius='1 Meters')", layer("Path", (line((0, 0), (100, 0)), {})), layer("Way", (line((0, 0.5), (100, 0.5)), {}))))


@check
def what_the_validation_code_names_goes_where_a_typed_name_goes():
    code = "class ToolValidator:\n    def __init__(self): self.params = arcpy.GetParameterInfo()\n    def updateParameters(self):\n        self.params[0].value = os.path.basename('C:/x/Clip.gdb')\n"
    job = {"files": {"t.py": "import arcpy\nprint(arcpy.GetParameterAsText(0))", "v.py": code}, "main": "t.py", "validation": "v.py", "epsg": 3005, "layers": []}
    job["params"] = [{"name": "Out", "type": "DEWorkspace", "direction": "Output", "required": True, "value": None}]
    r = json.loads(run.start(json.dumps(job)))
    assert r["ok"] and [t for _, t in r["messages"]][-1] == "out/Clip.gdb", r["messages"]


@check
def a_required_box_may_be_left_to_the_validation_code():
    code = "class ToolValidator:\n    def __init__(self): self.params = arcpy.GetParameterInfo()\n    def updateParameters(self):\n        self.params[1].enabled = False\n        %s\n"
    box = lambda name: {"name": name, "label": name.title(), "type": "GPString", "direction": "Input", "required": True, "value": None}
    said = []
    for line_ in ("self.params[0].value = 'x'", "pass"):
        job = {"files": {"t.py": "import arcpy\nprint(arcpy.GetParameterAsText(0))", "v.py": code % line_}, "main": "t.py", "validation": "v.py", "epsg": 3005, "layers": [], "params": [box("first"), box("second")]}
        r = json.loads(run.start(json.dumps(job)))
        said.append((r["ok"], [t for _, t in r["messages"]]))
    assert said[0][0] and "x" in said[0][1], said
    assert not said[1][0] and "ERROR 000735: First: Value is required" in said[1][1] and "Second" not in str(said[1][1]), said


@check
def a_raster_gives_its_statistics_as_a_list():
    code = 'from arcpy.sa import *\nr = Raster(arcpy.NumPyArrayToRaster(numpy.array([[1, 2], [3, 6]]), arcpy.Point(%d, %d), 10, 10))\ns = r.getStatistics()\nprint(len(s), s[0]["min"], s[0]["max"], s[0]["mean"], s[0]["count"])' % (X, Y)
    assert last("import numpy\n" + code) == "1 1.0 6.0 3.0 4.0"
    # What a tool gave can be a bound of a remap.
    code = code.split("s = r.get")[0] + "top = arcpy.management.GetRasterProperties(r, 'MAXIMUM')\nprint(int(arcpy.sa.Reclassify(r, 'VALUE', RemapRange([[0, top, 7]])).minimum))"
    assert last("import numpy\n" + code) == "7"


@check
def points_computed_on_a_line_meet_it():
    way = layer("Way", (line((0, 0), (300, 100)), {"NAME": "a"}))
    at = layer("At", *[({"type": "Point", "coordinates": [X + 300 * t, Y + 100 * t + off]}, {"N": 1}) for t, off in ((0.1, 0), (0.3, 0), (0.7, 0.0005), (0.9, 0.05))])
    count = "\nprint(arcpy.management.GetCount('out'))"
    join = "arcpy.analysis.SpatialJoin('At', 'Way', 'out', join_type='KEEP_COMMON')"
    assert says(join + count, at, way)[-1] == "3"
    assert says("arcpy.env.XYTolerance = '0.1 Meters'\n" + join + count, at, way)[-1] == "4"
    pick = "print(arcpy.management.SelectLayerByLocation(arcpy.management.MakeFeatureLayer('At', 'l'), 'INTERSECT', 'Way').getOutput(2))"
    assert says(pick, at, way)[-1] == "3"


@check
def unsplit_lines_have_the_statistics_of_their_parts():
    # Two that meet end to end, and three round one place, which stay apart.
    ways = layer("Ways", *[(line(a, b), {"N": n}) for a, b, n in (((0, 0), (10, 0), 1), ((20, 0), (10, 0), 5), ((20, 0), (30, 5), 7), ((20, 0), (30, -5), 9))])
    code = "arcpy.management.Dissolve('Ways', 'out', None, 'N MAX;N MIN', 'SINGLE_PART', 'UNSPLIT_LINES')\n"
    code += "print(sorted((round(l), a, b) for l, a, b in arcpy.da.SearchCursor('out', ['SHAPE@LENGTH', 'MAX_N', 'MIN_N'])))"
    assert says(code, ways)[-1] == "[(11, 7, 7), (11, 9, 9), (20, 5, 1)]"


@check
def older_cursors_project_and_layers_name_a_coordinate_system():
    code = "r = arcpy.SearchCursor('Blocks', '', arcpy.SpatialReference(4326)).next()\nx = r.getValue('Shape').centroid.X\n"
    code += "arcpy.management.CreateFeatureclass(arcpy.env.workspace, 'made', 'POLYLINE', spatial_reference='Blocks')\narcpy.management.CreateFeatureclass(arcpy.env.workspace, 'more', 'POINT', spatial_reference=arcpy.management.CopyFeatures('Blocks', 'copy'))\nprint(arcpy.GetInstallInfo()['BuildNumber'], arcpy.Describe('more').spatialReference.factoryCode, -180 < x < 0, arcpy.Describe('made').spatialReference.factoryCode)"
    assert says(code, BLOCKS)[-1] == "N/A 3005 True 3005"


@check
def a_folder_that_is_made_takes_files():
    code = "import os\narcpy.management.CreateFolder('out', 'log')\nopen(os.path.join('out', 'log', 'a.txt'), 'w').write('b')\nprint(os.path.exists('out/log/a.txt'))"
    assert last(code) == "True"


@check
def points_answer_about_other_shapes_and_windows_about_memory():
    code = "way = next(arcpy.da.SearchCursor('Way', ['SHAPE@']))[0]\np = arcpy.Point(%d, %d)\nprint(p.touches(way), p.within(way), p.disjoint(way), arcpy.Point(1, 1).disjoint(way))" % (X, Y)
    assert last(code, layer("Way", (line((0, 0), (300, 100)), {"NAME": "a"}))) == "True False False True"
    code = "import ctypes\nclass S(ctypes.Structure):\n    _fields_ = [('dwMemoryLoad', ctypes.c_uint)] + [('ull' + n, ctypes.c_ulonglong) for n in ('TotalPhys', 'AvailPhys')]\ns = S()\n"
    assert last(code + "ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(s))\nprint(s.ullTotalPhys // 2 ** 30)") == "4"


@check
def a_tolerance_passes_where_no_lines_lie_that_near():
    cut = "arcpy.env.XYTolerance = '0.01 Meters'\narcpy.analysis.Intersect(['Way', 'Over'], 'out', output_type='POINT')\nprint(arcpy.management.GetCount('out'))"
    way = layer("Way", (line((0, 0), (300, 0)), {"N": 1}))
    assert says(cut, way, layer("Over", (line((50, -50), (50, 50)), {"M": 1})))[-1] == "1"
    assert "not small" in str(start(cut, way, layer("Over", (line((50, -50), (50, -0.005)), {"M": 1}))))


@check
def older_cursors_end_with_nothing():
    code = "rows = arcpy.SearchCursor('Blocks')\nrow, n = next(rows), 0\nwhile row:\n    row, n = next(rows), n + 1\nprint(n, sum(1 for r in arcpy.SearchCursor('Blocks')))"
    n = len(BLOCKS["features"])
    assert last(code, BLOCKS) == "%d %d" % (n, n)


@check
def the_cell_size_setting_reads_as_text():
    assert last("arcpy.env.cellSize = 10.0\nprint('Cells of ' + arcpy.env.cellSize)") == "Cells of 10"


@check
def a_cursor_takes_corners_as_a_list():
    code = "arcpy.management.CreateFeatureclass('memory', 'made', 'POLYGON', spatial_reference=3005)\nwith arcpy.da.InsertCursor('memory/made', ['SHAPE@']) as rows:\n"
    code += "    rows.insertRow([[[0, 0], [0, 10], [10, 10], [10, 0]]])\n    rows.insertRow([arcpy.Array([arcpy.Point(0, 0), arcpy.Point(0, 5), arcpy.Point(5, 0)])])\nprint([r[0] for r in arcpy.da.SearchCursor('memory/made', ['SHAPE@AREA'])])"
    assert last(code) == "[100.0, 12.5]"


@check
def smoothing_keeps_to_the_processing_extent():
    way = layer("Way", (line((0, 0), (50, 20), (100, 0)), {"N": 1}), (line((500, 0), (550, 20), (600, 0)), {"N": 2}))
    code = "arcpy.env.extent = arcpy.Extent(%d, %d, %d, %d)\narcpy.cartography.SmoothLine('Way', 'out', 'PAEK', '20 Meters')\nprint([r[0] for r in arcpy.da.SearchCursor('out', ['N'])])" % (X - 10, Y - 10, X + 200, Y + 50)
    assert says(code, way)[-1] == "[1]"


@check
def raster_calculator_takes_its_expression_by_name():
    code = "import numpy\narcpy.NumPyArrayToRaster(numpy.array([[1, 2], [3, 6]]), arcpy.Point(%d, %d), 10, 10).save('dem')\n" % (X, Y)
    assert last(code + "print(arcpy.sa.RasterCalculator(expression='\"dem\" * 2').maximum)") == "12.0"


@check
def a_whole_number_in_a_box_for_a_double_reads_without_its_point():
    said = says("print(arcpy.GetParameterAsText(0), int(sys.argv[1]), arcpy.GetParameterAsText(1), arcpy.GetParameter(0) / 8)".replace("sys.", "__import__('sys').", 1), params=[{"name": "a", "type": "GPDouble", "value": "100"}, {"name": "b", "type": "GPDouble", "value": "0.5"}])
    assert said[-1] == "100 100 0.5 12.5", said


@check
def a_table_of_values_that_the_code_sets_reads_as_one_that_is_typed():
    code = "p = arcpy.Parameter(name='t', datatype='GPValueTable')\np.value = [['Low point', 1], ['Water', 2.5]]\nprint(p.valueAsText)"
    assert last(code) == "'Low point' 1;Water 2.5"


FORM = """import arcpy
class Toolbox:
    def __init__(self): self.tools = [Pick]
class Pick:
    def getParameterInfo(self):
        kinds = [("zones", "GPFeatureLayer"), ("kind", "GPString"), ("wide", "GPBoolean"), ("width", "GPDouble"), ("field", "Field")]
        ps = [arcpy.Parameter(name=n, displayName=n, datatype=t, parameterType="Optional", direction="Input") for n, t in kinds]
        ps[3].value = 5
        made = arcpy.Field()
        made.name, made.type = "NEW", "Double"
        ps[4].schema.additionalFields = [made]
        ps[4].filter.list = ["Short", "Long"]
        return ps
    def updateParameters(self, ps):
        if ps[0].value:
            ps[1].filter.list = sorted({k for k, in arcpy.da.SearchCursor(ps[0].valueAsText, ["KIND"])})
            if ps[0].altered and not ps[0].hasBeenValidated:
                ps[1].value = ps[1].filter.list[0]
        ps[3].enabled = bool(ps[2].value)
        if not ps[3].altered:
            ps[3].value = 20 if ps[2].value else None
    def updateMessages(self, ps):
        if ps[1].valueAsText == "B":
            ps[1].setWarningMessage("B is rare")
        if ps[3].value and ps[3].value > 50:
            ps[3].setErrorMessage("Too wide")
            missing.name
    def execute(self, ps, messages):
        messages.addMessage("ran " + str([p.valueAsText for p in ps]))
"""


@check
def a_form_that_is_filled_in_asks_the_validation_code():
    zones = layer("Zones", (line((0, 0), (1, 0)), {"KIND": "B"}), (line((0, 0), (2, 0)), {"KIND": "A"}))

    def looks(changed, altered, *values):
        names = ("zones", "GPFeatureLayer"), ("kind", "GPString"), ("wide", "GPBoolean"), ("width", "GPDouble"), ("field", "Field")
        job = {"files": {"a.pyt": FORM}, "main": "a.pyt", "tool": "Pick", "epsg": 3005, "layers": [zones], "check": changed, "altered": altered,
               "params": [{"name": n, "type": t, "direction": "Input", "value": v} for (n, t), v in zip(names, values)]}
        r = json.loads(run.start(json.dumps(job)))
        assert r["ok"] and not r["outputs"] and "ran" not in str(r["messages"]), r
        return r["form"]
    # Nothing is chosen: the default of a box that is off goes away.
    form = looks([], [], None, None, None, None, None)
    assert form == {"parameters": [{"name": n, "enabled": n != "width", **({"value": ""} if n == "width" else {})} for n in ("zones", "kind", "wide", "width", "field")]}, form
    # A layer gives the choices, and the first of them goes in the box. What was put in it since then stays.
    assert looks(["zones"], ["zones"], "Zones", None, None, None, None)["parameters"][1] == {"name": "kind", "enabled": True, "value": "A", "choices": ["A", "B"]}
    kind, _, width, _ = looks(["wide"], ["zones", "kind", "wide"], "Zones", "B", "true", None, None)["parameters"][1:]
    assert kind == {"name": "kind", "enabled": True, "choices": ["A", "B"], "message": "B is rare", "level": 1} and width == {"name": "width", "enabled": True, "value": "20"}, (kind, width)
    # Code that fails says where, with what it had done until then.
    form = looks(["width"], ["wide", "width"], None, None, "true", "60", None)
    assert form["parameters"][3]["message"] == "Too wide" and form["wrong"].startswith("Line 27: NameError"), form


@check
def the_validator_of_a_script_tool_answers_a_form_too():
    code = "class ToolValidator:\n    def __init__(self): self.params = arcpy.GetParameterInfo()\n    def initializeParameters(self): self.params[1].enabled = False\n    def updateParameters(self):\n        if self.params[0].value in self.params[0].filter.list[1:]: self.params[1].enabled = True\n"
    box = lambda name, value, **more: {"name": name, "type": "GPString", "direction": "Input", "value": value, **more}
    for value, on in (("a", False), ("b", True)):
        job = {"files": {"t.py": "raise Exception()", "v.py": code}, "main": "t.py", "validation": "v.py", "epsg": 3005, "layers": [], "check": ["first"], "altered": ["first"], "params": [box("first", value, choices=["a", "b"]), box("second", None)]}
        r = json.loads(run.start(json.dumps(job)))
        assert r["ok"] and [p["enabled"] for p in r["form"]["parameters"]] == [True, on], r
    # What a tool starts with goes in once: not over what the person or its code put there since.
    code = "class ToolValidator:\n    def __init__(self): self.params = arcpy.GetParameterInfo()\n    def initializeParameters(self): self.params[0].value = 'start'\n"
    for more, value in (({"altered": []}, "start"), ({"altered": ["first"]}, "a"), ({"altered": [], "laid": ["first"]}, "a")):
        job = {"files": {"t.py": "import arcpy\nprint(arcpy.GetParameterAsText(0))", "v.py": code}, "main": "t.py", "validation": "v.py", "epsg": 3005, "layers": [], "params": [box("first", "a")], **more}
        assert json.loads(run.start(json.dumps(job)))["messages"][-1][1] == value
        assert json.loads(run.start(json.dumps({**job, "check": []})))["form"]["parameters"][0].get("value", "a") == value


@check
def a_system_can_go_by_its_number_at_esri():
    said = says("a, b, c = (arcpy.SpatialReference(n) for n in (54032, 102190, '102001'))\nprint(a.name, a.factoryCode, a.type)\nprint(b.factoryCode, c.factoryCode, c.name)")
    assert said[-2:] == ["World_Azimuthal_Equidistant 54032 Projected", "3005 102001 Canada_Albers_Equal_Area_Conic"], said


@check
def an_extent_can_be_recalculated():
    r = json.loads(run.start(json.dumps({"files": {"t.py": "import arcpy\nprint(arcpy.management.RecalculateFeatureClassExtent('Zones')[0])"}, "main": "t.py", "epsg": 3005, "layers": [layer("Zones", (line((0, 0), (1, 0)), {"KIND": "B"}))], "params": []})))
    assert r["ok"] and r["messages"][-1][1] == "Zones", r["messages"]


@check
def names_that_numpy_2_took_away():
    assert last("import numpy as np\nprint(np.NaN, np.product([2, 3]), np.alltrue([1, 0]), np.in1d([1, 5], [5]).tolist(), np.float_(2) / 4)") == "nan 6 False [False, True] 0.5"


@check
def a_point_at_an_angle_and_a_distance():
    said = says("""p = arcpy.PointGeometry(arcpy.Point(1000000, 500000), arcpy.SpatialReference(3005))
q = p.pointFromAngleAndDistance(90, 50, "PLANAR")
print(q.firstPoint.X, round(q.firstPoint.Y, 6), q.spatialReference.factoryCode)
far = arcpy.PointGeometry(arcpy.Point(-123, 49), arcpy.SpatialReference(4326)).pointFromAngleAndDistance(30, 5000)
print([round(v, 6) for v in arcpy.PointGeometry(arcpy.Point(-123, 49), arcpy.SpatialReference(4326)).angleAndDistanceTo(far)])""")
    assert said[-2:] == ["1000050.0 500000.0 3005", "[30.0, 5000.0]"], said


@check
def shapes_themselves_as_an_output():
    zones = layer("Zones", (line((0, 0), (1, 0)), {"KIND": "B"}), (line((0, 0), (2, 0)), {"KIND": "A"}))
    code = """import arcpy
got = arcpy.management.CopyFeatures("Zones", arcpy.Geometry())
two = arcpy.Polyline(arcpy.Array([[arcpy.Point(0, 0), arcpy.Point(3, 0)], [arcpy.Point(5, 0), arcpy.Point(6, 0)]]), arcpy.SpatialReference(3005))
print([g.length for g in got], got[0].spatialReference.factoryCode, two.partCount, two.length)"""
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [zones], "params": []})))
    assert r["ok"] and r["messages"][-1][1] == "[1.0, 2.0] 3005 2 4.0" and not r["outputs"], r


@check
def a_tool_that_arcgis_pro_lacks_too():
    r = start("try:\n    arcpy.management.RemoveLocks('Blocks')\nexcept AttributeError:\n    print('went on')", BLOCKS)
    assert r["ok"] and r["messages"][-1][1] == "went on" and not r["missing"], r


@check
def the_parts_of_points_are_points():
    said = says("""g = arcpy.PointGeometry(arcpy.Point(4, 5))
m = arcpy.Multipoint(arcpy.Array([arcpy.Point(1, 2), arcpy.Point(3, 4)]))
print(g.getPart(0).X, g.getPart().Y, [p.X for p in g], [p.Y for p in m], m[1].X, m.partCount)""")
    assert said[-1] == "4.0 5.0 [4.0] [2.0, 4.0] 3.0 2", said
