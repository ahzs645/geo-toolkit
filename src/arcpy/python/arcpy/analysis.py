"""The Analysis toolbox and Snap. Parameters and output fields follow the published ArcGIS tool reference."""
import numpy as np
import pyproj
import shapely
from shapely.geometry import Point as SPoint

from .core import Result, choice, edit, find, flag, inside, kept, layers_of, listed, mapped, mappings, merged, names_of, new, pairs, shapes, summarise, table_of, tool, values, windowed, working
from .data import AREAS, DIMENSION, UNITS, Field, SpatialReference, _to, length_of, only, outline, unit
from .parts import Beside, common, showing, without
from .state import ExecuteError, Unsupported, env, state

SMALL = 0.01  # the share of its areas or lengths that a cluster tolerance may move to count as small (tolerated)
MULTI = {0: "Multipoint", 1: "Polyline", 2: "Polygon"}
SEGMENTS = 64  # per quarter circle


def _undecided(a, b, t):
    """Whether some lines or points of a and b lie within t of each other without meeting there."""
    tree, a, b = shapely.STRtree(b), np.array(a, object), np.array(b, object)
    i, j = tree.query(a, predicate="intersects")
    if t < 0 or len(tree.query(a, predicate="dwithin", distance=t)[0]) > len(i):
        return True
    # Those that cross are near each other just beside the crossing too; those that run side by side are for longer.
    common = shapely.intersection(a[i], b[j])
    near = shapely.length(shapely.intersection(a[i], shapely.buffer(b[j], t)))
    return bool(np.any(near - shapely.length(common) > 20 * t * shapely.get_num_geometries(common)))


def tolerated(tolerance, inputs, sr):
    """Lets a cluster tolerance pass that is small against the data, and says that nothing was snapped together; the tools
    here snap nothing. Within a tolerance t an edge moves by t at most, so areas change by less than perimeter x t, and a
    line by less than t at each end. It is small when that stays under SMALL, 1 %, of the areas and of the lengths of every
    input. Between two layers of lines or points it decides which of them meet at all: it passes where none that are apart
    lie that near.
    arcpy.env.XYTolerance takes its place where a tool is given none."""
    if tolerance is None and env.XYTolerance not in (None, ""):
        tolerance = env.XYTolerance
    if tolerance is None or not length_of(tolerance if isinstance(tolerance, (int, float)) else str(tolerance).split()[0], sr):
        return
    t = length_of(tolerance, sr)
    parts = [(DIMENSION[d.shape], list(g.values())) for d, _, g in inputs if g]
    shares = [(shapely.length(g).sum() * t) / shapely.area(g).sum() if n == 2 else 2 * t * len(g) / shapely.length(g).sum() for n, g in parts if n]
    flat = [g for n, g in parts if n < 2]
    if t < 0 or any(s > SMALL for s in shares) or any(_undecided(a, b, t) for k, a in enumerate(flat) for b in flat[:k]):
        raise Unsupported("%s with cluster_tolerance = %s, which is not small against these layers" % (state.calls[-1] if state.calls else "an overlay", tolerance))
    if shares:
        state.say(1, "The cluster tolerance %s was not applied: nothing was snapped together, so slivers thinner than that can be left. It could have moved %.2g %% of the areas or lengths at most." % (tolerance, max(shares) * 100))


def overlay_inputs(items, tolerance=None):
    found = [find(i) for i in items]
    sr = working(found[0][0].sr)
    if any(not d.shape for d, _ in found):
        raise ExecuteError("ERROR 000840: an input is a table, not features")
    groups = windowed([shapes(d, ids, sr) for d, ids in found], sr, [d for d, _ in found])
    inputs = [(d, ids, g) for (d, ids), g in zip(found, groups)]
    tolerated(tolerance, inputs, sr)
    return inputs, sr


def joined(inputs, join):
    """Output fields of an overlay for the Attributes To Join choice, and per input how a row fills them."""
    join = choice(join, "ALL", "NO_FID", "ONLY_FID")
    fields, maps = merged([d for d, _, _ in inputs], join != "NO_FID")
    if join == "ONLY_FID":
        maps = [{"OID@": m["OID@"]} for m in maps]
        fields = [f for f in fields if any(f.name in m.values() for m in maps)]
    return fields, maps


def nothing(d, names):
    """What a row gets for a layer that is not there: -1 for its number, 0 and empty text for its values."""
    return {to: -1 if name == "OID@" else {"String": "", "Double": 0, "Single": 0, "Integer": 0, "SmallInteger": 0}.get(d.field(name).type) for name, to in names.items()}


