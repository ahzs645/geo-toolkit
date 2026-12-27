"""Linear referencing: routes, which are lines with a measure (M) at each corner, and events placed on them by measure.

Shapely carries the measures along where a shape stays as it is, and `measured` puts them on one. Most other tools give
shapes without them, as `hasM` then says.
"""
import math

import numpy as np
import shapely

from .core import Result, choice, find, flag, kept, new, shapes, tool, values, windowed, working
from .data import Field, Layer, along, measured
from .state import ExecuteError, Unsupported, state


def _runs(lines):
    """Lines joined end to end where two of them meet, whatever way each was drawn."""
    return [g for g in shapely.get_parts(shapely.line_merge(shapely.multilinestrings(shapely.get_parts(lines))))]


def _directed(lines, corner):
    """The runs of a route in the order its measures go: from the end nearest to the corner, then on to the nearest end of what is left."""
    box = shapely.total_bounds(lines)
    at, left, out = np.array([box[0 if "LEFT" in corner else 2], box[1 if "LOWER" in corner else 3]]), _runs(lines), []
    while left:
        far = [(math.dist(at, end[:2]), n, back) for n, g in enumerate(left) for back, end in enumerate((g.coords[0], g.coords[-1]))]
        _, n, back = min(far)
        g = left.pop(n)
        out.append(g.reverse() if back else g)
        at = out[-1].coords[-1][:2]
    return out


def _steps(g):
    """How far along a line each of its corners lies."""
    xy = shapely.get_coordinates(g)
    return np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T))])


@tool("lr.CreateRoutes")
def CreateRoutes(in_line_features, route_id_field, out_feature_class, measure_source="LENGTH", from_measure_field=None, to_measure_field=None, coordinate_priority="UPPER_LEFT", measure_factor=1, measure_offset=0, ignore_gaps="IGNORE", build_index="INDEX"):
    d, ids = find(in_line_features)
    if d.shape != "Polyline":
        raise ExecuteError("ERROR 000366: Invalid geometry type: %s holds no lines" % in_line_features)
    how = choice(measure_source, "LENGTH", "ONE_FIELD", "TWO_FIELDS")
    corner = choice(coordinate_priority, "UPPER_LEFT", "LOWER_LEFT", "UPPER_RIGHT", "LOWER_RIGHT")
    factor, offset, close = float(measure_factor), float(measure_offset), flag(ignore_gaps, "IGNORE", "NO_IGNORE")
    name = d.field(str(route_id_field)).name
    first = d.field(str(from_measure_field)).name if how != "LENGTH" else None
    last = d.field(str(to_measure_field)).name if how == "TWO_FIELDS" else None
    sr = working(d.sr)
    lines = windowed([shapes(d, ids, sr)], sr, [d])[0]
    groups = {}
    for i, g in lines.items():
        key = d.rows[i][name]
        if key is not None and key != "":
            groups.setdefault(key, []).append((i, g))
    o = new(out_feature_class, "Polyline", sr, [d.field(name).copy()])
    for key in sorted(groups):
        parts = []
        if how == "TWO_FIELDS":
            for i, g in groups[key]:
                a, b = d.rows[i][first], d.rows[i][last]
                if a is None or b is None:
                    state.say(1, "The line with object ID %d has no measures and was left out of its route." % i)
                    continue
                whole, at = g.length or 1, 0.0
                for part in shapely.get_parts(g):
                    steps = at + _steps(part)
                    parts.append(measured(part, (a + (b - a) * steps / whole) * factor + offset))
                    at = steps[-1]
            parts.sort(key=lambda g: min(m := shapely.get_coordinates(g, include_m=True)[:, 2]) + max(m))
        else:
            lengths = {}
            if how == "ONE_FIELD":
                # Each line has its own measure from end to end, so they are followed line by line.
                for i, g in groups[key]:
                    lengths[i] = float(d.rows[i][first] or 0)
            at, before = 0.0, None
            for run in _directed([g for _, g in groups[key]], corner):
                if before is not None and not close:
                    at += math.dist(before, run.coords[0][:2])
                steps = _steps(run)
                if how == "ONE_FIELD":
                    # What each stretch between two corners counts for: its share of the line it lies on.
                    mids = shapely.line_interpolate_point(run, (steps[1:] + steps[:-1]) / 2)
                    own = [min(groups[key], key=lambda line: line[1].distance(p)) for p in mids]
                    steps = np.concatenate([[0.0], np.cumsum([s * lengths[i] / g.length for s, (i, g) in zip(np.diff(steps), own)])])
                parts.append(measured(run, (at + steps) * factor + offset))
                at, before = at + steps[-1], run.coords[-1][:2]
        if parts:
            o.add({name: key}, parts[0] if len(parts) == 1 else shapely.multilinestrings(parts))
    return Result(o.path)


def _places(route, m):
    """Where a measure lies on a route: the parts and how far along each."""
    out = []
    for part in shapely.get_parts(route):
        ms, steps = shapely.get_coordinates(part, include_m=True)[:, -1], _steps(part)
        for a, b, s, t in zip(ms, ms[1:], steps, steps[1:]):
            if min(a, b) - 1e-9 <= m <= max(a, b) + 1e-9:
                out.append((part, s if a == b else s + (t - s) * (min(max(m, min(a, b)), max(a, b)) - a) / (b - a)))
                break
    return out


