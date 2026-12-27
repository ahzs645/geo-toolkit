"""Tools that only ModelBuilder has, under the names and parameters it keeps for them. A script cannot call them; a model
does, through run.py."""
import fnmatch
import functools
import os
import re

from .core import TOOLS, Result, choice, find, flag, key, known, layer_of, listed, names_of, table_of, tool
from .data import Dataset, Layer, SpatialReference
from .state import ExecuteError, Unsupported, state


class Untold(str):
    """In the place of a part that cannot be told for certain: what it is. A step that reads it stops the model."""


class Named(Result):
    """Results by the names a model's step has for them."""

    def __init__(self, **named):
        super().__init__(*named.values())
        self.named = named


#: The iterators, by the names models have for them. Each gives a list with the values of its results by name.
ITERATORS = {}
#: Tools that run whatever became of their inputs: they look at which of them are there.
ALWAYS = ("mb.mergebranch", "mb.collectvalues", "mb.dataexistsifthenelse", "mb.valueisifthenelse")


def iterator(f):
    name = "mb." + f.__name__.lower()

    @functools.wraps(f)
    def inside(*args, **kw):
        if not state.model:
            raise Unsupported(f.__name__ + " outside a model")
        return list(f(*args, **kw))
    ITERATORS[name] = inside
    return inside


def checked(value): return str(value).lower() in ("true", "1", "yes")
def plain(number): return int(number) if float(number).is_integer() else float(number)


@tool("mb.IterateCount")
@iterator
def IterateCount(from_, to, increment=1):
    first, last, by = float(from_), float(to), float(increment)
    if not by or (last - first) * by < 0:
        raise ExecuteError("Counting from %s to %s by %s never ends." % (plain(first), plain(last), plain(by)))
    # Each is worked out from the first, so that small steps do not add up to a number beside the last.
    for n in range(int((last - first) / by + 1e-9) + 1):
        yield {"value": plain(round(first + n * by, 12))}


@tool("mb.IterateMultivalue")
@iterator
def IterateMultivalue(in_values):
    for value in several(in_values):
        yield {"value": value}


def several(values):
    """The values of a list, those of lists in it and of text with semicolons too."""
    return [v for some in (values if isinstance(values, (list, tuple)) else [values]) for v in (several(some) if isinstance(some, (list, tuple)) else listed(some)) if v not in (None, "")]


def order(v): return v is None, isinstance(v, str), v if v is not None else 0


def chosen(item, fields, skip_nulls, table):
    """The rows of a layer by the values of some fields, in the order of those values, or each row by itself."""
    of = layer_of(item)
    d, ids = find(item)
    by = [(d.field(str(getattr(n, "name", n))).name, none) for n, none in table_of(fields, 2)] if fields else []
    found = {}
    for i in ids:
        found.setdefault(tuple(d.get(i, n) for n, _ in by) if by else i, []).append(i)
    if by:
        found = dict(sorted(((k, v) for k, v in found.items() if not (checked(skip_nulls) and None in k)), key=lambda g: [order(v) for v in g[0]]))
    for value, own in found.items():
        if by:
            parts = [("" if none in (None, "#") else none) if v is None else v for v, (_, none) in zip(value, by)]
            value = parts[0] if len(parts) == 1 else "_".join(map(str, parts))
        layer = Layer("I_%s_%s" % (of.name if of else d.name, value), d, of.clause if of else "", of.base if of else None, table)
        layer.selected = set(own)
        yield {"selection": state.layer(layer), "value": value}


@tool("mb.IterateFeatureSelection")
@iterator
def IterateFeatureSelection(in_features, fields=None, skip_nulls=False):
    if not find(in_features)[0].shape:
        raise ExecuteError("ERROR 000840: %s is a table, not features" % in_features)
    return chosen(in_features, fields, skip_nulls, False)


@tool("mb.IterateRowSelection")
@iterator
def IterateRowSelection(in_table, fields=None, skip_nulls=False): return chosen(in_table, fields, skip_nulls, True)


def as_type(value, data_type):
    """A value as the type asked for. None stays None."""
    kind = re.sub("^gp", "", str(data_type or "").lower())
    if value is None or kind not in ("double", "long", "string", "boolean"):
        return value
    try:
        return plain(value) if kind == "double" else int(float(value)) if kind == "long" else str(value) if kind == "string" else value if isinstance(value, bool) else checked(value)
    except ValueError:
        raise ExecuteError("%s is not a %s value" % (value, kind)) from None


