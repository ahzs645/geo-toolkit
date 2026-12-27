"""The density and interpolation tools of Spatial Analyst."""
import math

import numpy as np
import shapely

from . import grids
from .raster import *  # noqa: F403
from .spatial import NbrCircle, NbrRectangle, gives, neighbourhood, offer
from .state import ExecuteError, state

# Square metres in each unit of area.
AREAS = {"SQUARE_MILES": 1609.344 ** 2, "SQUARE_KILOMETERS": 1e6, "ACRES": 4046.8564224, "HECTARES": 1e4, "SQUARE_YARDS": 0.9144 ** 2, "SQUARE_FEET": 0.3048 ** 2,
         "SQUARE_INCHES": 0.0254 ** 2, "SQUARE_METERS": 1.0, "SQUARE_CENTIMETERS": 1e-4, "SQUARE_MILLIMETERS": 1e-6}


def side_of(unit, sr):
    """The side of the square of an area unit, in the units of the map. Feet give square miles, metres square kilometres."""
    k = sr.metersPerUnit if sr and sr.type != "Geographic" else None
    u = chosen(unit, "SQUARE_KILOMETERS" if k == 1 else "SQUARE_MILES" if k and abs(k - 0.3048) < 1e-5 else "SQUARE_MAP_UNITS")
    if u == "SQUARE_MAP_UNITS":
        return 1.0
    if u not in AREAS:
        raise ExecuteError("ERROR 000800: The area unit %s is not one of %s." % (unit, " | ".join(["SQUARE_MAP_UNITS", *AREAS])))
    if not k:
        cannot("A density per %s for data in degrees" % u.lower().replace("_", " "))
    return math.sqrt(AREAS[u]) / k


def weights(d, ids, field):
    if blank(field) is None or str(field).upper() == "NONE":
        return np.ones(len(ids))
    value = valued(d, ids, field)
    if value[2]:
        raise ExecuteError("ERROR 000728: The population field %s has to hold numbers." % field)
    return np.array([float(value[0].get(i, 0)) for i in ids])


def dots(g):
    """The points of features, and which feature each belongs to."""
    return shapely.get_coordinates(np.array(list(g.values()), object), return_index=True)


