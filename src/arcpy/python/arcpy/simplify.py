"""Lines and outlines with fewer corners."""
import heapq

import numpy as np
import shapely

from . import core as T
from .core import tool
from .data import AREAS, Field, length_of, only, unit
from .raster import blank, cannot, chosen, note
from .smooth import _smooth_polygons
from .state import ExecuteError


def fewer(xy, far):
    """Douglas and Peucker's way: the corners without which the line would move by more than `far`. The ends stay."""
    keep, spans = np.zeros(len(xy), bool), [(0, len(xy) - 1)]
    keep[[0, -1]] = True
    while spans:
        a, b = spans.pop()
        if b - a < 2:
            continue
        p, u = xy[a + 1:b] - xy[a], xy[b] - xy[a]
        long = u @ u
        # From a closed line's end, and from beyond either end of a span, the distance is to the point.
        t = np.clip(p @ u / long, 0, 1) if long else np.zeros(len(p))
        d = np.hypot(*(p - t[:, None] * u).T)
        k = int(np.argmax(d))
        if d[k] > far:
            keep[a + 1 + k] = True
            spans += [(a, a + 1 + k), (a + 1 + k, b)]
    return xy[keep]


def fewer_by_area(xy, far):
    """Visvalingam and Whyatt's way: corners go, the one of the smallest triangle first, while that is below the square of `far`."""
    n = len(xy)
    before, after, gone = list(range(-1, n - 1)), list(range(1, n + 1)), [False] * n
    size = lambda i: abs(np.cross(xy[i] - xy[before[i]], xy[after[i]] - xy[before[i]])) / 2
    area = {i: size(i) for i in range(1, n - 1)}
    heap = [(a, i) for i, a in area.items()]
    heapq.heapify(heap)
    while heap:
        a, i = heapq.heappop(heap)
        if gone[i] or a != area[i]:
            continue
        if a >= far * far:
            break
        gone[i] = True
        b, c = before[i], after[i]
        after[b], before[c] = c, b
        for j in (b, c):
            if 0 < j < n - 1:
                # A corner's triangle counts for at least that of one that went before it.
                area[j] = max(a, size(j))
                heapq.heappush(heap, (area[j], j))
    return xy[~np.array(gone)]


WAYS = {"POINT_REMOVE": fewer, "EFFECTIVE_AREA": fewer_by_area}


def _simplify(in_features, out_feature_class, algorithm, tolerance, barriers, error_option, collapsed, shape, smallest=0):
    way = WAYS.get(chosen(algorithm, "POINT_REMOVE"))
    if not way:
        cannot("simplifying with %s" % algorithm)
    if blank(barriers) is not None:
        cannot("simplifying with barriers")
    if chosen(error_option, "NO_CHECK") != "NO_CHECK":
        cannot("simplifying that looks for crossings")
    d, ids = T.find(in_features)
    if d.shape != shape:
        raise ExecuteError("ERROR 000366: Invalid geometry type.")
    if T.extent_set():
        lets = T.inside(d, ids)
        ids = [i for i in ids if i in lets]
    far = length_of(tolerance, d.sr)
    if far <= 0:
        raise ExecuteError("The simplification tolerance has to be above 0.")
    fid = "InLine_FID" if shape == "Polyline" else "InPoly_FID"
    extra = [Field(fid, "Integer"), Field("MinSimpTol", "Double"), Field("MaxSimpTol", "Double")]
    out = T.new(out_feature_class, shape, d.sr, [f.copy() for f in d.fields if f.name not in {e.name for e in extra}] + extra)
    g = {i: d.rows[i]["SHAPE"] for i in ids if d.rows[i]["SHAPE"] is not None}
    if shape == "Polyline":
        done = {}
        for i, x in g.items():
            parts = [way(shapely.get_coordinates(p), far) for p in shapely.get_parts(x)]
            parts = [shapely.linestrings(p) for p in parts if len(p) > 2 or not np.array_equal(p[0], p[-1])]
            done[i] = None if not parts else parts[0] if len(parts) == 1 else shapely.multilinestrings(parts)
    else:
        # Each border once, so that neighbours stay joined.
        done = {i: x for i, x in _smooth_polygons(g, far, None, way).items() if x.area >= smallest} if g else {}
    names, lost = {f.name for f in out.fields}, []
    for i, x in g.items():
        now = done.get(i)
        now = now if now is None else only(now, 1 if shape == "Polyline" else 2)
        if now is None:
            lost.append((i, x))
            continue
        out.add({**{f.name: d.rows[i][f.name] for f in d.fields if f.name in names}, fid: i, "MinSimpTol": far, "MaxSimpTol": far}, now)
    if lost and chosen(collapsed, "KEEP_COLLAPSED_POINTS") not in ("NO_KEEP", "FALSE"):
        points = T.new(out.path + "_Pnt", "Point", d.sr, [Field(fid, "Integer")])
        for i, x in lost:
            points.add({fid: i}, shapely.points(shapely.get_coordinates(x)[0]) if shape == "Polyline" else x.centroid)
    if lost:
        note("%d of the %d features are smaller than was asked for and are left out." % (len(lost), len(g)))
    return T.Result(out.path)


@tool("cartography.SimplifyLine")
def SimplifyLine(in_features, out_feature_class, algorithm="POINT_REMOVE", tolerance=None, error_resolving_option=None, collapsed_point_option="KEEP_COLLAPSED_POINTS", error_checking_option=None, in_barriers=None, error_option="NO_CHECK"):
    return _simplify(in_features, out_feature_class, algorithm, tolerance, in_barriers, error_option, collapsed_point_option, "Polyline")


@tool("cartography.SimplifyPolygon")
def SimplifyPolygon(in_features, out_feature_class, algorithm="POINT_REMOVE", tolerance=None, minimum_area=None, error_option="NO_CHECK", collapsed_point_option="KEEP_COLLAPSED_POINTS", in_barriers=None):
    smallest = 0
    if blank(minimum_area) is not None:
        size, _, name = str(minimum_area).strip().partition(" ")
        sr = T.find(in_features)[0].sr
        smallest = float(size) * (unit(name, AREAS) / (sr.metersPerUnit if sr else 1) ** 2 if name and name.lower() != "unknown" else 1)
    return _simplify(in_features, out_feature_class, algorithm, tolerance, in_barriers, error_option, collapsed_point_option, "Polygon", smallest)
