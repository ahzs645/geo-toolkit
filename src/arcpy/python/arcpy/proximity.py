"""Neighbours, nearest features, and lines and polygons made from one another. Parameters follow the published tool reference."""
import math

import shapely
from shapely.geometry import LineString, MultiLineString, Point as SPoint

from .core import Result, choice, edit, extent_set, find, flag, inside, kept, layer_of, listed, names_of, new, shapes, tool, values, working
from .data import DIMENSION, Field, SpatialReference, _to, length_of, only
from .state import ExecuteError, Unsupported, state


@tool("analysis.PolygonNeighbors", fixed={"cluster_tolerance": (), "out_linear_units": ("UNKNOWN",), "out_area_units": ("UNKNOWN",)})
def PolygonNeighbors(in_features, out_table, in_fields=None, area_overlap="NO_AREA_OVERLAP", both_sides="BOTH_SIDES", cluster_tolerance=None, out_linear_units=None, out_area_units=None):
    d, ids = find(in_features)
    if d.shape != "Polygon":
        raise ExecuteError("ERROR 000366: Polygon Neighbors takes polygons only")
    fields, g = names_of(in_fields) or ["OBJECTID"], inside(d, ids)
    overlap, both = flag(area_overlap, "AREA_OVERLAP", "NO_AREA_OVERLAP"), flag(both_sides, "BOTH_SIDES", "NO_BOTH_SIDES")
    who, found, order, crossed = {i: tuple(d.get(i, n) for n in fields) for i in g}, {}, list(g), 0
    for a, b in zip(*shapely.STRtree([g[k] for k in order]).query([g[k] for k in order], predicate="intersects")) if order else ():
        a, b = order[a], order[b]
        if a >= b or who[a] == who[b]:
            continue
        shared = g[a].intersection(g[b])
        if shared.area > 1e-6 and not overlap:
            crossed += 1
            continue
        edge = only(g[a].boundary.intersection(g[b].boundary), 1)
        # Points where the two only touch: those on the shared edge do not count.
        nodes = [p for p in shapely.get_parts(shared) if p.geom_type == "Point" and (edge is None or edge.distance(p) > 1e-6)]
        for pair in ((who[a], who[b]), (who[b], who[a])):
            sums = found.setdefault(pair, [0.0, 0.0, 0])
            sums[0], sums[1], sums[2] = sums[0] + shared.area, sums[1] + (0 if edge is None else edge.length), sums[2] + len(nodes)
    if crossed:
        state.say(1, "%d pairs of polygons overlap and are left out. Include area overlaps to have them." % crossed)

    def part(prefix, n):
        f = Field(n, "Integer") if n.upper() in ("OBJECTID", "FID", "OID@") else d.field(n)
        return Field(prefix + f.name, f.type, f.length)

    def rank(values_):
        return [(v is not None, isinstance(v, str), v if v is not None else 0) for v in values_]
    out = new(out_table, None, None, [part("src_", n) for n in fields] + [part("nbr_", n) for n in fields] + ([Field("AREA", "Double")] if overlap else []) + [Field("LENGTH", "Double"), Field("NODE_COUNT", "Integer")])
    for (a, b), (area, length, nodes) in sorted(found.items(), key=lambda x: rank(x[0][0] + x[0][1])):
        if both or rank(a) < rank(b):
            out.add({**{"src_" + n: v for n, v in zip(fields, a)}, **{"nbr_" + n: v for n, v in zip(fields, b)}, **({"AREA": area} if overlap else {}), "LENGTH": length, "NODE_COUNT": nodes})
    return Result(out.path)


# --- nearest


def _angle(a, b):
    """From a to b on the flat: 0 to the east, 90 to the north, and 0 when they meet."""
    return 0.0 if a.equals(b) else math.degrees(math.atan2(b.y - a.y, b.x - a.x))


