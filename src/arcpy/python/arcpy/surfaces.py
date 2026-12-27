"""Areas, volumes, slopes and sight over the ground, the ground being flat triangles between the centres of a raster's cells."""
import math
import os

import numpy as np
import shapely

from . import core as T, grids
from .core import tool
from .data import Field
from .heights import heights
from .raster import agreed, analysis, blank, cannot, chosen, made, masked, note, placed, ras, sample
from .spatial import gives
from .state import ExecuteError, state


def measured(r):
    """A raster whose cells have a size in a unit of length."""
    if r.sr and r.sr.type == "Geographic":
        raise ExecuteError("%s is in degrees, so it has no lengths, areas and slopes. Project it first with Project Raster." % (r.name or "The surface"))
    return r


def triangles(z):
    """The heights of the corners of both triangles between each four cell centres: two arrays of rows, columns and corners.

    The corners go round the same way: left top, left bottom, right top; and right bottom, right top, left bottom."""
    a, b, c, d = z[:-1, :-1], z[:-1, 1:], z[1:, :-1], z[1:, 1:]
    return np.stack([a, c, b], -1), np.stack([d, b, c], -1)


def grades(first, second, cx, cy):
    """How steep both triangles are: up a unit for each unit along."""
    return (np.hypot((first[..., 2] - first[..., 0]) / cx, (first[..., 1] - first[..., 0]) / cy),
            np.hypot((second[..., 2] - second[..., 0]) / cx, (second[..., 1] - second[..., 0]) / cy))


def above(t, flat):
    """For triangles by the heights of their corners over a plane: how much of the area `flat` is over it, and the volume between."""
    c, b, a = np.moveaxis(np.sort(t, -1), -1, 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        tip = a * a / ((a - b) * (a - c))  # the share of a triangle with one corner over the plane
        toe = c * c / ((a - c) * (b - c))  # and the share under it of one with two
    share = np.where(c >= 0, 1.0, np.where(a <= 0, 0.0, np.where(b > 0, 1 - toe, tip)))
    volume = np.where(c >= 0, (a + b + c) / 3, np.where(a <= 0, 0.0, np.where(b > 0, (a + b + c) / 3 - toe * c / 3, tip * a / 3)))
    return share * flat, volume * flat


@tool("ddd.SurfaceVolume")
def SurfaceVolume(in_surface, out_text_file=None, reference_plane="ABOVE", base_z=None, z_factor=1, pyramid_level_resolution=0):
    r = measured(ras(in_surface))
    side, zf, f = chosen(reference_plane, "ABOVE"), float(blank(z_factor) or 1), r.frame
    if side not in ("ABOVE", "BELOW"):
        raise ExecuteError("Unknown reference plane: %s" % reference_plane)
    if r.minimum is None:
        raise ExecuteError("%s has no cells with a height." % r.name)
    base = float(base_z) if blank(base_z) is not None else (r.minimum if side == "ABOVE" else r.maximum)
    sign, half, sums = 1 if side == "ABOVE" else -1, f.cx * f.cy / 2, np.zeros(3)
    z = r.nan()
    for at in range(0, f.rows - 1, 512):
        both = triangles((z[at:at + 513] - base) * zf * sign)
        for t, g in zip(both, grades(*both, f.cx, f.cy)):
            t, g = t[~np.isnan(g)], g[~np.isnan(g)]
            flat, volume = above(t, half)
            sums += flat.sum(), (flat * np.hypot(1, g)).sum(), volume.sum()
    state.say(0, "2D Area= %.10g    3D Area= %.10g    Volume= %.10g" % tuple(sums))
    path = blank(out_text_file)
    if path is not None:
        path = str(path).replace("\\", "/")
        path += "" if "." in path.rsplit("/", 1)[-1] else ".txt"
        old = os.path.exists(path)  # another run adds a line
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "a", encoding="utf-8") as file:
            if not old:
                file.write("Dataset, Plane_Height, Reference, Z_Factor, Area_2D, Area_3D, Volume\n")
            file.write('"%s", %.2f, %s, %.6f, %.10g, %.10g, %.10g\n' % (r.path, base, side, zf, *sums))
    return T.Result(path or "")


