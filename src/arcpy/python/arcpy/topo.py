"""Topo to Raster: the inputs and settings of the tool. The method is in topogrid.py."""
import re
import shlex

import numpy as np
import shapely

from . import core as T, topogrid
from .core import offer
from .data import Field, _to
from .raster import blank, cannot, cells, chosen, features, framed, made, masked, note, one_sr, plan, set_extent, valued
from .spatial import gives
from .state import ExecuteError, env

# What ArcGIS calls each kind of input: in a tool's text, its class in arcpy.sa, whether a field holds its heights, and its shape.
KINDS = {"PointElevation": (True, 0), "Contour": (True, 1), "Sink": (True, 0), "Stream": (False, 1), "Boundary": (False, 2), "Lake": (False, 2), "Cliff": (False, 1), "Exclusion": (False, 2), "Coast": (False, 2)}
SHAPES = ("points", "lines", "polygons")


class _Topo:
    def __init__(self, inFeatures):
        self.inFeatures = inFeatures

    def items(self):
        given = self.inFeatures if isinstance(self.inFeatures, (list, tuple)) else [self.inFeatures]
        return [(self.kind, *(list(g) + [None])[:2]) if isinstance(g, (list, tuple)) else (self.kind, g, None) for g in given]


# One line each: the page reads the names from them.
offer("sa.TopoPointElevation", type("TopoPointElevation", (_Topo,), {"kind": "PointElevation"}))
offer("sa.TopoContour", type("TopoContour", (_Topo,), {"kind": "Contour"}))
offer("sa.TopoSink", type("TopoSink", (_Topo,), {"kind": "Sink"}))
offer("sa.TopoStream", type("TopoStream", (_Topo,), {"kind": "Stream"}))
offer("sa.TopoBoundary", type("TopoBoundary", (_Topo,), {"kind": "Boundary"}))
offer("sa.TopoLake", type("TopoLake", (_Topo,), {"kind": "Lake"}))
offer("sa.TopoCliff", type("TopoCliff", (_Topo,), {"kind": "Cliff"}))
offer("sa.TopoExclusion", type("TopoExclusion", (_Topo,), {"kind": "Exclusion"}))
offer("sa.TopoCoast", type("TopoCoast", (_Topo,), {"kind": "Coast"}))


def inputs(given):
    """(kind, features, field) of each input: from the classes, or from the text "'spots' elev PointElevation;'rivers' # Stream"."""
    if isinstance(given, str):
        out = []
        for part in re.findall(r"""(?:"[^"]*"|'[^']*'|[^;"'])+""", given):
            w = shlex.split(part.replace("\\", "/"))
            if not w:
                continue
            kind = next((k for k in KINDS if len(w) == 3 and k.lower() == w[2].lower()), None)
            if not kind:
                raise ExecuteError("Topo to Raster: each input needs its features, a field or #, and one of the types %s." % ", ".join(KINDS))
            out.append((kind, w[0], w[1]))
        return out
    given = given if isinstance(given, (list, tuple)) else [given]
    if not all(isinstance(g, _Topo) for g in given):
        raise ExecuteError("Topo to Raster takes a list of TopoPointElevation, TopoContour, TopoStream and the other Topo classes.")
    return [i for g in given for i in g.items()]


def read(items):
    """The shapes of every input with their heights, all in the coordinate system of the first."""
    out, sr = [], None
    for kind, item, field in items:
        with_field, dim = KINDS[kind]
        d, g, mine = features(item)
        if sr is None:
            sr = mine
        elif not one_sr(mine, sr):
            g = {i: _to(x, mine, sr.crs) for i, x in g.items()}
        if g and shapely.get_dimensions(next(iter(g.values()))) != dim:
            raise ExecuteError("Topo to Raster: %s has no %s, which the type %s needs." % (d.name, SHAPES[dim], kind))
        field = None if blank(field) is None or str(field).upper() == "NONE" else str(field)
        value = {}
        if with_field and field and field.upper() in ("SHAPE.Z", "SHAPE"):
            value = {i: float(np.nanmean(shapely.get_coordinates(x, include_z=True)[:, 2])) for i, x in g.items() if shapely.has_z(x)}
        elif with_field and field:
            value, _, names, _ = valued(d, list(g), field)
            if names:
                raise ExecuteError("Topo to Raster: field %s of %s holds text, not heights." % (field, d.name))
        elif with_field and kind != "Sink":
            raise ExecuteError("Topo to Raster: choose the field of %s that holds its heights." % d.name)
        out.append((kind, g, value))
    return out, sr


