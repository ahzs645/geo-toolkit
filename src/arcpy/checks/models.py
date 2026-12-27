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
    each = lambda *more: ("Each", "mb.IterateFeatureSelection", [of("in_features", "Feature Layer", "Plots"), *more, {"name": "selection", "out": True, "ids": ["one"]}, {"name": "value", "out": True, "ids": ["v"]}])
    r = good([each(), COPY], show=["o"], one=("Selected", None), v=("Value", None), o=("O", "Plot_%Value%_%n%"))
    assert [(o["name"], rows(o, "N")) for o in r["outputs"]] == [("Plot_1_0", [(1,)]), ("Plot_2_1", [(2,)]), ("Plot_3_2", [(3,)]), ("Plot_4_3", [(4,)])]
    assert r["variables"]["v"] == ["1", "2", "3", "4"] and r["changes"] == []
    assert r["heard"] == ["Each", *["Copy"] * 4]
    # Only the selected features of a layer, and those with the same value together.
    picked = {**PLOTS, "selected": [0, 1, 3], "features": [{**f, "properties": {"N": f["properties"]["N"] % 2}} for f in PLOTS["features"]]}
    r = good([each(of("fields", "Value Table", [["N", ""]])), COPY], [picked], show=["o"], one=("Selected", None), v=("Value", None), o=("O", "Odd_%Value%"))
    assert [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Odd_0", 2), ("Odd_1", 1)]


@check
def it_goes_through_values_and_numbers():
    field = ("Each", "mb.IterateFieldValues", [of("in_table", "Table View", "Sites"), of("field", "Field", "NAME"), of("unique_values", "Boolean", "true"), {"name": "value", "out": True, "ids": ["v"]}])
    pick = ("Pick", "analysis.TableSelect", [of("in_table", "Table View", "Sites"), out("out_table", "Table", "o"), of("where_clause", "SQL Expression", "NAME = '%Value%'")])
    r = good([field, pick], [XY], show=["o"], v=("Value", None), o=("O", "Site_%Value%"))
    assert [(o["name"], len(o["features"])) for o in r["outputs"]] == [("Site_a", 1), ("Site_b", 1)]
    count = lambda a, b, by: ("For", "mb.IterateCount", [of("from", "Double", a), of("to", "Double", b), of("increment", "Double", by), {"name": "value", "out": True, "ids": ["v"]}])
    twice = ("Twice", "mb.CalculateValue", [of("expression", "String", "twice(%Value%)"), of("code_block", "Python Code", "def twice(v):\n    return v * 2"), {"name": "value", "out": True, "ids": ["t"]}])
    for given, wanted in ((("0", "1", "0.25"), ["0", "0.5", "1.0", "1.5", "2"]), (("3", "1", "-1"), ["6", "4", "2"])):
        assert good([count(*given), twice], v=("Value", None), t=("Twice", None))["variables"]["t"] == wanted
    assert not go([count("1", "5", "-1"), twice], v=("Value", None), t=("Twice", None))["ok"]


@check
def it_goes_through_the_data_of_the_project():
    each = lambda call, out_name, *more: ("Each", "mb." + call, [of("in_workspace", "Workspace", "project.gdb"), *more, {"name": out_name, "out": True, "ids": ["one"]}, {"name": "name", "out": True, "ids": ["v"]}])
    r = good([each("IterateFeatureClasses", "features", of("feature_type", "String", "POLYGON")), COPY], show=["o"], one=("Feature Class", None), v=("Name", None), o=("O", "%Name%_copy"))
    assert [o["name"] for o in r["outputs"]] == ["Blocks_copy"]
    r = good([each("IterateFeatureClasses", "features", of("wildcard", "String", "p*")), COPY], show=["o"], one=("Feature Class", None), v=("Name", None), o=("O", "%Name%_copy"))
    assert [o["name"] for o in r["outputs"]] == ["Plots_copy"]
    r = good([each("IterateTables", "table")], [BLOCKS, XY], one=("Table", None), v=("Name", None))
    assert r["variables"]["v"] == ["Sites"]


@check
def a_value_of_a_field():
    get = lambda layer: good([("Get", "mb.GetFieldValue", [of("in_table", "Table View", "Blocks"), of("field", "Field", "VOL"), of("null_value", "String", "0"), {"name": "value", "out": True, "ids": ["v"]}])], [layer], v=("Value", None))["variables"]["v"]
    assert get(BLOCKS) == ["10"] and get({**BLOCKS, "selected": [1]}) == ["30"]


@check
def a_precondition_decides_whether_a_step_runs():
    near = lambda *after: ("Buffer", "analysis.Buffer", [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "near"), of("buffer_distance_or_field", "Linear Unit; Field", "5 Meters")], *after)
    count = ("Get Count", "management.GetCount", [of("in_rows", "Table View", ids=["near"]), {"name": "row_count", "out": True, "ids": ["count"]}])
    ask = lambda text: ("Ask", "mb.CalculateValue", [of("expression", "String", text), {"name": "value", "out": True, "ids": ["yes"]}])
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