@gives(2)
def CutFill(in_before_surface, in_after_surface, z_factor=1):
    before, after, zf = measured(ras(in_before_surface)), ras(in_after_surface), float(blank(z_factor) or 1)
    f = analysis([before, after])
    gone = masked((sample(before, f, "BILINEAR") - sample(after, f, "BILINEAR")) * zf, f)
    known = ~np.isnan(gone)
    kind = np.where(known, np.sign(np.where(known, gone, 0)), -9).astype(int)
    label = grids.regions(kind, True)
    got, first, back, count = np.unique(label[known], return_index=True, return_inverse=True, return_counts=True)
    order = np.argsort(first)
    rank = np.empty(len(got), int)
    rank[order] = np.arange(1, len(got) + 1)
    out = np.full(gone.shape, np.nan)
    out[known] = rank[back]
    r, cell = made(out, f, True), f.cx * f.cy
    volume = np.bincount(back.ravel(), gone[known], len(got)) * cell
    r.table = ([Field("Value", "Integer"), Field("Count", "Double"), Field("VOLUME", "Double"), Field("AREA", "Double")],
               {n: {"Value": n, "Count": float(count[k]), "VOLUME": float(volume[k]), "AREA": float(count[k] * cell), "SHAPE": None} for n, k in enumerate(order, 1)})
    state.say(0, "Cut (removed): %.10g    Fill (added): %.10g" % (volume[volume > 0].sum(), -volume[volume < 0].sum()))
    return r


# --- statistics of the ground under features

NAMES = {"Z": "Z", "Z_MIN": "Z_Min", "Z_MAX": "Z_Max", "Z_MEAN": "Z_Mean", "SURFACE_AREA": "SArea", "SURFACE_LENGTH": "SLength", "MIN_SLOPE": "Min_Slope", "MAX_SLOPE": "Max_Slope", "AVG_SLOPE": "Avg_Slope"}
FITS = {"Point": "Z", "Multipoint": "Z_MIN Z_MAX Z_MEAN", "Polyline": "Z_MIN Z_MAX Z_MEAN SURFACE_LENGTH MIN_SLOPE MAX_SLOPE AVG_SLOPE", "Polygon": "Z_MIN Z_MAX Z_MEAN SURFACE_AREA MIN_SLOPE MAX_SLOPE AVG_SLOPE"}


def summed(size, middle, slope, low, high, least):
    """What a line or an area is, of parts with a size on the slope, the height of their middle and a slope."""
    whole = size.sum()
    out = {"Z_MIN": low, "Z_MAX": high, "Z_MEAN": (size * middle).sum() / whole if whole else middle.mean()}
    keep = size >= least
    if whole and keep.any():
        out.update(MIN_SLOPE=100 * slope[keep].min(), MAX_SLOPE=100 * slope[keep].max(), AVG_SLOPE=100 * (size * slope)[keep].sum() / size[keep].sum())
    return whole, out


def along(parts, least=0.0):
    """The same of lines whose corners have heights: parts of x, y and z."""
    legs = [np.concatenate([p[:-1], p[1:]], 1) for p in parts if len(p) > 1]
    legs = np.concatenate(legs) if legs else np.empty((0, 6))
    legs = legs[~np.isnan(legs).any(1)]
    if not len(legs):
        return None
    flat, up = np.hypot(legs[:, 3] - legs[:, 0], legs[:, 4] - legs[:, 1]), np.abs(legs[:, 5] - legs[:, 2])
    with np.errstate(divide="ignore", invalid="ignore"):
        slope = np.where(flat > 0, up / flat, np.where(up > 0, np.inf, 0))
    z = legs[:, [2, 5]]
    size, out = summed(np.hypot(flat, up), z.mean(1), slope, z.min(), z.max(), least)
    # A line that goes straight up has a slope of -1.
    return size, {k: -1.0 if v == np.inf or v != v else float(v) for k, v in out.items()}


