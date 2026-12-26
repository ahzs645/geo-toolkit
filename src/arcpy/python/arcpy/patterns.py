"""The Spatial Statistics tools: where the middle of features is, how they are spread, and which points lie close together."""
import math

import numpy as np
import shapely
from shapely.geometry import Point, Polygon

from . import core as T
from .clusters import cores, dbscan, hdbscan
from .core import tool
from .data import Field, length_of
from .raster import blank, chosen
from .state import ExecuteError, Unsupported, state

NUMBERS = ("Integer", "SmallInteger", "BigInteger", "OID", "Double", "Single")


def numeric(d, ids, name):
    f = d.field(name)
    if f.type not in NUMBERS:
        raise ExecuteError("ERROR 000728: The field %s has to hold numbers." % name)
    return np.array([float(d.get(i, f.name) if d.get(i, f.name) is not None else math.nan) for i in ids])


def middles(item, weight=None, case=None):
    """The centroid of each feature, its weight, and the rows of each case: [(value of the case field or None, places)]."""
    d, ids = T.find(item)
    if not d.shape:
        raise ExecuteError("ERROR 000840: %s has no shapes." % d.name)
    g = T.shapes(d, ids, d.sr)
    if not g:
        raise ExecuteError("ERROR 000117: The input has no features.")
    if d.sr is not None and d.sr.type == "Geographic":
        state.say(1, "WARNING 000916: The data is in degrees, so distances and directions are too. Project it first.")
    ids = list(g)
    xy = shapely.get_coordinates(shapely.centroid(np.array(list(g.values()), object)))
    w = numeric(d, ids, weight) if blank(weight) is not None else np.ones(len(ids))
    if np.isnan(w).any() or (w < 0).any():
        raise ExecuteError("The weights in %s have to be 0 or more, without empty ones." % weight)
    groups = {}
    name = d.field(case).name if blank(case) is not None else None
    for k, i in enumerate(ids):
        value = d.get(i, name) if name else None
        if name is None or value is not None:
            groups.setdefault(value, []).append(k)
    return d, ids, xy, w, [(v, np.array(groups[v])) for v in sorted(groups, key=lambda v: (isinstance(v, str), v))]


def answers(d, out, shape, names, case):
    """A new layer with fields for numbers, and one for the case."""
    return T.new(out, shape, d.sr, ([d.field(case).copy()] if blank(case) is not None else []) + [Field(n, "Double") for n in names])


def spread(xy, w):
    """The mean center and, around it, the sums of squares."""
    if not w.sum() > 0:
        raise ExecuteError("The weights add up to 0.")
    middle = (xy * w[:, None]).sum(0) / w.sum()
    x, y = (xy - middle).T
    return middle, (w * x * x).sum() / w.sum(), (w * y * y).sum() / w.sum(), (w * x * y).sum() / w.sum()


def round_(x, y, a, b, turned):
    """An ellipse, with its axis `a` turned clockwise from north."""
    t, r = np.linspace(0, 2 * math.pi, 361)[:-1], math.radians(turned)
    u, v = a * np.cos(t), b * np.sin(t)
    return Polygon(np.column_stack([x + u * math.sin(r) + v * math.cos(r), y + u * math.cos(r) - v * math.sin(r)]))


def times(size):
    n = str(blank(size) or "1_STANDARD_DEVIATION").strip()[:1]
    if n not in ("1", "2", "3"):
        raise ExecuteError("ERROR 000800: The size %s is not one of 1_STANDARD_DEVIATION | 2_STANDARD_DEVIATIONS | 3_STANDARD_DEVIATIONS." % size)
    return int(n)


@tool("stats.CalculateAreas")
def CalculateAreas(Input_Feature_Class, Output_Feature_Class):
    d, ids = T.find(Input_Feature_Class)
    if d.shape != "Polygon":
        raise ExecuteError("ERROR 000366: Calculate Areas takes polygons")
    out = T.new(Output_Feature_Class, "Polygon", d.sr, T.kept(d) + [Field("F_AREA", "Double")])
    for i in ids:
        g = d.rows[i]["SHAPE"]
        out.add({**T.values(d, i, d.copied()), "F_AREA": 0 if g is None else g.area}, g)
    return T.Result(out.path)


@tool("stats.MeanCenter")
def MeanCenter(Input_Feature_Class, Output_Feature_Class, Weight_Field=None, Case_Field=None, Dimension_Field=None):
    d, ids, xy, w, groups = middles(Input_Feature_Class, Weight_Field, Case_Field)
    of = d.field(Dimension_Field).name if blank(Dimension_Field) is not None else None
    v = numeric(d, ids, of) if of else None
    out = answers(d, Output_Feature_Class, "Point", ["XCoord", "YCoord"] + ([of] if of else []), Case_Field)
    for case, k in groups:
        (x, y), *_ = spread(xy[k], w[k])
        row = {"XCoord": float(x), "YCoord": float(y)}
        if of:
            row[of] = float((v[k] * w[k]).sum() / w[k].sum())
        out.add({**row, **({d.field(Case_Field).name: case} if case is not None else {})}, Point(x, y))
    return T.Result(out.path)


@tool("stats.StandardDistance")
def StandardDistance(Input_Feature_Class, Output_Standard_Distance_Feature_Class, Circle_Size="1_STANDARD_DEVIATION", Weight_Field=None, Case_Field=None):
    d, ids, xy, w, groups = middles(Input_Feature_Class, Weight_Field, Case_Field)
    out = answers(d, Output_Standard_Distance_Feature_Class, "Polygon", ["CenterX", "CenterY", "StdDist"], Case_Field)
    for case, k in groups:
        (x, y), xx, yy, _ = spread(xy[k], w[k])
        r = times(Circle_Size) * math.sqrt(xx + yy)
        if not r > 0:
            state.say(1, "The features%s are all in one place and get no circle." % ("" if case is None else " of %s" % case))
            continue
        out.add({"CenterX": float(x), "CenterY": float(y), "StdDist": r, **({d.field(Case_Field).name: case} if case is not None else {})}, round_(x, y, r, r, 0))
    return T.Result(out.path)