def spread(xy, w, f, radius, kernel=False, tall=None):
    """For each cell centre, the weights of the points within reach: a sum, or one by Silverman's quartic kernel. With `tall`
    the reach is a rectangle, `radius` to each side and `tall` up and down. Also how many points count.

    A point's kernel along a row of cells is a polynomial in x, so each needs only its two ends, whatever the radius. The
    row is cut into blocks to keep the numbers small."""
    up = radius if tall is None else tall
    size = max(8, int(math.ceil(4 * radius / f.cx)))
    blocks = f.cols // size + 1
    n = f.rows * blocks * (size + 1)
    sums, count = np.zeros((5 if kernel else 1, n)), np.zeros(n)
    px, py = (xy[:, 0] - f.x) / f.cx - 0.5, (f.top - xy[:, 1]) / f.cy - 0.5  # in cells, from the first centre
    r0, r1 = np.maximum(np.ceil(py - up / f.cy - 1e-9), 0).astype(np.intp), np.minimum(np.floor(py + up / f.cy + 1e-9), f.rows - 1).astype(np.intp)
    tallness = np.maximum(r1 - r0 + 1, 0)
    ends, start = np.cumsum(tallness), 0
    while start < len(xy):
        stop = max(start + 1, int(np.searchsorted(ends, (ends[start - 1] if start else 0) + 2_000_000, "right")))
        s = np.arange(start, stop)
        start = stop
        i = np.repeat(s, tallness[s])
        r = r0[i] + np.arange(len(i)) - np.repeat(np.cumsum(tallness[s]) - tallness[s], tallness[s])
        dy = (r - py[i]) * f.cy
        half = np.sqrt(np.maximum(radius ** 2 - dy ** 2, 0)) if tall is None else np.full(len(i), float(radius))
        a, b = np.ceil(px[i] - half / f.cx - 1e-9), np.floor(px[i] + half / f.cx + 1e-9)
        a, b = np.maximum(a, 0).astype(np.intp), np.minimum(b, f.cols - 1).astype(np.intp)
        for turn in (0, 1):  # a reach is narrower than a block, so it is in one or two
            block = a // size + turn
            c0, c1 = np.maximum(a, block * size), np.minimum(b, block * size + size - 1)
            good = c1 >= c0
            k, first = i[good], (r[good] * blocks + block[good]) * (size + 1) - block[good] * size
            at, off = first + c0[good], first + c1[good] + 1
            count += np.bincount(at, minlength=n) - np.bincount(off, minlength=n)
            if kernel:
                # (q - (u - m)²)², with u the way from the middle of the block and m that of the point, in radii
                q = 1 - (dy[good] / radius) ** 2
                m = (px[k] - block[good] * size - size / 2) * f.cx / radius
                e = q - m * m
                each = (e * e, 4 * m * e, 4 * m * m - 2 * e, -4 * m, np.ones(len(k)))
            else:
                each = (np.ones(len(k)),)
            for o, term in zip(sums, each):
                o += np.bincount(at, term * w[k], n) - np.bincount(off, term * w[k], n)
    shape = f.rows, blocks, size + 1
    part = lambda v: np.cumsum(v.reshape(shape), 2)[:, :, :size].reshape(f.rows, -1)[:, :f.cols]
    count = np.rint(part(count))
    u = np.tile((np.arange(size) - size / 2) * f.cx / radius, blocks)[:f.cols] if kernel else 0
    total = 0
    for o in sums[::-1]:
        total = total * u + part(o)
    return np.where(count > 0, total, 0), count


def reach_of(xy, w):
    """Esri's default search radius: Silverman's rule for two dimensions, kept from far away points by the median distance."""
    n = w.sum()
    middle = (xy * w[:, None]).sum(0) / n
    away = np.hypot(*(xy - middle).T)
    order = np.argsort(away)
    steps = np.cumsum(w[order])
    at = min(int(np.searchsorted(steps, n / 2 * (1 - 1e-12))), len(order) - 1)
    median = away[order[at]]
    if at + 1 < len(order) and abs(steps[at] - n / 2) <= 1e-9 * n:
        median = (median + away[order[at + 1]]) / 2
    return 0.9 * min(math.sqrt((w * away ** 2).sum() / n), math.sqrt(1 / math.log(2)) * median) * n ** -0.2


def short(f):
    """A thirtieth of the shorter side of the output, the default search radius of the plain densities."""
    return min(f.cols * f.cx, f.rows * f.cy) / 30


