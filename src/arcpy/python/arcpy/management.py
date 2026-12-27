"""The Data Management and Conversion toolboxes. Parameters and output fields follow the published ArcGIS tool reference."""
import csv
import datetime
import math
import os
import random
import re
import shutil
import time

import shapely
from shapely.affinity import rotate
from shapely.ops import substring

from .analysis import _relation, overlay_inputs, related
from .core import Result, as_layer, choice, edit, extent_set, find, flag, inside, kept, key, layer_of, listed, mapped, mappings, names_of, new, several, shapes, skipped, summarise, table_of, tool, values, windowed, working
from .data import AREAS, DIMENSION, TYPES, UNITS, Field, Layer, SpatialReference, _to, centre, label, length_of, only, unit
from .raster import put
from .state import ExecuteError, Unsupported, env, state
from .vb import as_text, expression as vb
from .views import shown

STORAGE = {"config_keyword": ()}
GRIDS = {**STORAGE, "spatial_grid_1": ("0",), "spatial_grid_2": ("0",), "spatial_grid_3": ("0",)}
KINDS = {"POINT": "Point", "MULTIPOINT": "Multipoint", "POLYLINE": "Polyline", "POLYGON": "Polygon"}


# --- selecting


def select(layer, found, how):
    how = choice(how, "NEW_SELECTION", "ADD_TO_SELECTION", "REMOVE_FROM_SELECTION", "SUBSET_SELECTION", "SWITCH_SELECTION", "CLEAR_SELECTION")
    found, now, everything = set(found), layer.selected, set(layer.within_query())
    if how == "CLEAR_SELECTION":
        layer.selected = None
    elif how == "SWITCH_SELECTION":
        layer.selected = everything - (now or set())
    elif how == "ADD_TO_SELECTION":
        layer.selected = (now or set()) | found
    elif how == "REMOVE_FROM_SELECTION":
        layer.selected = None if now is None else now - found
    elif how == "SUBSET_SELECTION":
        layer.selected = (everything if now is None else now) & found
    else:
        layer.selected = found
    return len(layer.ids())


@tool("management.SelectLayerByAttribute")
def SelectLayerByAttribute(in_layer_or_view, selection_type="NEW_SELECTION", where_clause=None, invert_where_clause="NON_INVERT"):
    layer = as_layer(in_layer_or_view)
    found = [] if str(selection_type).upper() in ("CLEAR_SELECTION", "SWITCH_SELECTION") else layer.within_query(where_clause)
    if flag(invert_where_clause, "INVERT", "NON_INVERT"):
        found = set(layer.within_query()) - set(found)
    count = select(layer, found, selection_type)
    return Result(layer, str(count))


@tool("management.SelectLayerByLocation")
def SelectLayerByLocation(in_layer, overlap_type="INTERSECT", select_features=None, search_distance=None, selection_type="NEW_SELECTION", invert_spatial_relationship="NOT_INVERT"):
    layers, count = [as_layer(i) for i in listed(in_layer)], 0
    for layer in layers:
        a = shapes(layer.data, layer.within_query())
        d, ids = find(select_features if select_features is not None else layer)
        relation = _relation(overlap_type, length_of(search_distance, layer.data.sr) if search_distance else None)
        found = {i for i, _ in related(a, shapes(d, ids, layer.data.sr), relation, layer.data.sr)}
        if flag(invert_spatial_relationship, "INVERT", "NOT_INVERT"):
            found = set(layer.within_query()) - found
        count += select(layer, found, selection_type)
    return Result(layers[0], layers, str(count))


def make_layer(source, name, clause, table, info=None):
    d, ids = find(source)
    d, from_layer = shown(d, info), layer_of(source)
    return Result(state.layer(Layer(str(name), d, clause, set(ids) if from_layer else None, table)))


@tool("management.MakeFeatureLayer")
def MakeFeatureLayer(in_features, out_layer, where_clause=None, workspace=None, field_info=None):
    if not find(in_features)[0].shape:
        raise ExecuteError("ERROR 000840: %s is a table, not features" % in_features)
    return make_layer(in_features, out_layer, where_clause, False, field_info)


@tool("management.MakeTableView")
def MakeTableView(in_table, out_view, where_clause=None, workspace=None, field_info=None):
    return make_layer(in_table, out_view, where_clause, True, field_info)


# --- copying


def copied(item, out, clause=None, table=False, field_mapping=None, order=None):
    layer = layer_of(item)
    d, ids = find(item)
    if clause:
        keep = set((layer or Layer("", d)).within_query(clause))
        ids = [i for i in ids if i in keep]
    if order:
        ids = ordered(d, ids, order)
    if d.shape and not table:
        lets = inside(d, ids)
        ids = [i for i in ids if i in lets or d.rows[i]["SHAPE"] is None and not extent_set()]
    maps = mappings(field_mapping, [d])
    rows = [(mapped(maps, d, [i]) if maps else values(d, i, d.copied()), None if table else d.rows[i]["SHAPE"]) for i in ids]
    fields = [m.outputField.copy() for m in maps.maps] if maps else kept(d)
    if str(out).lower().endswith(".shp") and not d.flat and not maps:
        # A shapefile does not keep measures up to date, so the ones of now become plain fields.
        more = [n for n in (["Shape_Length"] if d.shape in ("Polyline", "Polygon") else []) + (["Shape_Area"] if d.shape == "Polygon" else []) if not any(f.name.upper() == n.upper() for f in fields)]
        fields += [Field(n, "Double") for n in more]
        rows = [({**row, **{n: d.get(i, n) for n in more}}, g) for i, (row, g) in zip(ids, rows)]
    o = new(out, None if table else d.shape, None if table else d.sr, fields)
    for row, g in rows:
        o.add(row, g)
    if re.search(r"(?i)\.csv$", o.path) and not re.search(r"(?i)\.gdb/|^memory/", o.path):
        # In a folder it is a file, which a script can open.
        o.written = state.file(o.path)
        with open(o.written, "w", newline="", encoding="utf-8") as f:
            csv.writer(f).writerows([[c.name for c in o.fields], *([r[c.name] for c in o.fields] for r in o.rows.values())])
    return Result(o.path)