@tool("stats.DirectionalDistribution")
def DirectionalDistribution(Input_Feature_Class, Output_Ellipse_Feature_Class, Ellipse_Size="1_STANDARD_DEVIATION", Weight_Field=None, Case_Field=None):
    d, ids, xy, w, groups = middles(Input_Feature_Class, Weight_Field, Case_Field)
    out = answers(d, Output_Ellipse_Feature_Class, "Polygon", ["CenterX", "CenterY", "XStdDist", "YStdDist", "Rotation"], Case_Field)
    # Esri widens the ellipse so that it holds 68, 95 or 99 percent of points in two dimensions: by the square root of 2.
    size = times(Ellipse_Size) * math.sqrt(2)
    for case, k in groups:
        (x, y), xx, yy, both = spread(xy[k], w[k])
        root = math.hypot(xx - yy, 2 * both)
        a, b = math.sqrt((xx + yy + root) / 2) * size, math.sqrt(max(xx + yy - root, 0) / 2) * size
        # The direction of the long axis: from the x axis by half of this angle, then clockwise from north.
        turned = (90 - math.degrees(math.atan2(2 * both, xx - yy)) / 2) % 180
        if len(k) < 3 or not b > 1e-9 * a:
            state.say(1, "The features%s lie on a line or are fewer than 3, and get no ellipse." % ("" if case is None else " of %s" % case))
            continue
        out.add({"CenterX": float(x), "CenterY": float(y), "XStdDist": a, "YStdDist": b, "Rotation": turned, **({d.field(Case_Field).name: case} if case is not None else {})}, round_(x, y, a, b, turned))
    return T.Result(out.path)


# --- clusters


def hued(xy, group):
    """One of 8 colours for each group, other than those of the groups nearest to it."""
    from scipy.spatial import cKDTree
    n = int(group.max())
    if n < 1:
        return np.full(len(group), -1)
    middle = np.array([xy[group == g].mean(0) for g in range(1, n + 1)])
    near, hue = np.atleast_2d(cKDTree(middle).query(middle, k=min(8, n))[1]), np.zeros(n + 1, int)
    if near.shape[0] != n:
        near = near.T
    for g in range(n):
        taken = {hue[k + 1] for k in near[g]}
        free = [c for c in range(1, 9) if c not in taken]
        hue[g + 1] = min(free, key=lambda c: (np.count_nonzero(hue == c), c))
    hue[0] = -1
    return hue[np.maximum(group, 0)]


@tool("stats.DensityBasedClustering", fixed={"time_field": (), "search_time_interval": ()})
def DensityBasedClustering(in_features, output_features, cluster_method, min_features_cluster, search_distance=None, cluster_sensitivity=None, time_field=None, search_time_interval=None):
    how, least = chosen(cluster_method, "DBSCAN"), int(min_features_cluster)
    if how == "OPTICS":
        raise Unsupported("DensityBasedClustering with OPTICS. DBSCAN and HDBSCAN run here")
    if how not in ("DBSCAN", "HDBSCAN"):
        raise ExecuteError("ERROR 000800: The clustering method is not one of DBSCAN | HDBSCAN | OPTICS.")
    d, ids, xy, _, _ = middles(in_features)
    if d.shape != "Point":
        raise ExecuteError("ERROR 000840: The input has to be points.")
    if not 2 <= least <= len(ids):
        raise ExecuteError("The minimum features per cluster has to be from 2 to the number of points, %d." % len(ids))
    fields = [Field("SOURCE_ID", "Integer"), Field("CLUSTER_ID", "Integer"), Field("COLOR_ID", "Integer")]
    more = {}
    if how == "DBSCAN":
        if blank(search_distance) is not None:
            reach = length_of(search_distance, d.sr)
        else:
            from scipy.spatial import cKDTree
            all_ = np.sort(cores(cKDTree(xy), xy, least))
            reach = float(all_[max(math.ceil(len(all_) * 0.99) - 1, 0)])
            state.say(0, "Search distance: %.6g, the farthest that a point has to go for %d neighbors, without the highest 1 percent." % (reach, least))
        if not reach > 0:
            raise ExecuteError("The search distance has to be more than 0.")
        group = dbscan(xy, reach, least)
    else:
        group, more["PROB"], more["OUTLIER"], more["EXEMPLAR"] = hdbscan(xy, least)
        fields += [Field("PROB", "Double"), Field("OUTLIER", "Double"), Field("EXEMPLAR", "Integer")]
    hue = hued(xy, group)
    out = T.new(output_features, "Point", d.sr, fields)
    rows = {"SOURCE_ID": ids, "CLUSTER_ID": group.tolist(), "COLOR_ID": hue.tolist(), **{k: (v.astype(int) if v.dtype == bool else v).tolist() for k, v in more.items()}}
    for values, (x, y) in zip(zip(*rows.values()), xy.tolist()):
        out.add(dict(zip(rows, values)), Point(x, y))
    sizes = np.bincount(np.maximum(group, 0), minlength=1)
    state.say(0, "Number of clusters: %d. Points in a cluster: %d. Noise: %d." % (len(sizes) - 1, sizes[1:].sum(), sizes[0]))
    if len(sizes) > 1:
        state.say(0, "Features per cluster: from %d to %d, on average %.1f." % (sizes[1:].min(), sizes[1:].max(), sizes[1:].mean()))
    return T.Result(out.path)
