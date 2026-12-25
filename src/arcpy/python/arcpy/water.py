"""The Spatial Analyst tools that follow water over a flow direction raster. The methods are in streams.py."""
import math

import numpy as np
import shapely

from . import core as T, grids, streams
from .core import tool
from .data import Field
from .raster import *  # noqa: F403
from .spatial import gives
from .state import ExecuteError


def directions(item, *others):
    """D8 codes on the grid that a flow direction raster and `others` share; 0 for NoData."""
    r = ras(item)
    v = r.v[r.known]
    if not r.isInteger and (np.trunc(v) != v).any() or v.size and (v.min() < 0 or v.max() > 255):
        raise ExecuteError("%s is not a flow direction raster. Flow Direction makes one." % (r.name or "The input"))
    f = analysis([r, *others])
    return np.nan_to_num(masked(sample(r, f), f)).astype(np.int32), f


def stream_cells(item, like):
    """Where a raster has a stream, and its values."""
    s = ras(item)
    code, f = directions(like, s)
    v = sample(s, f)
    if (v == 0).any():
        note("Cells of value 0 in the stream raster count as no stream. Set Null takes them out.")
    return code, f, v, np.nan_to_num(v) > 0


NUMBERS = ("Integer", "SmallInteger", "BigInteger", "Double", "Single")


def pour_points(item, field, f):
    """Pour points as rows, columns and whole numbers, on a grid."""
    r = ras(item, False)
    if r is not None:
        v = sample(r, f)
        if blank(field) is not None and str(field).upper() != "VALUE":
            v = np.vectorize({row["Value"]: float(row[r.field(str(field)).name]) for row in r.rows.values()}.get, otypes=[float])(v, np.nan)
        a, b = np.nonzero(~np.isnan(v))
        return a, b, np.trunc(v[a, b])
    d, g = placed(item, f.sr)
    if d.shape not in ("Point", "Multipoint"):
        raise ExecuteError("Pour points have to be points or a raster.")
    # Without a field, ArcGIS takes the first one with numbers.
    name = str(field) if blank(field) is not None else next((x.name for x in d.fields if x.type in NUMBERS), "OBJECTID")
    value, _, names, _ = valued(d, list(g), name)
    if names is not None:
        raise ExecuteError("The pour point field %s has to be a field of numbers." % name)
    at = [(a, b, value[i]) for i, shape in g.items() if i in value for a, b in zip(*cells(shape, f))]
    if len(at) < len(value):
        note("%d pour points lie outside the raster and are left out." % (len(value) - len(at)))
    if not at:
        raise ExecuteError("ERROR 010151: No pour points inside the extent.")
    a, b, v = zip(*at)
    return np.array(a), np.array(b), np.trunc(np.array(v, float))


@gives(1)
def FlowLength(in_flow_direction_raster, direction_measurement="DOWNSTREAM", in_weight_raster=None):
    way = chosen(direction_measurement, "DOWNSTREAM")
    if way not in ("DOWNSTREAM", "UPSTREAM"):
        raise ExecuteError("ERROR 000800: Direction of measurement is DOWNSTREAM or UPSTREAM.")
    w = ras(in_weight_raster) if blank(in_weight_raster) is not None else None
    code, f = directions(in_flow_direction_raster, *([w] if w is not None else []))
    return made(streams.flow_length(code, f.cx, f.cy, None if w is None else sample(w, f), way == "UPSTREAM"), f)


@gives(3)
def SnapPourPoint(in_pour_point_data, in_accumulation_raster, snap_distance, pour_point_field=None):
    r = ras(in_accumulation_raster)
    f = analysis([r])
    flow = masked(sample(r, f), f)
    a, b, v = pour_points(in_pour_point_data, pour_point_field, f)
    out = np.full(flow.shape, np.nan)
    reach = float(snap_distance)
    for at, value in zip(streams.snap(list(zip(a, b)), flow, reach / f.cx, reach / f.cy), v):
        if at is None:
            note("A pour point has no flow accumulation within the snap distance and is left out.")
        else:
            out[at] = value  # of two at one cell, the last stays
    return made(out, f, True)


@gives(2)
def Watershed(in_flow_direction_raster, in_pour_point_data, pour_point_field=None):
    code, f = directions(in_flow_direction_raster)
    a, b, v = pour_points(in_pour_point_data, pour_point_field, f)
    pour = np.full(code.shape, np.nan)
    pour[a, b] = v
    return made(masked(streams.watershed(code, pour), f), f, True)


@gives(1)
def Basin(in_flow_direction_raster, analysis_target_device=None):
    code, f = directions(in_flow_direction_raster)
    return made(streams.basins(code), f, True)


@gives(2)
def StreamLink(in_stream_raster, in_flow_direction_raster):
    code, f, _, on = stream_cells(in_stream_raster, in_flow_direction_raster)
    return made(streams.links(on, code), f, True)


@gives(2)
def StreamOrder(in_stream_raster, in_flow_direction_raster, order_method="STRAHLER"):
    how = chosen(order_method, "STRAHLER")
    if how not in ("STRAHLER", "SHREVE"):
        raise ExecuteError("ERROR 000800: The method of stream ordering is STRAHLER or SHREVE.")
    code, f, _, on = stream_cells(in_stream_raster, in_flow_direction_raster)
    return made(streams.order(on, code, how == "SHREVE"), f, True)


@tool("sa.StreamToFeature")
def StreamToFeature(in_stream_raster, in_flow_direction_raster, out_polyline_features, simplify="SIMPLIFY"):
    code, f, value, on = stream_cells(in_stream_raster, in_flow_direction_raster)
    out = T.new(out_polyline_features, "Polyline", f.sr, [Field("arcid", "Integer"), Field("grid_code", "Integer"), Field("from_node", "Integer"), Field("to_node", "Integer")])
    x, y = f.centres()
    nodes = {}
    for cells_ in streams.routes(on, code):
        if len(cells_) < 2:
            continue  # a stream of one cell has no length
        r, c = np.divmod(np.array(cells_), f.cols)
        g = shapely.linestrings(x[c], y[r])
        g = shapely.simplify(g, math.sqrt(0.5) * max(f.cx, f.cy) if agreed(simplify, "SIMPLIFY", True) else 1e-6 * f.cx)
        ends = [nodes.setdefault(i, len(nodes) + 1) for i in (cells_[0], cells_[-1])]
        out.add({"arcid": len(out.rows) + 1, "grid_code": int(value[r[0], c[0]]), "from_node": ends[0], "to_node": ends[1]}, g)
    return T.Result(out.path)