@tool("mb.IterateFieldValues")
@iterator
def IterateFieldValues(in_table, field, data_type=None, unique_values=True, skip_nulls=False, null_value=""):
    d, ids = find(in_table)
    name = d.field(str(field)).name
    values = [v for v in (d.get(i, name) for i in ids) if v is not None or not checked(skip_nulls)]
    for v in sorted(set(values), key=order) if checked(unique_values) else values:
        yield {"value": null_value if v is None else as_type(v, data_type)}


TYPES = {"TEXT": "STRING", "FLOAT": "SINGLE", "SHORT": "SMALLINTEGER", "LONG": "INTEGER"}


@tool("mb.IterateFields")
@iterator
def IterateFields(in_table, field_type=None, wildcard=None, input_fields=None):
    kinds = {TYPES.get(k.upper(), k.upper()) for k in names_of(field_type)}
    only = {n.lower() for n in names_of(input_fields)}
    found = [f.name for f in find(in_table)[0].all_fields() if (not kinds or f.type.upper() in kinds) and (not only or f.name.lower() in only) and like(f.name, wildcard)]
    return [{"output_field": n, "output_count": len(found)} for n in found]


def like(name, wildcard): return not wildcard or fnmatch.fnmatchcase(name.lower(), str(wildcard).lower().replace("[", "[[]").replace("?", "[?]"))


def through(workspace, wildcard, out, recursive, fits):
    """The data of the project and of the run in a geodatabase, by name."""
    head = key(workspace).lower() + "/"
    found = [d for k, d in state.data.items() if k.startswith(head) and (checked(recursive) or "/" not in k[len(head):]) and fits(d) and like(d.name, wildcard)]
    return [{out: d.path, "name": d.name} for d in sorted(found, key=lambda d: d.name.lower())]


def is_raster(d): return bool(getattr(d, "raster", False))


@tool("mb.IterateFeatureClasses")
@iterator
def IterateFeatureClasses(in_workspace, wildcard=None, feature_type=None, recursive=False):
    kind = {"LINE": "POLYLINE", "ALL": "", "NONE": ""}.get(str(feature_type).upper(), str(feature_type or "").upper())
    return through(in_workspace, wildcard, "features", recursive, lambda d: d.shape and not is_raster(d) and kind in ("", d.shape.upper()))


@tool("mb.IterateRasters")
@iterator
def IterateRasters(in_workspace, wildcard=None, raster_format=None, recursive=False):
    if raster_format:
        raise Unsupported("Iterate Rasters with a raster format")
    return through(in_workspace, wildcard, "raster", recursive, is_raster)


@tool("mb.IterateTables")
@iterator
def IterateTables(in_workspace, wildcard=None, table_type=None, recursive=False):
    if table_type:
        raise Unsupported("Iterate Tables with a table type")
    return through(in_workspace, wildcard, "table", recursive, lambda d: not d.shape and not is_raster(d))


@tool("mb.IterateDatasets")
@iterator
def IterateDatasets(in_workspace, wildcard=None, dataset_type=None, recursive=False):
    if str(dataset_type or "FEATURE").upper() not in ("FEATURE", "ANY", "ALL"):
        raise Unsupported("Iterate Datasets with the type %s" % dataset_type)
    head = key(in_workspace).lower() + "/"
    found = sorted(k for k, sr in state.places.items() if isinstance(sr, SpatialReference) and k.lower().startswith(head))
    return [{"dataset": k, "name": k.rpartition("/")[2]} for k in found if like(k.rpartition("/")[2], wildcard)]


def on_disk(folder, recursive):
    """What is in a folder, with the folders it goes on into. A geodatabase is one thing."""
    if not os.path.isdir(str(folder)):
        raise ExecuteError("ERROR 000732: Folder: %s does not exist" % folder)
    for at, folders, files in os.walk(str(folder)):
        folders.sort(key=str.lower)
        yield at, list(folders), sorted(files, key=str.lower)
        folders[:] = [f for f in folders if checked(recursive) and not f.lower().endswith(".gdb")]