def _heading(part, at):
    """The way a line runs at a distance along it, in radians counterclockwise from east."""
    steps = _steps(part)
    n = min(max(int(np.searchsorted(steps, at, "right")) - 1, 0), len(steps) - 2)
    (x, y), (u, v) = shapely.get_coordinates(part)[n:n + 2]
    return math.atan2(v - y, u - x)


@tool("lr.MakeRouteEventLayer", fixed={"add_error_field": ("FALSE",)})
def MakeRouteEventLayer(in_routes, route_id_field, in_table, in_event_properties, out_layer, offset_field=None, add_error_field="NO_ERROR_FIELD", add_angle_field="NO_ANGLE_FIELD", angle_type="NORMAL", complement_angle="ANGLE", offset_direction="LEFT", point_event_type="POINT"):
    d, ids = find(in_routes)
    if not d.hasM:
        raise ExecuteError("ERROR 000370: %s has no measures (M)" % in_routes)
    words = str(in_event_properties).replace(";", " ").split()
    kind = choice(words[1], "POINT", "LINE") if len(words) > 1 else None
    if len(words) != (4 if kind == "LINE" else 3):
        raise ExecuteError("The event properties name a route field, POINT or LINE, and the fields with the measures: %s" % in_event_properties)
    t, rows = find(in_table)
    by, marks = t.field(words[0]).name, [t.field(w).name for w in words[2:]]
    beside = t.field(str(offset_field)).name if offset_field else None
    turn, several = flag(add_angle_field, "ANGLE_FIELD", "NO_ANGLE_FIELD"), choice(point_event_type, "POINT", "MULTIPOINT") == "MULTIPOINT"
    normal, other = choice(angle_type, "NORMAL", "TANGENT") == "NORMAL", flag(complement_angle, "COMPLEMENT", "ANGLE")
    side = 1 if choice(offset_direction, "LEFT", "RIGHT") == "LEFT" else -1
    key = d.field(str(route_id_field)).name
    text = lambda v: None if v is None else str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)
    routes = {}
    for i in ids:
        if d.rows[i]["SHAPE"] is not None:
            routes.setdefault(text(d.rows[i][key]), []).append(d.rows[i]["SHAPE"])
    fields = kept(t) + ([Field("LOC_ANGLE", "Double")] if turn and kind == "POINT" else [])
    o = new("in_memory/%s_events" % "".join(c if c.isalnum() else "_" for c in str(out_layer)), "Polyline" if kind == "LINE" else "Multipoint" if several else "Point", d.sr, fields)
    lost = 0
    for i in rows:
        mine, at = routes.get(text(t.rows[i][by]), ()), [t.rows[i][m] for m in marks]
        away = side * float((t.rows[i][beside] if beside else 0) or 0)
        shape, more = None, {}
        if None in at:
            pass
        elif kind == "POINT":
            points = []
            for part, s in [p for route in mine for p in _places(route, float(at[0]))]:
                p, way = part.interpolate(s), _heading(part, s)
                points.append(shapely.Point(p.x - away * math.sin(way), p.y + away * math.cos(way)))
                if turn and not more:
                    more["LOC_ANGLE"] = (math.degrees(way) + (90 if normal else 0) + (180 if other else 0)) % 360
            shape = shapely.MultiPoint(points) if points and several else points[0] if points else None
        else:
            shape = _between(mine, *map(float, at))
            if shape is not None and away:
                shape = shapely.offset_curve(shape, away, join_style="mitre")
        lost += shape is None
        o.add({**values(t, i, t.copied()), **more}, shape)
    if lost:
        state.say(1, "%d of the %d events have no place on a route and have no shape in %s." % (lost, len(rows), out_layer))
    if turn and kind == "POINT":
        state.say(0, "LOC_ANGLE counts counterclockwise from east" + (", at right angles to the left of the route." if normal else "."))
    return Result(state.layer(Layer(str(out_layer), o, "", None, False)))


def _between(routes, a, b):
    """The stretches of routes between two measures, with their measures."""
    low, high, out = min(a, b), max(a, b), []
    for part in [p for route in routes for p in shapely.get_parts(route)]:
        ms, steps = shapely.get_coordinates(part, include_m=True)[:, -1], _steps(part)
        up = ms[-1] >= ms[0]
        if np.any(np.diff(ms) * (1 if up else -1) < 0):
            raise Unsupported("line events on a route whose measures go up and down")
        rising, places = (ms, steps) if up else (ms[::-1], steps[::-1])
        if high <= rising[0] or low >= rising[-1]:
            continue
        s, t = sorted(np.interp([low, high], rising, places))
        piece = along(part, s, t)
        if piece.length:
            out.append(measured(piece, np.interp(s + _steps(piece), steps, ms)))
    return None if not out else out[0] if len(out) == 1 else shapely.multilinestrings(out)