def _nearest(in_features, near_features, search_radius, method, every):
    """For each input feature its near ones as (distance, near dataset, near id, point on it, point on the near one, angle), nearest first."""
    d, ids = find(in_features)
    if choice(method, "PLANAR", "GEODESIC") == "GEODESIC":
        return _across(d, ids, listed(near_features), search_radius, every)
    r = length_of(search_radius, d.sr) if search_radius not in (None, 0, "0") else None
    nears, out = [], {i: [] for i in ids}
    g = shapes(d, ids)
    for n, item in enumerate(listed(near_features)):
        e, other = find(item)
        nears.append(e)
        b = shapes(e, other, d.sr)
        order = list(b)
        tree = shapely.STRtree([b[k] for k in order])
        for i, a in g.items():
            at = tree.query(a, predicate="dwithin", distance=r) if r is not None else range(len(order)) if every or e is d else tree.query_nearest(a)
            for k in at:
                j = order[k]
                if e is not d or i != j:  # a feature is not near itself
                    out[i].append((a.distance(b[j]), n, j, b[j]))
    for i, hits in out.items():
        hits.sort(key=lambda h: h[:3])
        ends = [(h, [SPoint(c) for c in shapely.shortest_line(g[i], h[3]).coords]) for h in (hits if every else hits[:1])]
        hits[:] = [(dist, n, j, a, b, _angle(a, b)) for (dist, n, j, _), (a, b) in ends]
    return d, nears, out


def _across(d, ids, sources, search_radius, every):
    """`_nearest` along the ellipsoid, between points. Its angles start at the north and go clockwise, to 180 either way."""
    if not d.sr or not d.sr.crs:
        raise ExecuteError("%s has no coordinate system, so there is no ellipsoid to measure on." % d.name)
    degrees, globe = d.sr.crs.geodetic_crs, d.sr.crs.get_geod()
    r = length_of(search_radius, SpatialReference(3005)) if search_radius not in (None, 0, "0") else math.inf  # metres
    nears, near = [], []
    for n, item in enumerate(sources):
        e, other = find(item)
        nears.append(e)
        near += [(n, j, b, _to(b, d.sr, degrees)) for j, b in shapes(e, other, d.sr).items()]
        if e.shape != "Point" or d.shape != "Point":
            raise Unsupported("near distances along the ellipsoid (method GEODESIC) between shapes other than points")
    out = {i: [] for i in ids}
    for i, a in shapes(d, ids).items():
        p = _to(a, d.sr, degrees)
        for n, j, b, q in near:
            if nears[n] is d and i == j:
                continue
            turn, _, dist = globe.inv(p.x, p.y, q.x, q.y)
            if dist <= r:
                out[i].append((dist, n, j, a, b, turn))
        out[i].sort(key=lambda h: h[:3])
        del out[i][len(out[i]) if every else 1:]
    return d, nears, out


def _per(distance_unit, sr, method):
    """What a distance found is divided by. Those along the ellipsoid are in metres."""
    return length_of("1 " + str(distance_unit), SpatialReference(3005) if choice(method, "PLANAR", "GEODESIC") == "GEODESIC" else sr) if distance_unit else 1


