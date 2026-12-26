"""Tables as NumPy arrays and back: arcpy.da.FeatureClassToNumPyArray and its like."""
import re

import numpy as np
import shapely

from .core import edit, find, known, new
from .data import Field, Layer, SpatialReference
from .state import ExecuteError, Unsupported, state

NUMBERS = {"OID": "<i4", "Integer": "<i4", "SmallInteger": "<i2", "BigInteger": "<i8", "Double": "<f8", "Single": "<f4"}
PAIRS = ("SHAPE", "SHAPE@XY", "SHAPE@TRUECENTROID")
MEASURES = ("SHAPE@X", "SHAPE@Y", "SHAPE@Z", "SHAPE@M", "SHAPE@AREA", "SHAPE@LENGTH")
TEXTS = ("SHAPE@WKT",)


def _names(d, asked):
    if asked in ("*", ["*"], ("*",)):
        return [f.name for f in d.all_fields()]
    return [n.strip() for n in asked.split(";")] if isinstance(asked, str) else [str(n) for n in asked]


def _column(d, name):
    """What NumPy keeps a field as: a type, and for a place its two numbers."""
    low = name.upper()
    if low in PAIRS:
        return "<f8", (2,)
    if low in MEASURES:
        return ("<f8",)
    if low == "OID@":
        return ("<i4",)
    if low in TEXTS:
        return ("U",)
    if "@" in low:
        raise Unsupported("an array with the field " + name)
    f = d.found(name) or next((f for f in d.all_fields() if f.name.upper() == low), None)
    if f is None:
        raise RuntimeError("A column was specified that does not exist: %s" % name)
    return ("<M8[us]",) if f.type == "Date" else (NUMBERS[f.type],) if f.type in NUMBERS else ("<U%d" % max(f.length or 1, 1),)


def _vertices(d, i, sr):
    """The points of a feature, in the order a script gets them from it."""
    shape = d.get(i, "SHAPE@", sr)
    return [] if shape is None else [(p.X, p.Y, p.Z) for p in shape._points()]


def _table(name, in_table, field_names, where_clause, sr, explode, skip_nulls, null_value):
    state.calls.append("da." + name)
    d, ids = find(in_table)
    if where_clause:
        keep = set(Layer("", d).within_query(where_clause))
        ids = [i for i in ids if i in keep]
    names, sr = _names(d, field_names), SpatialReference(sr) if sr else None
    columns = [_column(d, n) for n in names]
    instead = {k.upper(): v for k, v in null_value.items()} if isinstance(null_value, dict) else null_value
    rows = []
    for i in ids:
        for at in _vertices(d, i, sr) if explode else [None]:
            row, empty = [], False
            for n, kind in zip(names, columns):
                low = n.upper()
                v = at[:2] if at and low in PAIRS else at["XYZ".index(low[-1])] if at and low in MEASURES[:3] else d.get(i, n, sr)
                if v is None and null_value is not None:
                    v = instead.get(low) if isinstance(instead, dict) else instead
                if v is None:
                    empty = True
                    if kind[0][1] == "i" and not skip_nulls:
                        raise TypeError("int() argument must be a string, a bytes-like object or a real number, not 'NoneType' (the field %s has a null, which a whole number in an array cannot be: use skip_nulls or null_value)" % n)
                    v = 0 if kind[0][1] == "i" else (np.nan, np.nan) if len(kind) > 1 else np.nan if kind[0][1] == "f" else np.datetime64("NaT") if kind[0][1] == "M" else "None"
                row.append(v)
            if empty and skip_nulls:
                if callable(skip_nulls):
                    skip_nulls(i)
                continue
            rows.append(tuple(row))
    # A text that has no length of its own is as long as the longest.
    kinds = [("<U%d" % max([len(r[n]) for r in rows] or [1]),) if k == ("U",) else k for n, k in enumerate(columns)]
    return np.array(rows, dtype=[(n, *k) for n, k in zip(names, kinds)])


def FeatureClassToNumPyArray(in_table, field_names, where_clause=None, spatial_reference=None, explode_to_points=False, skip_nulls=False, null_value=None):
    return _table("FeatureClassToNumPyArray", in_table, field_names, where_clause, spatial_reference, explode_to_points, skip_nulls, null_value)


