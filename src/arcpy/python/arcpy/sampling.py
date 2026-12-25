"""Rasters read where zones and points are: Tabulate Area and the tools that put cell values on points."""
import re

import numpy as np
import shapely

from . import core as T
from .core import tool
from .data import Field
from .management import copied
from .raster import *  # noqa: F403
from .spatial import zone_grid, zones_on
from .state import ExecuteError


def _named(names, name):
    """A field name that is not taken yet, and takes it."""
    base = name = re.sub(r"\W", "_", str(name), flags=re.A) or "F"
    if name[0].isdigit():
        base = name = "F" + name
    k = 0
    while name.upper() in names:
        k += 1
        name = "%s_%d" % (base, k)
    names.add(name.upper())
    return name


@tool("sa.TabulateArea")
def TabulateArea(in_zone_data, zone_field, in_class_data, class_field, out_table, processing_cell_size=None, classes_as_rows="CLASSES_AS_FIELDS"):
    zr, cr = ras(in_zone_data, False), ras(in_class_data, False)
    if cr is not None:
        f = zone_grid(in_zone_data, cr, processing_cell_size)
    elif zr is not None:
        f = zone_grid(in_class_data, zr, processing_cell_size)
    else:
        _, g, sr = features(in_zone_data)
        f = plan(g, processing_cell_size, sr)
    zones, zone = zones_on(in_zone_data, zone_field, f)
    classes, kind = zones_on(in_class_data, class_field, f)
    seen = ~np.isnan(masked(np.zeros((f.rows, f.cols)), f)).ravel()
    # Which class each cell has. Features that share cells go on further layers.
    layers = []
    for k, at in enumerate(classes.values()):
        layer = next((x for x in layers if (x[at] < 0).all()), None)
        if layer is None:
            layers.append(layer := np.full(f.rows * f.cols, -1, np.int32))
        layer[at] = k
    counts = {}
    for z, at in zones.items():
        at = at[seen[at]]
        n = sum((np.bincount(x[at][x[at] >= 0], minlength=len(classes)) for x in layers), np.zeros(len(classes), np.int64))
        if n.any():
            counts[z] = n
    if len(counts) < len(zones):
        note("TabulateArea: some zones hold no cell of a class and are left out.")
    names, cell = {"OBJECTID", zone.name.upper()}, f.cx * f.cy
    if agreed(classes_as_rows, "CLASSES_AS_ROWS"):
        kind = kind.copy(_named(names, kind.name))
        out = T.new(out_table, None, None, [zone, kind, Field(_named(names, "COUNT"), "Double"), Field(_named(names, "AREA"), "Double")])
        for z, n in counts.items():
            for c, k in zip(classes, n):
                if k:
                    out.add(dict(zip([x.name for x in out.fields], (z, c, float(k), k * cell))))
        return T.Result(out.path)
    if len(classes) > 2000:
        raise ExecuteError("There are %d classes, too many for a field each. Tick Classes as rows in output table." % len(classes))
    fields = [Field(_named(names, c if kind.type == "String" else "%s_%s" % (kind.name.upper(), c)), "Double", alias=str(c) if kind.type == "String" else None) for c in classes]
    out = T.new(out_table, None, None, [zone] + fields)
    for z, n in counts.items():
        out.add({zone.name: z, **{x.name: k * cell for x, k in zip(fields, n)}})
    return T.Result(out.path)


# --- cell values on points


def _points(item, r):
    """Points as places in the system of a raster."""
    d, g = placed(item, r.sr)
    if d.shape != "Point" or any(x.geom_type == "MultiPoint" for x in g.values()):
        raise ExecuteError("ERROR 000366: This tool takes single points. Multipart To Singlepart parts multipoints.")
    ids = list(g)
    return ids, shapely.get_coordinates([g[i] for i in ids]) if ids else np.empty((0, 2))


def _read(r, xy, smooth):
    v = read_at(masked(r.nan(), r.frame), r.frame, xy, smooth)
    if r.isInteger and not smooth:
        return [None if np.isnan(x) else int(x) for x in v]
    return [None if np.isnan(x) else float(np.float32(x)) for x in v]


def _type(r, smooth):
    return "Integer" if r.isInteger and not smooth else "Single"


@tool("sa.ExtractValuesToPoints")
def ExtractValuesToPoints(in_point_features, in_raster, out_point_features, interpolate_values="NONE", add_attributes="VALUE_ONLY"):
    r, smooth, every = ras(in_raster), agreed(interpolate_values, "INTERPOLATE"), agreed(add_attributes, "ALL")
    if T.find(in_point_features)[0].has("RASTERVALU"):
        raise ExecuteError("The points have a field RASTERVALU already. Delete or rename it first.")
    _points(in_point_features, r)
    copied(in_point_features, out_point_features)
    out = T.find(out_point_features)[0]
    ids, xy = _points(out_point_features, r)
    values = _read(r, xy, smooth)
    out.fields.append(Field("RASTERVALU", _type(r, smooth)))
    names, more, look = {x.name.upper() for x in out.all_fields()}, [], {}
    if every and r.isInteger:
        look = {row["Value"]: row for row in r.rows.values()}
        more = [(x.name, x.copy(_named(names, x.name))) for x in r.fields if x.name.upper() not in ("COUNT", "OID", "OBJECTID")]
        out.fields += [x for _, x in more]
    rows = look and {i: look.get(int(x)) if x is not None else None for i, x in zip(ids, _read(r, xy, False))}
    for row in out.rows.values():
        row["RASTERVALU"] = None
        row.update((x.name, None) for _, x in more)
    for i, x in zip(ids, values):
        out.rows[i]["RASTERVALU"] = x
        if rows and rows[i]:
            out.rows[i].update((x.name, rows[i].get(name)) for name, x in more)
    return T.Result(out.path)


@tool("sa.ExtractMultiValuesToPoints")
def ExtractMultiValuesToPoints(in_point_features, in_rasters, bilinear_interpolate_values="NONE"):
    smooth = agreed(bilinear_interpolate_values, "BILINEAR")
    given = T.table_of(in_rasters, 2) if isinstance(in_rasters, str) else in_rasters if isinstance(in_rasters, (list, tuple)) else [in_rasters]
    rows = []
    for x in given:
        item, name = (*x, None)[:2] if isinstance(x, (list, tuple)) else (x, None)
        r = ras(item)
        name = re.sub(r"\.\w+$", "", r.name or "raster") if blank(name) is None else name
        rows += [(b, name if not r.more else "b%d_%s" % (k, name)) for k, b in enumerate(r.bands(), 1)]
    if not rows:
        raise ExecuteError("Extract Multi Values To Points needs at least one raster.")
    read = [(name, r, *_points(in_point_features, r)) for r, name in rows]
    d, _ = T.edit(in_point_features)
    names = {x.name.upper() for x in d.all_fields()}
    for name, r, ids, xy in read:
        x = Field(_named(names, name), _type(r, smooth))
        d.fields.append(x)
        for row in d.rows.values():
            row[x.name] = None
        for i, v in zip(ids, _read(r, xy, smooth)):
            d.rows[i][x.name] = v
    return T.Result(d.path)