@tool("analysis.GenerateNearTable", fixed={"match_fields": ()})
def GenerateNearTable(in_features, near_features, out_table, search_radius=None, location="NO_LOCATION", angle="NO_ANGLE", closest="CLOSEST", closest_count=0, method="PLANAR", distance_unit=None, match_fields=None):
    every = not flag(closest, "CLOSEST", "ALL")
    d, nears, found = _nearest(in_features, near_features, search_radius, method, every)
    per, where, turn, many = _per(distance_unit, d.sr, method), flag(location, "LOCATION", "NO_LOCATION"), flag(angle, "ANGLE", "NO_ANGLE"), len(nears) > 1
    names = ["IN_FID", "NEAR_FID", "NEAR_DIST", "NEAR_RANK"] + (["FROM_X", "FROM_Y", "NEAR_X", "NEAR_Y"] if where else []) + (["NEAR_ANGLE"] if turn else []) + (["NEAR_FC"] if many else [])
    out = new(out_table, None, None, [Field(n, "String" if n == "NEAR_FC" else "Integer" if n in ("IN_FID", "NEAR_FID", "NEAR_RANK") else "Double") for n in names])
    for i, hits in found.items():
        for rank, (dist, n, j, a, b, turned) in enumerate(hits[: int(closest_count) or None] if every else hits, 1):
            row = {"IN_FID": i, "NEAR_FID": j, "NEAR_DIST": dist / per, "NEAR_RANK": rank, "FROM_X": a.x, "FROM_Y": a.y, "NEAR_X": b.x, "NEAR_Y": b.y, "NEAR_ANGLE": turned, "NEAR_FC": nears[n].path}
            out.add({k: row[k] for k in names})
    return Result(out.path)


@tool("analysis.Near", fixed={"match_fields": (), "field_names": ()})
def Near(in_features, near_features, search_radius=None, location="NO_LOCATION", angle="NO_ANGLE", method="PLANAR", field_names=None, distance_unit=None, match_fields=None):
    d, nears, found = _nearest(in_features, near_features, search_radius, method, False)
    edit(in_features)
    per, where, turn, many = _per(distance_unit, d.sr, method), flag(location, "LOCATION", "NO_LOCATION"), flag(angle, "ANGLE", "NO_ANGLE"), len(nears) > 1
    names = ["NEAR_FID", "NEAR_DIST"] + (["NEAR_X", "NEAR_Y"] if where else []) + (["NEAR_ANGLE"] if turn else []) + (["NEAR_FC"] if many else [])
    for n in names:
        if not d.has(n):
            d.fields.append(Field(n, "String" if n == "NEAR_FC" else "Integer" if n == "NEAR_FID" else "Double"))
            for row in d.rows.values():
                row[n] = None
    for i, hits in found.items():
        row = {"NEAR_FID": -1, "NEAR_DIST": -1, "NEAR_X": -1, "NEAR_Y": -1, "NEAR_ANGLE": 0, "NEAR_FC": ""}
        if hits:
            dist, n, j, a, b, turned = hits[0]
            row = {"NEAR_FID": j, "NEAR_DIST": dist / per, "NEAR_X": b.x, "NEAR_Y": b.y, "NEAR_ANGLE": turned, "NEAR_FC": nears[n].path}
        for k in names:
            d.put(i, k, row[k])
    return Result(d.path)


# --- lines and polygons


@tool("management.PointsToLine")
def PointsToLine(Input_Features, Output_Feature_Class, Line_Field=None, Sort_Field=None, Close_Line="NO_CLOSE", Line_Construction_Method="CONTINUOUS", Attribute_Source="NONE", Transfer_Fields=None):
    d, ids = find(Input_Features)
    if DIMENSION.get(d.shape) != 0:
        raise ExecuteError("ERROR 000366: Points To Line takes points")
    sr = working(d.sr)
    g, by, close, groups = inside(d, ids, sr), names_of(Line_Field), flag(Close_Line, "CLOSE", "NO_CLOSE"), {}
    pairs = choice(Line_Construction_Method, "CONTINUOUS", "TWO_POINT") == "TWO_POINT"
    source = choice(Attribute_Source, "NONE", "BOTH_ENDS", "START", "END")
    taken = [] if source == "NONE" else [d.field(n) for n in names_of(Transfer_Fields)]
    # The fields of the points at either end, by what they are called in the output.
    ends = {}
    fields = [d.field(n).copy() for n in by]
    for end, prefix in (((0, "START_"), (-1, "END_")) if source == "BOTH_ENDS" else ((0 if source == "START" else -1, ""),)):
        for f in taken:
            name = prefix + f.name
            if name.upper() in {x.name.upper() for x in fields}:
                continue
            fields.append(f.copy(name))
            fields[-1].aliasName = prefix + (f.aliasName or f.name)
            ends[name] = end, f.name
    ids = [i for i in ids if i in g]
    for n in reversed(names_of(Sort_Field)):
        ids.sort(key=lambda i: (d.get(i, n) is not None, d.get(i, n)))
    for i in ids:
        groups.setdefault(tuple(d.get(i, n) for n in by), []).extend((tuple(p), i) for p in shapely.get_coordinates(g[i]))
    out, alone = new(Output_Feature_Class, "Polyline", sr, fields), 0
    for k, path in groups.items():
        path = path + [path[0]] if close and len(path) > 2 else path
        lines = list(zip(path, path[1:])) if pairs else [path]
        for line in lines:
            if len(line) > 1 and LineString([p for p, _ in line]).length:
                out.add({**dict(zip((f.name for f in fields), k)), **{name: d.get(line[end][1], n) for name, (end, n) in ends.items()}}, LineString([p for p, _ in line]))
            elif not pairs:
                alone += 1
        alone += pairs and not lines
    if alone:
        state.say(1, "%d groups have a single place and give no line." % alone)
    return Result(out.path)