def faces(inputs):
    """The areas that the edges of all polygons cut the plane into, each with the features of every input that cover it."""
    every = [(n, i, g) for n, (_, _, layer) in enumerate(inputs) for i, g in layer.items()]
    if not every:
        return []
    made = shapely.get_parts(shapely.polygonize([shapely.union_all([g.boundary for _, _, g in every])]))
    inside = shapely.point_on_surface(made)
    over = {}
    for at, k in zip(*shapely.STRtree([g for _, _, g in every]).query(inside, predicate="intersects")):
        over.setdefault(at, []).append(every[k][:2])
    groups = {}
    for at, face in enumerate(made):
        groups.setdefault(tuple(sorted(over.get(at, []))), []).append(face)
    return [([[i for m, i in key if m == n] for n in range(len(inputs))], only(shapely.union_all(group), 2)) for key, group in sorted(groups.items())]


def crossings(lines, sr):
    """Where the lines of one layer cross or touch each other: the points, for each line, by the lines that share them."""
    over, digits = {}, 10 if sr and sr.type == "Geographic" else 6
    for i, j in pairs(lines, lines):
        if i >= j:
            continue
        got = shapely.intersection(lines[i], lines[j])
        if only(got, 1) is not None:
            raise Unsupported("Intersect to points where lines run together")
        for x, y in shapely.get_coordinates(only(got, 0)):
            # The same place worked out from two pairs can differ in its last digits.
            over.setdefault((round(x, digits), round(y, digits)), ((x, y), set()))[1].update((i, j))
    groups = {}
    for at, ids in over.values():
        groups.setdefault(tuple(sorted(ids)), []).append(at)
    return [(i, shapely.multipoints(points)) for ids, points in sorted(groups.items()) for i in ids]


def _intersect(in_features, out_feature_class, join_attributes, output_type, tolerance):
    inputs, sr = overlay_inputs(layers_of(in_features), tolerance)
    fields, maps = joined(inputs, join_attributes)
    low = min(DIMENSION[d.shape] for d, _, _ in inputs)
    kind = choice(output_type, "INPUT", "LINE", "POINT")
    dimension = {"INPUT": low, "LINE": 1, "POINT": 0}[kind]
    if dimension > low:
        raise ExecuteError("ERROR 000366: the output type is higher than that of an input")
    if dimension < low and (low == 2 or len(inputs) > 2):
        raise Unsupported("Intersect of these layers with output type " + kind)
    if len(inputs) == 1:
        # One layer: where its own features meet, once for each of them.
        if dimension == 0 and low == 1:
            out = new(out_feature_class, "Multipoint", sr, fields)
            for i, g in crossings(inputs[0][2], sr):
                out.add(values(inputs[0][0], i, maps[0]), g)
            return Result(out.path)
        if low != 2:
            raise Unsupported("Intersect of one layer of points or lines")
        out = new(out_feature_class, "Polygon", sr, fields)
        for (over,), g in faces(inputs):
            for i in over if len(over) > 1 else []:
                out.add(values(inputs[0][0], i, maps[0]), g)
        return Result(out.path)
    pieces = [((i,), g) for i, g in inputs[0][2].items()]
    for d, _, other in inputs[1:]:
        step, beside = [], {j: Beside(g) for j, g in other.items()}
        for at, j in pairs(dict(enumerate(g for _, g in pieces)), other):
            got = beside[j].common(pieces[at][1])
            g = only(got, min(shapely.get_dimensions(pieces[at][1]), DIMENSION[d.shape]) if dimension == low else dimension)
            if dimension < low and only(got, 1) is not None:
                raise Unsupported("Intersect to points where lines run together")
            if g is not None:
                step.append((pieces[at][0] + (j,), g))
        pieces = step
    points = dimension == low == 0 and all(d.shape != "Multipoint" for d, _, _ in inputs)
    out = new(out_feature_class, "Point" if points else MULTI[dimension], sr, fields)
    for oids, g in pieces:
        row = {}
        for (d, _, _), m, oid in zip(inputs, maps, oids):
            row.update(values(d, oid, m))
        out.add(row, g)
    return Result(out.path)


@tool("analysis.Intersect")
def Intersect(in_features, out_feature_class, join_attributes="ALL", cluster_tolerance=None, output_type="INPUT"):
    return _intersect(in_features, out_feature_class, join_attributes, output_type, cluster_tolerance)