def under(r, z, g, least=0.0):
    """The same of the ground under a polygon."""
    f = r.frame
    west, south, east, north = g.bounds
    c0, c1 = (max(0, min(f.cols - 1, math.floor((x - f.x) / f.cx - 0.5) + k)) for x, k in ((west, 0), (east, 1)))
    r0, r1 = (max(0, min(f.rows - 1, math.floor((f.top - y) / f.cy - 0.5) + k)) for y, k in ((north, 0), (south, 1)))
    if c1 <= c0 or r1 <= r0:
        return None
    xs, ys = f.x + (np.arange(c0, c1 + 1) + 0.5) * f.cx, f.top - (np.arange(r0, r1 + 1) + 0.5) * f.cy
    first, second = triangles(z[r0:r1 + 1, c0:c1 + 1])
    slopes = grades(first, second, f.cx, f.cy)
    # The squares that the edge of the polygon can cross: those of points close along it, and their neighbours.
    at = shapely.get_coordinates(shapely.segmentize(shapely.boundary(g), min(f.cx, f.cy) / 2))
    edge = np.zeros((len(ys) + 1, len(xs) + 1), bool)
    a, b = np.floor((ys[0] - at[:, 1]) / f.cy).astype(int), np.floor((at[:, 0] - xs[0]) / f.cx).astype(int)
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            edge[np.clip(a + i, -1, len(ys) - 1), np.clip(b + j, -1, len(xs) - 1)] = True
    edge = edge[:len(ys) - 1, :len(xs) - 1]
    shapely.prepare(g)
    midst = np.meshgrid((xs[1:] + xs[:-1]) / 2, (ys[1:] + ys[:-1]) / 2)
    inside = ~edge
    inside[inside] = shapely.contains_xy(g, midst[0][inside], midst[1][inside])
    sizes, middles, steep, lows, highs = [], [], [], [], []
    for t, s, turn in ((first, slopes[0], 1), (second, slopes[1], -1)):
        whole, part = inside & ~np.isnan(s), np.argwhere(edge & ~np.isnan(s))
        k = t[whole]
        if len(k):
            sizes.append(np.hypot(1, s[whole]) * f.cx * f.cy / 2), middles.append(k.mean(1)), steep.append(s[whole]), lows.append(k.min()), highs.append(k.max())
        if not len(part):
            continue
        i, j = part.T
        x, y = xs[j + (turn < 0)], ys[i + (turn < 0)]
        ring = np.stack([np.stack([x, y], 1), np.stack([x, y - turn * f.cy], 1), np.stack([x + turn * f.cx, y], 1)], 1)
        cut = shapely.intersection(shapely.polygons(ring), g)
        flat = shapely.area(cut)
        keep = flat > 1e-9 * f.cx * f.cy
        if not keep.any():
            continue
        k, steepness = t[i, j], s[i, j]
        tilt = np.stack([(k[:, 2] - k[:, 0]) / (turn * f.cx), (k[:, 1] - k[:, 0]) / (-turn * f.cy)], 1)
        plane = lambda n, xy: k[n, 0] + ((xy - ring[n, 0]) * tilt[n]).sum(1)
        n = np.flatnonzero(keep)
        sizes.append(flat[n] * np.hypot(1, steepness[n])), steep.append(steepness[n]), middles.append(plane(n, shapely.get_coordinates(shapely.centroid(cut[n]))))
        xy, of = shapely.get_coordinates(cut[n], return_index=True)
        ends = plane(n[of], xy)
        lows.append(ends.min()), highs.append(ends.max())
    if not sizes:
        return None
    size, out = summed(np.concatenate(sizes), np.concatenate(middles), np.concatenate(steep), min(lows), max(highs), least)
    return size, {k: float(v) for k, v in out.items()}


def asked(item, known, shape, name):
    """The properties a tool is asked for, which have to fit the shape."""
    out = [n.strip().upper() for n in (item if isinstance(item, (list, tuple)) else str(item).split(";")) if n.strip()]
    for n in out:
        if n not in known:
            raise ExecuteError("%s has no property %s for a %s layer. It has %s." % (name, n, str(shape).lower(), ", ".join(known)))
    return out


def written(d, ids, names, labels, found, whole=()):
    """Puts numbers into the fields of a layer, which it gets where it has none."""
    for n in names:
        if not d.has(labels[n]):
            d.fields.append(Field(labels[n], "Integer" if n in whole else "Double"))
            for row in d.rows.values():
                row[labels[n]] = None
        field = d.field(labels[n]).name
        for i in ids:
            d.rows[i][field] = found.get(i, {}).get(n)


