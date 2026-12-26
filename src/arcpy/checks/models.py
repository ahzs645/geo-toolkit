"""Checks of models as ModelBuilder runs them on the project. checks.py runs them together with its own."""
import json

import run
from directs import BLOCKS, PLOTS, XY, rows

CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def of(name, type, value=None, **more): return {"name": name, "type": type, **({"value": value} if value is not None else {}), **more}
def out(name, type, i): return {"name": name, "type": type, "out": True, "ids": [i]}


def go(steps, layers=(BLOCKS, PLOTS), show=(), environments=None, **variables):
    """Runs steps of (label, call, ports). A variable is its value, or its label and value."""
    about = [{"id": i, **(dict(zip(("label", "value"), v)) if isinstance(v, tuple) else {"label": i, "value": v})} for i, v in variables.items()]
    model = {"variables": about, "steps": [{"label": l, "call": c, "ports": p, **({"after": a[0]} if a else {})} for l, c, p, *a in steps], "show": list(show)}
    heard = []
    r = json.loads(run.start(json.dumps({"files": {}, "epsg": 3005, "layers": list(layers), "params": [], "live": True, "model": model, **({"environments": environments} if environments else {})}), lambda level, text: heard.append(text) if level < 0 else None))
    return {**r, "heard": heard}


def good(*args, **more):
    r = go(*args, **more)
    assert r["ok"], r["messages"]
    return r