@gives(1)
def KernelDensity(in_features, population_field=None, cell_size=None, search_radius=None, area_unit_scale_factor=None, out_cell_values="DENSITIES", method="PLANAR", in_barriers=None):
    if blank(in_barriers) is not None:
        cannot("KernelDensity with barriers")
    if chosen(method, "PLANAR") != "PLANAR":
        cannot("KernelDensity with geodesic distances")
    d, g, sr = features(in_features)
    if d.shape not in ("Point", "Multipoint", "Polyline"):
        raise ExecuteError("ERROR 000840: The input has to be points or lines.")
    f, w = plan(g, cell_size, sr), weights(d, list(g), population_field)
    lines = d.shape == "Polyline"
    if blank(search_radius) is not None:
        radius = float(search_radius)
    elif lines:
        # Esri gives the rule for points. A line counts here as its middle, with its length.
        long = np.array([shape.length for shape in g.values()])
        radius = reach_of(np.array([shape.interpolate(0.5, normalized=True).coords[0] for shape in map(longest, g.values())]), w * long / max(long.mean(), 1e-300))
        note("Esri does not say how it picks the search radius for lines. Here it goes by the middle and the length of each. Set the radius to compare with ArcGIS.")
    else:
        xy, own = dots(g)
        radius = reach_of(xy, w[own])
    if not radius > 0:
        raise ExecuteError("The points are all in one place, so a search radius is needed.")
    if blank(search_radius) is None:
        state.say(0, "Search radius: %.10g" % radius)
    side = side_of(area_unit_scale_factor, sr)
    if lines:
        v = np.nan_to_num(grids.line_density(np.array(list(g.values()), object), w, f.x, f.top, f.cx, f.cy, f.rows, f.cols, radius, True)) * side
    else:
        xy, own = dots(g)
        v = spread(xy, w[own], f, radius, True)[0] * 3 / (math.pi * radius ** 2) * side ** 2
    how = chosen(out_cell_values, "DENSITIES")
    if how == "EXPECTED_COUNTS":
        v = v * f.cx * f.cy / (side if lines else side ** 2)
    elif how != "DENSITIES":
        raise ExecuteError("ERROR 000800: Output cell values are DENSITIES or EXPECTED_COUNTS.")
    return made(masked(np.maximum(v, 0), f), f)


def longest(shape):
    return max(shape.geoms, key=lambda s: s.length) if hasattr(shape, "geoms") else shape


@gives(1)
def PointDensity(in_point_features, population_field=None, cell_size=None, neighborhood=None, area_unit_scale_factor=None):
    d, g, sr = features(in_point_features)
    if d.shape not in ("Point", "Multipoint"):
        raise ExecuteError("ERROR 000840: The input has to be points.")
    f, w = plan(g, cell_size, sr), weights(d, list(g), population_field)
    xy, own = dots(g)
    w, side = w[own], side_of(area_unit_scale_factor, sr)
    k = neighbourhood(neighborhood) if blank(neighborhood) is not None else NbrCircle(short(f), "MAP")
    if not isinstance(k, (NbrRectangle, NbrCircle)):
        cannot("PointDensity with this neighborhood")
    # The size of a cell where the neighborhood is in cells.
    x, y = (1, 1) if k.units == "MAP" else (f.cx, f.cy)
    if isinstance(k, NbrRectangle):
        wide, tall = float(k.width) * x, float(k.height) * y
        v, n = spread(xy, w, f, wide / 2, tall=tall / 2)
        size = wide * tall
    else:
        v, n = spread(xy, w, f, float(k.radius) * x)
        size = math.pi * (float(k.radius) * x) ** 2
        if float(k.inner):
            less = spread(xy, w, f, float(k.inner) * x)
            v, n, size = v - less[0], n - less[1], size - math.pi * (float(k.inner) * x) ** 2
    return made(masked(np.where(n > 0, v / size * side ** 2, np.nan), f), f)


@gives(1)
def LineDensity(in_polyline_features, population_field=None, cell_size=None, search_radius=None, area_unit_scale_factor=None):
    d, g, sr = features(in_polyline_features)
    f = plan(g, cell_size, sr)
    radius = float(search_radius) if blank(search_radius) is not None else short(f)
    v = grids.line_density(np.array(list(g.values()), object), weights(d, list(g), population_field), f.x, f.top, f.cx, f.cy, f.rows, f.cols, radius)
    return made(masked(v * side_of(area_unit_scale_factor, sr), f), f)  # length per area, both in this unit


# --- between points


class RadiusVariable:
    def __init__(self, numberOfPoints=12, maxDistance=None): self.numberOfPoints, self.maxDistance = numberOfPoints, maxDistance


class RadiusFixed:
    def __init__(self, distance=None, minNumberOfPoints=0): self.distance, self.minNumberOfPoints = distance, minNumberOfPoints


offer("sa.RadiusVariable", RadiusVariable)
offer("sa.RadiusFixed", RadiusFixed)