@tool("ddd.AddSurfaceInformation")
def AddSurfaceInformation(in_feature_class, in_surface, out_property, method="BILINEAR", sample_distance=None, z_factor=1, pyramid_level_resolution=0, noise_filtering=0):
    if chosen(method, "BILINEAR") != "BILINEAR":
        cannot("AddSurfaceInformation with the %s method, which is one of TIN surfaces" % method)
    r, zf, least = ras(in_surface), float(blank(z_factor) or 1), float(blank(noise_filtering) or 0)
    d, ids = T.edit(in_feature_class)
    names = asked(out_property, FITS.get(str(d.shape).capitalize(), "").split(), d.shape, "Add Surface Information")
    if d.shape == "Polygon" or set(names) - {"Z", "Z_MIN", "Z_MAX", "Z_MEAN"}:
        measured(r)
    step, z, found = float(sample_distance) if blank(sample_distance) is not None else min(r.frame.cx, r.frame.cy), r.nan() * zf if d.shape == "Polygon" else None, {}
    for i, g in placed(in_feature_class, r.sr)[1].items():
        if g.is_empty:
            continue
        if d.shape == "Polygon":
            got = under(r, z, g, least)
            if got:
                found[i] = {**got[1], "SURFACE_AREA": float(got[0])}
        elif d.shape == "Polyline":
            parts = [shapely.get_coordinates(p) for p in shapely.get_parts(shapely.segmentize(shapely.force_2d(g), step))]
            got = along([np.column_stack([p, heights(r, p) * zf]) for p in parts], least)
            if got:
                found[i] = {**got[1], "SURFACE_LENGTH": float(got[0])}
        else:
            h = heights(r, shapely.get_coordinates(g)) * zf
            h = h[~np.isnan(h)]
            if len(h):
                found[i] = {"Z": float(h[0]), "Z_MIN": float(h.min()), "Z_MAX": float(h.max()), "Z_MEAN": float(h.mean())}
    written(d, ids, names, NAMES, found)
    if len(found) < len(ids):
        note("AddSurfaceInformation: %d features lie outside the surface or over NoData and got no values." % (len(ids) - len(found)))
    return T.Result(d.path)


HIGH = {**NAMES, "POINT_COUNT": "PointCount", "LENGTH_3D": "Length3D", "VERTEX_COUNT": "VertexCnt"}


@tool("ddd.AddZInformation")
def AddZInformation(in_feature_class, out_property, noise_filtering=None):
    d, ids = T.edit(in_feature_class)
    if not d.hasZ:
        raise ExecuteError("%s has no heights: run Interpolate Shape or Feature To 3D By Attribute first." % d.name)
    fits = {"Point": "Z", "Multipoint": "POINT_COUNT Z_MIN Z_MAX Z_MEAN"}.get(str(d.shape).capitalize(), "VERTEX_COUNT LENGTH_3D Z_MIN Z_MAX Z_MEAN MIN_SLOPE MAX_SLOPE AVG_SLOPE")
    names, found = asked(out_property, fits.split(), d.shape, "Add Z Information"), {}
    least = float(noise_filtering) if blank(noise_filtering) is not None and str(noise_filtering).upper() != "NO_FILTER" else 0.0
    for i, g in T.shapes(d, ids).items():
        xyz = shapely.get_coordinates(g, include_z=True)
        if not len(xyz) or np.isnan(xyz[:, 2]).all():
            continue
        if str(d.shape).capitalize() in ("Point", "Multipoint"):
            z = xyz[:, 2][~np.isnan(xyz[:, 2])]
            found[i] = {"Z": float(z[0]), "POINT_COUNT": len(xyz), "Z_MIN": float(z.min()), "Z_MAX": float(z.max()), "Z_MEAN": float(z.mean())}
        else:
            lines = shapely.get_parts(g) if d.shape == "Polyline" else shapely.get_rings(g)
            got = along([shapely.get_coordinates(p, include_z=True) for p in lines], least)
            found[i] = {"VERTEX_COUNT": len(xyz), **({**got[1], "LENGTH_3D": float(got[0])} if got else {})}
    written(d, ids, names, HIGH, found, ("POINT_COUNT", "VERTEX_COUNT"))
    return T.Result(d.path)