@check
def a_model_runs_on_the_project():
    r = good([
        ("Buffer", "analysis.Buffer", [of("in_features", "Feature Layer", ids=["blocks"]), out("out_feature_class", "Feature Class", "near"), of("buffer_distance_or_field", "Linear Unit; Field", "%Reach% Meters")]),
        ("Spatial Join", "analysis.SpatialJoin", [of("target_features", "Feature Layer", ids=["near"]), of("join_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "joined")]),
        ("Get Count", "management.GetCount", [of("in_rows", "Table View", ids=["joined"]), {"name": "row_count", "out": True, "ids": ["count"]}]),
    ], show=["joined"], blocks=("Blocks", "Blocks"), reach=("Reach", "5"), near=("Near", "Near"), joined=("Joined", "Joined"), count=("Row Count", None))
    assert r["heard"] == ["Buffer", "Spatial Join", "Get Count"] and r["changes"] == []
    assert [o["name"] for o in r["outputs"]] == ["Joined"] and rows(r["outputs"][0], "Join_Count") == [(2,), (1,)]
    assert r["variables"] == {"near": ["Near"], "joined": ["Joined"], "count": ["2"]}, r["variables"]


@check
def an_output_goes_before_a_layer_of_its_name():
    r = good([
        ("Select", "analysis.Select", [of("in_features", "Feature Layer", "Blocks"), out("out_feature_class", "Feature Class", "o"), of("where_clause", "SQL Expression", "VOL > 20")]),
        ("Get Count", "management.GetCount", [of("in_rows", "Table View", ids=["o"]), {"name": "row_count", "out": True, "ids": ["n"]}]),
    ], o=("Out", "Plots"), n=("n rows", None))
    assert r["variables"]["n"] == ["1"], r["variables"]


@check
def a_model_changes_layers_of_the_project():
    r = good([
        ("Add Field", "management.AddField", [of("in_table", "Table View", ids=["b"]), of("field_name", "String", "HALF"), of("field_type", "String", "DOUBLE"), {"name": "out_table", "out": True, "ids": ["b2"]}]),
        ("Calculate Field", "management.CalculateField", [of("in_table", "Table View", ids=["b2"]), of("field", "Field", "HALF"), of("expression", "SQL Expression", "!VOL! / 2"), {"name": "out_table", "out": True, "ids": ["b3"]}]),
    ], show=["b3"], b=("Blocks", "Blocks"), b2=("Updated", None), b3=("Updated (2)", None))
    assert [c["layer"] for c in r["changes"]] == ["Blocks"] and [f["properties"]["HALF"] for f in r["changes"][0]["rows"]] == [5, 15]
    assert r["outputs"] == [] and r["variables"] == {"b2": ["Blocks"], "b3": ["Blocks"]}, r["variables"]


@check
def a_step_that_fails_says_which():
    r = go([("Pick", "analysis.Select", [of("in_features", "Feature Layer", "Blocks"), out("out_feature_class", "Feature Class", "o"), of("where_clause", "SQL Expression", "NOPE > 20")])], o="O")
    assert not r["ok"] and [2, 'In the step "Pick"'] in r["messages"] and r["changes"] == []
    r = go([("Near", "analysis.Buffer", [of("in_features", "Feature Layer", "Blocks")]), ("For", "sa.Contour", [of("in_raster", "Raster Layer", "Blocks"), of("contour_interval", "Double", "wide")])])
    assert not r["ok"]


COPY = ("Copy", "management.CopyFeatures", [of("in_features", "Feature Layer", ids=["one"]), out("out_feature_class", "Feature Class", "o")])


@check
def it_goes_through_features():
    each = lambda *more: ("Each", "model.IterateFeatureSelection", [of("in_features", "Feature Layer", "Plots"), *more, {"name": "out_feature", "out": True, "ids": ["one"]}, {"name": "value", "out": True, "ids": ["v"]}])
    r = good([each(), COPY], show=["o"], one=("Selected", None), v=("Value", None), o=("O", "Plot_%Value%_%n%"))
    assert [(o["name"], rows(o, "N")) for o in r["outputs"]] == [("Plot_1_0", [(1,)]), ("Plot_2_1", [(2,)]), ("Plot_3_2", [(3,)]), ("Plot_4_3", [(4,)])]
    assert r["variables"]["v"] == ["1", "2", "3", "4"] and r["changes"] == []
    assert r["heard"] == ["Each", *["Copy"] * 4]
    # Only the selected features of a layer, and those with the same value together.
    picked = {**PLOTS, "selected": [0, 1, 3], "features": [{**f, "properties": {"N": f["properties"]["N"] % 2}} for f in PLOTS["features"]]}
    r = good([each(of("group_by_fields", "Field", ["N"], multiple=True)), COPY], [picked], show=["o"], one=("Selected", None), v=("Value", None), o=("O", "Odd_%Value%"))
    assert [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Odd_0", 2), ("Odd_1", 1)]


@check
def it_goes_through_values_and_numbers():
    field = ("Each", "model.IterateFieldValues", [of("in_table", "Table View", "Sites"), of("field", "Field", "NAME"), of("unique_values", "Boolean", "true"), {"name": "value", "out": True, "ids": ["v"]}])
    pick = ("Pick", "analysis.TableSelect", [of("in_table", "Table View", "Sites"), out("out_table", "Table", "o"), of("where_clause", "SQL Expression", "NAME = '%Value%'")])
    r = good([field, pick], [XY], show=["o"], v=("Value", None), o=("O", "Site_%Value%"))
    assert [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Site_a", 1), ("Site_b", 1)]
    count = lambda a, b, by: ("For", "model.For", [of("from_value", "Double", a), of("to_value", "Double", b), of("by_value", "Double", by), {"name": "value", "out": True, "ids": ["v"]}])
    twice = ("Twice", "model.CalculateValue", [of("expression", "String", "twice(%Value%)"), of("code_block", "Python Code", "def twice(v):\n    return v * 2"), {"name": "value", "out": True, "ids": ["t"]}])
    for given, wanted in ((("0", "1", "0.25"), ["0", "0.5", "1.0", "1.5", "2"]), (("3", "1", "-1"), ["6", "4", "2"])):
        assert good([count(*given), twice], v=("Value", None), t=("Twice", None))["variables"]["t"] == wanted
    assert not go([count("1", "5", "-1"), twice], v=("Value", None), t=("Twice", None))["ok"]


@check
def it_goes_through_the_data_of_the_project():
    each = lambda call, out_name, *more: ("Each", "model." + call, [of("in_workspace", "Workspace", "project.gdb"), *more, {"name": out_name, "out": True, "ids": ["one"]}, {"name": "name", "out": True, "ids": ["v"]}])
    r = good([each("IterateFeatureClasses", "feature_class", of("feature_type", "String", "POLYGON")), COPY], show=["o"], one=("Feature Class", None), v=("Name", None), o=("O", "%Name%_copy"))
    assert [o["name"] for o in r["outputs"]] == ["Blocks_copy"]
    r = good([each("IterateFeatureClasses", "feature_class", of("wildcard", "String", "p*")), COPY], show=["o"], one=("Feature Class", None), v=("Name", None), o=("O", "%Name%_copy"))
    assert [o["name"] for o in r["outputs"]] == ["Plots_copy"]
    r = good([each("IterateTables", "table")], [BLOCKS, XY], one=("Table", None), v=("Name", None))
    assert r["variables"]["v"] == ["Sites"]


@check
def a_value_of_a_field():
    get = lambda layer: good([("Get", "model.GetFieldValue", [of("in_table", "Table View", "Blocks"), of("field", "Field", "VOL"), of("null_value", "String", "0"), {"name": "value", "out": True, "ids": ["v"]}])], [layer], v=("Value", None))["variables"]["v"]
    assert get(BLOCKS) == ["10"] and get({**BLOCKS, "selected": [1]}) == ["30"]


@check
def a_precondition_decides_whether_a_step_runs():
    near = lambda *after: ("Buffer", "analysis.Buffer", [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "near"), of("buffer_distance_or_field", "Linear Unit; Field", "5 Meters")], *after)
    count = ("Get Count", "management.GetCount", [of("in_rows", "Table View", ids=["near"]), {"name": "row_count", "out": True, "ids": ["count"]}])
    ask = lambda text: ("Ask", "model.CalculateValue", [of("expression", "String", text), {"name": "value", "out": True, "ids": ["yes"]}])
    names = dict(near=("Near", "Near"), count=("Row Count", None), yes=("Yes", None), given=("Given", "true"), none=("None", None), no=("No", "0"))
    for steps in ([ask("1 < 2"), near(["yes"]), count], [near(["given"]), count], [ask("'a'"), near(["yes", "given"]), count]):
        r = good(steps, show=["near"], **names)
        assert [o["name"] for o in r["outputs"]] == ["Near"] and r["variables"]["count"], r["messages"]
    for steps, why in (([ask("1 > 2"), near(["yes"]), count], "Yes"), ([near(["given", "no"]), count], "No"), ([near(["none"]), count], "None")):
        r = good(steps, show=["near"], **names)
        said = [m[1] for m in r["messages"]]
        assert not r["outputs"] and "count" not in r.get("variables", {})
        assert "Buffer did not run: %s is false, 0 or empty." % why in said and "Get Count did not run: Near was not made." in said, said


@check
def the_projects_environments_hold_for_every_step():
    near = ("Buffer", "analysis.Buffer", [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "near"), of("buffer_distance_or_field", "Linear Unit; Field", "5 Meters")])
    names = dict(near=("Near", "Near"))
    crs = lambda r: r["outputs"][0]["crs"]
    assert crs(good([near], show=["near"], environments={"outputCoordinateSystem": "26910"}, **names)) == "NAD83 / UTM zone 10N"
    # A step's own setting goes before the project's, and nothing is left for the next run.
    model = {"variables": [{"id": "near", "label": "Near", "value": "Near"}], "steps": [{"label": near[0], "call": near[1], "ports": near[2], "settings": {"outputCoordinateSystem": "4326"}}], "show": ["near"]}
    job = {"files": {}, "epsg": 3005, "layers": [BLOCKS, PLOTS], "params": [], "live": True, "model": model}
    assert crs(json.loads(run.start({**job, "environments": {"outputCoordinateSystem": "26910"}}))).startswith("WGS 84")
    assert crs(good([near], show=["near"], **names)) == "NAD83 / BC Albers"