# --- branches, and models in models


def back(name, i): return {"name": name, "out": True, "ids": [i]}


def yes(call, *ports, layers=(BLOCKS, PLOTS)):
    r = good([("If", "mb." + call, [*ports, back("true", "t"), back("false", "f")])], layers, t=("True", None), f=("False", None))
    told = r["variables"]["t"], r["variables"]["f"]
    assert told in ((["true"], ["false"]), (["false"], ["true"])), told
    return told[0] == ["true"]


@check
def conditions_look_at_data():
    blocks, plots = of("in_layer_or_view", "Table View", "Blocks"), of("in_features", "Feature Layer", "Plots")
    chosen = {**PLOTS, "selected": [0, 1]}
    test = lambda **kw: [of(k, "String", v) for k, v in kw.items()]
    assert yes("RowCountIfThenElse", blocks, *test(count_condition="IS_EQUAL_TO", count="2"))
    assert not yes("RowCountIfThenElse", blocks, *test(count_condition="IS_BETWEEN", count_min="3", count_max="9"))
    layer = of("in_layer_or_view", "Table View", "Plots")
    assert not yes("SelectionExistsIfThenElse", layer) and yes("SelectionExistsIfThenElse", layer, layers=[chosen])
    assert yes("SelectionExistsIfThenElse", layer, *test(selection_condition="IS_LESS_THAN", count="3"), layers=[chosen])
    assert not yes("SelectionExistsIfThenElse", layer, *test(selection_condition="ALL_SELECTED"), layers=[chosen])
    for name, there in (("Blocks", True), ("Nothing", False), ("", False), ("project.gdb", True)):
        assert yes("DataExistsIfThenElse", of("in_data", "Any Value", name)) == there, name
    assert not yes("DataExistsIfThenElse", of("in_data", "Any Value", "Blocks"), *test(data_type="DETable"))
    kinds = lambda *all: of("data_type", "String", list(all), multiple=True)
    assert yes("DataTypeIfThenElse", of("in_data", "Any Value", "Blocks"), kinds("DETable", "DEFeatureClass")) and not yes("DataTypeIfThenElse", of("in_data", "Any Value", "Blocks"), kinds("DERasterDataset"))
    shape = lambda *all: of("feature_type", "String", list(all), multiple=True)
    assert yes("FeatureTypeIfThenElse", plots, shape("POINT")) and not yes("FeatureTypeIfThenElse", plots, shape("LINE", "POLYGON"))
    fields = lambda how, *names: yes("FieldExistsIfThenElse", of("in_table", "Table View", "Blocks"), of("field_test_type", "String", how), of("field", "Field", list(names), multiple=True))
    assert fields("MUST_HAVE_ALL_FIELDS", "vol") and not fields("MUST_HAVE_ALL_FIELDS", "VOL", "NOPE") and fields("MUST_HAVE_AT_LEAST_ONE_FIELD", "VOL", "NOPE")
    assert fields("MUST_NOT_HAVE_ALL_FIELDS", "NOPE") and not fields("MUST_NOT_HAVE_ALL_FIELDS", "VOL", "NOPE") and fields("MUST_NOT_HAVE_AT_LEAST_ONE_FIELD", "VOL", "NOPE")
    system = lambda *all: yes("CoordinateSystemIfThenElse", of("in_data", "Any Value", "Blocks"), of("coordinate_system", "String", list(all), multiple=True))
    assert system("4326", "3005") and system("Projected") and not system("4326", "Geographic")