@tool("analysis.PairwiseIntersect", fixed={"precision": ()})
def PairwiseIntersect(in_features, out_feature_class, join_attributes="ALL", cluster_tolerance=None, output_type="INPUT", precision=None):
    return _intersect(in_features, out_feature_class, join_attributes, output_type, cluster_tolerance)


def together(shapes):
    """One shape of several. One alone is as it was: to go over a shape with millions of corners takes minutes."""
    return shapes[0] if len(shapes) == 1 else shapely.union_all(shapes)


def cut(a, b):
    """Shapes of a without those of b."""
    hit = {}
    for i, j in pairs(a, b):
        hit.setdefault(i, []).append(j)
    inside, beside = {i for _, i in pairs(b, a, "contains_properly")}, {j: Beside(g) for j, g in b.items()}
    for i, g in a.items():
        n = shapely.get_dimensions(g)
        if i in inside:
            yield i, None
        elif i in hit and any(beside[j].large for j in hit[i]):
            for j in hit[i]:
                g = g and only(beside[j].without(g), n)
            yield i, g
        else:
            yield i, only(without(g, together([b[j] for j in hit[i]])) if i in hit else g, n)


@tool("analysis.Erase", "analysis.PairwiseErase")
def Erase(in_features, erase_features, out_feature_class, cluster_tolerance=None):
    ((d, _, a), (_, _, b)), sr = overlay_inputs([in_features, erase_features], cluster_tolerance)
    out = new(out_feature_class, d.shape, sr, kept(d))
    for i, g in cut(a, b):
        if g is not None:
            out.add(values(d, i, d.copied()), g)
    return Result(out.path)


def _clip(in_features, clip_features, out_feature_class, tolerance):
    ((d, _, a), (e, _, b)), sr = overlay_inputs([in_features, clip_features], tolerance)
    if DIMENSION[e.shape] < DIMENSION[d.shape]:
        raise ExecuteError("ERROR 000366: the clip features must be polygons, or of the type of the input")
    out = new(out_feature_class, d.shape, sr, kept(d))
    hit = {}
    for i, j in pairs(a, b):
        hit.setdefault(i, []).append(j)
    inside, beside = {i for _, i in pairs(b, a, "contains_properly")}, {j: Beside(g) for j, g in b.items()}
    for i, js in hit.items():
        if i in inside:
            g = a[i]
        elif any(beside[j].large for j in js):
            g = together([beside[j].common(a[i]) for j in js])
        else:
            g = common(a[i], together([b[j] for j in js]))
        g = only(g, shapely.get_dimensions(a[i]))
        if g is not None:
            out.add(values(d, i, d.copied()), g)
    return Result(out.path)


@tool("analysis.Clip")
def Clip(in_features, clip_features, out_feature_class, cluster_tolerance=None):
    return _clip(in_features, clip_features, out_feature_class, cluster_tolerance)


@tool("analysis.PairwiseClip", fixed={"precision": ()})
def PairwiseClip(in_features, clip_features, out_feature_class, cluster_tolerance=None, precision=None):
    return _clip(in_features, clip_features, out_feature_class, cluster_tolerance)


@tool("analysis.Identity", fixed={"relationship": ("FALSE",)})
def Identity(in_features, identity_features, out_feature_class, join_attributes="ALL", cluster_tolerance=None, relationship="NO_RELATIONSHIPS"):
    inputs, sr = overlay_inputs([in_features, identity_features], cluster_tolerance)
    (d, _, a), (e, _, b) = inputs
    if e.shape not in ("Polygon", d.shape):
        raise ExecuteError("ERROR 000366: the identity features must be polygons, or of the type of the input")
    fields, (m, n) = joined(inputs, join_attributes)
    out, beside = new(out_feature_class, d.shape, sr, fields), {j: Beside(g) for j, g in b.items()}
    for i, j in pairs(a, b):
        g = only(beside[j].common(a[i]), shapely.get_dimensions(a[i]))
        if g is not None:
            out.add({**values(d, i, m), **values(e, j, n)}, g)
    for i, g in cut(a, b):
        if g is not None:
            out.add({**values(d, i, m), **nothing(e, n)}, g)
    return Result(out.path)