@tool("mb.IterateFiles")
@iterator
def IterateFiles(in_folder, wildcard=None, extension=None, recursive=False):
    ending = "." + str(extension or "").lstrip("*.").lower()
    return [{"file": os.path.join(at, f), "name": f} for at, _, files in on_disk(in_folder, recursive) for f in files if like(f, wildcard) and (not extension or f.lower().endswith(ending))]


@tool("mb.IterateWorkspaces")
@iterator
def IterateWorkspaces(in_folder, wildcard=None, workspace_type=None, recursive=False):
    kind = str(workspace_type or "").upper()
    if kind not in ("", "FILEGDB", "FOLDER"):
        raise Unsupported("Iterate Workspaces with the type %s" % workspace_type)
    return [{"workspace": os.path.join(at, f), "name": f} for at, folders, _ in on_disk(in_folder, recursive) for f in folders if like(f, wildcard) and kind in ("", "FILEGDB" if f.lower().endswith(".gdb") else "FOLDER")]


def layer_kind(d): return "RASTER_LAYER" if is_raster(d) else "FEATURE_LAYER" if d.shape else "TABLE_VIEW"


@tool("mb.IterateLayers", fixed={"workspace_type": (), "raster_format_type": (), "layer_visibility": (), "layer_state": ("VALID",)})
@iterator
def IterateLayers(input_map=None, wildcard=None, layer_type=None, workspace_type=None, feature_type=None, raster_format_type=None, layer_visibility="ALL", layer_state="ALL", recursive=True):
    kinds = {re.sub(r"\W", "_", k.upper()) for k in names_of(layer_type)}
    shapes = {{"LINE": "POLYLINE"}.get(k.upper(), k.upper()) for k in names_of(feature_type)}
    for layer in [l for l in state.layers.values() if l.listed and like(l.name, wildcard)]:
        d = layer.data
        if (not kinds or layer_kind(d) in kinds) and (not shapes or not is_raster(d) and str(d.shape or "").upper().replace("MULTIPOINT", "POINT") in shapes):
            yield {"output_layer": layer, "output_name": layer.name, "output_layer_type": layer_kind(d).replace("_", " ").title().replace(" ", ""), "output_workspace_type": "FileGeodatabase"}


def worked_out(expression, code_block):
    import arcpy
    names = {"arcpy": arcpy}
    exec("import math, os, random, re, time, datetime", names)
    if code_block:
        exec(str(code_block), names)
    return eval(str(expression).strip(), names)


@tool("mb.CalculateValue", fixed={"expression_type": ("PYTHON", "PYTHON_9.3")})
def CalculateValue(expression, code_block=None, data_type=None, expression_type="PYTHON3"): return Named(value=as_type(worked_out(expression, code_block), data_type))


@tool("mb.CollectValues")
def CollectValues(in_value=None, out_table=None):
    values = in_value if isinstance(in_value, list) else several(in_value)
    if out_table:
        # "Value" holds text, as what is collected can be anything.
        table = TOOLS["management.createtable"](*os.path.split(str(out_table)))
        TOOLS["management.addfield"](table, "Value", "TEXT")
        d, _ = find(table)
        for v in values:
            d.add({"Value": str(v)}, None)
    return Named(out_value=values, out_table=out_table)


@tool("mb.GetFieldValue")
def GetFieldValue(in_table, field, data_type=None, null_value=None):
    d, ids = find(in_table)
    name = d.field(str(field)).name
    value = d.get(ids[0], name) if ids else None
    return Named(value=as_type(null_value if value is None else value, data_type))


@tool("mb.SelectData")
def SelectData(in_dataelement, out_dataelement=None):
    if not out_dataelement:
        return Named(out_dataelement_derived=in_dataelement)
    at = "%s/%s" % (key(in_dataelement), str(out_dataelement).replace("\\", "/").strip("/"))
    if known(at):
        return Named(out_dataelement_derived=find(at)[0].path)
    if at.lower() in state.places or os.path.exists(at):
        return Named(out_dataelement_derived=at)
    raise ExecuteError("ERROR 000732: Child Data Element: %s does not exist in %s" % (out_dataelement, in_dataelement))


