"""Tools that only ModelBuilder has. A script cannot call them; a model does, through run.py."""
import re

from .core import Result, find, known, layer_of, listed, names_of, tool
from .data import Layer
from .state import ExecuteError, Unsupported, state

#: What Parse Path gives back, in order. A model's step names them.
PATH_PARTS = ("path", "name", "extension_type", "workspace_name")


class Untold(str):
    """In the place of a part that cannot be told for certain: what it is. A step that reads it stops the model."""


#: The iterators, by the names models have for them. Each gives, one after the other, the values of its results by name.
ITERATORS = {}


def iterator(f):
    ITERATORS["model." + f.__name__.lower()] = f
    return f


def outside(name):
    raise Unsupported(name + " outside a model")


@tool("model.For")
def For(from_value, to_value, by_value=1): outside("For")


@tool("model.IterateMultivalue")
def IterateMultivalue(in_values): outside("Iterate Multivalue")


@tool("model.IterateFeatureSelection")
def IterateFeatureSelection(in_features, group_by_fields=None, skip_nulls=False): outside("Iterate Feature Selection")


@tool("model.IterateRowSelection")
def IterateRowSelection(in_table, group_by_fields=None, skip_nulls=False): outside("Iterate Row Selection")


@tool("model.IterateFieldValues")
def IterateFieldValues(in_table, field, data_type=None, unique_values=True, skip_nulls=False): outside("Iterate Field Values")


@tool("model.IterateFeatureClasses")
def IterateFeatureClasses(in_workspace, wildcard=None, feature_type=None): outside("Iterate Feature Classes")


@tool("model.IterateRasters")
def IterateRasters(in_workspace, wildcard=None): outside("Iterate Rasters")


@tool("model.IterateTables")
def IterateTables(in_workspace, wildcard=None): outside("Iterate Tables")


def checked(value): return str(value).lower() == "true"
def plain(number): return int(number) if float(number).is_integer() else float(number)


@iterator
def for_(from_value, to_value, by_value=None):
    first, last, by = float(from_value), float(to_value), float(by_value or 1)
    if not by or (last - first) * by < 0:
        raise ExecuteError("Counting from %s to %s by %s never ends." % (plain(first), plain(last), plain(by)))
    # Each is worked out from the first, so that small steps do not add up to a number beside the last.
    for n in range(int((last - first) / by + 1e-9) + 1):
        yield {"value": plain(round(first + n * by, 12))}


ITERATORS["model.for"] = ITERATORS.pop("model.for_")


@iterator
def iteratemultivalue(in_values):
    for value in [v for some in (in_values if isinstance(in_values, list) else [in_values]) for v in listed(some) if v not in (None, "")]:
        yield {"value": value}


def groups(item, fields, skip_nulls):
    """The rows of a layer by the values of some fields, in the order of those values, or each row by itself."""
    d, ids = find(item)
    names = [d.field(n).name for n in names_of(fields)]
    if not names:
        return d, [(i, [i]) for i in ids]
    found = {}
    for i in ids:
        found.setdefault(tuple(d.get(i, n) for n in names), []).append(i)
    kept = [(k, v) for k, v in found.items() if not (checked(skip_nulls) and None in k)]
    kept.sort(key=lambda g: [(v is None, isinstance(v, str), v if v is not None else 0) for v in g[0]])
    return d, [("_".join("" if v is None else str(v) for v in k) if len(k) > 1 else "" if k[0] is None else k[0], v) for k, v in kept]


def chosen(item, fields, skip_nulls, table, out):
    of = layer_of(item)
    d, found = groups(item, fields, skip_nulls)
    for value, ids in found:
        layer = Layer("I_%s_%s" % (of.name if of else d.name, value), d, of.clause if of else "", of.base if of else None, table)
        layer.selected = set(ids)
        yield {out: state.layer(layer), "value": value}