@tool("analysis.Union")
def Union(in_features, out_feature_class, join_attributes="ALL", cluster_tolerance=None, gaps="GAPS"):
    inputs, sr = overlay_inputs(layers_of(in_features), cluster_tolerance)
    if any(d.shape != "Polygon" for d, _, _ in inputs):
        raise ExecuteError("ERROR 000366: Union takes polygons only")
    fields, maps = joined(inputs, join_attributes)
    keep_holes = not flag(gaps, "GAPS", "NO_GAPS")
    out = new(out_feature_class, "Polygon", sr, fields)
    for over, g in faces(inputs):
        if not any(over) and not keep_holes:
            continue
        # Where features of one input overlap each other the piece comes once for each, with its values.
        rows = [{}]
        for (d, _, _), m, ids in zip(inputs, maps, over):
            rows = [{**row, **got} for row in rows for got in ([values(d, i, m) for i in ids] or [nothing(d, m)])]
        for row in rows:
            for part in [g] if any(over) else shapely.get_parts(g):
                out.add(row, part)
    return Result(out.path)


@tool("analysis.Update", fixed={"keep_borders": ("TRUE",)})
def Update(in_features, update_features, out_feature_class, keep_borders="BORDERS", cluster_tolerance=None):
    ((d, _, a), (e, _, b)), sr = overlay_inputs([in_features, update_features], cluster_tolerance)
    if d.shape != "Polygon" or e.shape != "Polygon":
        raise ExecuteError("ERROR 000366: Update takes polygons only")
    out = new(out_feature_class, d.shape, sr, kept(d))
    for i, g in cut(a, b):
        if g is not None:
            out.add(values(d, i, d.copied()), g)
    for j, g in b.items():
        out.add({to: e.get(j, name) for name, to in d.copied().items() if e.has(name)}, g)
    return Result(out.path)


# --- buffers


def ground(shape, sr):
    """A flat system for one feature in which distances from its middle are true: metres on the ellipsoid."""
    ll = _to(shape, sr, pyproj.CRS(4326))
    c = shapely.box(*ll.bounds).centroid
    local = SpatialReference(pyproj.CRS.from_proj4("+proj=aeqd +lat_0=%r +lon_0=%r +datum=WGS84 +units=m" % (c.y, c.x)))
    flat = _to(ll, SpatialReference(4326), local.crs)
    if max(abs(v) for v in flat.bounds) > 250_000:
        raise Unsupported("a geodesic buffer of one feature more than 500 km across")
    return flat, local


def buffered(d, sr, i, g, distance, by_field, geodesic, cap="round", outside=False):
    """(distance as BUFF_DIST keeps it, shape or None) of one feature."""
    value = d.get(i, distance) if by_field else distance
    if value is None:
        return None, None
    degrees = bool(sr and sr.type == "Geographic")
    bare = not str(value).strip().strip("-+.0123456789eE")
    if degrees and bare and not by_field:
        raise ExecuteError("Give the buffer distance a unit: the data is in degrees.")
    if geodesic or degrees and not str(value).lower().replace(" ", "").endswith("decimaldegrees"):
        shape = shapely.segmentize(g, 0.05 if degrees else 5000 / sr.metersPerUnit) if geodesic and shapely.get_dimensions(g) else g
        flat, local = ground(shape, sr)
        # A bare number in a field is in the units of the data, or in metres when those are degrees.
        r = length_of(value, local) if degrees or not bare else length_of(value, sr) * sr.metersPerUnit
        made = _to(flat.buffer(r, SEGMENTS, cap_style=cap), local, sr.crs)
        if degrees and made.bounds and made.bounds[2] - made.bounds[0] > 180:
            raise Unsupported("a buffer across the 180th meridian")
    else:
        r = length_of(value, sr)
        made = g.buffer(r, SEGMENTS, cap_style=cap)
    if outside and shapely.get_dimensions(g) == 2:
        made = made.difference(g)
    return r, only(made, 2)