@check
def conditions_count_rows_that_fit():
    rows_ = lambda clause, **kw: yes("FieldValueIsIfThenElse", of("in_data", "Table View", "Blocks"), of("where_clause", "SQL Expression", clause), *[of(k, "String", v) for k, v in kw.items()])
    assert rows_("VOL > 20") and not rows_("VOL > 99") and rows_("VOL > 0", selection_condition="ALL_SELECTED") and not rows_("VOL > 0", invert_where_clause="true")
    near = lambda **kw: yes("SpatialRelationshipIfThenElse", of("in_features", "Feature Layer", "Plots"), of("select_features", "Feature Layer", "Blocks"), *[of(k, "String", v) for k, v in kw.items()])
    assert near() and not near(selection_condition="ALL_SELECTED") and near(selection_condition="IS_EQUAL_TO", count="1", invert_spatial_relationship="true")
    # It selects nothing in the layer it looks at.
    r = good([("If", "mb.SpatialRelationshipIfThenElse", [of("in_features", "Feature Layer", "Plots"), of("select_features", "Feature Layer", "Blocks"), back("true", "t")])], t=("T", None))
    assert r["changes"] == []


@check
def conditions_compare_values():
    is_ = lambda value, how, kind="STRING_CASE_INSENSITIVE", **kw: yes("ValueIsIfThenElse", of("input_value", "Any Value", value), of("value_test", "String", how), of("comparison_type", "String", kind), *[of(k, "Any Value", v) for k, v in kw.items()])
    assert is_("Fir", "IS_EQUAL_TO_ANY", values=["pine", "FIR"]) and not is_("Fir", "IS_EQUAL_TO_ANY", "STRING_CASE_SENSITIVE", values=["pine", "FIR"])
    assert is_("Fir", "IS_NOT_EQUAL_TO_ANY", values=["fir", "pine"]) and not is_("Fir", "IS_NOT_EQUAL_TO_ALL", values=["fir", "pine"]) and is_("Fir", "IS_NOT_EQUAL_TO_ALL", values="cedar;pine")
    # As text 10 comes before 9; as numbers after it.
    assert is_("10", "IS_LESS_THAN", comparison_value="9") and is_("10", "IS_GREATER_THAN", "DOUBLE", comparison_value="9") and is_("10", "IS_GREATER_THAN", "AUTO", comparison_value="9.5")
    assert is_("5", "IS_BETWEEN_ANY", "LONG", range_values=[["1", "2"], ["4", "6"]]) and is_("3", "IS_NOT_BETWEEN_ANY", "LONG", range_values=[["1", "2"], ["4", "6"]])
    assert is_("", "IS_EMPTY") and not is_("x", "IS_EMPTY")
    line = lambda text, **kw: yes("ExpressionIfThenElse", of("expression", "String", text), *[of(k, "Python Code", v) for k, v in kw.items()])
    assert line("2 > 1") and not line("0") and line("big(5)", code_block="def big(n):\n    return n > 3")
    assert not go([("If", "mb.ValueIsIfThenElse", [of("input_value", "Any Value", "x"), of("value_test", "String", "IS_LESS_THAN"), of("comparison_type", "String", "LONG"), of("comparison_value", "Any Value", "3"), back("true", "t")])], t=("T", None))["ok"]