def radius_of(item):
    if isinstance(item, (RadiusVariable, RadiusFixed)):
        return item
    words = str(blank(item) or "VARIABLE").split()
    kind = {"VARIABLE": RadiusVariable, "FIXED": RadiusFixed}.get(words[0].upper())
    if not kind:
        raise ExecuteError("ERROR 000800: A search radius is VARIABLE or FIXED, with its numbers: %s" % item)
    given = [float(v) if v != "#" else None for v in words[1:3]]
    return kind(*(d if v is None else v for v, d in zip(given, (12, None) if kind is RadiusVariable else (None, 0))))


def heights_of(d, g, field):
    """The places and values of points. Those without a value are left out."""
    xy, own = dots(g)
    ids = list(g)
    if str(field).upper().startswith("SHAPE"):
        z = shapely.get_coordinates(np.array(list(g.values()), object), include_z=True)[:, 2]
    else:
        value = valued(d, ids, field)
        if value[2]:
            raise ExecuteError("ERROR 000728: The Z value field %s has to hold numbers." % field)
        z = np.array([float(value[0].get(i, math.nan)) for i in ids])[own]
    known = ~np.isnan(z)
    if not known.any():
        raise ExecuteError("ERROR 010151: The points have no values.")
    return xy[known], z[known]


@gives(2)
def Idw(in_point_features, z_field, cell_size=None, power=2, search_radius=None, in_barrier_polyline_features=None):
    from scipy.spatial import cKDTree
    if blank(in_barrier_polyline_features) is not None:
        cannot("Idw with barriers")
    p = float(blank(power) if blank(power) is not None else 2)
    if not p > 0:
        raise ExecuteError("The power has to be more than 0.")
    d, g, sr = features(in_point_features)
    f = plan(g, cell_size, sr)
    xy, z = heights_of(d, g, z_field)
    r = radius_of(search_radius)
    fixed = isinstance(r, RadiusFixed)
    if fixed:
        near, least = float(r.distance or 5 * f.cx), int(r.minNumberOfPoints or 0)
    else:
        near, least = float(r.maxDistance or math.inf), int(r.numberOfPoints or 12)
    tree = cKDTree(xy)
    # As many as any cell needs: the points of the fullest circle, or the number asked for.
    x, y = f.x + (np.arange(f.cols) + 0.5) * f.cx, f.top - (np.arange(f.rows) + 0.5) * f.cy
    out = np.full((f.rows, f.cols), np.nan)
    rows = max(1, 200_000 // f.cols)
    for start in range(0, f.rows, rows):
        at = np.stack([a.ravel() for a in np.meshgrid(x, y[start:start + rows])], 1)
        out[start:start + rows] = weighed(tree, z, at, p, near, least, fixed).reshape(-1, f.cols)
    return made(masked(out, f), f)


def weighed(tree, z, at, p, near, least, fixed):
    """Values at places from those of the points round them, by the inverse of the distance. On a point it is that point's."""
    if fixed:
        many = tree.query_ball_point(at, near * (1 + 1e-12), return_length=True)
        k = max(int(many.max()), least)
    else:
        k = least
    k = min(k, len(z))
    if k < 1:
        return np.full(len(at), np.nan)
    out = np.empty(len(at))
    step = max(1, 4_000_000 // k)
    for s in range(0, len(at), step):
        d, i = tree.query(at[s:s + step], k=np.arange(1, k + 1))
        use = d <= near * (1 + 1e-12)
        if fixed:
            use |= np.arange(k) < least
        with np.errstate(divide="ignore", invalid="ignore"):
            # Against the nearest, so that a high power stays a number.
            w = np.where(use, (np.where(d[:, :1] > 0, d[:, :1], 1) / d) ** p, 0)
            on = (d == 0) & use
            w = np.where(on.any(1)[:, None], on, w)
            out[s:s + step] = (w * z[i]).sum(1) / w.sum(1)
    return out