@tool("management.XYTableToPoint")
def XYTableToPoint(in_table, out_feature_class, x_field, y_field, z_field=None, coordinate_system=None):
    d, ids = find(in_table)
    sr = SpatialReference(coordinate_system or 4326)
    for name in (x_field, y_field, *([z_field] if z_field else [])):
        kind = next((f.type for f in d.all_fields() if f.name.upper() == str(name).upper()), None) if not d.found(str(name)) else d.found(str(name)).type
        if kind in ("String", "Date", "Geometry"):
            raise ExecuteError("ERROR 000308: %s does not hold numbers. %s to be number fields." % (name, "X, Y and Z have" if z_field else "X and Y have"))
    rows, wrong = [], []
    for i in ids:
        x, y = d.get(i, str(x_field)), d.get(i, str(y_field))
        if x is not None and y is not None and sr.type == "Geographic" and max(abs(x), abs(y)) > 400:
            wrong.append(i)
            continue
        rows.append((i, shapely.Point(x, y, *([d.get(i, str(z_field)) or 0] if z_field else [])) if x is not None and y is not None else None))
    if wrong:
        state.say(1, "WARNING 002642: %d rows have coordinates that are not degrees, and were left out: %s" % (len(wrong), ", ".join(map(str, wrong[:10]))))
    out = new(out_feature_class, "Point", sr, kept(d))
    out.high = bool(z_field)
    lets = windowed([{i: g for i, g in rows if g is not None}], sr, [out])[0]
    for i, g in rows:
        if i in lets or g is None and not extent_set():
            out.add(values(d, i, d.copied()), g)
    return Result(out.path)


def ordered(d, ids, sort_field):
    ids = list(ids)
    for name, way in reversed(table_of(sort_field, 2)):
        if str(name).upper() in ("SHAPE", "SHAPE@"):
            raise Unsupported("sorting by location")
        down = str(way or "ASCENDING").upper().startswith("DESC")
        ids.sort(key=lambda i: (d.get(i, name) is not None, d.get(i, name)), reverse=down)
    return ids


@tool("management.CopyFeatures", fixed=GRIDS)
def CopyFeatures(in_features, out_feature_class, config_keyword=None, spatial_grid_1=None, spatial_grid_2=None, spatial_grid_3=None):
    return copied(in_features, out_feature_class)


@tool("management.CopyRows", fixed=STORAGE)
def CopyRows(in_rows, out_table, config_keyword=None):
    return copied(in_rows, out_table, table=True)


@tool("management.Copy", fixed={"data_type": ("FEATURECLASS", "TABLE"), "associated_data": ()})
def Copy(in_data, out_data, data_type=None, associated_data=None):
    d, _ = find(in_data)
    return put(d, out_data) if getattr(d, "raster", False) else copied(d, out_data)


@tool("analysis.Select")
def Select(in_features, out_feature_class, where_clause=None):
    return copied(in_features, out_feature_class, where_clause)


@tool("analysis.TableSelect")
def TableSelect(in_table, out_table, where_clause=None):
    return copied(in_table, out_table, where_clause, table=True)


@tool("conversion.ExportFeatures", fixed={"use_field_alias_as_name": ("FALSE",)})
def ExportFeatures(in_features, out_features, where_clause=None, use_field_alias_as_name="NOT_USE_ALIAS", field_mapping=None, sort_field=None):
    return copied(in_features, out_features, where_clause, field_mapping=field_mapping, order=sort_field)


@tool("conversion.ExportTable", fixed={"use_field_alias_as_name": ("FALSE",)})
def ExportTable(in_table, out_table, where_clause=None, use_field_alias_as_name="NOT_USE_ALIAS", field_mapping=None, sort_field=None):
    return copied(in_table, out_table, where_clause, True, field_mapping, sort_field)


@tool("conversion.FeatureClassToFeatureClass", fixed=STORAGE)
def FeatureClassToFeatureClass(in_features, out_path, out_name, where_clause=None, field_mapping=None, config_keyword=None):
    return copied(in_features, "%s/%s" % (out_path, out_name), where_clause, field_mapping=field_mapping)


@tool("conversion.TableToTable", fixed=STORAGE)
def TableToTable(in_rows, out_path, out_name, where_clause=None, field_mapping=None, config_keyword=None):
    return copied(in_rows, "%s/%s" % (out_path, out_name), where_clause, True, field_mapping)


def into(items, place, table):
    for i, path in several(listed(items), place):
        copied(i, path, table=table)
    return Result(str(place))


@tool("conversion.FeatureClassToGeodatabase")
def FeatureClassToGeodatabase(Input_Features, Output_Geodatabase):
    return into(Input_Features, Output_Geodatabase, False)


@tool("conversion.TableToGeodatabase")
def TableToGeodatabase(Input_Table, Output_Geodatabase):
    return into(Input_Table, Output_Geodatabase, True)


@tool("management.Merge", fixed={"field_match_mode": ("AUTOMATIC", "MANUAL", "MANUAL_EDIT", "USE_FIRST_SCHEMA")})
def Merge(inputs, output, field_mappings=None, add_source="NO_SOURCE_INFO", field_match_mode=None):
    found = [find(i) for i in listed(inputs)]
    first = found[0][0]
    if first.shape and any(d.shape not in (None, first.shape) for d, _ in found):
        raise ExecuteError("ERROR 000366: the inputs have different geometry types")
    maps, fields = mappings(field_mappings, [d for d, _ in found]), {}
    for d, _ in found:
        for f in kept(d):
            fields.setdefault(f.name.upper(), f)
        if str(field_match_mode).upper() == "USE_FIRST_SCHEMA":
            break
    source = flag(add_source, "ADD_SOURCE_INFO", "NO_SOURCE_INFO")
    rows, sr = [], working(first.sr) if first.shape else None
    every = windowed([shapes(d, ids, sr) for d, ids in found], sr, [d for d, _ in found]) if first.shape else [{}] * len(found)
    for (d, ids), g in zip(found, every):
        row = lambda i: mapped(maps, d, [i]) if maps else {k: v for k, v in values(d, i, d.copied()).items() if k.upper() in fields}
        rows += [({**row(i), **({"MERGE_SRC": d.path} if source else {})}, g.get(i)) for i in ids if i in g or not extent_set() or not first.shape]
    out = new(output, first.shape, sr, ([m.outputField.copy() for m in maps.maps] if maps else list(fields.values())) + ([Field("MERGE_SRC", "String")] if source else []))
    for row, g in rows:
        out.add(row, g)
    return Result(out.path)


