"""Features from the numbers of a table (lines, ellipses, points), points along lines, and events counted by place."""
import math

import numpy as np
import pyproj
import shapely

from .core import Result, choice, find, flag, kept, new, pieces, shapes, tool, values, windowed, working
from .data import UNITS, Field, Layer, SpatialReference, length_of, outline, unit
from .management import XYTableToPoint
from .state import ExecuteError, Unsupported, state

TURNS = {"DEGREES": math.pi / 180, "MILS": math.pi / 3200, "RADS": 1, "GRADS": math.pi / 200}
STEP = 50_000  # metres between the corners of a line over the ground


class _Ground:
    """Ways over the ellipsoid, between places in a coordinate system."""

    def __init__(self, sr):
        self.globe, self.flat = sr.crs.get_geod() or pyproj.Geod(ellps="WGS84"), sr.type == "Geographic"
        if not self.flat:
            self.there = pyproj.Transformer.from_crs(sr.crs.geodetic_crs, sr.crs, always_xy=True)

    def degrees(self, x, y):
        return (x, y) if self.flat else self.there.transform(x, y, direction="INVERSE")

    def back(self, lon, lat):
        return np.column_stack([lon, lat] if self.flat else self.there.transform(lon, lat))

    def way(self, x, y, turn, far):
        """The line from a place in a direction, in degrees from north."""
        lon, lat = self.degrees(x, y)
        far = np.linspace(0, far, max(2, math.ceil(far / STEP) + 1))
        n = len(far)
        return shapely.LineString(self.back(*self.globe.fwd(np.full(n, lon), np.full(n, lat), np.full(n, turn), far)[:2]))


def _system(d, given):
    return SpatialReference(given) if given else d.sr if d.shape and d.sr else SpatialReference(4326)


def _numbers(d, *names):
    out = []
    for name in names:
        kind = next((f.type for f in d.all_fields() if f.name.upper() == str(name).upper()), None) or d.field(str(name)).type
        if kind in ("String", "Date", "Geometry", "Guid"):
            raise ExecuteError("ERROR 000308: %s does not hold numbers. The fields have to be number fields." % name)
        out.append(str(name))
    return out


def _drawn(in_table, out, spatial_reference, needs, id_field, attributes, kind, draw):
    """One feature a row, with the fields it was made from, or all of them."""
    d, ids = find(in_table)
    sr, needs = _system(d, spatial_reference), _numbers(d, *needs)
    if not sr.crs:
        raise ExecuteError("%s has no coordinate system. Give the tool one." % in_table)
    every = flag(attributes, "ATTRIBUTES", "NO_ATTRIBUTES")
    wanted = [n.upper() for n in [*needs, *([str(id_field)] if id_field else [])]]
    fields = {f.name: f for f in d.all_fields() if f.type not in ("OID", "Geometry") and (every or f.name.upper() in wanted)}
    if d.view:
        fields = {n: f for n, f in fields.items() if d.found(n)}
    names = d.copied()
    oid = [n for n in wanted if n in ("OBJECTID", "FID", "OID")] and not every
    more = [Field("ORIG_FID", "Integer")] if every else [Field("OID_", "Integer")] if oid else []
    rows, lost = {}, 0
    for i in ids:
        got = [d.get(i, n) for n in needs]
        g = None if None in got else draw(sr, *map(float, got))
        lost += g is None
        rows[i] = g
    o = new(out, kind, sr, [Field(names.get(n, n), f.type, f.length, f.aliasName) for n, f in fields.items()] + more)
    lets = windowed([{i: g for i, g in rows.items() if g is not None}], sr, [o])[0]
    for i, g in rows.items():
        if i in lets:
            o.add({**{names.get(n, n): d.get(i, n) for n in fields}, **{f.name: i for f in more}}, g)
    if lost:
        state.say(1, "%d rows lack a number that the shape needs, and were left out." % lost)
    return Result(o.path)


def _planar(line_type, sr):
    how = choice(line_type, "GEODESIC", "GREAT_CIRCLE", "RHUMB_LINE", "NORMAL_SECTION", "PLANAR")
    if how not in ("GEODESIC", "PLANAR"):
        raise Unsupported("the line type " + how)
    if how == "PLANAR" and sr.type == "Geographic":
        raise ExecuteError("Planar shapes need projected coordinates, and these are in degrees.")
    return how == "PLANAR"