@tool("management.PolygonToLine")
def PolygonToLine(in_features, out_feature_class, neighbor_option="IDENTIFY_NEIGHBORS"):
    d, ids = find(in_features)
    if d.shape != "Polygon":
        raise ExecuteError("ERROR 000366: Polygon To Line takes polygons")
    sr = working(d.sr)
    g = inside(d, ids, sr)
    if not flag(neighbor_option, "IDENTIFY_NEIGHBORS", "IGNORE_NEIGHBORS"):
        out = new(out_feature_class, "Polyline", sr, [f for f in kept(d) if f.name.upper() != "ORIG_FID"] + [Field("ORIG_FID", "Integer")])
        for i, s in g.items():
            out.add({**values(d, i, d.copied()), "ORIG_FID": i}, s.boundary)
        return Result(out.path)
    order = list(g)
    tree = shapely.STRtree([g[k] for k in order])
    if order and any(a < b and g[order[a]].intersection(g[order[b]]).area > 1e-6 for a, b in zip(*tree.query([g[k] for k in order], predicate="intersects"))):
        raise Unsupported("Polygon To Line with neighbours for polygons that overlap")
    out, edges = new(out_feature_class, "Polyline", sr, [Field("LEFT_FID", "Integer"), Field("RIGHT_FID", "Integer")]), {}
    for s in shapely.get_parts(shapely.union_all([s.boundary for s in g.values()])) if g else ():
        # Which polygon lies on each side is looked up a little way off the middle of the edge.
        middle, off = s.interpolate(0.5, True), max(min(s.length / 100, 0.01), 1e-9)
        a, b = s.interpolate(0.5 - 1e-6, True), s.interpolate(0.5 + 1e-6, True)
        dx, dy = b.x - a.x, b.y - a.y
        n = math.hypot(dx, dy)
        left, right = [next((order[k] for k in tree.query(p, predicate="within")), -1) for p in (SPoint(middle.x - dy / n * off, middle.y + dx / n * off), SPoint(middle.x + dy / n * off, middle.y - dx / n * off))]
        if left > right:
            s, left, right = s.reverse(), right, left
        edges.setdefault((left, right), []).append(s)
    for (left, right), parts in sorted(edges.items()):
        for s in shapely.get_parts(shapely.line_merge(MultiLineString(parts), directed=True)):
            out.add({"LEFT_FID": left, "RIGHT_FID": right}, s)
    return Result(out.path)