@tool("management.Append", fixed={k: () for k in ("subtype", "match_fields", "update_geometry", "enforce_domains", "feature_service_mode", "candidate_fields", "skip_options", "truncate_table")})
def Append(inputs, target, schema_type="TEST", field_mapping=None, subtype=None, expression=None, match_fields=None, update_geometry=None, enforce_domains=None, feature_service_mode=None, candidate_fields=None, skip_options=None, truncate_table=None):
    out, _ = edit(target)
    how = choice(schema_type, "TEST", "NO_TEST", "TEST_AND_SKIP")
    test = how != "NO_TEST"
    found = [find(i) for i in listed(inputs)]
    if expression:
        given, found = found, []
        for item, (d, ids) in zip(listed(inputs), given):
            keep = set((layer_of(item) or Layer("", d)).within_query(expression))
            found.append((d, [i for i in ids if i in keep]))
    maps = mappings(field_mapping, [d for d, _ in found]) if not test else None
    for d, ids in found:
        if d.shape != out.shape:
            raise ExecuteError("ERROR 000366: %s and %s have different geometry types" % (d.name, out.name))
        if test and {f.name.upper() for f in d.fields} != {f.name.upper() for f in out.fields}:
            if how == "TEST_AND_SKIP":
                state.say(1, "%s was skipped: its fields do not match those of %s" % (d.name, out.name))
                continue
            raise ExecuteError("ERROR 000466: the fields of %s do not match those of %s" % (d.name, out.name))
        g = inside(d, ids, out.sr) if d.shape else {}
        for i in [i for i in ids if i in g or not extent_set() or not d.shape]:
            row = mapped(maps, d, [i]) if maps else values(d, i, d.copied())
            out.add({k: v for k, v in row.items() if out.has(k)}, g.get(i))
    return Result(out.path)


# --- deleting, naming and creating


def remove_rows(item):
    d, ids = edit(item)
    for i in list(ids):
        del d.rows[i]
    return Result(d.path)


@tool("management.DeleteFeatures")
def DeleteFeatures(in_features): return remove_rows(in_features)


@tool("management.DeleteRows")
def DeleteRows(in_rows): return remove_rows(in_rows)


@tool("management.TruncateTable")
def TruncateTable(in_table): return remove_rows(find(in_table)[0])


@tool("management.Delete")
def Delete(in_data, data_type=None):
    for item in listed(in_data):
        layer = layer_of(item)
        k = "" if isinstance(item, (Layer, Result)) else key(item).lower()
        if layer:
            state.layers.pop(layer.name.lower(), None)
            # Deleting a layer leaves its data, but a name listed from the workspace is the feature class itself,
            # also when the map has a layer of that name.
            if not (layer.listed and k in state.data):
                continue
        for name in [n for n in state.data if n == k or n.startswith(k + "/")]:
            del state.data[name]
        for name in [n for n in state.places if n == k and k != "memory" or n.startswith(k + "/")]:
            del state.places[name]
        path = str(item).replace("\\", "/")
        if os.path.isfile(path):
            os.remove(path)
        elif path.lower().endswith(".gdb"):
            shutil.rmtree(path, ignore_errors=True)
    return Result("true")


@tool("management.Rename")
def Rename(in_data, out_data, data_type=None):
    d, _ = find(in_data)
    if key(out_data).lower() in state.data:
        raise ExecuteError("ERROR 000725: %s already exists" % out_data)
    state.data.pop(d.path.lower())
    d.path = key(out_data)
    state.data[d.path.lower()] = d
    return Result(d.path)


def schema(template):
    return [f.copy() for t in listed(template) for f in find(t)[0].fields] if template else []


@tool("management.CreateFeatureclass", fixed={**GRIDS, "has_m": ("FALSE", "SAME_AS_TEMPLATE"), "oid_type": ("32_BIT", "SAME_AS_TEMPLATE")})
def CreateFeatureclass(out_path, out_name, geometry_type="POLYGON", template=None, has_m="DISABLED", has_z="DISABLED", spatial_reference=None, config_keyword=None, spatial_grid_1=None, spatial_grid_2=None, spatial_grid_3=None, out_alias=None, oid_type=None):
    if str(geometry_type).upper() not in KINDS:
        raise Unsupported("feature classes of type " + str(geometry_type))
    # Inside a feature dataset, a feature class takes its coordinate system.
    dataset = state.places.get(key(out_path).lower())
    sr = dataset or (SpatialReference(spatial_reference) if spatial_reference else SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem else None)
    d = new("%s/%s" % (out_path, out_name), KINDS[str(geometry_type).upper()], sr, schema(template))
    d.fixed, d.alias = bool(sr), out_alias
    if str(has_z).upper() == "SAME_AS_TEMPLATE":
        d.high = any(find(t)[0].hasZ for t in listed(template)) if template else False
    else:
        d.high = flag(has_z, "ENABLED", "DISABLED")
    return Result(d.path)


@tool("management.CreateTable", fixed={**STORAGE, "oid_type": ("32_BIT", "SAME_AS_TEMPLATE")})
def CreateTable(out_path, out_name, template=None, config_keyword=None, out_alias=None, oid_type=None):
    d = new("%s/%s" % (out_path, out_name), None, None, schema(template))
    d.alias = out_alias
    return Result(d.path)


def place(folder, name, sr=None):
    path = re.sub("/+", "/", ("%s/%s" % (folder, name)).replace("\\", "/"))
    state.places[key(path).lower()] = sr
    return Result(path)