@tool("ddd.FeatureTo3DByAttribute")
def FeatureTo3DByAttribute(in_features, out_feature_class, height_field, to_height_field=None):
    d, ids = T.find(in_features)
    if not d.shape:
        raise ExecuteError("%s has no shapes." % d.name)
    names = [d.field(n).name for n in (height_field, to_height_field) if blank(n) is not None]
    if len(names) > 1 and d.shape != "Polyline":
        raise ExecuteError("Only lines take a second height field.")
    out, flat = T.new(out_feature_class, d.shape, d.sr, T.kept(d)), 0
    copied = d.copied()
    for i, g in T.shapes(d, ids).items():
        ends = [d.get(i, n) for n in names]
        if any(v is None for v in ends):
            flat += 1
            ends = [0.0]
        xy = shapely.get_coordinates(g)
        far = [np.zeros(len(xy))]
        if len(ends) > 1:
            # Along each part, so that a line in two parts goes on where it stopped.
            legs = [shapely.get_coordinates(p) for p in shapely.get_parts(g)]
            legs = np.concatenate([np.concatenate([[0], np.hypot(*np.diff(p, axis=0).T)]) for p in legs])
            far = [np.cumsum(legs) / (legs.sum() or 1)]
        z = float(ends[0]) + (float(ends[-1]) - float(ends[0])) * far[0]
        out.add({copied[f.name]: d.get(i, f.name) for f in d.fields if f.name in copied}, shapely.set_coordinates(shapely.force_3d(g), np.column_stack([xy, z])))
    out.high = True
    if flat:
        note("FeatureTo3DByAttribute: %d features have no height in %s and were put at 0." % (flat, " or ".join(names)))
    return T.Result(out.path)


# --- sight


def profile(r, z, a, b):
    """How far from the first point and how high the ground is along a straight line, at each line between cell centres it crosses."""
    f, whole = r.frame, math.hypot(b[0] - a[0], b[1] - a[1])
    at = [np.linspace(0, 1, max(2, math.ceil(whole / min(f.cx, f.cy)) + 1))]
    for start, end, zero, size, n in ((a[0], b[0], f.x + f.cx / 2, f.cx, f.cols), (a[1], b[1], f.y + f.cy / 2, f.cy, f.rows)):
        if abs(end - start) > 1e-12:
            low, high = sorted(((start - zero) / size, (end - zero) / size))
            k = np.arange(max(0, math.ceil(low)), min(n - 1, math.floor(high)) + 1)
            at.append((zero + k * size - start) / (end - start))
    at = np.unique(np.clip(np.concatenate(at), 0, 1))
    at = at[np.concatenate([[True], np.diff(at) > 1e-9])]
    return at * whole, heights(r, np.column_stack([a[0] + (b[0] - a[0]) * at, a[1] + (b[1] - a[1]) * at])) * z