@tool("mb.ParsePathExt")
def ParsePathExt(in_data_element, format=False):
    given = str(find(in_data_element)[0].path if known(in_data_element) else in_data_element).rstrip("/\\")
    text = given.replace("\\", "/")
    folder, _, file = text.rpartition("/")
    name, dot, extension = file.rpartition(".")
    if not name:
        name, extension = file, ""
    inside = bool(re.search(r"\.(gdb|mdb|sde)(/|$)", folder, re.I))
    if inside and dot:
        # There a dot stands between the owner of a table and its name.
        raise Unsupported("Parse Path with a dot in the name of a dataset")
    parts = [name, extension, folder.rpartition("/")[2]]
    if checked(format) or str(format).upper() == "FORMAT":
        # Everything but letters, digits and _ becomes _, and one more stands before a digit at the start.
        parts = [re.sub(r"^(?=\d)", "_", re.sub(r"[^A-Za-z0-9_]", "_", p)) for p in parts]
    far = Untold("the folder of %s in Parse Path" % given)
    return Named(path=given[:len(folder)] or far, name=parts[0], extension_type=parts[1], workspace_name=Untold("the name of a geodatabase in Parse Path") if inside else parts[2] if folder else far)


@tool("mb.ParsePath")
def ParsePath(in_data_element, parse_type="FILE"):
    """The older one, which gives one part."""
    part = choice(parse_type, "FILE", "PATH", "EXTENSION", "NAME")
    parts = ParsePathExt(in_data_element).named
    name, extension = parts["name"], parts["extension_type"]
    return Named(value={"PATH": parts["path"], "NAME": name, "EXTENSION": extension, "FILE": name + ("." + extension if extension else "")}[part])


# --- branches


def is_true(value):
    """How ModelBuilder reads a value as true or false: false, 0 and nothing are false."""
    value = value[0] if isinstance(value, Result) else value
    return not (value is None or value is False or isinstance(value, (int, float)) and not value or str(value).strip().lower() in ("", "false", "0", "0.0"))


def all_are(values, condition):
    wanted = choice(condition, "TRUE", "FALSE") == "TRUE"
    return all(is_true(v) == wanted for v in (values if isinstance(values, list) else [values]))


@tool("mb.Stop")
def Stop(in_values, condition="TRUE"): return Named(**{"continue": not all_are(in_values, condition)})


@tool("mb.IterateCondition")
def IterateCondition(in_values, condition="TRUE"): return Named(**{"continue": all_are(in_values, condition)})


@tool("mb.MergeBranch")
def MergeBranch(in_values=None): return Named(out_value=next((v for v in (in_values if isinstance(in_values, list) else [in_values]) if v not in (None, "")), None))


def branch(yes): return Named(**{"true": bool(yes), "false": not yes})


def counted(condition, n, every, count, low, high):
    """Whether a number of rows is what a condition asks for. `every` is the number there are."""
    how = choice(condition, "EXISTS", "NO_SELECTION", "ALL_SELECTED", "IS_EQUAL_TO", "IS_BETWEEN", "IS_LESS_THAN", "IS_GREATER_THAN", "IS_NOT_EQUAL_TO")
    count, low, high = (float(v or 0) for v in (count, low, high))
    return branch({"EXISTS": n > 0, "NO_SELECTION": n == 0, "ALL_SELECTED": 0 < n == every, "IS_EQUAL_TO": n == count, "IS_BETWEEN": low <= n <= high, "IS_LESS_THAN": n < count, "IS_GREATER_THAN": n > count, "IS_NOT_EQUAL_TO": n != count}[how])


def kinds_of(item):
    """ArcGIS's names for what an item is. A layer of the project stands for its data, too."""
    if not known(item) and not isinstance(item, (Layer, Dataset)):
        place = str(item or "").replace("\\", "/").rstrip("/")
        at = state.places.get(key(place).lower(), False) if place else False
        if isinstance(at, SpatialReference):
            return {"DEFeatureDataset"}
        return {"DEWorkspace"} if place.lower().endswith((".gdb", ".sde")) and (at is None or os.path.isdir(place)) else {"DEFolder", "DEWorkspace"} if place and (at is None or os.path.isdir(place)) else {"DEFile"} if place and os.path.exists(place) else set()
    d, layer = find(item)[0], layer_of(item)
    if getattr(d, "las", False):
        return {"DELasDataset", "GPLasDatasetLayer"}
    data, view = ("DERasterDataset", "GPRasterLayer") if is_raster(d) else ("DEFeatureClass", "GPFeatureLayer") if d.shape else ("DETable", "GPTableView")
    return {data, *([view] if layer else []), *(["DEShapefile"] if d.path.lower().endswith(".shp") else [])}