GEODATABASE = "geo-toolkit: the files of a geodatabase"


@tool("management.CreateFileGDB")
def CreateFileGDB(out_folder_path, out_name, out_version=None):
    made = place(out_folder_path, out_name if str(out_name).lower().endswith(".gdb") else str(out_name) + ".gdb")
    # Scripts list the files of a geodatabase, to put them in an archive. This one stands for all of them until the
    # page writes the geodatabase itself (src/arcpy/archives.ts).
    try:
        os.makedirs(made[0], exist_ok=True)
        with open(os.path.join(made[0], "gdb"), "w", encoding="ascii") as f:
            f.write(GEODATABASE)
    except OSError:
        pass
    return made


@tool("management.CreateFolder")
def CreateFolder(out_folder_path, out_name):
    made = place(out_folder_path, out_name)
    # Scripts write their own files there too.
    os.makedirs(str(made), exist_ok=True)
    return made


@tool("management.CreateFeatureDataset")
def CreateFeatureDataset(out_dataset_path, out_name, spatial_reference=None):
    return place(out_dataset_path, out_name, SpatialReference(spatial_reference) if spatial_reference else None)


@tool("management.GetCount")
def GetCount(in_rows):
    return Result(str(len(find(in_rows)[1])))


# --- fields


def add_field(d, name, kind, length=None, alias=None, precision=None, scale=None):
    name = str(name)
    if d.flat and len(name) > 10:
        raise ExecuteError("ERROR 000013: a shapefile keeps field names of at most 10 characters, and %s has %d" % (name, len(name)))
    if any(f.name.upper() == name.upper() for f in d.all_fields()):
        state.say(1, "WARNING 000012: the field %s already exists" % name)
        return
    if str(kind).upper() not in TYPES or str(kind).upper() in ("BLOB", "GUID", "GLOBALID"):
        raise Unsupported("fields of type " + str(kind))
    d.fields.append(Field(name, str(kind), length and int(length), alias, precision=int(precision or 0), scale=int(scale or 0)))
    for row in d.rows.values():
        row[name] = None


@tool("management.AddField")
def AddField(in_table, field_name, field_type, field_precision=None, field_scale=None, field_length=None, field_alias=None, field_is_nullable="NULLABLE", field_is_required="NON_REQUIRED", field_domain=None):
    d, _ = edit(in_table)
    add_field(d, field_name, field_type, field_length, field_alias, field_precision, field_scale)
    without_domain(field_name, field_domain)
    return Result(d.path)


def without_domain(name, domain):
    """The geodatabases of a run hold no domains, so whichever one a field is to have is missing."""
    if domain not in (None, "", "#"):
        state.say(1, "The geodatabase has no domain named %s. The field %s was added without it." % (domain, name))


@tool("management.AddFields", fixed={"template": ()})
def AddFields(in_table, field_description=None, template=None):
    d, _ = edit(in_table)
    for row in table_of(field_description, 10):
        name, kind, alias, length, default, domain, precision, scale, *_ = [None if v in ("", "#") else v for v in row]
        if default is not None:
            raise Unsupported("AddFields with a default value")
        add_field(d, name, kind, length, alias, precision, scale)
        without_domain(name, domain)
    return Result(d.path)


def keep_fields(d, names):
    for f in [f for f in d.fields if f.name.upper() not in names]:
        d.fields.remove(f)
        for row in d.rows.values():
            row.pop(f.name)


@tool("management.DeleteField")
def DeleteField(in_table, drop_field, method="DELETE_FIELDS"):
    d, _ = edit(in_table)
    drop = {n.upper() for n in names_of(drop_field)}
    if choice(method, "DELETE_FIELDS", "KEEP_FIELDS") == "KEEP_FIELDS":
        drop = {f.name.upper() for f in d.fields} - drop
    keep_fields(d, {f.name.upper() for f in d.fields} - drop)
    return Result(d.path)


@tool("management.AlterField", fixed={"field_type": (), "field_length": (), "field_is_nullable": ()})
def AlterField(in_table, field, new_field_name=None, new_field_alias=None, field_type=None, field_length=None, field_is_nullable=None, clear_field_alias="DO_NOT_CLEAR"):
    d, _ = edit(in_table)
    f = d.field(field)
    if new_field_name and new_field_name != f.name:
        if any(o is not f and o.name.upper() == new_field_name.upper() for o in d.all_fields()):
            raise ExecuteError("The field %s already exists" % new_field_name)
        plain = f.aliasName == f.name
        for row in d.rows.values():
            row[new_field_name] = row.pop(f.name)
        f.name = f.baseName = new_field_name
        f.aliasName = new_field_name if plain else f.aliasName
    if new_field_alias:
        f.aliasName = new_field_alias
    elif flag(clear_field_alias, "CLEAR_ALIAS", "DO_NOT_CLEAR"):
        f.aliasName = f.name
    return Result(d.path)


ARCADE = {"abs": "abs", "min": "min", "max": "max", "ceil": "math.ceil", "floor": "math.floor", "sqrt": "math.sqrt"}


def from_arcade(text):
    """A sum of fields in Arcade as Python. None for the rest of the language."""
    wrong = []

    def part(m):
        name = m[1] or m[2] or m[3]
        if name:
            return "!%s!" % name
        if m[0][0] in "\"'":
            return m[0]
        if m[0].lower() not in ARCADE:
            wrong.append(m[0])
        return ARCADE.get(m[0].lower(), "")
    out = re.sub(r"""\"[^"\\]*"|'[^'\\]*'|\$feature(?:\.([A-Za-z_]\w*)|\[\s*(?:"([^"]+)"|'([^']+)')\s*\])|\$\w+|[A-Za-z_]\w*|//|/\*|&&|\|\||[{};%\[\]`!?=]""", part, re.sub(r";$", "", text.strip()))
    return None if wrong else out


