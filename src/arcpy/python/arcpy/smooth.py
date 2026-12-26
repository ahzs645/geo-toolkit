"""Smoothing lines and outlines."""
import numpy as np
import shapely

from . import core as T
from .core import tool
from .data import Field, length_of, only
from .raster import blank, cannot, chosen, note
from .state import ExecuteError


def paek(xy, tolerance, closed):
    """Points along a line, each moved to a weighted quadratic fit of the line within a window of this length."""
    step = np.hypot(*np.diff(xy, axis=0).T)
    keep = np.concatenate([[True], step > 0])
    xy, step = xy[keep], step[step > 0]
    s = np.concatenate([[0], np.cumsum(step)])
    total = s[-1]
    if total <= tolerance * (0.5 if closed else 0.05) or len(xy) < 3:
        return xy
    n = max(8, int(np.ceil(total / (tolerance / 10))))
    at = np.linspace(0, total, n + 1)
    half = min(tolerance / 2, total / 2)
    t = np.linspace(-1, 1, 41)
    w = np.exp(-3 * np.abs(t))
    out = np.empty((n + 1, 2))
    for k in range(2):
        for a in range(0, n + 1, 4096):
            c = at[a:a + 4096, None]
            h = np.full(c.shape, half) if closed else np.minimum(half, np.minimum(c, total - c))  # shrinks to the ends, which stay
            q = c + t * h
            v = np.interp(np.mod(q, total) if closed else np.clip(q, 0, total), s, xy[:, k])
            m0, m2, m4 = w.sum(), (w * t ** 2).sum(), (w * t ** 4).sum()
            out[a:a + 4096, k] = (m4 * (v * w).sum(1) - m2 * (v * w * t ** 2).sum(1)) / (m0 * m4 - m2 * m2)
    if closed:
        out[-1] = out[0]
    else:
        out[0], out[-1] = xy[0], xy[-1]  # to the bit, so lines that met still do
    return out


PAEK = "The smoothed %s come from an own version of the PAEK method (a weighted quadratic fit in a moving window), not from Esri's. ArcGIS does not publish its exact weights, so its shapes, and areas measured on them, differ a little."


@tool("cartography.SmoothLine")
def SmoothLine(in_features, out_feature_class, algorithm="PAEK", tolerance=None, endpoint_option="FIXED_CLOSED_ENDPOINT", error_option="NO_CHECK", in_barriers=None):
    return _smooth(in_features, out_feature_class, algorithm, tolerance, error_option, "Polyline", in_barriers)


@tool("cartography.SmoothPolygon")
def SmoothPolygon(in_features, out_feature_class, algorithm="PAEK", tolerance=None, endpoint_option="FIXED_ENDPOINT", error_option="NO_CHECK", in_barriers=None):
    return _smooth(in_features, out_feature_class, algorithm, tolerance, error_option, "Polygon", in_barriers)


def _smooth(in_features, out_feature_class, algorithm, tolerance, error_option, shape, barriers):
    if chosen(algorithm, "PAEK") != "PAEK":
        cannot("smoothing with %s" % algorithm)
    d, ids = T.find(in_features)
    if shape == "Polyline" and blank(barriers) is not None:
        cannot("SmoothLine with barriers")
    if d.shape != shape:
        raise ExecuteError("ERROR 000366: Invalid geometry type.")
    if T.extent_set():
        lets = T.inside(d, ids)
        ids = [i for i in ids if i in lets]
    far = length_of(tolerance, d.sr)
    if far <= 0:
        raise ExecuteError("The smoothing tolerance has to be above 0.")
    out = T.new(out_feature_class, shape, d.sr, [f.copy() for f in d.fields] + [Field("InLine_FID" if shape == "Polyline" else "InPoly_FID", "Integer")])
    g = {i: d.rows[i]["SHAPE"] for i in ids if d.rows[i]["SHAPE"] is not None}
    if shape == "Polyline":
        done = {i: shapely.union_all([shapely.linestrings(paek(shapely.get_coordinates(p), far, p.is_closed)) for p in shapely.get_parts(x)]) if len(shapely.get_parts(x)) > 1 else shapely.linestrings(paek(shapely.get_coordinates(x), far, shapely.is_closed(x))) for i, x in g.items()}
    else:
        walls = []
        for b in barriers if isinstance(barriers, (list, tuple)) else T.listed(barriers) if blank(barriers) is not None else []:
            e, there = T.find(b)
            walls += [shapely.boundary(x) if shapely.get_dimensions(x) == 2 else x for x in T.shapes(e, there, d.sr).values()]
        if walls:
            note("Smoothing with barriers: a border stays as it was where smoothing would make it cross a barrier it did not cross before.")
        done = _smooth_polygons(g, far, shapely.union_all(walls) if walls else None)
    for i, x in done.items():
        x = only(x, 1 if shape == "Polyline" else 2)
        if x is not None:
            out.add({**{f.name: d.rows[i][f.name] for f in d.fields}, out.fields[-1].name: i}, x)
    note(PAEK % ("lines" if shape == "Polyline" else "outlines"))
    if chosen(error_option, "NO_CHECK") == "FLAG_ERRORS":
        cannot("smoothing that flags crossings")
    return T.Result(out.path)


def _smooth_polygons(g, far, walls=None, way=None):
    """Smooths each border once, or thins it `way`, so neighbours stay joined; where three meet, the point stays."""
    edges = shapely.union_all(shapely.boundary(list(g.values())))
    lines = shapely.get_parts(shapely.line_merge(edges) if edges.geom_type != "LineString" else edges)
    made, back = [], []
    for x in lines:
        s = shapely.linestrings(way(shapely.get_coordinates(x), far) if way else paek(shapely.get_coordinates(x), far, bool(shapely.is_closed(x))))
        made.append(s if len(set(shapely.get_coordinates(s).round(6).view("c16").ravel().tolist())) > 1 and (walls is None or not s.crosses(walls) or x.crosses(walls)) else x)
    net = shapely.union_all(made)
    faces = shapely.get_parts(shapely.polygonize(shapely.get_parts(net)))
    ids = list(g)
    tree, parts = shapely.STRtree([g[i] for i in ids]), {i: [] for i in ids}
    for face in faces:  # each new face belongs to the polygon it covers most of
        near = tree.query(face, predicate="intersects")
        shares = [shapely.area(shapely.intersection(face, g[ids[k]])) for k in near]
        if shares and max(shares) > 0.5 * face.area:
            parts[ids[near[int(np.argmax(shares))]]].append(face)
    return {i: shapely.union_all(p) for i, p in parts.items() if p}