@tool("ddd.LineOfSight")
def LineOfSight(in_surface, in_line_feature_class, out_los_feature_class, out_obstruction_feature_class=None, use_curvature="NO_CURVATURE", use_refraction="NO_REFRACTION", refraction_factor=0.13, pyramid_level_resolution=0, in_features=None, output_graphing_attributes="OUTPUT_GRAPHING_ATTRIBUTES"):
    if blank(in_features) is not None:
        cannot("LineOfSight with multipatch features")
    r = measured(ras(in_surface))
    d, shapes = placed(in_line_feature_class, r.sr)
    if d.shape != "Polyline":
        raise ExecuteError("Line Of Sight needs lines from an observer to a target. Construct Sight Lines makes them.")
    graph = agreed(output_graphing_attributes, "OUTPUT_GRAPHING_ATTRIBUTES", True)
    unit = r.sr.metersPerUnit if r.sr else 1
    bend = (1 - (float(blank(refraction_factor) or 0.13) if agreed(use_refraction, "REFRACTION") else 0)) / 12740000 * unit if agreed(use_curvature, "CURVATURE") else 0.0
    more = [Field(n, "Double") for n in ("OBSERVERZ", "TARGETZ", "OBSTR_DIST")] if graph else []
    out = T.new(out_los_feature_class, "Polyline", r.sr, [Field("SourceOID", "Integer"), Field("VisCode", "Integer"), Field("TarIsVis", "Integer"), Field("OBSTR_MPID", "Integer"), *more])
    stops = T.new(out_obstruction_feature_class, "Point", r.sr, [Field("SourceOID", "Integer")]) if blank(out_obstruction_feature_class) is not None else None
    out.high = True
    if stops:
        stops.high = True
    own, lost = {f.name.upper(): f.name for f in d.fields}, 0
    offset = lambda i, name, usual: usual if name not in own or d.get(i, own[name]) is None else float(d.get(i, own[name]))
    for i, g in shapes.items():
        xyz = shapely.get_coordinates(g, include_z=True)[[0, -1]]
        far, z = profile(r, 1.0, xyz[0], xyz[1])
        if len(far) < 2 or np.isnan(z).any():
            lost += 1
            continue
        high = d.hasZ and not np.isnan(xyz[:, 2]).any()
        eye = (xyz[0, 2] if high else z[0]) + offset(i, "OFFSETA", 0.0 if high else 1.0)
        target = (xyz[1, 2] if high else z[-1]) + offset(i, "OFFSETB", 0.0)
        drop = far * far * bend
        low = z - drop
        with np.errstate(divide="ignore", invalid="ignore"):
            steep = np.where(far > 0, (low - eye) / far, -np.inf)
        aim = (target - drop[-1] - eye) / far[-1]
        # The first place where the ground is over the straight line to the target, a hair being no obstacle.
        over = np.flatnonzero(steep[1:-1] > aim + 1e-9 * (1 + abs(aim))) + 1
        clear, stop = not len(over), None
        if not clear:
            k = over[0]
            u, v = low[k - 1] - eye - aim * far[k - 1], low[k] - eye - aim * far[k]
            stop = far[k - 1] + (far[k] - far[k - 1]) * (u / (u - v) if u < 0 else 0)
        # Ground is seen where no ground before it stands steeper.
        best, runs, seen, start = -np.inf, {1: [], 2: []}, True, 0.0
        for k in range(1, len(far)):
            if steep[k] >= best - 1e-12:
                if not seen:
                    u, v = low[k - 1] - eye - best * far[k - 1], low[k] - eye - best * far[k]
                    here = far[k - 1] + (far[k] - far[k - 1]) * (u / (u - v) if v > u else 1)
                    runs[2].append((start, here))
                    seen, start = True, here
                best = steep[k]
            elif seen:
                if far[k - 1] > start:
                    runs[1].append((start, far[k - 1]))
                seen, start = False, far[k - 1]
        if far[-1] > start:
            runs[1 if seen else 2].append((start, far[-1]))
        way = (xyz[1, :2] - xyz[0, :2]) / far[-1]

        def ground(a, b):
            s = np.concatenate([[a], far[(far > a + 1e-9) & (far < b - 1e-9)], [b]])
            return np.column_stack([xyz[0, :2] + way * s[:, None], np.interp(s, far, z)])
        facts = {"SourceOID": i, "TarIsVis": int(clear), "OBSTR_MPID": -9999 if clear else -1}
        if graph:
            facts.update(OBSERVERZ=float(eye), TARGETZ=float(target), OBSTR_DIST=-1.0 if clear else float(stop))
        for code, spans in runs.items():
            if spans:
                out.add({**facts, "VisCode": code}, shapely.multilinestrings([shapely.linestrings(ground(a, b)) for a, b in spans]) if len(spans) > 1 else shapely.linestrings(ground(*spans[0])))
        if stops and not clear:
            stops.add({"SourceOID": i}, shapely.points(np.append(xyz[0, :2] + way * stop, np.interp(stop, far, z))))
    if lost:
        note("LineOfSight: %d lines have no length, reach outside the surface or cross NoData and were left out." % lost)
    return T.Result(out.path)


HEIGHTS = "SHAPE.Z SPOT Z Z_VALUE HEIGHT ELEV ELEVATION CONTOUR".split()