@tool("management.XYToLine")
def XYToLine(in_table, out_featureclass, startx_field, starty_field, endx_field, endy_field, line_type="GEODESIC", id_field=None, spatial_reference=None, attributes="NO_ATTRIBUTES"):
    def draw(sr, x, y, u, v):
        if (x, y) == (u, v):
            return None
        if _planar(line_type, sr):
            return shapely.LineString([(x, y), (u, v)])
        ground = _Ground(sr)
        turn, _, far = ground.globe.inv(*ground.degrees(x, y), *ground.degrees(u, v))
        # The ends are the ones given, to the last digit.
        inner = ground.way(x, y, turn, far).coords[1:-1]
        return shapely.LineString([(x, y), *inner, (u, v)])
    return _drawn(in_table, out_featureclass, spatial_reference, (startx_field, starty_field, endx_field, endy_field), id_field, attributes, "Polyline", draw)


@tool("management.BearingDistanceToLine")
def BearingDistanceToLine(in_table, out_featureclass, x_field, y_field, distance_field, distance_units="METERS", bearing_field=None, bearing_units="DEGREES", line_type="GEODESIC", id_field=None, spatial_reference=None, attributes="NO_ATTRIBUTES"):
    metres, turns = unit(distance_units, UNITS), TURNS[choice(bearing_units, *TURNS)]

    def draw(sr, x, y, far, turn):
        far, turn = far * metres, turn * turns
        if not far:
            return None
        if _planar(line_type, sr):
            far /= sr.metersPerUnit
            return shapely.LineString([(x, y), (x + far * math.sin(turn), y + far * math.cos(turn))])
        way = _Ground(sr).way(x, y, math.degrees(turn), far)
        return shapely.LineString([(x, y), *way.coords[1:]])
    return _drawn(in_table, out_featureclass, spatial_reference, (x_field, y_field, distance_field, bearing_field), id_field, attributes, "Polyline", draw)


@tool("management.TableToEllipse")
def TableToEllipse(in_table, out_featureclass, x_field, y_field, major_field, minor_field, distance_units="METERS", azimuth_field=None, azimuth_units="DEGREES", id_field=None, spatial_reference=None, attributes="NO_ATTRIBUTES", geometry_type="LINE", method="GEODESIC"):
    metres, turns = unit(distance_units, UNITS), TURNS[choice(azimuth_units, *TURNS)]
    area = choice(geometry_type, "LINE", "POLYGON") == "POLYGON"
    angle = np.linspace(0, 2 * math.pi, 361)[:-1]

    def draw(sr, x, y, major, minor, turn=0.0):
        a, b, turn = major * metres / 2, minor * metres / 2, turn * turns
        if a <= 0 or b <= 0:
            return None
        # Along the major axis, and to its right.
        along_, across = a * np.cos(angle), b * np.sin(angle)
        if _planar("PLANAR" if choice(method, "GEODESIC", "PLANAR") == "PLANAR" else "GEODESIC", sr):
            along_, across = along_ / sr.metersPerUnit, across / sr.metersPerUnit
            ring = np.column_stack([x + along_ * math.sin(turn) + across * math.cos(turn), y + along_ * math.cos(turn) - across * math.sin(turn)])
        else:
            ground, n = _Ground(sr), len(angle)
            lon, lat = ground.degrees(x, y)
            ring = ground.back(*ground.globe.fwd(np.full(n, lon), np.full(n, lat), np.degrees(turn + np.arctan2(across, along_)), np.hypot(along_, across))[:2])
        ring = np.vstack([ring, ring[:1]])
        return shapely.Polygon(ring) if area else shapely.LineString(ring)
    needs = (x_field, y_field, major_field, minor_field, *([azimuth_field] if azimuth_field else []))
    return _drawn(in_table, out_featureclass, spatial_reference, needs, id_field, attributes, "Polygon" if area else "Polyline", draw)