@iterator
def iteratefeatureselection(in_features, group_by_fields=None, skip_nulls=False):
    if not find(in_features)[0].shape:
        raise ExecuteError("ERROR 000840: %s is a table, not features" % in_features)
    return chosen(in_features, group_by_fields, skip_nulls, False, "out_feature")


@iterator
def iteraterowselection(in_table, group_by_fields=None, skip_nulls=False):
    return chosen(in_table, group_by_fields, skip_nulls, True, "out_table")


def as_type(value, data_type):
    """A value as the type asked for. None stays None."""
    kind = str(data_type or "").lower()
    if value is None or kind not in ("double", "long", "string", "boolean"):
        return value
    try:
        return plain(value) if kind == "double" else int(float(value)) if kind == "long" else str(value) if kind == "string" else value if isinstance(value, bool) else str(value).lower() in ("true", "1", "yes")
    except ValueError:
        raise ExecuteError("%s is not a %s value" % (value, data_type)) from None


@iterator
def iteratefieldvalues(in_table, field, data_type=None, unique_values=True, skip_nulls=False):
    d, ids = find(in_table)
    name = d.field(str(field)).name
    values = [v for v in (d.get(i, name) for i in ids) if v is not None or not checked(skip_nulls)]
    if checked(unique_values):
        values = sorted(set(values), key=lambda v: (v is None, isinstance(v, str), v if v is not None else 0))
    for v in values:
        yield {"value": "" if v is None else as_type(v, data_type)}


def through(workspace, wildcard, out, fits):
    """The data of the project and of the run in a geodatabase, by name."""
    inside = str(workspace).replace("\\", "/").rstrip("/").lower() + "/"
    like = re.compile("".join(".*" if c == "*" else re.escape(c) for c in str(wildcard or "*")), re.I)
    found = [d for k, d in state.data.items() if k.startswith(inside) and "/" not in k[len(inside):] and fits(d) and like.fullmatch(d.name)]
    return [{out: d.path, "name": d.name} for d in sorted(found, key=lambda d: d.name.lower())]


def is_raster(d): return bool(getattr(d, "raster", False))


@iterator
def iteratefeatureclasses(in_workspace, wildcard=None, feature_type=None):
    kind = {"LINE": "POLYLINE", "ALL": "", "NONE": ""}.get(str(feature_type).upper(), str(feature_type or "").upper())
    return through(in_workspace, wildcard, "feature_class", lambda d: d.shape and not is_raster(d) and kind in ("", d.shape.upper()))


@iterator
def iteraterasters(in_workspace, wildcard=None): return through(in_workspace, wildcard, "raster", is_raster)


@iterator
def iteratetables(in_workspace, wildcard=None): return through(in_workspace, wildcard, "table", lambda d: not d.shape and not is_raster(d))


@tool("model.CalculateValue")
def CalculateValue(expression, code_block=None, data_type=None):
    import arcpy
    names = {"arcpy": arcpy}
    exec("import math, os, random, re, time, datetime", names)
    if code_block:
        exec(str(code_block), names)
    value = eval(str(expression).strip(), names)
    return Result(as_type(value, data_type))


@tool("model.GetFieldValue")
def GetFieldValue(in_table, field, data_type=None, null_value=None):
    d, ids = find(in_table)
    name = d.field(str(field)).name
    value = d.get(ids[0], name) if ids else None
    return Result(as_type(null_value if value is None else value, data_type))


@tool("model.ParsePathExt")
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
    if str(format).lower() == "true":
        # Everything but letters, digits and _ becomes _, and one more stands before a digit at the start.
        parts = [re.sub(r"^(?=\d)", "_", re.sub(r"[^A-Za-z0-9_]", "_", p)) for p in parts]
    far = Untold("the folder of %s in Parse Path" % given)
    return Result(given[:len(folder)] or far, parts[0], parts[1], Untold("the name of a geodatabase in Parse Path") if inside else parts[2] if folder else far)