def calculate(d, ids, field, expression, kind, code, field_type="TEXT"):
    text = str(expression)
    kind = choice(kind, "PYTHON3", ("PYTHON3", "PYTHON"), ("PYTHON3", "PYTHON_9.3"), ("VB", "VBSCRIPT"), "ARCADE", "SQL")
    arcade = kind == "ARCADE"
    if arcade:
        text = from_arcade(text) if not code else None
    if text is None or kind == "SQL" or kind == "VB" and code:
        raise Unsupported("CalculateField in %s" % kind + (" beyond sums of fields" if arcade else ""))
    if kind == "VB":
        worked_out = vb(text)
    if not d.found(field) and not any(f.name.upper() == str(field).upper() for f in d.all_fields()):
        if d.view:
            raise Unsupported("changing a layer with " + d.view)
        add_field(d, field, field_type)
    f = d.field(str(field))
    if kind == "VB":
        for i in ids:
            v = worked_out(lambda n: d.get(i, n))
            d.put(i, f.name, as_text(v) if f.type == "String" and v is not None else v)
        return
    space = {"math": math, "datetime": datetime, "random": random, "time": time, "re": re}
    exec(compile(code or "", "the code block", "exec"), space)
    names = []

    def part(m):
        names.append(m[1])
        return "_v[%d]" % (len(names) - 1)
    run = compile(re.sub(r"!([^!\s][^!]*?)!", part, text).strip(), "the expression", "eval")
    # Arcade counts an empty number as 0 and an empty text as no text.
    empty = {n: "" if any(o.name.upper() == n.upper() and o.type == "String" for o in d.all_fields()) else 0 for n in names} if arcade else {}
    for i in ids:
        values = [measured(d, i, n) for n in names]
        d.put(i, f.name, eval(run, space, {"_v": [empty.get(n) if v is None else v for n, v in zip(names, values)]}))


def measured(d, i, name):
    """The value of !name!: a field, !shape!, or a measure of the shape such as !shape.area@hectares!."""
    low = name.lower()
    if low in ("shape", "shape@"):
        return d.get(i, "SHAPE@")
    m = re.fullmatch(r"shape[.@](length|area)(?:@(\w+))?", low)
    if not m:
        if "@" in low:
            raise Unsupported("the measure !%s!" % name)
        g = d.get(i, "SHAPE@") if low.startswith("shape.") else None
        return getattr(g, name[6:]) if g is not None else d.get(i, name)
    v = d.get(i, "SHAPE@" + m[1].upper())
    if m[2]:
        if d.sr and d.sr.type == "Geographic":
            raise ExecuteError("!%s! needs projected data. Project the layer first." % name)
        k = d.sr.metersPerUnit if d.sr else 1
        v = v * k / unit(m[2], UNITS) if m[1] == "length" else v * k * k / unit(m[2], AREAS)
    return v


@tool("management.CalculateField", fixed={"enforce_domains": ("FALSE", "NO_ENFORCE_DOMAINS")})
def CalculateField(in_table, field, expression, expression_type="PYTHON3", code_block="", field_type="TEXT", enforce_domains=None):
    d, ids = edit(in_table, True)
    calculate(d, ids, field, expression, expression_type, code_block, field_type)
    return Result(d.path)


@tool("management.CalculateFields", fixed={"enforce_domains": ("FALSE", "NO_ENFORCE_DOMAINS")})
def CalculateFields(in_table, expression_type, fields, code_block="", enforce_domains=None):
    d, ids = edit(in_table)
    for name, expression, clause in table_of(fields, 3):
        keep = set(Layer("", d).within_query(clause)) if clause else None
        calculate(d, [i for i in ids if keep is None or i in keep], name, expression, expression_type, code_block)
    return Result(d.path)


# --- geometry in fields


def ends(line):
    parts = shapely.get_parts(line)
    return parts[0].coords[0], parts[-1].coords[-1]


def bearing(line):
    (ax, ay, *_), (bx, by, *_) = ends(line)
    return math.degrees(math.atan2(bx - ax, by - ay)) % 360


PROPERTIES = {
    "CENTROID_X": lambda s: s.centroid.x, "CENTROID_Y": lambda s: s.centroid.y, "INSIDE_X": lambda s: centre(s).x, "INSIDE_Y": lambda s: centre(s).y, "POINT_X": lambda s: s.x, "POINT_Y": lambda s: s.y,
    "EXTENT_MIN_X": lambda s: s.bounds[0], "EXTENT_MIN_Y": lambda s: s.bounds[1], "EXTENT_MAX_X": lambda s: s.bounds[2], "EXTENT_MAX_Y": lambda s: s.bounds[3],
    "LINE_START_X": lambda s: ends(s)[0][0], "LINE_START_Y": lambda s: ends(s)[0][1], "LINE_END_X": lambda s: ends(s)[1][0], "LINE_END_Y": lambda s: ends(s)[1][1], "LINE_BEARING": bearing,
    "PART_COUNT": lambda s: len(shapely.get_parts(s)), "POINT_COUNT": lambda s: int(shapely.get_num_coordinates(s)), "HOLE_COUNT": lambda s: sum(len(p.interiors) for p in shapely.get_parts(s)),
}
NEEDS = {"AREA": ("Polygon",), "AREA_GEODESIC": ("Polygon",), "PERIMETER_LENGTH": ("Polygon",), "PERIMETER_LENGTH_GEODESIC": ("Polygon",), "HOLE_COUNT": ("Polygon",),
         "LENGTH": ("Polyline",), "LENGTH_GEODESIC": ("Polyline",), "POINT_X": ("Point",), "POINT_Y": ("Point",),
         **{n: ("Polyline",) for n in ("LINE_BEARING", "LINE_START_X", "LINE_START_Y", "LINE_END_X", "LINE_END_Y")}}