def kinds_asked(names):
    """Those a step names. ArcGIS may write "Feature Class" for DEFeatureClass."""
    own = {re.sub("^(DE|GP)", "", k).lower(): k for k in ("DEFeatureClass", "DETable", "DERasterDataset", "DELasDataset", "DEFeatureDataset", "DEWorkspace", "DEFolder", "DEFile", "DEShapefile", "GPFeatureLayer", "GPTableView", "GPRasterLayer", "GPLasDatasetLayer")}
    out = set()
    for name in names_of(names):
        k = own.get(re.sub("^(DE|GP)", "", name.replace(" ", "")).lower())
        if not k:
            raise Unsupported("the data type %s in a condition" % name)
        out.add(k)
    return out


@tool("mb.DataExistsIfThenElse")
def DataExistsIfThenElse(in_data=None, data_type="ANY"):
    found = kinds_of(in_data)
    return branch(found and (str(data_type).upper() == "ANY" or found & kinds_asked(data_type)))


@tool("mb.DataTypeIfThenElse")
def DataTypeIfThenElse(in_data, data_type): return branch(kinds_of(in_data) & kinds_asked(data_type))


@tool("mb.FieldExistsIfThenElse")
def FieldExistsIfThenElse(in_table, field_test_type, field):
    how = choice(field_test_type, "MUST_HAVE_ALL_FIELDS", "MUST_HAVE_AT_LEAST_ONE_FIELD", "MUST_NOT_HAVE_ALL_FIELDS", "MUST_NOT_HAVE_AT_LEAST_ONE_FIELD")
    names = {f.name.lower() for f in find(in_table)[0].all_fields()}
    there = [n.lower() in names for n in names_of(field)]
    return branch({"MUST_HAVE_ALL_FIELDS": all(there), "MUST_HAVE_AT_LEAST_ONE_FIELD": any(there), "MUST_NOT_HAVE_ALL_FIELDS": not any(there), "MUST_NOT_HAVE_AT_LEAST_ONE_FIELD": not all(there)}[how])


@tool("mb.SelectionExistsIfThenElse")
def SelectionExistsIfThenElse(in_layer_or_view, selection_condition="EXISTS", count=0, count_min=0, count_max=0):
    layer = layer_of(in_layer_or_view)
    n = len(layer.ids()) if layer and layer.selected is not None else 0
    return counted(selection_condition, n, len(layer.within_query()) if layer else len(find(in_layer_or_view)[1]), count, count_min, count_max)


@tool("mb.RowCountIfThenElse")
def RowCountIfThenElse(in_layer_or_view, count_condition="IS_EQUAL_TO", count=0, count_min=0, count_max=0):
    n = len(find(in_layer_or_view)[1])
    return counted(count_condition, n, n, count, count_min, count_max)


def probe(item):
    """A layer of the same rows, to select in without touching the one given."""
    layer, (d, ids) = layer_of(item), find(item)
    return Layer(layer.name if layer else d.name, d, "", set(ids)), ids


@tool("mb.FieldValueIsIfThenElse")
def FieldValueIsIfThenElse(in_data, where_clause, invert_where_clause=False, selection_condition="EXISTS", count=0, count_min=0, count_max=0):
    layer, ids = probe(in_data)
    n = len(layer.within_query(where_clause))
    return counted(selection_condition, len(ids) - n if flag(invert_where_clause, "INVERT", "NON_INVERT") else n, len(ids), count, count_min, count_max)


@tool("mb.SpatialRelationshipIfThenElse")
def SpatialRelationshipIfThenElse(in_features, overlap_type="INTERSECT", select_features=None, search_distance=None, invert_spatial_relationship=False, selection_condition="EXISTS", count=0, count_min=0, count_max=0):
    layer, ids = probe(in_features)
    invert = "INVERT" if flag(invert_spatial_relationship, "INVERT", "NOT_INVERT") else "NOT_INVERT"
    TOOLS["management.selectlayerbylocation"](layer, overlap_type, select_features, search_distance, "NEW_SELECTION", invert)
    return counted(selection_condition, len(layer.ids()), len(ids), count, count_min, count_max)