def _buffer(in_features, out_feature_class, distance, option, dissolve_field, method, cap="round", outside=False):
    d, ids = find(in_features)
    by_field = d.has(str(distance))
    if not d.shape or not d.sr or not d.sr.crs:
        raise ExecuteError("The input needs features with a coordinate system.")
    made, collapsed, sr = [], 0, working(d.sr)
    every, geodesic = inside(d, ids, sr), choice(method, "PLANAR", "GEODESIC") == "GEODESIC"
    option = choice(option, "NONE", "ALL", "LIST")
    by = names_of(dissolve_field) if option == "LIST" else []
    if option == "LIST" and not by:
        raise ExecuteError("Choose the fields to dissolve by.")
    if by_field or geodesic or outside or not every or sr.type == "Geographic":
        found = (buffered(d, sr, i, g, distance, by_field, geodesic, cap, outside) for i, g in every.items())
    else:
        r = length_of(distance, sr)
        if option != "NONE" and cap == "round" and DIMENSION[d.shape] < 2:
            groups = {}
            for i in every:
                groups.setdefault(tuple(d.get(i, n) for n in by), []).append(i)
            keep = {i for ids in groups.values() for i, shows in zip(ids, showing([every[i] for i in ids], r)) if shows}
            every = {i: g for i, g in every.items() if i in keep}
        found = ((r, g if g.geom_type == "Polygon" and not g.is_empty else only(g, 2)) for g in shapely.buffer(list(every.values()), r, SEGMENTS, cap_style=cap))
    for i, (r, shape) in zip(every, found):
        if shape is not None:
            made.append((i, r, shape))
        elif r is not None:
            collapsed += 1
    if collapsed:
        state.say(1, "%d features left no buffer at this distance." % collapsed)
    if option == "NONE":
        out = new(out_feature_class, "Polygon", sr, kept(d) + [Field(n, k) for n, k in (("BUFF_DIST", "Double"), ("ORIG_FID", "Integer")) if not d.has(n)])
        for i, r, g in made:
            out.add({**values(d, i, d.copied()), "BUFF_DIST": r, "ORIG_FID": i}, g)
        return Result(out.path)
    out = new(out_feature_class, "Polygon", sr, [d.field(n).copy() for n in by])
    groups = {}
    for i, _, g in made:
        groups.setdefault(tuple(d.get(i, n) for n in by), []).append(g)
    for g, members in groups.items():
        out.add(dict(zip(by, g)), only(shapely.union_all(members), 2))
    return Result(out.path)


@tool("analysis.Buffer", fixed={"line_side": ("OUTSIDE_ONLY",)})
def Buffer(in_features, out_feature_class, buffer_distance_or_field, line_side="FULL", line_end_type="ROUND", dissolve_option="NONE", dissolve_field=None, method="PLANAR"):
    outside = str(line_side).upper() == "OUTSIDE_ONLY"
    d = find(in_features)[0]
    if outside and d.shape != "Polygon":
        raise ExecuteError("OUTSIDE_ONLY is for polygons.")
    cap = "flat" if choice(line_end_type, "ROUND", "FLAT") == "FLAT" and d.shape == "Polyline" else "round"
    return _buffer(in_features, out_feature_class, buffer_distance_or_field, dissolve_option, dissolve_field, method, cap, outside)


@tool("analysis.PairwiseBuffer", fixed={"max_deviation": ("0 METERS", "0")})
def PairwiseBuffer(in_features, out_feature_class, buffer_distance_or_field, dissolve_option="NONE", dissolve_field=None, method="PLANAR", max_deviation=None):
    return _buffer(in_features, out_feature_class, buffer_distance_or_field, dissolve_option, dissolve_field, method)


@tool("analysis.MultipleRingBuffer")
def MultipleRingBuffer(Input_Features, Output_Feature_class, Distances, Buffer_Unit="Default", Field_Name="distance", Dissolve_Option="ALL", Outside_Polygons_Only="FULL", Method=None):
    d, ids = find(Input_Features)
    sr = working(d.sr)
    outside = flag(Outside_Polygons_Only, "OUTSIDE_ONLY", "FULL") and d.shape == "Polygon"
    geodesic = choice(Method or ("GEODESIC" if sr and sr.type == "Geographic" else "PLANAR"), "PLANAR", "GEODESIC") == "GEODESIC"
    every = inside(d, ids, sr)
    distances = sorted(float(x) for v in listed(Distances) for x in str(v).split())
    rings = [(distance, [(i, buffered(d, sr, i, g, distance if str(Buffer_Unit).upper() == "DEFAULT" else "%r %s" % (distance, Buffer_Unit), False, geodesic, outside=outside and Dissolve_Option.upper() == "NONE")[1]) for i, g in every.items()]) for distance in distances]
    if choice(Dissolve_Option, "ALL", "NONE") == "NONE":
        # Whole disks, one for each feature and distance, whatever they overlap.
        state.say(1, "The buffers keep the fields of their features. ArcGIS's reference does not say which fields it keeps with this option.")
        names = {f: to for f, to in d.copied().items() if to.upper() != Field_Name.upper()}
        out = new(Output_Feature_class, "Polygon", sr, [f for f in kept(d) if f.name.upper() != Field_Name.upper()] + [Field(Field_Name, "Double")])
        for distance, disks in rings:
            for i, g in disks:
                if g is not None:
                    out.add({**values(d, i, names), Field_Name: distance}, g)
        return Result(out.path)
    out = new(Output_Feature_class, "Polygon", sr, [Field(Field_Name, "Double")])
    before = shapely.union_all(list(every.values())) if outside else None
    for distance, disks in rings:
        ring = shapely.union_all([g for _, g in disks if g is not None])
        g = only(ring.difference(before) if before is not None else ring, 2)
        before = ring if before is None else before.union(ring)
        if g is not None:
            out.add({Field_Name: distance}, g)
    return Result(out.path)