def TableToNumPyArray(in_table, field_names, where_clause=None, skip_nulls=False, null_value=None):
    return _table("TableToNumPyArray", in_table, field_names, where_clause, None, False, skip_nulls, null_value)


def _field(name, kind):
    """The field for a column of an array."""
    low = {"i1": "SHORT", "i2": "SHORT", "u1": "SHORT", "b1": "SHORT", "i4": "LONG", "u2": "LONG", "i8": "BIGINTEGER", "u4": "BIGINTEGER", "f2": "FLOAT", "f4": "FLOAT", "f8": "DOUBLE"}.get(kind.str[1:])
    name = re.sub(r"\W", "_", name, flags=re.A)
    if low:
        return Field(name, low)
    if kind.kind in "SU":
        return Field(name, "TEXT", max(kind.itemsize // (4 if kind.kind == "U" else 1), 1))
    if kind.kind == "M":
        return Field(name, "DATE")
    raise ExecuteError("The column %s of the array has a type a table has no field for (%s)." % (name, kind))


def _plain(v):
    v = v.item() if hasattr(v, "item") else v
    return v.decode("utf-8", "replace") if isinstance(v, bytes) else None if v is not v else int(v) if isinstance(v, bool) else v


def _written(name, in_array, out_table, shape_fields=(), sr=None):
    state.calls.append("da." + name)
    if getattr(in_array, "dtype", None) is None or in_array.dtype.names is None:
        raise RuntimeError("%s needs a structured array, with a name and a type for each column." % name)
    if known(out_table):
        raise RuntimeError("%s already exists, and %s does not write over a table." % (out_table, name))
    every = in_array.dtype
    if shape_fields:
        at = [n for n in every.names if n.upper() in [s.upper() for s in shape_fields]]
        if len(at) != len(shape_fields) or len(at) > 1 and len(at) != 2:
            raise Unsupported("points with the fields " + ", ".join(shape_fields)) if len(at) == len(shape_fields) else ExecuteError("The array has no column %s." % ", ".join(shape_fields))
    else:
        at = []
    names = [n for n in every.names if n not in at and n.upper() not in ("OBJECTID", "OID@", "FID")]
    d = new(out_table, "Point" if at else None, sr, [_field(n, every[n]) for n in names])
    for row in in_array.ravel():
        # Columns are matched by their place: two names can come out the same but for a letter's case.
        i = d.add({f.name: _plain(row[n]) for f, n in zip(d.fields, names)})
        if at:
            x, y = map(float, row[at[0]][:2] if len(at) == 1 else [row[next(n for n in at if n.upper() == s.upper())] for s in shape_fields])
            d.rows[i]["SHAPE"] = None if x != x or y != y else shapely.Point(x, y)


def NumPyArrayToTable(in_array, out_table):
    _written("NumPyArrayToTable", in_array, out_table)


def NumPyArrayToFeatureClass(in_array, out_table, shape_fields, spatial_reference=None):
    _written("NumPyArrayToFeatureClass", in_array, out_table, [shape_fields] if isinstance(shape_fields, str) else list(shape_fields), SpatialReference(spatial_reference) if spatial_reference else None)


def ExtendTable(in_table, table_match_field, in_array, array_match_field, append_only=True):
    """Joins the columns of an array to a table, by a field of each."""
    state.calls.append("da.ExtendTable")
    d, _ = edit(in_table)
    names = [n for n in in_array.dtype.names if n.upper() != array_match_field.upper()]
    match = next(n for n in in_array.dtype.names if n.upper() == array_match_field.upper())
    for n in names:
        f = _field(n, in_array.dtype[n])
        if d.has(f.name) and append_only:
            raise RuntimeError("The table has a field %s already." % f.name)
        if not d.has(f.name):
            d.fields.append(f)
            for row in d.rows.values():
                row[f.name] = None
    by = {_plain(row[match]): row for row in in_array.ravel()}
    for i in d.rows:
        row = by.get(d.get(i, table_match_field))
        for n in names if row is not None else ():
            d.put(i, _field(n, in_array.dtype[n]).name, _plain(row[n]))