def geometry_fields(d, ids, wanted, length_unit, area_unit, coordinate_system):
    sr = SpatialReference(coordinate_system) if coordinate_system else d.sr
    for name, what in wanted:
        what = str(what).upper()
        if what not in PROPERTIES and what not in NEEDS:
            raise Unsupported("the geometry property " + what)
        if d.shape not in NEEDS.get(what, (d.shape,)):
            raise ExecuteError("%s is not a property of %s features" % (what, d.shape))
        if not d.found(name):
            add_field(d, name, "LONG" if what.endswith("_COUNT") else "DOUBLE")
        f = d.field(name)
        for i in ids:
            g = d.get(i, "SHAPE@", sr)
            if g is None:
                continue
            method, own = "GEODESIC" if what.endswith("_GEODESIC") else "PLANAR", sr.metersPerUnit
            if what.startswith("AREA"):
                v = g.getArea(method, area_unit) if area_unit else g.shape.area if method == "PLANAR" else g.getArea(method) / own ** 2
            elif what.startswith(("LENGTH", "PERIMETER")):
                v = g.getLength(method, length_unit) if length_unit else g.shape.length if method == "PLANAR" else g.getLength(method) / own
            else:
                v = PROPERTIES[what](g.shape)
            d.rows[i][f.name] = f.check(v)


@tool("management.CalculateGeometryAttributes", fixed={"coordinate_format": ("SAME_AS_INPUT",)})
def CalculateGeometryAttributes(in_features, geometry_property, length_unit=None, area_unit=None, coordinate_system=None, coordinate_format=None):
    d, ids = edit(in_features)
    geometry_fields(d, ids, table_of(geometry_property, 2), length_unit, area_unit, coordinate_system)
    return Result(d.path)


ADDED = {
    "AREA": [("POLY_AREA", "AREA")], "AREA_GEODESIC": [("AREA_GEO", "AREA_GEODESIC")], "CENTROID": [("CENTROID_X", "CENTROID_X"), ("CENTROID_Y", "CENTROID_Y")],
    "CENTROID_INSIDE": [("INSIDE_X", "INSIDE_X"), ("INSIDE_Y", "INSIDE_Y")], "EXTENT": [("EXT_MIN_X", "EXTENT_MIN_X"), ("EXT_MIN_Y", "EXTENT_MIN_Y"), ("EXT_MAX_X", "EXTENT_MAX_X"), ("EXT_MAX_Y", "EXTENT_MAX_Y")],
    "LENGTH": [("LENGTH", "LENGTH")], "LENGTH_GEODESIC": [("LENGTH_GEO", "LENGTH_GEODESIC")], "LINE_BEARING": [("BEARING", "LINE_BEARING")], "PART_COUNT": [("PART_COUNT", "PART_COUNT")],
    "PERIMETER_LENGTH": [("PERIMETER", "PERIMETER_LENGTH")], "PERIMETER_LENGTH_GEODESIC": [("PERIM_GEO", "PERIMETER_LENGTH_GEODESIC")], "POINT_COUNT": [("PNT_COUNT", "POINT_COUNT")],
    "POINT_X_Y_Z_M": [("POINT_X", "POINT_X"), ("POINT_Y", "POINT_Y")],
}


@tool("management.AddGeometryAttributes")
def AddGeometryAttributes(Input_Features, Geometry_Properties, Length_Unit=None, Area_Unit=None, Coordinate_System=None):
    d, ids = edit(Input_Features)
    for name in listed(Geometry_Properties):
        if str(name).upper() not in ADDED:
            raise Unsupported("the geometry property " + str(name))
        geometry_fields(d, ids, ADDED[str(name).upper()], Length_Unit, Area_Unit, Coordinate_System)
    return Result(d.path)


@tool("management.AddXY")
def AddXY(in_features):
    d, _ = edit(in_features)
    geometry_fields(d, list(d.rows), [("POINT_X", "POINT_X"), ("POINT_Y", "POINT_Y")], None, None, None)
    return Result(d.path)


# --- making features from features


@tool("management.Project", fixed={"preserve_shape": ("FALSE",), "max_deviation": (), "vertical": ("FALSE",)})
def Project(in_dataset, out_dataset, out_coor_system, transform_method=None, in_coor_system=None, preserve_shape="NO_PRESERVE_SHAPE", max_deviation=None, vertical="NO_VERTICAL"):
    d, ids = find(in_dataset)
    source = d.sr if d.sr and d.sr.crs else SpatialReference(in_coor_system) if in_coor_system else None
    if not source:
        raise ExecuteError("The input has no coordinate system.")
    if transform_method:
        state.say(1, "The transformation %s is chosen here by PROJ, not by name." % transform_method)
    sr = SpatialReference(out_coor_system)
    rows = [(values(d, i, d.copied()), d.rows[i]["SHAPE"]) for i in ids]
    out = new(out_dataset, d.shape, sr, kept(d))
    out.fixed = True
    for row, g in rows:
        out.add(row, g and _to(g, source, sr.crs))
    return Result(out.path)


@tool("management.DefineProjection")
def DefineProjection(in_dataset, coor_system):
    edit(in_dataset)[0].sr = SpatialReference(coor_system)
    return Result(str(in_dataset))


@tool("management.Dissolve")
def Dissolve(in_features, out_feature_class, dissolve_field=None, statistics_fields=None, multi_part="MULTI_PART", unsplit_lines="DISSOLVE_LINES", concatenation_separator=""):
    return dissolved(in_features, out_feature_class, dissolve_field, statistics_fields, multi_part, unsplit_lines, concatenation_separator)


@tool("management.UnsplitLine")
def UnsplitLine(in_features, out_feature_class, dissolve_field=None, statistics_fields=None, concatenation_separator=""):
    if find(in_features)[0].shape != "Polyline":
        raise ExecuteError("ERROR 000366: Unsplit Line takes lines")
    return dissolved(in_features, out_feature_class, dissolve_field, statistics_fields, "SINGLE_PART", "UNSPLIT_LINES", concatenation_separator)


@tool("analysis.PairwiseDissolve", fixed={"out_lineage_table": (), "precision": ()})
def PairwiseDissolve(in_features, out_feature_class, dissolve_field=None, statistics_fields=None, multi_part="MULTI_PART", concatenation_separator="", out_lineage_table=None, precision=None):
    if statistics_fields and not flag(multi_part, "MULTI_PART", "SINGLE_PART"):
        raise Unsupported("PairwiseDissolve to single parts with statistics")
    return dissolved(in_features, out_feature_class, dissolve_field, statistics_fields, multi_part, "DISSOLVE_LINES", concatenation_separator)