@check
def branches_come_together():
    near = lambda name, reach, after, i: (name, "analysis.Buffer", [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", i), of("buffer_distance_or_field", "Linear Unit; Field", reach)], [after])
    steps = lambda n: [
        ("If", "mb.RowCountIfThenElse", [of("in_layer_or_view", "Table View", "Plots"), of("count_condition", "String", "IS_GREATER_THAN"), of("count", "Long", n), back("true", "t"), back("false", "f")]),
        near("Wide", "50 Meters", "t", "wide"), near("Thin", "5 Meters", "f", "thin"),
        ("Merge Branch", "mb.MergeBranch", [of("in_values", "Any Value", ids=["wide", "thin"]), back("out_value", "one")]),
        ("Get Count", "management.GetCount", [of("in_rows", "Table View", ids=["one"]), back("row_count", "count")]),
    ]
    names = dict(t=("True", None), f=("False", None), wide=("Wide", "Wide"), thin=("Thin", "Thin"), one=("Output Value", None), count=("Row Count", None))
    for n, name in (("3", "Wide"), ("9", "Thin")):
        r = good(steps(n), show=["one"], **names)
        assert [o["name"] for o in r["outputs"]] == [name] and r["variables"]["one"] == [name] and r["variables"]["count"] == ["4"], r["variables"]
    # With no branch run there is nothing to go on with.
    r = good([("Merge Branch", "mb.MergeBranch", [of("in_values", "Any Value", ids=["wide"]), back("out_value", "one")]), steps("3")[-1]], **{**names, "wide": ("Wide", None)})
    assert "count" not in r.get("variables", {}), r["variables"]


COUNT = ("For", "mb.IterateCount", [of("from", "Double", "1"), of("to", "Double", "5"), back("value", "v")])


@check
def stop_ends_an_iteration():
    ask = ("Ask", "mb.CalculateValue", [of("expression", "String", "%Value% >= 3"), back("value", "big")])
    halt = ("Stop", "mb.Stop", [of("in_values", "Any Value", ids=["big"]), of("condition", "String", "TRUE"), back("continue", "on")])
    twice = ("Twice", "mb.CalculateValue", [of("expression", "String", "%Value% * 2"), back("value", "t")], ["on"])
    names = dict(v=("Value", None), big=("Big", None), on=("Continue", None), t=("Twice", None))
    r = good([COUNT, ask, halt, twice], **names)
    assert r["variables"]["v"] == ["1", "2", "3"] and r["variables"]["t"] == ["2", "4"] and r["variables"]["on"] == ["true", "false"], r["variables"]


@check
def while_repeats_until_its_inputs_change():
    copy = ("Copy", "management.CopyRows", [of("in_rows", "Table View", "Sites"), out("out_table", "Table", "o")])
    ask = ("Ask", "mb.CalculateValue", [of("expression", "String", "%n% < 3"), back("value", "more")])
    again = lambda *more: ("While", "mb.IterateCondition", [of("in_values", "Any Value", ids=["more"]), *more, back("continue", "on")])
    names = dict(o=("O", "Copy_%n%"), more=("More", None), on=("Continue", None))
    r = good([copy, ask, again()], [XY], show=["o"], **names)
    assert [o["name"] for o in r["outputs"]] == ["Copy_0", "Copy_1", "Copy_2", "Copy_3"]
    assert len(good([copy, ask, again(of("condition", "String", "FALSE"))], [XY], show=["o"], **names)["outputs"]) == 1


@check
def values_are_collected_over_an_iteration():
    near = ("Buffer", "analysis.Buffer", [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "o"), of("buffer_distance_or_field", "Linear Unit; Field", "%Value% Meters")])
    all_ = ("Collect", "mb.CollectValues", [of("in_value", "Any Value", ids=["o"]), out("out_table", "Table", "list"), back("out_value", "all")])
    merge = ("Merge", "management.Merge", [of("inputs", "Table View", ids=["all"], multiple=True), out("output", "Table", "m")])
    names = dict(v=("Value", None), o=("O", "Near_%Value%"), all=("Output Values", None), list=("List", "List"), m=("Merged", "Merged"))
    r = good([COUNT, near, all_, merge], show=["all", "m", "list"], **names)
    made_ = {o["name"]: len(o["features"]) for o in r["outputs"]}
    assert made_ == {**{"Near_%d" % n: 4 for n in range(1, 6)}, "Merged": 20, "List": 5}, made_


@check
def it_goes_through_fields_and_layers():
    each = lambda call, *more: ("Each", "mb." + call, [*more])
    r = good([each("IterateFields", of("in_table", "Table View", "Blocks"), of("wildcard", "String", "v*"), back("output_field", "v"), back("output_count", "n"))], v=("Value", None), n=("Count", None))
    assert r["variables"] == {"v": ["VOL"], "n": ["1"]}, r["variables"]
    r = good([each("IterateLayers", of("input_map", "String", "Map"), of("feature_type", "String", ["POINT"], multiple=True), back("output_layer", "one"), back("output_name", "v")), COPY], show=["o"], one=("Layer", None), v=("Name", None), o=("O", "%Name%_copy"))
    assert [o["name"] for o in r["outputs"]] == ["Plots_copy"]
    make = ("Dataset", "management.CreateFeatureDataset", [of("out_dataset_path", "Workspace", "project.gdb"), of("out_name", "String", "Group"), of("spatial_reference", "Coordinate System", "3005"), back("out_dataset", "set")])
    pick = ("Pick", "mb.SelectData", [of("in_dataelement", "Any Value", "project.gdb"), of("out_dataelement", "String", "Group"), back("out_dataelement_derived", "one")])
    r = good([make, pick], set=("Set", None), one=("One", None))
    assert r["variables"]["one"] == ["project.gdb/Group"], r["variables"]


def port(name, **more): return {"name": name, "type": "GPString", **more}


INNER = {
    "params": [port("Points", type="GPFeatureLayer"), port("Reach", type="GPLinearUnit"), port("Result", type="DEFeatureClass", output=True), port("How_many", type="GPLong", output=True)],
    "model": {"variables": [{"id": "1", "label": "Points", "param": "Points"}, {"id": "2", "label": "Reach", "param": "Reach", "value": "1 Meters"}, {"id": "3", "label": "Result", "param": "Result", "value": "Inside"}, {"id": "4", "label": "How many", "param": "How_many"}],
              "steps": [("Near", "analysis.Buffer", [of("in_features", "Feature Layer", ids=["1"]), out("out_feature_class", "Feature Class", "3"), of("buffer_distance_or_field", "Linear Unit; Field", ids=["2"])]),
                        ("Count", "management.GetCount", [of("in_rows", "Table View", ids=["3"]), back("row_count", "4")])], "show": ["3"]},
}
INNER["model"]["steps"] = [{"label": l, "call": c, "ports": p} for l, c, p in INNER["model"]["steps"]]


def with_tool(steps, tool, files=None, **variables):
    about = [{"id": i, "label": l, **({"value": v} if v is not None else {})} for i, (l, v) in variables.items()]
    model = {"variables": about, "steps": [{"label": l, "call": c, "ports": p, **({"tool": tool} if c == "Own" else {})} for l, c, p in steps], "show": [i for i in ("o",) if i in variables]}
    heard = []
    r = json.loads(run.start(json.dumps({"files": files or {}, "epsg": 3005, "layers": [BLOCKS, PLOTS], "params": [], "live": True, "model": model}), lambda level, text: heard.append(text) if level < 0 else None))
    return {**r, "heard": heard}


@check
def a_model_runs_inside_a_model():
    call = ("Sub", "Own", [of("Points", "Feature Layer", "Plots"), {"name": "Reach", "value": "%Value% Meters"}, back("Result", "o"), back("How_many", "n")])
    r = with_tool([("For", "mb.IterateCount", [of("from", "Double", "1"), of("to", "Double", "2"), back("value", "v")]), call], INNER, v=("Value", None), o=("O", "Near_%Value%"), n=("N", None))
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["Near_1", "Near_2"] and r["variables"]["n"] == ["4"], r["messages"]
    assert r["heard"] == ["For", *["Sub", "Sub: Near", "Sub: Count"] * 2], r["heard"]
    # The models of a toolbox do not say what their steps ask for, so a result is known by its name alone.
    bare = json.loads(json.dumps(INNER))
    for step in bare["model"]["steps"]:
        for p in step["ports"]: p.pop("type", None)
    r = with_tool([call], bare, v=("Value", "5"), o=("O", "Near_%Value%"), n=("N", None))
    assert r["ok"] and r["variables"] == {"o": ["Near_5"], "n": ["4"]}, (r["variables"], r["messages"])
    # An iterator inside repeats only the steps beside it, and Collect Values hands on what all of them made.
    inside = {"params": [port("All", output=True, multiple=True)], "model": {"variables": [{"id": "v", "label": "Value"}, {"id": "o", "label": "O", "value": "In_%Value%"}, {"id": "a", "label": "All", "param": "All"}], "show": [], "steps": [
        {"label": "Each", "call": "mb.IterateMultivalue", "ports": [of("in_values", "Any Value", "1;2;3"), back("value", "v")]},
        {"label": "Pick", "call": "analysis.Select", "ports": [of("in_features", "Feature Layer", "Plots"), out("out_feature_class", "Feature Class", "o"), of("where_clause", "SQL Expression", "N = %Value%")]},
        {"label": "All", "call": "mb.CollectValues", "ports": [of("in_value", "Any Value", ids=["o"]), back("out_value", "a")]}]}}
    def merged(): return with_tool([("Sub", "Own", [back("All", "a")]), ("Merge", "management.Merge", [of("inputs", "Table View", ids=["a"]), out("output", "Table", "o")])], inside, a=("All", None), o=("O", "Merged"))
    r = merged()
    assert r["ok"] and rows(r["outputs"][0], "N") == [(1,), (2,), (3,)], r["messages"]
    # Without anything to go through it makes nothing, whatever name its author kept for the result.
    inside["model"]["steps"][0] = {"label": "Each", "call": "mb.IterateRasters", "ports": [of("in_workspace", "Workspace", "project.gdb"), back("raster", "v")]}
    inside["model"]["variables"][2]["value"] = ".\\Old.gdb\\In_1"
    r = merged()
    assert r["ok"] and not r["outputs"] and any(text.startswith("Sub has no values") for _, text in r["messages"]), r["messages"]


@check
def a_script_runs_inside_a_model():
    tool = {"main": "tools/near.py", "params": [port("points", type="GPFeatureLayer"), port("reach"), port("out", type="DEFeatureClass", output=True), port("n", type="GPLong", output=True)]}
    text = "import arcpy, helper\narcpy.env.outputCoordinateSystem = 4326\narcpy.analysis.Buffer(arcpy.GetParameterAsText(0), arcpy.GetParameterAsText(2), helper.metres(arcpy.GetParameterAsText(1)))\narcpy.SetParameter(3, 7)\narcpy.AddMessage('done')"
    files = {"tools/near.py": text, "tools/helper.py": "def metres(n): return n + ' Meters'"}
    call = ("Sub", "Own", [of("points", "Feature Layer", "Plots"), {"name": "reach", "value": "5"}, back("out", "o"), back("n", "n")])
    copy = ("Twice", "mb.CalculateValue", [of("expression", "String", "%N% * 2"), back("value", "t")])
    names = dict(o=("O", "Near"), n=("N", None), t=("T", None))
    r = with_tool([call, copy], tool, files, **names)
    assert r["ok"] and [o["name"] for o in r["outputs"]] == ["Near"] and r["variables"]["t"] == ["14"] and any(m[1] == "done" for m in r["messages"]), r["messages"]
    for wrong in ("import arcpy\narcpy.AddError('no')", "import sys\nsys.exit(3)", "raise ValueError('no')"):
        r = with_tool([call, copy], tool, {**files, "tools/near.py": wrong}, **names)
        assert not r["ok"] and [2, 'In the step "Sub"'] in r["messages"] and "Twice" not in r["heard"], r["messages"]


@check
def older_names_of_results_still_count():
    r = good([("Parse", "mb.ParsePath", [of("in_data_element", "Any Value", "C:/a/b.shp"), of("parse_type", "String", "NAME"), back("value", "v")])], v=("V", None))
    assert r["variables"]["v"] == ["b"]
    r = go([("Each", "mb.IterateFiles", [of("in_folder", "Any Value", "nowhere"), back("file", "v")])], v=("V", None))
    assert not r["ok"] and any("nowhere does not exist" in m[1] for m in r["messages"]), r["messages"]