@tool("edit.Densify", fixed={"max_deviation": (), "max_angle": (), "max_vertex_per_segment": ()})
def Densify(in_features, densification_method="DISTANCE", distance=None, max_deviation=None, max_angle=None, max_vertex_per_segment=None):
    if choice(densification_method, "DISTANCE", "OFFSET", "ANGLE") != "DISTANCE":
        raise Unsupported("Densify by offset or angle")
    if not distance:
        raise ExecuteError("ERROR 000735: edit.Densify: distance needs a value")
    d, ids = edit(in_features)
    for i, g in shapes(d, ids).items():
        d.rows[i]["SHAPE"] = shapely.segmentize(g, length_of(distance, d.sr))
    return Result(d.path)


@tool("management.Eliminate", fixed={"ex_where_clause": (), "ex_features": ()})
def Eliminate(in_features, out_feature_class, selection="LENGTH", ex_where_clause=None, ex_features=None):
    layer = layer_of(in_features)
    if layer is None or layer.selected is None:
        raise ExecuteError("Eliminate needs a layer with a selection: the selected polygons are the ones merged away.")
    d, by_edge = layer.data, flag(selection, "LENGTH", "AREA")
    if d.shape != "Polygon":
        raise ExecuteError("ERROR 000366: Eliminate takes polygons")
    if extent_set():
        raise Unsupported("the setting arcpy.env.extent for management.Eliminate")
    g = shapes(d, layer.within_query())
    chosen = [i for i in layer.ids() if i in g]
    stay, take, left = {i: s for i, s in g.items() if i not in set(chosen)}, {}, 0
    order = list(stay)
    tree = shapely.STRtree([stay[k] for k in order])
    for i in chosen:
        best = None
        for n in tree.query(g[i], predicate="intersects"):
            other = stay[order[n]]
            edge = only(g[i].boundary.intersection(other.boundary), 1)
            if edge is not None:
                best = max(best or (0, 0), (edge.length if by_edge else other.area, -order[n]))
        if best:
            take.setdefault(-best[1], []).append(i)
        else:
            left += 1
            take.setdefault(i, [])
    if left:
        state.say(1, "%d selected polygons touch no polygon that is not selected, and stay as they are." % left)
    out = new(out_feature_class, "Polygon", d.sr, kept(d))
    for i in sorted({*stay, *(i for i in take if not take[i])}):
        out.add(values(d, i, d.copied()), only(shapely.union_all([g[i], *(g[j] for j in take[i])]), 2) if take.get(i) else g[i])
    return Result(out.path)


@tool("management.CheckGeometry", fixed={"validation_method": ()})
def CheckGeometry(in_features, out_table=None, validation_method="ESRI"):
    """What can be told from the shapes here: none, crossing itself, rings out of order, or very short segments."""
    rows, first = [], None
    for item in listed(in_features):
        d, ids = find(item)
        first = first or d
        for i in ids:
            g = d.rows[i]["SHAPE"]
            if g is None or g.is_empty:
                rows.append((d.path, i, "null geometry"))
                continue
            why = "" if d.shape != "Polygon" or shapely.is_valid(g) else shapely.is_valid_reason(g).lower()
            if why:
                rows.append((d.path, i, "self intersections" if "intersection" in why else "incorrect ring ordering" if "hole" in why or "nested" in why else why))
            step = 1e-9 if d.sr and d.sr.type == "Geographic" else 1e-4
            rings = [r for p in shapely.get_parts(g) for r in ([p.exterior, *p.interiors] if p.geom_type == "Polygon" else [p])]
            if DIMENSION[d.shape] and any(0 < math.dist(p, q) < 2 * step for r in rings for p, q in zip(r.coords, r.coords[1:])):
                rows.append((d.path, i, "short segments"))
    state.say(0, "Checked for missing shapes, crossings, ring order and very short segments. ArcGIS checks a few things more.")
    out = new(out_table or first.name + "_CheckGeometry", None, None, [Field("CLASS", "String", 255), Field("FEATURE_ID", "Integer"), Field("PROBLEM", "String", 255)])
    for c, i, p in rows:
        out.add({"CLASS": c[-255:], "FEATURE_ID": i, "PROBLEM": p[:255]})
    return Result(out.path, "true" if rows else "false")