REFUSED = ("a roughness penalty", "a profile curvature roughness penalty", "an output diagnostic file", "an output parameter file", "output residual points", "output stream and cliff error points", "output contour error points")


@gives(1, out="out_surface_raster")
def TopoToRaster(in_topo_features, cell_size=None, extent=None, Margin=20, minimum_z_value=None, maximum_z_value=None, enforce="ENFORCE", data_type="CONTOUR", maximum_iterations=20, roughness_penalty=None, discrete_error_factor=1,
                 vertical_standard_error=0, tolerance_1=None, tolerance_2=None, out_stream_features=None, out_sink_features=None, out_diagnostic_file=None, out_parameter_file=None, profile_penalty=None, out_residual_feature=None,
                 out_stream_cliff_error_feature=None, out_contour_error_feature=None):
    lines, force = chosen(data_type, "CONTOUR") != "SPOT", chosen(enforce, "ENFORCE") != "NO_ENFORCE"
    for what, v, plain in zip(REFUSED, (roughness_penalty, profile_penalty, out_diagnostic_file, out_parameter_file, out_residual_feature, out_stream_cliff_error_feature, out_contour_error_feature), (0 if lines else 0.5, 0) + (None,) * 5):
        if blank(v) is not None and (plain is None or float(v) != plain):
            cannot("Topo to Raster with " + what)
    num = lambda v, d: d if blank(v) is None else float(v)
    given, sr = read(inputs(in_topo_features))
    of = lambda *kinds: [(g, value) for kind, g, value in given if kind in kinds]
    if not any(g for g, _ in of("PointElevation", "Contour")):
        raise ExecuteError("Topo to Raster needs heights: an input of the type Point elevation or Contour.")
    if sr is not None and sr.type == "Geographic":
        note("The features are in degrees, so the surface bends over degrees. Project them first for a better one.")

    # The output's cells, then those round it that take part.
    old = env.extent
    try:
        if blank(extent) is not None:
            env.extent = extent
        edge = {n: x for n, x in enumerate(x for g, _ in of("Boundary") for x in g.values())}
        e = set_extent(sr)
        every = {n: x for n, x in enumerate(x for _, g, _ in given for x in g.values())}
        f = plan(every, cell_size, sr)
        if edge and not isinstance(e, tuple):
            f = framed(tuple(shapely.total_bounds(list(edge.values()))), (f.cx, f.cy), sr)
    finally:
        env.extent = old
    k = max(0, int(num(Margin, 20)))
    rows, cols = f.rows + 2 * k, f.cols + 2 * k
    if rows * cols > topogrid.MOST:
        raise ExecuteError("Topo to Raster would work on %.1f million cells, and up to %d million fit here. Set a larger cell size or a smaller extent." % (rows * cols / 1e6, topogrid.MOST / 1e6))
    if rows < 3 or cols < 3:
        raise ExecuteError("Topo to Raster needs at least 3 rows and columns. Set a smaller cell size.")
    wide = f._replace(x=f.x - k * f.cx, y=f.y - k * f.cy, rows=rows, cols=cols)
    if abs(f.cx - f.cy) > 1e-6 * f.cx:
        cannot("Topo to Raster with cells that are not square")

    def lined(x):
        for part in shapely.get_parts(shapely.line_merge(x) if x.geom_type == "MultiLineString" else x):
            xy = shapely.get_coordinates(part)
            yield (xy[:, 0] - wide.x) / wide.cx, (wide.top - xy[:, 1]) / wide.cy

    holes = [x for g, _ in of("Exclusion") for x in g.values()]
    X, Y, Z, W, sunk = [], [], [], [], []
    for kind, g, value in given:
        for i, x in g.items():
            if kind == "Contour" and i in value:
                for px, py in lined(x):
                    a, b, w = topogrid.along(px, py)
                    X.append(a), Y.append(b), W.append(w), Z.append(np.full(len(a), float(value[i])))
            elif kind in ("PointElevation", "Sink"):
                xy = shapely.get_coordinates(x)
                a, b = (xy[:, 0] - wide.x) / wide.cx, (wide.top - xy[:, 1]) / wide.cy
                if kind == "Sink":
                    r, c = np.floor(b).astype(np.intp), np.floor(a).astype(np.intp)
                    on = (r >= 0) & (r < rows) & (c >= 0) & (c < cols)
                    sunk.extend(r[on] * cols + c[on])
                if i in value:
                    X.append(a), Y.append(b), W.append(np.ones(len(a))), Z.append(np.full(len(a), float(value[i])))
    X, Y, Z, W = (np.concatenate(v) if v else np.zeros(0) for v in (X, Y, Z, W))
    if holes:
        shut = shapely.union_all(holes)
        shapely.prepare(shut)
        W = np.where(shapely.contains_xy(shut, wide.x + X * wide.cx, wide.top - Y * wide.cy), 0, W)
    inside = (X >= 0) & (X <= cols) & (Y >= 0) & (Y <= rows) & (W > 0) & ~np.isnan(Z)
    if not inside.any():
        raise ExecuteError("Topo to Raster: no heights lie inside the extent.")
    low, high = float(Z[inside].min()), float(Z[inside].max())
    spare = 0.2 * ((high - low) or 1)
    low, high = num(minimum_z_value, low - spare), num(maximum_z_value, high + spare)

    def course(x):
        """The cells of a stream downstream, each once, in every part of it that lies on the grid."""
        for px, py in lined(x):
            a, b, _ = topogrid.along(px, py)
            r, c = np.floor(b).astype(np.intp), np.floor(a).astype(np.intp)
            on = (r >= 0) & (r < rows) & (c >= 0) & (c < cols)
            for run in np.split(np.arange(len(on)), np.flatnonzero(np.diff(on.astype(int))) + 1):
                if len(run) and on[run[0]]:
                    s = r[run] * cols + c[run]
                    _, first = np.unique(s, return_index=True)
                    if len(first) > 1:
                        yield s[np.sort(first)]
    lakes = [r * cols + c for g, _ in of("Lake") for x in g.values() for r, c in [cells(x, wide)] if len(r)]
    streams = [s for g, _ in of("Stream") for x in g.values() for s in course(x)]
    got = topogrid.surface(rows, cols, X, Y, Z, W, streams, sunk, lakes, [p for g, _ in of("Cliff") for x in g.values() for p in lined(x)], force, max(1e-6, num(discrete_error_factor, 1)), num(vertical_standard_error, 0),
                           num(tolerance_1, 2.5 if lines else 0.0), num(tolerance_2, 100.0 if lines else 200.0), int(num(maximum_iterations, 20)), low, high, lines)
    note("Topo to Raster here uses its own method, not Esri's ANUDEM: the smoothest surface through the heights, with sinks opened and streams running down. Heights between the inputs differ from ArcGIS's.")
    place = lambda way: shapely.linestrings(wide.x + (np.asarray(way) % cols + 0.5) * wide.cx, wide.top - (np.asarray(way) // cols + 0.5) * wide.cy)
    if blank(out_stream_features) is not None:
        out = T.new(out_stream_features, "Polyline", sr, [Field("Code", "Integer")])
        for code, ways in ((1, streams), (3, got.ways)):
            for way in ways:
                out.add({"Code": code}, place(way))
    if blank(out_sink_features) is not None:
        out = T.new(out_sink_features, "Point", sr, [Field("Elevation", "Double")])
        for s in got.left:
            out.add({"Elevation": float(got.z.flat[s])}, shapely.points(wide.x + (s % cols + 0.5) * wide.cx, wide.top - (s // cols + 0.5) * wide.cy))
    if len(got.left):
        note("Topo to Raster: %d sinks are left. Opening them would go against the heights by more than the tolerances." % len(got.left))
    v = got.z[k:rows - k, k:cols - k]
    if edge:
        v = np.where(_in(edge, f), v, np.nan)
    coast = {n: x for n, x in enumerate(x for g, _ in of("Coast") for x in g.values())}
    if coast:
        v = np.where(np.isnan(v) | _in(coast, f), v, low - 1)
    return made(masked(v, f), f)


def _in(shapes, f):
    on = np.zeros((f.rows, f.cols), bool)
    for x in shapes.values():
        on[cells(x, f)] = True
    return on