# --- tables and joins


SHARES = {2: ("AREA", shapely.area), 1: ("LENGTH", shapely.length), 0: ("PNT_COUNT", lambda g: len(shapely.get_parts(g)))}


@tool("analysis.TabulateIntersection", fixed={"xy_tolerance": ()})
def TabulateIntersection(in_zone_features, zone_fields, in_class_features, out_table, class_fields=None, sum_fields=None, xy_tolerance=None, out_units=None):
    ((d, _, a), (e, _, b)), sr = overlay_inputs([in_zone_features, in_class_features])
    zone_by, class_by, sums = names_of(zone_fields), names_of(class_fields), names_of(sum_fields)
    dim, of = DIMENSION[d.shape], DIMENSION[e.shape]
    if of > dim:
        raise ExecuteError("The classes are %s and the zones %s: classes cannot have more dimensions than zones." % (e.shape.lower() + "s", d.shape.lower() + "s"))
    name, measure = SHARES[of]
    if str(out_units or "UNKNOWN").upper() == "UNKNOWN" or not of:
        k = 1
    elif sr and sr.type == "Geographic":
        raise Unsupported("TabulateIntersection in %s of data in degrees" % out_units)
    else:
        try:
            k = sr.metersPerUnit ** of / unit(out_units, AREAS if of == 2 else UNITS)
        except ExecuteError:
            raise ExecuteError("%s is not a unit of %s, which this layer needs." % (out_units, "area" if of == 2 else "length")) from None
    zone = lambda i: tuple(d.get(i, n) for n in zone_by)
    kind = lambda j: tuple(e.get(j, n) for n in class_by)
    # The share is that of the zone where both are areas or both lines or points, else that of the class.
    whole = {}
    for keys, layer in ((zone, a),) if dim == of else ((kind, b),):
        for i, g in layer.items():
            whole[keys(i)] = whole.get(keys(i), 0) + float(measure(g))
    found = {}
    for i, j in pairs(a, b):
        part = only(shapely.intersection(a[i], b[j]), of)
        size = float(measure(part)) if part is not None else 0.0
        if not size:
            continue
        row = found.setdefault((zone(i), kind(j)), [0.0] + [0.0] * len(sums))
        row[0] += size
        for n, field in enumerate(sums, 1):
            row[n] += (e.get(j, field) or 0) * size / float(measure(b[j]))
    names, (m, n) = merged([d, e])
    zone_out = [d.field(f).copy(m[d.field(f).name]) if d.has(f) else Field(f, "Integer") for f in zone_by]
    class_out = [e.field(f).copy(e.field(f).name if not any(z.name.upper() == e.field(f).name.upper() for z in zone_out) else n[e.field(f).name]) if e.has(f) else Field(f + "_1" if f in zone_by else f, "Integer") for f in class_by]
    sum_out = [Field(e.field(f).name, "Double") for f in sums]
    out = new(out_table, None, None, zone_out + class_out + sum_out + [Field(name, "Double" if of else "Integer"), Field("PERCENTAGE", "Double")])
    order = lambda key: [(v is not None, v if v is not None else 0) for part in key for v in part]
    for key in sorted(found, key=order):
        size, *added = found[key]
        share = whole[key[0] if dim == of else key[1]]
        out.add({**dict(zip([f.name for f in zone_out], key[0])), **dict(zip([f.name for f in class_out], key[1])), **dict(zip([f.name for f in sum_out], added)), name: size * k, "PERCENTAGE": 100 * size / share if share else None})
    return Result(out.path)