def chains(d, ids):
    """Lines grouped by those that become one: they meet end to end, with no third line there."""
    ends, leads = {}, {i: i for i in ids}

    def lead(i):
        while leads[i] != i:
            i = leads[i]
        return i
    for i in ids:
        g = d.rows[i]["SHAPE"]
        merged = None if g is None else shapely.line_merge(g)
        for part in shapely.get_parts(merged) if merged is not None else ():
            for at in (part.coords[0], part.coords[-1]):
                ends.setdefault(at[:2], []).append(i)
    for here in ends.values():
        if len(here) == 2:
            leads[lead(here[0])] = lead(here[1])
    groups = {}
    for i in ids:
        groups.setdefault(lead(i), []).append(i)
    return list(groups.values())


def dissolved(in_features, out_feature_class, dissolve_field, statistics, multi_part, unsplit, separator):
    d, ids = find(in_features)
    multi = flag(multi_part, "MULTI_PART", "SINGLE_PART")
    unsplit = flag(unsplit, "UNSPLIT_LINES", "DISSOLVE_LINES") and d.shape == "Polyline"
    lets = inside(d, ids)
    ids = [i for i in ids if i in lets or not extent_set()]
    fields, rows = summarise(d, ids, names_of(dissolve_field), statistics, separator)
    kind = d.shape if DIMENSION[d.shape] else "Multipoint" if multi else "Point"
    out = new(out_feature_class, kind, d.sr, fields)
    if unsplit and statistics:
        # Each line that comes out has the statistics of the lines it is made of.
        rows = [each for _, members in rows for chain in chains(d, members) for each in summarise(d, chain, names_of(dissolve_field), statistics, separator)[1]]
    for row, members in rows:
        g = [d.rows[i]["SHAPE"] for i in members if d.rows[i]["SHAPE"] is not None]
        if unsplit:
            # Only lines that meet end to end, with no third line there, become one.
            g = shapely.line_merge(shapely.multilinestrings([p for s in g for p in shapely.get_parts(s)])) if g else None
        else:
            g = only(shapely.union_all(g), DIMENSION[d.shape])
        for part in [] if g is None else [g] if multi and not unsplit else shapely.get_parts(g):
            out.add(row, part)
    return Result(out.path)


def with_source(d):
    return [f for f in kept(d) if f.name.upper() != "ORIG_FID"] + [Field("ORIG_FID", "Integer")]


@tool("management.MultipartToSinglepart")
def MultipartToSinglepart(in_features, out_feature_class):
    d, ids = find(in_features)
    out = new(out_feature_class, "Point" if d.shape == "Multipoint" else d.shape, d.sr, with_source(d))
    for i, g in inside(d, ids).items():
        for part in shapely.get_parts(g):
            out.add({**values(d, i, d.copied()), "ORIG_FID": i}, part)
    return Result(out.path)


@tool("management.FeatureToPoint")
def FeatureToPoint(in_features, out_feature_class, point_location="CENTROID"):
    d, ids = find(in_features)
    within = flag(point_location, "INSIDE", "CENTROID")
    out = new(out_feature_class, "Point", d.sr, with_source(d))
    for i, g in inside(d, ids).items():
        out.add({**values(d, i, d.copied()), "ORIG_FID": i}, (centre(g) if d.shape == "Polygon" else label(g)) if within else g.centroid)
    return Result(out.path)


def circle(g):
    r = float(shapely.minimum_bounding_radius(g))
    return shapely.minimum_bounding_circle(g).centroid.buffer(r, 64) if r else None


def about(g, kind):
    """The width, length and direction of a bounding polygon, in the order of the MBG_ fields."""
    at = shapely.get_coordinates(g.exterior)[:-1]
    if kind == "CIRCLE":
        return [2 * float(shapely.minimum_bounding_radius(g))]
    clockwise = lambda a, b: math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) % 180
    if kind == "CONVEX_HULL":  # the closest and the farthest two corners
        shortest, longest, ends = math.inf, -1.0, None
        for i in range(len(at) - 1):
            away = [math.hypot(x - at[i][0], y - at[i][1]) for x, y in at[i + 1:]]
            shortest = min(shortest, *away)
            if max(away) > longest:
                longest = max(away)
                ends = at[i], at[i + 1 + away.index(longest)]
        return [shortest, longest, *(float(v) for p in ends for v in p), clockwise(*ends)]
    sides = sorted(((math.dist(a, b), clockwise(a, b)) for a, b in zip(at[:2], at[1:3])))
    return [sides[0][0], sides[1][0]] + ([sides[1][1]] if kind != "ENVELOPE" else [])


def narrow(g):
    """The rectangle of the least width: one of its sides lies along an edge of the hull."""
    hull = g.convex_hull
    if shapely.get_dimensions(hull) != 2:
        return None
    at = shapely.get_coordinates(hull.exterior)
    best = None
    for (x, y), (u, v) in zip(at, at[1:]):
        turn = math.atan2(v - y, u - x)
        box = rotate(hull, -turn, (x, y), use_radians=True).bounds
        width = min(box[2] - box[0], box[3] - box[1])
        if best is None or width < best[0] - 1e-9:
            best = width, rotate(shapely.box(*box), turn, (x, y), use_radians=True)
    return best[1]