@tool("mb.CoordinateSystemIfThenElse")
def CoordinateSystemIfThenElse(in_data, coordinate_system):
    place = state.places.get(key(in_data).lower()) if not known(in_data) else None
    sr = place if isinstance(place, SpatialReference) else find(in_data)[0].sr
    def same(text):
        if str(text).lower() in ("geographic", "projected"):
            return sr.type.lower() == str(text).lower()
        other = SpatialReference(int(text) if re.fullmatch(r"\d+(\.0)?", str(text)) else text)
        return other.crs is not None and (other.crs == sr.crs or bool(other.factoryCode) and other.factoryCode == sr.factoryCode)
    return branch(sr and sr.crs and any(same(v) for v in (coordinate_system if isinstance(coordinate_system, list) else listed(coordinate_system))))


@tool("mb.FeatureTypeIfThenElse")
def FeatureTypeIfThenElse(in_features, feature_type):
    shape = str(find(in_features)[0].shape or "").upper()
    return branch(shape and any(shape in {"LINE": ("POLYLINE",), "POINT": ("POINT", "MULTIPOINT")}.get(k.upper(), (k.upper(),)) for k in names_of(feature_type)))


@tool("mb.ExpressionIfThenElse")
def ExpressionIfThenElse(expression, code_block=None): return branch(is_true(worked_out(expression, code_block)))


def number(value):
    try:
        return float(str(value))
    except ValueError:
        return None


@tool("mb.ValueIsIfThenElse")
def ValueIsIfThenElse(input_value=None, value_test="IS_EQUAL_TO_ANY", comparison_type="STRING_CASE_INSENSITIVE", values=None, range_values=None, comparison_value=None):
    how = choice(value_test, "IS_EQUAL_TO_ANY", "IS_NOT_EQUAL_TO_ANY", "IS_NOT_EQUAL_TO_ALL", "IS_BETWEEN_ANY", "IS_NOT_BETWEEN_ANY", "IS_LESS_THAN", "IS_GREATER_THAN", "IS_LESS_THAN_OR_EQUAL", "IS_GREATER_THAN_OR_EQUAL", "IS_EMPTY")
    kind = choice(comparison_type, "STRING_CASE_INSENSITIVE", "STRING_CASE_SENSITIVE", "LONG", "DOUBLE", "AUTO")
    if how == "IS_EMPTY":
        return branch(input_value is None or not str(input_value).strip())
    others = several(values) if how in ("IS_EQUAL_TO_ANY", "IS_NOT_EQUAL_TO_ANY", "IS_NOT_EQUAL_TO_ALL") else [v for row in table_of(range_values, 2) for v in row] if "BETWEEN" in how else [comparison_value]
    if kind == "AUTO":
        kind = "DOUBLE" if all(number(v) is not None for v in [input_value, *others]) else "STRING_CASE_INSENSITIVE"

    def read(value):
        text = "" if value is None else str(value)
        if kind.startswith("STRING"):
            return text if kind.endswith("_SENSITIVE") else text.lower()
        n = number(text)
        if n is None:
            raise ExecuteError("ERROR 000800: %s is not a number" % (text or "An empty value"))
        return int(n) if kind == "LONG" else n
    v, others = read(input_value), [read(o) for o in others]
    if "BETWEEN" in how:
        inside = any(low <= v <= high for low, high in zip(others[::2], others[1::2]))
        return branch(inside == (how == "IS_BETWEEN_ANY"))
    if how == "IS_EQUAL_TO_ANY":
        return branch(v in others)
    if how == "IS_NOT_EQUAL_TO_ANY":
        return branch(any(v != o for o in others))
    if how == "IS_NOT_EQUAL_TO_ALL":
        return branch(v not in others)
    other = others[0]
    return branch({"IS_LESS_THAN": v < other, "IS_GREATER_THAN": v > other, "IS_LESS_THAN_OR_EQUAL": v <= other, "IS_GREATER_THAN_OR_EQUAL": v >= other}[how])