@tool("analysis.Statistics")
def Statistics(in_table, out_table, statistics_fields, case_field=None, concatenation_separator=""):
    d, ids = find(in_table)
    by = names_of(case_field)
    fields, rows = summarise(d, ids, by, statistics_fields, concatenation_separator)
    out = new(out_table, None, None, fields[:len(by)] + [Field("FREQUENCY", "Integer")] + fields[len(by):])
    for row, members in rows:
        out.add({**row, "FREQUENCY": len(members)})
    return Result(out.path)


@tool("analysis.Frequency")
def Frequency(in_table, out_table, frequency_fields, summary_fields=None):
    d, ids = find(in_table)
    by, sums = names_of(frequency_fields), names_of(summary_fields)
    fields, rows = summarise(d, ids, by, [[n, "SUM"] for n in sums], "")
    # The sums keep the names of their fields.
    names = {f.name: d.field(n).name for f, n in zip(fields[len(by):], sums)}
    out = new(out_table, None, None, [Field("FREQUENCY", "Integer")] + fields[:len(by)] + [Field(names[f.name], "Double") for f in fields[len(by):]])
    for row, members in rows:
        out.add({**{names.get(k, k): v for k, v in row.items()}, "FREQUENCY": len(members)})
    return Result(out.path)


def _meets(a, b):
    return a.intersects(b)


def snapping(sr):
    """How near two places count as one: arcpy.env.XYTolerance, or the millimetre ArcGIS gives a feature class by default."""
    if env.XYTolerance not in (None, ""):
        return length_of(env.XYTolerance, sr)
    return 0.001 / 111_319.49 if sr and sr.type == "Geographic" else 0.001 / (sr.metersPerUnit if sr else 1)


def _relation(name, radius=None):
    """(test, search distance) of a published overlap type."""
    name = str(name).upper()
    crossing = lambda a, b: a.crosses(b) or a.overlaps(b) and shapely.get_dimensions(a) == 2 or shapely.get_dimensions(a) == 2 and b.crosses(a)
    table = {
        "INTERSECT": _meets, "WITHIN": lambda a, b: b.covers(a), "COMPLETELY_WITHIN": lambda a, b: b.contains_properly(a), "WITHIN_CLEMENTINI": lambda a, b: a.within(b),
        "CONTAINS": lambda a, b: a.covers(b), "COMPLETELY_CONTAINS": lambda a, b: a.contains_properly(b), "CONTAINS_CLEMENTINI": lambda a, b: a.contains(b),
        "HAVE_THEIR_CENTER_IN": lambda a, b: b.intersects(a.centroid), "ARE_IDENTICAL_TO": lambda a, b: a.equals(b), "BOUNDARY_TOUCHES": lambda a, b: a.touches(b),
        "SHARE_A_LINE_SEGMENT_WITH": lambda a, b: only(outline(a).intersection(outline(b)), 1) is not None, "CROSSED_BY_THE_OUTLINE_OF": crossing,
        "WITHIN_A_DISTANCE": lambda a, b: a.distance(b) <= (radius or 0),
    }
    if name not in table:
        raise Unsupported("the spatial relationship " + name)
    if radius:
        if name not in ("INTERSECT", "WITHIN_A_DISTANCE"):
            raise Unsupported("a search distance with the relationship " + name)
        return table["WITHIN_A_DISTANCE"], radius
    return table[name], 0


def related(a, b, relation, sr):
    test, radius = relation
    if test is _meets and a and b and all(shapely.get_dimensions(g).max() < 2 for g in (list(a.values()), list(b.values()))):
        # A point computed on a line is hardly ever on it to the last digit, so nearness decides, as in ArcGIS.
        ka, kb = list(a), list(b)
        i, j = shapely.STRtree(list(b.values())).query(list(a.values()), predicate="dwithin", distance=snapping(sr))
        return sorted((ka[m], kb[n]) for m, n in zip(i, j))
    around = {k: shapely.box(*g.bounds).buffer(radius * 1.01) if radius else g for k, g in a.items()}
    return [(i, j) for i, j in pairs(around, b) if test(a[i], b[j])]