@tool("ddd.ConstructSightLines")
def ConstructSightLines(in_observer_points, in_target_features, out_line_feature_class, observer_height_field=None, target_height_field=None, join_field=None, sample_distance=1, output_the_direction="NOT_OUTPUT_THE_DIRECTION", sampling_method="2D_DISTANCE"):
    if chosen(sampling_method, "2D_DISTANCE") != "2D_DISTANCE":
        cannot("ConstructSightLines with distances along slopes")
    a, near = placed(in_observer_points, None)
    b, there = placed(in_target_features, a.sr)
    if a.shape != "Point":
        raise ExecuteError("The observers have to be points.")
    absent = lambda name: blank(name) is None or str(name).upper() in ("<NONE>", "NONE", "NO_JOIN_FIELD")

    def height(d, name):
        """How high the points of a feature are: a function of its row and place, or None."""
        own = {f.name.upper(): f.name for f in d.fields}
        if blank(name) is None:
            name = next((n for n in HEIGHTS if (d.hasZ if n == "SHAPE.Z" else n in own)), None)
        if absent(name):
            return None
        if str(name).upper() == "SHAPE.Z":
            if not d.hasZ:
                raise ExecuteError("%s has no heights in its shapes." % d.name)
            return lambda i, z: z
        field = d.field(name).name
        return lambda i, z: np.full(len(z), float(d.get(i, field) or 0))
    up, down, turn = height(a, observer_height_field), height(b, target_height_field), agreed(output_the_direction, "OUTPUT_THE_DIRECTION")
    step = float(blank(sample_distance) or 1)
    fields = [Field("OID_OBSERV", "Integer"), Field("OID_TARGET", "Integer"), Field("DIST_ALONG", "Double")] + ([Field("AZIMUTH", "Double"), Field("VERT_ANGLE", "Double")] if turn else [])
    out = T.new(out_line_feature_class, "Polyline", a.sr, fields)
    high = up is not None and down is not None
    out.high = high
    aims = {}
    for i, g in there.items():
        if b.shape in ("Polyline", "Polygon"):
            some, at = [], 0.0
            for p in shapely.get_parts(shapely.boundary(g) if b.shape == "Polygon" else g):
                far = np.arange(0, p.length + 1e-9 * step, step)
                if b.shape == "Polyline" and p.length - far[-1] > 1e-9 * step:
                    far = np.append(far, p.length)
                elif b.shape == "Polygon" and len(far) > 1 and p.length - far[-1] < 1e-9 * p.length:
                    far = far[:-1]  # where the ring began
                xy = shapely.get_coordinates(shapely.line_interpolate_point(p, far), include_z=True)
                some.append(np.column_stack([xy, far + at]))
                at += p.length
            aims[i] = np.concatenate(some)
        else:
            xyz = shapely.get_coordinates(g, include_z=True)
            aims[i] = np.column_stack([xyz, np.zeros(len(xyz))])
        if len(aims) * len(near) > 2_000_000 or sum(map(len, aims.values())) * len(near) > 2_000_000:
            raise ExecuteError("That is more than two million sight lines. Use a longer sampling distance.")
    same = None if absent(join_field) else (a.field(join_field).name, b.field(join_field).name)
    for i, p in near.items():
        x, y, z = shapely.get_coordinates(p, include_z=True)[0]
        eye = up(i, np.array([z]))[0] if high else 0.0
        for j, aim in aims.items():
            if same and a.get(i, same[0]) != b.get(j, same[1]):
                continue
            top = down(j, aim[:, 2]) if high else np.zeros(len(aim))
            for (tx, ty, _, far), tz in zip(aim, top):
                row = {"OID_OBSERV": i, "OID_TARGET": j, "DIST_ALONG": float(far)}
                if turn:
                    row.update(AZIMUTH=math.degrees(math.atan2(tx - x, ty - y)) % 360, VERT_ANGLE=math.degrees(math.atan2(tz - eye, math.hypot(tx - x, ty - y))) if high else 0.0)
                out.add(row, shapely.linestrings([[x, y, eye], [tx, ty, tz]] if high else [[x, y], [tx, ty]]))
    return T.Result(out.path)