@tool("management.MinimumBoundingGeometry")
def MinimumBoundingGeometry(in_features, out_feature_class, geometry_type="RECTANGLE_BY_AREA", group_option="NONE", group_field=None, mbg_fields_option="NO_MBG_FIELDS"):
    d, ids = find(in_features)
    shape = {"ENVELOPE": lambda g: g.envelope, "CONVEX_HULL": lambda g: g.convex_hull, "RECTANGLE_BY_AREA": shapely.oriented_envelope, "RECTANGLE_BY_WIDTH": narrow, "CIRCLE": circle}.get(str(geometry_type).upper())
    if not shape:
        raise Unsupported("MinimumBoundingGeometry with " + str(geometry_type))
    group = choice(group_option, "NONE", "ALL", "LIST")
    if group == "NONE" and d.shape == "Point":  # a point has no shape round it: ArcGIS does not offer None for points
        group = "ALL"
    by, groups = names_of(group_field) if group == "LIST" else [], {}
    measured = flag(mbg_fields_option, "MBG_FIELDS", "NO_MBG_FIELDS")
    kind = str(geometry_type).upper()
    more = ([] if not measured else ["MBG_Diameter"] if kind == "CIRCLE" else ["MBG_Width", "MBG_Length"] + (["MBG_APodX1", "MBG_APodY1", "MBG_APodX2", "MBG_APodY2"] if kind == "CONVEX_HULL" else []) + (["MBG_Orientation"] if kind != "ENVELOPE" else []))
    out = new(out_feature_class, "Polygon", d.sr, (with_source(d) if group == "NONE" else [d.field(n).copy() for n in by]) + [Field(n, "Double") for n in more])
    for i, g in inside(d, ids).items():
        groups.setdefault(i if group == "NONE" else tuple(d.get(i, n) for n in by), []).append(g)
    for k, members in groups.items():
        g = only(shape(shapely.union_all(members)), 2)
        if g is None:
            state.say(1, "A shape without area has no bounding polygon here and is left out.")
            continue
        out.add({**({**values(d, k, d.copied()), "ORIG_FID": k} if group == "NONE" else dict(zip(by, k))), **(dict(zip(more, about(g, kind))) if measured else {})}, g)
    return Result(out.path)


@tool("management.RepairGeometry", fixed={"validation_method": ("ESRI", "OGC")})
def RepairGeometry(in_features, delete_null="DELETE_NULL", validation_method="ESRI"):
    d, ids = edit(in_features)
    drop = flag(delete_null, "DELETE_NULL", "KEEP_NULL")
    for i in list(ids):
        g = d.rows[i]["SHAPE"]
        fixed = g if g is None or g.is_valid else only(shapely.make_valid(g), DIMENSION[d.shape])
        if fixed is None and drop:
            del d.rows[i]
        else:
            d.rows[i]["SHAPE"] = fixed
    return Result(d.path)


@tool("management.Sort", fixed={"spatial_sort_method": ("UR",)})
def Sort(in_dataset, out_dataset, sort_field, spatial_sort_method=None):
    return copied(in_dataset, out_dataset, order=sort_field)


def of_shape(d, name):
    """Shape_Length or Shape_Area as a field of its own, if that is what a name says."""
    return None if d.found(name) else next((Field(f.name, "Double") for f in d.all_fields() if f.name.upper() == str(name).upper() in ("SHAPE_LENGTH", "SHAPE_AREA")), None)


@tool("management.JoinField", fixed={"fm_option": ("NOT_USE_FM", "FALSE"), "field_mapping": (), "index_join_fields": ("NO_INDEXES", "NEW_INDEXES", "REPLACE_INDEXES")})
def JoinField(in_data, in_field, join_table, join_field, fields=None, fm_option=None, field_mapping=None, index_join_fields=None):
    d, _ = edit(in_data)
    e, other = find(join_table)
    at = {}
    for j in other:
        at.setdefault(e.get(j, join_field), j)
    matched = {i: at.get(v) if (v := d.get(i, in_field)) is not None else None for i in d.rows}
    kept = {f.name.upper() for f in d.all_fields()}
    for f in [of_shape(e, n) or e.field(n) for n in names_of(fields)] if fields else list(e.fields):
        name, n = f.name, 0
        while name.upper() in kept or d.has(name):
            n += 1
            name = "%s_%d" % (f.name, n)
        taken = {i: e.get(j, f.name) if j is not None else None for i, j in matched.items()}
        d.fields.append(f.copy(name))
        for i, v in taken.items():
            d.rows[i][name] = v
    return Result(d.path)


@tool("management.SplitLineAtPoint")
def SplitLineAtPoint(in_features, point_features, out_feature_class, search_radius=None):
    # The search radius says which points count, so arcpy.env.XYTolerance has no say in that.
    ((d, _, a), (e, _, b)), sr = overlay_inputs([in_features, point_features], 0)
    if d.shape != "Polyline" or DIMENSION[e.shape]:
        raise ExecuteError("Split Line At Point takes lines and points.")
    r = length_of(search_radius, sr) if search_radius else None
    points = [p for g in b.values() for p in shapely.get_parts(g)]
    tree = shapely.STRtree(points) if points else None
    out = new(out_feature_class, "Polyline", sr, [f for f in kept(d) if f.name.upper() not in ("ORIG_FID", "ORIG_SEQ")] + [Field("ORIG_FID", "Integer"), Field("ORIG_SEQ", "Integer")])
    for i, g in a.items():
        row, seq = {**values(d, i, d.copied()), "ORIG_FID": i}, 0
        # Without a radius only the nearest point splits the line.
        near = [] if tree is None else tree.query_nearest(g, all_matches=False) if r is None else tree.query(g, predicate="dwithin", distance=r)
        for line in shapely.get_parts(g):
            at = sorted({round(line.project(points[k]), 6) for k in near if r is None and line.distance(points[k]) <= g.distance(points[k]) or r is not None and line.distance(points[k]) <= r})
            at = [0.0] + [x for x in at if 1e-6 < x < line.length - 1e-6] + [line.length]
            for s, t in zip(at, at[1:]):
                seq += 1
                out.add({**row, "ORIG_SEQ": seq}, substring(line, s, t))
    return Result(out.path)


# --- what a run has no use for


@tool("management.ClearWorkspaceCache")
def ClearWorkspaceCache(in_data=None):
    return Result(True)  # there are no connections to close


@skipped("management.ApplySymbologyFromLayer", "a run has no map to colour.")
def ApplySymbologyFromLayer(in_layer, in_symbology_layer, symbology_fields=None, update_symbology="DEFAULT"): pass


@skipped("management.SaveToLayerFile", "no layer file was written, as none are made here.")
def SaveToLayerFile(in_layer, out_layer, is_relative_path=None, version=None): pass