def matched(a, b, sr, match_option, search_radius):
    """The rows of `b` that match each row of `a` by a published match option, and how far the closest one is."""
    radius = length_of(search_radius, sr) if search_radius else None
    how, hit, away = str(match_option).upper(), {}, {}
    if how == "CLOSEST":
        # At equal distances ArcGIS picks one at random; here it is the first.
        order = list(b)
        tree = shapely.STRtree([b[k] for k in order])
        for i, g in a.items() if order else ():
            at, distance = tree.query_nearest(g, max_distance=radius, return_distance=True)
            if len(at):
                hit[i], away[i] = [order[min(at)]], float(distance[0])
    elif how == "LARGEST_OVERLAP":
        best = {}
        for i, j in pairs(a, b):
            common = shapely.intersection(a[i], b[j])
            share = (shapely.area(common), shapely.length(common))
            if i not in best or share > best[i]:
                best[i], hit[i] = share, [j]
    else:
        for i, j in related(a, b, _relation(match_option, radius), sr):
            hit.setdefault(i, []).append(j)
    return hit, away


@tool("analysis.SpatialJoin", fixed={"match_fields": ()})
def SpatialJoin(target_features, join_features, out_feature_class, join_operation="JOIN_ONE_TO_ONE", join_type="KEEP_ALL", field_mapping=None, match_option="INTERSECT", search_radius=None, distance_field_name=None, match_fields=None):
    # A search radius says what meets, and between lines and points `related` goes by arcpy.env.XYTolerance itself.
    flat = str(match_option).upper() == "INTERSECT" and all(DIMENSION[find(i)[0].shape] < 2 for i in (target_features, join_features) if find(i)[0].shape)
    ((d, _, a), (e, _, b)), sr = overlay_inputs([target_features, join_features], 0 if search_radius or flat else None)
    maps = mappings(field_mapping, [d, e])
    names, (m, n) = merged([d, e])
    fields = [x.outputField.copy() for x in maps.maps] if maps else names
    many = choice(join_operation, "JOIN_ONE_TO_ONE", "JOIN_ONE_TO_MANY") == "JOIN_ONE_TO_MANY"
    every = flag(join_type, "KEEP_ALL", "KEEP_COMMON")
    hit, away = matched(a, b, sr, match_option, search_radius)
    front = [Field("Join_Count", "Integer"), Field("TARGET_FID", "Integer")] + ([Field("JOIN_FID", "Integer")] if many else [])
    distance_field = [Field(distance_field_name, "Double")] if distance_field_name and str(match_option).upper() == "CLOSEST" else []
    out = new(out_feature_class, d.shape, sr, front + fields + distance_field)
    for i, g in a.items():
        found = hit.get(i, [])
        if not found and not every:
            continue
        for these in [[j] for j in found] or [[]] if many else [found]:
            row = {"Join_Count": len(these), "TARGET_FID": i}
            if many:
                row["JOIN_FID"] = these[0] if these else -1
            if maps:
                got, more = mapped(maps, d, [i]), mapped(maps, e, these) if d is not e else {}
                row.update({k: v if v is not None else more.get(k) for k, v in got.items()})
            else:
                row.update({**values(d, i, m), **(values(e, these[0], n) if these else {})})
            if distance_field:
                row[distance_field_name] = away.get(i, -1)
            out.add(row, g)
    return Result(out.path)


@tool("edit.Snap")
def Snap(in_features, snap_environment):
    d, ids = edit(in_features)
    done = {}  # vertices an earlier rule has already moved
    for target, how, radius in table_of(snap_environment, 3):
        e, other = find(target)
        r, how = length_of(radius, d.sr), choice(how, "END", "VERTEX", "EDGE")
        g = shapes(e, other, d.sr)

        def goals(shape):
            if how == "EDGE":
                return [outline(shape)]
            if how == "END":
                return [SPoint(p) for part in shapely.get_parts(shape) if part.geom_type == "LineString" for p in (part.coords[0], part.coords[-1])]
            return [SPoint(p) for p in shapely.get_coordinates(shape)]
        for i in ids:
            shape = d.rows[i]["SHAPE"]
            rest = [p for j, s in g.items() if not (e is d and i == j) for p in goals(s)]
            if not rest or shape is None:
                continue
            tree, moved = shapely.STRtree(rest), done.setdefault(i, set())

            def move(coords):
                out = []
                for c in coords:
                    if tuple(c) not in moved:
                        k = tree.query_nearest(SPoint(c), max_distance=r, all_matches=False)
                        if len(k):
                            c = shapely.get_coordinates(shapely.shortest_line(rest[k[0]], SPoint(c)))[0]
                            moved.add(tuple(c))
                    out.append(c)
                return out
            d.rows[i]["SHAPE"] = shapely.transform(shape, lambda c: shapely.get_coordinates([SPoint(p) for p in move(c)]))
            if e is d and i in g:
                g[i] = d.rows[i]["SHAPE"]
    return Result(d.path)