@tool("management.MakeXYEventLayer")
def MakeXYEventLayer(table, in_x_field, in_y_field, out_layer, spatial_reference=None, in_z_field=None):
    name = "in_memory/%s_events" % "".join(c if c.isalnum() else "_" for c in str(out_layer))
    d = find(XYTableToPoint(table, name, in_x_field, in_y_field, in_z_field, spatial_reference))[0]
    return Result(state.layer(Layer(str(out_layer), d, "", None, False)))


@tool("management.GeneratePointsAlongLines")
def GeneratePointsAlongLines(Input_Features, Output_Feature_Class, Point_Placement="DISTANCE", Distance=None, Percentage=None, Include_End_Points="NO_END_POINTS", Add_Chainage_Fields="NO_CHAINAGE", Distance_Field=None, Distance_Method="PLANAR"):
    d, ids = find(Input_Features)
    if d.shape not in ("Polyline", "Polygon"):
        raise ExecuteError("ERROR 000366: Invalid geometry type: %s holds no lines or polygons" % Input_Features)
    how = choice(Point_Placement, "DISTANCE", "PERCENTAGE", "DISTANCE_FIELD")
    ends, tell = flag(Include_End_Points, "END_POINTS", "NO_END_POINTS"), flag(Add_Chainage_Fields, "ADD_CHAINAGE", "NO_CHAINAGE")
    if how == "DISTANCE" and choice(Distance_Method, "PLANAR", "GEODESIC") == "GEODESIC":
        raise Unsupported("points at geodesic distances")
    sr = working(d.sr)
    by = length_of(Distance, sr) if how == "DISTANCE" and Distance not in (None, "") else float(Percentage) if how == "PERCENTAGE" and Percentage not in (None, "") else None
    if how != "DISTANCE_FIELD" and not (by and by > 0):
        raise ExecuteError("ERROR 000735: %s: a number above 0 is needed" % how.capitalize())
    field = d.field(str(Distance_Field)) if how == "DISTANCE_FIELD" else None
    names = d.copied()
    o = new(Output_Feature_Class, "Point", sr, kept(d) + [Field("ORIG_FID", "Integer")] + ([Field("ORIG_LEN", "Double"), Field("ORIG_SEQ", "Integer")] if tell else []))
    for i, g in windowed([shapes(d, ids, sr)], sr, [d])[0].items():
        line = outline(g)
        long, own = line.length, None
        if field:
            own = d.rows[i][field.name]
            if field.type == "String":
                places = [float(p) for p in pieces(own or "") if p.strip()]
                own = None
                places = sorted({p for p in places if 0 < p <= long * (1 + 1e-12)})
            else:
                places = None
        else:
            own, places = by if how == "DISTANCE" else by / 100 * long, None
        if places is None:
            places = [own * n for n in range(1, int(math.floor(long / own + 1e-9)) + 1)] if own and own > 0 else []
        if ends:
            places = [0.0, *(p for p in places if p < long * (1 - 1e-9)), long]
        for n, at in enumerate(places, 1):
            o.add({**values(d, i, names), "ORIG_FID": i, **({"ORIG_LEN": min(at, long), "ORIG_SEQ": n} if tell else {})}, _at(line, min(at, long)))
    return Result(o.path)


def _at(line, s):
    """The place at a distance along a line. The distances run on from one part to the next."""
    for part in shapely.get_parts(line):
        if s <= part.length:
            return part.interpolate(s)
        s -= part.length
    return shapely.Point(part.coords[-1])


@tool("stats.CollectEvents")
def CollectEvents(Input_Incident_Features, Output_Weighted_Point_Feature_Class):
    d, ids = find(Input_Incident_Features)
    sr, places = working(d.sr), {}
    for g in windowed([shapes(d, ids, sr)], sr, [d])[0].values():
        c = g.centroid
        places[c.x, c.y] = places.get((c.x, c.y), 0) + 1
    o = new(Output_Weighted_Point_Feature_Class, "Point", sr, [Field("ICOUNT", "Integer")])
    for (x, y), n in places.items():
        o.add({"ICOUNT": n}, shapely.Point(x, y))
    most = max(places.values(), default=0)
    state.say(0, "%d places hold %d events. The most at one place is %d." % (len(places), sum(places.values()), most))
    return Result(o.path, "ICOUNT", most)
