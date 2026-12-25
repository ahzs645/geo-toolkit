"""New shapes: grids, random points, and polygons, lines and points made from the lines of others."""
import math
import re

import numpy as np
import shapely
from shapely.geometry import LineString, MultiPoint, Point, Polygon

from .analysis import nothing, overlay_inputs
from .core import Result, choice, edit, find, flag, inside, kept, layers_of, merged, new, shapes, tool, values, working
from .data import AREAS as LAND, Extent, Field, SpatialReference, length_of, only, unit
from .raster import blank, moved_box, ras, set_extent
from .state import ExecuteError, Unsupported, env, state


def window(item, sr):
    """An extent given to a tool, as a box in the coordinate system asked for, and the system it came with."""
    if isinstance(item, Extent):
        own = item.spatialReference
    elif isinstance(item, str) and blank(item) is not None and item.strip()[:1] in "-.0123456789" and len(item.replace(",", " ").split()) >= 4:
        said = re.search(r"\w+\[.*", item, re.S)
        own = SpatialReference(said[0]) if said else None
    else:
        r = ras(item, False)
        own = r.sr if r is not None else find(item)[0].sr
    before, env.extent = env.extent, item
    try:
        box = set_extent(sr or own)
    finally:
        env.extent = before
    if not isinstance(box, tuple) or not all(map(math.isfinite, box)):
        raise ExecuteError("ERROR 000117: The extent is empty.")
    return box, own


def system(own=None):
    return SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem else own


def place(item, what):
    """A point, as text "x y" or as a Point."""
    if hasattr(item, "X"):
        return float(item.X), float(item.Y)
    try:
        x, y, *_ = (float(v) for v in str(item).replace(",", " ").split())
        return x, y
    except ValueError:
        raise ExecuteError("The %s has to be two numbers, x and y: %s" % (what, item)) from None


# --- grids


@tool("management.CreateFishnet")
def CreateFishnet(out_feature_class, origin_coord=None, y_axis_coord=None, cell_width=None, cell_height=None, number_rows=None, number_columns=None, corner_coord=None, labels="LABELS", template=None, geometry_type="POLYLINE"):
    sr, box = system(), None
    if blank(template) is not None:
        box, own = window(template, sr)
        sr = sr or own
    # A template fills in what is left empty: its corners, upright.
    if blank(origin_coord) is None and box is None:
        raise ExecuteError("ERROR 000735: Fishnet Origin Coordinate: Value is required, or a template extent")
    x, y = place(origin_coord, "origin") if blank(origin_coord) is not None else box[:2]
    ax, ay = place(y_axis_coord, "Y-axis coordinate") if blank(y_axis_coord) is not None else (x, y + 10)
    turn = math.atan2(ax - x, ay - y)  # clockwise from north
    if math.hypot(ax - x, ay - y) == 0:
        raise ExecuteError("The Y-axis coordinate has to differ from the origin.")
    number = lambda v: float(blank(v) or 0)
    w, h, rows, cols = number(cell_width), number(cell_height), int(number(number_rows)), int(number(number_columns))
    if min(w, h, rows, cols) < 0:
        raise ExecuteError("Cell sizes and numbers of rows and columns cannot be below 0.")
    if not (w and h and rows and cols):
        if blank(corner_coord) is None and box is None:
            raise ExecuteError("ERROR 000735: Opposite corner of Fishnet: Value is required when a cell size or a number of rows or columns is left out")
        cx, cy = place(corner_coord, "opposite corner") if blank(corner_coord) is not None else box[2:]
        dx, dy = cx - x, cy - y
        wide, tall = dx * math.cos(turn) - dy * math.sin(turn), dx * math.sin(turn) + dy * math.cos(turn)
        if wide <= 0 or tall <= 0:
            raise ExecuteError("The opposite corner has to lie to the upper right of the origin.")
        if not (w or cols) or not (h or rows):
            raise ExecuteError("Give a cell size or a number of rows and columns.")
        cols, rows = cols or max(1, math.ceil(wide / w - 1e-9)), rows or max(1, math.ceil(tall / h - 1e-9))
        w, h = w or wide / cols, h or tall / rows
    if rows * cols > 2_000_000:
        raise ExecuteError("The fishnet would have %d cells, and up to 2 million fit here." % (rows * cols))
    c, s = math.cos(turn), math.sin(turn)
    at = lambda u, v: np.stack([x + u * c + v * s, y - u * s + v * c], -1)
    j, i = [a.ravel() for a in np.meshgrid(np.arange(cols), np.arange(rows))]
    polygons = choice(geometry_type, "POLYLINE", "POLYGON") == "POLYGON"
    out = new(out_feature_class, "Polygon" if polygons else "Polyline", sr)
    if polygons:
        corners = np.stack([at((j + a) * w, (i + b) * h) for a, b in ((0, 0), (0, 1), (1, 1), (1, 0), (0, 0))], 1)
        made = shapely.polygons(corners)
    else:  # one line for each row and each column
        across = np.stack([at(np.zeros(rows + 1), np.arange(rows + 1) * h), at(np.full(rows + 1, cols * w), np.arange(rows + 1) * h)], 1)
        up = np.stack([at(np.arange(cols + 1) * w, np.zeros(cols + 1)), at(np.arange(cols + 1) * w, np.full(cols + 1, rows * h))], 1)
        made = shapely.linestrings(np.concatenate([across, up]))
    for g in made:
        out.add({}, g)
    if not flag(labels, "LABELS", "NO_LABELS"):
        return Result(out.path)
    dots = new(str(out_feature_class) + "_label", "Point", sr)
    for g in shapely.points(at((j + 0.5) * w, (i + 0.5) * h)):
        dots.add({}, g)
    return Result(out.path, dots.path)


def lettered(n):
    """A, B … Z, AA, AB …"""
    out = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


@tool("management.GenerateTessellation", fixed={"H3_Resolution": ("7",)})
def GenerateTessellation(Output_Feature_Class, Extent, Shape_Type="HEXAGON", Size=None, Spatial_Reference=None, H3_Resolution=7):
    kind = choice(Shape_Type, "HEXAGON", "TRANSVERSE_HEXAGON", "SQUARE", "DIAMOND", "TRIANGLE", "H3_HEXAGON")
    if kind == "H3_HEXAGON":
        raise Unsupported("GenerateTessellation with H3 hexagons")
    sr = SpatialReference(Spatial_Reference) if blank(Spatial_Reference) is not None else system()
    (x0, y0, x1, y1), own = window(Extent, sr)
    sr = sr or own
    if blank(Size) is None:
        area = (x1 - x0) * (y1 - y0) / 100
    else:
        n, _, u = str(Size).strip().partition(" ")
        degrees = sr and sr.type == "Geographic"
        if u and u.lower() != "unknown" and degrees:
            raise ExecuteError("A size in %s needs projected data." % u)
        area = float(n) * (unit(u, LAND) / (sr.metersPerUnit if sr else 1) ** 2 if u and u.lower() != "unknown" else 1)
    if not area > 0:
        raise ExecuteError("The size has to be more than 0.")
    # Each shape round its middle, and how far apart columns and rows are. Odd columns (or rows) are off by half.
    r3 = math.sqrt(3)
    if kind in ("HEXAGON", "TRANSVERSE_HEXAGON"):
        a = math.sqrt(area * 2 / (3 * r3))
        turned = [math.radians(60 * k + (0 if kind == "HEXAGON" else 30)) for k in range(7)]
        shape = a * np.array([(math.cos(t), math.sin(t)) for t in turned])
        dx, dy = (1.5 * a, r3 * a) if kind == "HEXAGON" else (r3 * a, 1.5 * a)
    elif kind == "SQUARE":
        dx = dy = math.sqrt(area)
        shape = np.array([(-dx, -dx), (dx, -dx), (dx, dx), (-dx, dx), (-dx, -dx)]) / 2
    elif kind == "DIAMOND":
        d = math.sqrt(area * 2)
        dx, dy = d / 2, d
        shape = np.array([(0, -d), (d, 0), (0, d), (-d, 0), (0, -d)]) / 2
    else:
        a = math.sqrt(area * 4 / r3)
        dx, dy = a / 2, a * r3 / 2
        shape = np.array([(-a / 2, -dy / 2), (a / 2, -dy / 2), (0, dy / 2), (-a / 2, -dy / 2)])
    if (x1 - x0) * (y1 - y0) / area > 2_000_000:
        raise ExecuteError("That would be over 2 million shapes. Set a larger size.")
    cols, rows = np.arange(-1, math.ceil((x1 - x0) / dx) + 2), np.arange(-1, math.ceil((y1 - y0) / dy) + 2)
    c, r = [v.ravel() for v in np.meshgrid(cols, rows, indexing="ij")]
    x, y = x0 + c * dx, y0 + r * dy
    flip = np.ones(len(c))
    if kind in ("HEXAGON", "DIAMOND"):
        y = y + (c % 2) * dy / 2
    elif kind == "TRANSVERSE_HEXAGON":
        x = x + (r % 2) * dx / 2
    elif kind == "SQUARE":
        x, y = x + dx / 2, y + dy / 2
    else:
        y, flip = y + dy / 2, np.where((c + r) % 2, -1.0, 1.0)
    each = np.stack([x[:, None] + shape[:, 0], y[:, None] + shape[:, 1] * flip[:, None]], -1)
    made = shapely.polygons(each)
    # Those that have some of the extent within them, not just an edge.
    some = shapely.area(shapely.intersection(made, shapely.box(x0, y0, x1, y1))) > area * 1e-9
    first = c[some].min(), r[some].min()
    out = new(Output_Feature_Class, "Polygon", sr, [Field("GRID_ID", "String", 12)])
    for g, i, j in zip(made[some], c[some] - first[0], r[some] - first[1]):
        out.add({"GRID_ID": "%s-%d" % (lettered(int(i)), j + 1)}, g)
    return Result(out.path)


# --- random points


def spaced(draw, n, apart):
    """Up to n points from `draw(count)`, none closer to another than `apart`."""
    if not apart:
        got = []
        while sum(map(len, got)) < n:
            got.append(draw(n))
        return np.concatenate(got)[:n] if got else np.empty((0, 2))
    near, out, wasted = {}, [], 0
    while len(out) < n and wasted < 20_000:
        for x, y in draw(1000).tolist():
            i, j = int(math.floor(x / apart)), int(math.floor(y / apart))
            if any(math.hypot(x - u, y - v) < apart for a in (i - 1, i, i + 1) for b in (j - 1, j, j + 1) for u, v in near.get((a, b), ())):
                wasted += 1
                continue
            wasted = 0
            near.setdefault((i, j), []).append((x, y))
            out.append((x, y))
            if len(out) == n:
                break
    return np.array(out).reshape(-1, 2)


def drawing(g, some):
    """Points anywhere within a shape."""
    if g.geom_type in ("Polygon", "MultiPolygon"):
        x0, y0, x1, y1 = g.bounds
        share = g.area / ((x1 - x0) * (y1 - y0))
        shapely.prepare(g)

        def draw(n):
            p = np.column_stack([some.uniform(x0, x1, k := int(n / share * 1.1) + 10), some.uniform(y0, y1, k)])
            return p[shapely.contains_xy(g, p)]
        return draw
    parts = shapely.get_parts(g)
    ends = np.cumsum(shapely.length(parts))

    def along(n):
        at = some.uniform(0, ends[-1], n)
        i = np.minimum(np.searchsorted(ends, at, "right"), len(parts) - 1)
        return shapely.get_coordinates(shapely.line_interpolate_point(parts[i], at - np.where(i > 0, ends[i - 1], 0)))
    return along


@tool("management.CreateRandomPoints")
def CreateRandomPoints(out_path, out_name, constraining_feature_class=None, constraining_extent=None, number_of_points_or_field=100, minimum_allowed_distance=None, create_multipoint_output="POINT", multipoint_size=0):
    seed = str(blank(env.randomGenerator) or "").split()
    some = np.random.default_rng(int(seed[0]) if seed and seed[0].isdigit() and int(seed[0]) else None)
    many = flag(create_multipoint_output, "MULTIPOINT", "POINT")
    count, apart = blank(number_of_points_or_field), blank(minimum_allowed_distance)
    count = 100 if count is None else count
    d = None
    if blank(constraining_feature_class) is not None:
        d, ids = find(constraining_feature_class)
        sr = working(d.sr)
        g = shapes(d, ids, sr)
    else:
        sr = system()
        box, own = window(constraining_extent, sr) if blank(constraining_extent) is not None else ((0, 0, 1000, 1000), None)
        sr, g = sr or own, {0: shapely.box(*box)}

    def value(item, i, read):
        if d is not None and d.shape in ("Polygon", "Polyline") and isinstance(item, str) and d.has(item):
            v = d.get(i, item)
            return max(0.0, float(v)) if isinstance(v, (int, float)) else 0.0
        try:
            return max(0.0, read(item))
        except (TypeError, ValueError):
            raise ExecuteError("Not a number or a field of the constraining features: %s" % item) from None

    out = new(str(out_path) + "/" + str(out_name) if blank(out_path) is not None else out_name, "Multipoint" if many else "Point", sr, [Field("CID", "Integer")])
    short = 0
    if d is not None and d.shape in ("Point", "Multipoint"):
        xy, own = shapely.get_coordinates(list(g.values()), return_index=True)
        n, reach = int(round(value(count, None, float))), 0 if apart is None else length_of(apart, sr)
        order = some.permutation(len(xy))
        taken = []
        for k in order:
            if len(taken) == n:
                break
            if not reach or not taken or np.hypot(*(xy[taken] - xy[k]).T).min() >= reach:
                taken.append(k)
        short, found = int(len(taken) < n), [(list(g)[own[k]], xy[k:k + 1]) for k in taken]
        found = [(0, xy[taken])] if many else found
    else:
        found = []
        for i, s in g.items():
            n, reach = int(round(value(count, i, float))), 0 if apart is None else value(apart, i, lambda v: length_of(v, sr))
            if not (s.area or s.length) or not n:
                continue
            p = spaced(drawing(s, some), n, reach)
            short += len(p) < n
            found.append((i, p))
    if short:
        state.say(1, "WARNING 000954: %d of the features got fewer points than asked for, as no more fit that far apart." % short)
    size = int(blank(multipoint_size) or 0)
    for i, p in found:
        if many:
            for k in range(0, len(p), size or max(len(p), 1)):
                out.add({"CID": i}, MultiPoint(p[k:k + (size or len(p))]))
        else:
            for xy in p:
                out.add({"CID": i}, Point(xy))
    return Result(out.path)


# --- from the lines of others


def pieces_of(layers):
    """The lines of several layers cut where they touch, cross or start and end. Each piece with those it is part of, as
    (layer, row, number of the line)."""
    lines, owner = [], []
    for n, g in enumerate(layers):
        for i, s in g.items():
            s = s.boundary if s.geom_type.endswith("Polygon") else s
            for k, part in enumerate(shapely.get_parts(s)):
                if part.length:
                    lines.append(part)
                    owner.append((n, i, k))
    if not lines:
        return []
    lines = np.array(lines, object)
    parts = shapely.get_parts(shapely.union_all(lines))
    size = np.abs(shapely.total_bounds(lines)).max()
    middle = shapely.line_interpolate_point(parts, 0.5, normalized=True)
    who = [[] for _ in parts]
    for a, b in zip(*shapely.STRtree(lines).query(middle, predicate="dwithin", distance=max(size * 1e-11, 1e-9))):
        who[a].append(b)
    # A ring's own start is no reason for a cut: pieces of the same lines go together over it where nothing else meets.
    ring = shapely.is_closed(lines)
    stops = {tuple(p) for line in lines[~ring] for p in (line.coords[0][:2], line.coords[-1][:2])}
    at = {}
    for k, p in enumerate(parts):
        for end in (0, -1):
            at.setdefault(tuple(p.coords[end][:2]), []).append(k)
    up = list(range(len(parts)))

    def root(k):
        while up[k] != k:
            up[k] = up[up[k]]
            k = up[k]
        return k
    for p, ks in at.items():
        if len(ks) == 2 and p not in stops and who[ks[0]] == who[ks[1]]:
            up[root(ks[0])] = root(ks[1])
    groups = {}
    for k in range(len(parts)):
        groups.setdefault(root(k), []).append(k)
    out = []
    for ks in groups.values():
        s = parts[ks[0]] if len(ks) == 1 else shapely.line_merge(shapely.multilinestrings(parts[ks]))
        first = min(who[ks[0]], default=None)
        for piece in shapely.get_parts(s):
            if first is None:
                continue
            if not ring[first] and lines[first].project(Point(piece.coords[0])) > lines[first].project(Point(piece.coords[-1])):
                piece = piece.reverse()
            out.append((piece, [owner[k] for k in sorted(who[ks[0]])]))
    return sorted(out, key=lambda o: o[1])


@tool("management.FeatureToLine")
def FeatureToLine(in_features, out_feature_class, cluster_tolerance=None, attributes="ATTRIBUTES"):
    inputs, sr = overlay_inputs(layers_of(in_features), cluster_tolerance)
    if any(d.shape not in ("Polyline", "Polygon") for d, _, _ in inputs):
        raise ExecuteError("ERROR 000366: Feature To Line takes lines and polygons")
    found = pieces_of([g for _, _, g in inputs])
    if not flag(attributes, "ATTRIBUTES", "NO_ATTRIBUTES"):
        out = new(out_feature_class, "Polyline", sr)
        for s, _ in found:
            out.add({}, s)
        return Result(out.path)
    fields, maps = merged([d for d, _, _ in inputs], True)
    out = new(out_feature_class, "Polyline", sr, fields)
    for s, who in found:
        rows = [{}]
        for n, ((d, _, _), m) in enumerate(zip(inputs, maps)):
            own = list(dict.fromkeys(i for k, i, _ in who if k == n))
            rows = [{**row, **got} for row in rows for got in ([values(d, i, m) for i in own] or [nothing(d, m)])]
        for row in rows:
            out.add(row, s)
    return Result(out.path)


@tool("management.FeatureToPolygon")
def FeatureToPolygon(in_features, out_feature_class, cluster_tolerance=None, attributes="ATTRIBUTES", label_features=None, polygon_construction_source="PER_ENCLOSED_AREA"):
    inputs, sr = overlay_inputs(layers_of(in_features), cluster_tolerance)
    keep = flag(attributes, "ATTRIBUTES", "NO_ATTRIBUTES")
    if choice(polygon_construction_source, "PER_ENCLOSED_AREA", "PER_ENCLOSED_LINE") == "PER_ENCLOSED_LINE":
        if any(d.shape != "Polyline" for d, _, _ in inputs):
            raise ExecuteError("ERROR 000366: A polygon per enclosed line takes lines only")
        fields, maps = merged([d for d, _, _ in inputs])
        out, open_ = new(out_feature_class, "Polygon", sr, fields), 0
        for (d, _, g), m in zip(inputs, maps):
            for i, s in g.items():
                rings = [p for p in shapely.get_parts(s) if len(p.coords) > 3 and math.dist(p.coords[0][:2], p.coords[-1][:2]) <= 0.001]
                shape = only(shapely.make_valid(shapely.union_all([Polygon(p) for p in rings])), 2) if rings else None
                if shape is None:
                    open_ += 1
                else:
                    out.add(values(d, i, m), shape)
        if open_:
            state.say(1, "%d lines are not closed and give no polygon." % open_)
        return Result(out.path)
    if any(d.shape not in ("Polyline", "Polygon") for d, _, _ in inputs):
        raise ExecuteError("ERROR 000366: Feature To Polygon takes lines and polygons")
    every = [s.boundary if s.geom_type.endswith("Polygon") else s for _, _, g in inputs for s in g.values()]
    areas = shapely.get_parts(shapely.polygonize([p for p in shapely.get_parts(shapely.union_all(every))])) if every else []
    if blank(label_features) is not None:
        # The first label within a polygon gives it its values.
        d, ids = find(label_features)
        if d.shape != "Point":
            raise ExecuteError("ERROR 000366: Label features have to be points")
        p = shapes(d, ids, sr)
        out, inner = new(out_feature_class, "Polygon", sr, kept(d) if keep else []), {}
        for a, b in zip(*shapely.STRtree(areas).query(list(p.values()), predicate="intersects")) if len(areas) and p else ():
            inner.setdefault(int(b), list(p)[a])
        for k, s in enumerate(areas):
            out.add(values(d, inner[k], d.copied()) if keep and k in inner else {}, s)
        return Result(out.path)
    fields, maps = merged([d for d, _, _ in inputs], keep)
    out = new(out_feature_class, "Polygon", sr, fields)
    for s in areas:
        out.add({m["OID@"]: -1 for m in maps} if keep else {}, s)
    return Result(out.path)


def loose(lines):
    """The ends of lines that touch no other line, nor their own other part: (line, which end, length to the first other line)."""
    parts = np.array(lines, object)
    tree, out = shapely.STRtree(parts), []
    for k, s in enumerate(lines):
        if s.is_closed:
            continue
        near = [int(j) for j in tree.query(s, predicate="intersects") if j != k]
        for end in (0, -1):
            p = Point(s.coords[end])
            if any(parts[j].distance(p) < 1e-9 for j in near) or len(s.coords) > 2 and LineString(s.coords[1:] if end == 0 else s.coords[:-1]).distance(p) < 1e-9:
                continue
            meets = [shapely.get_coordinates(s.intersection(parts[j])) for j in near]
            meets = [s.project(Point(q)) for some in meets for q in some]
            out.append((k, end, min((m if end == 0 else s.length - m for m in meets), default=s.length)))
    return out


@tool("management.FeatureVerticesToPoints")
def FeatureVerticesToPoints(in_features, out_feature_class, point_location="ALL"):
    d, ids = find(in_features)
    where = choice(point_location, "ALL", "MID", "START", "END", "BOTH_ENDS", "DANGLE")
    if d.shape not in ("Polyline", "Polygon") or where == "DANGLE" and d.shape != "Polyline":
        raise ExecuteError("ERROR 000366: Feature Vertices To Points takes lines and polygons, and for dangles only lines")
    sr = working(d.sr)
    g = inside(d, ids, sr)
    fields = [f for f in kept(d) if f.name.upper() != "ORIG_FID"] + [Field("ORIG_FID", "Integer")] + ([Field("DANGLE_LEN", "Double")] if where == "DANGLE" else [])
    out = new(out_feature_class, "Point", sr, fields)
    lines = [(i, p) for i, s in g.items() for part in shapely.get_parts(s) for p in ([part.exterior, *part.interiors] if part.geom_type == "Polygon" else [part])]
    if where == "DANGLE":
        for k, end, long in loose([p for _, p in lines]):
            i, p = lines[k]
            out.add({**values(d, i, d.copied()), "ORIG_FID": i, "DANGLE_LEN": long}, Point(p.coords[end]))
        return Result(out.path)
    for i, p in lines:
        row = {**values(d, i, d.copied()), "ORIG_FID": i}
        if where == "MID":
            found = [p.interpolate(0.5, normalized=True)]
        else:
            at = list(p.coords)
            found = map(Point, {"ALL": at, "START": at[:1], "END": at[-1:], "BOTH_ENDS": [at[0], at[-1]]}[where])
        for q in found:
            out.add(dict(row), q)
    return Result(out.path)


@tool("edit.FlipLine")
def FlipLine(in_features):
    d, ids = edit(in_features)
    if d.shape != "Polyline":
        raise ExecuteError("ERROR 000366: Flip Line takes lines")
    for i in ids:
        s = d.rows[i]["SHAPE"]
        if s is not None:
            d.rows[i]["SHAPE"] = s.reverse() if s.geom_type == "LineString" else shapely.multilinestrings([p.reverse() for p in list(s.geoms)[::-1]])
    return Result(d.path)


# --- records alike


def alike(d, ids, fields, tolerance):
    """For each row the first one with the same values. Shapes are the same when each corner is within the tolerance."""
    names = [str(n) for n in fields]
    shape = [n for n in names if n.upper() in ("SHAPE", "SHAPE@")]
    first, groups = {}, {}
    for i in ids:
        s = d.rows[i]["SHAPE"] if shape else None
        s = None if s is None else s.normalize()
        k = tuple(d.get(i, n) for n in names if n not in shape) + ((s.geom_type, shapely.get_num_coordinates(s)) if s is not None else (None,) if shape else ())
        if s is None:
            first[i] = groups.setdefault(k, i)
            continue
        xy = shapely.get_coordinates(s, include_z=bool(s.has_z))
        # By the square its first corner is in: one alike is in the same or a neighbouring one.
        a, b = (int(math.floor(v / max(tolerance * 4, 1e-9))) for v in xy[0][:2])
        for u in (a, a - 1, a + 1):
            for v in (b, b - 1, b + 1):
                for j, other in groups.get((k, u, v), ()):
                    if i not in first and np.abs(xy - other).max() <= tolerance:
                        first[i] = j
        if i not in first:
            first[i] = i
            groups.setdefault((k, a, b), []).append((i, xy))
    return first


def compared(item, fields, xy_tolerance, change=False):
    d, ids = (edit if change else find)(item)
    names = [str(getattr(n, "name", n)) for n in (fields if isinstance(fields, (list, tuple)) else str(fields).split(";"))]
    for n in names:
        if n.upper() not in ("SHAPE", "SHAPE@"):
            d.field(n)
    metre = 1 / d.sr.metersPerUnit if getattr(d, "sr", None) and d.sr.type != "Geographic" else 1e-5
    return d, alike(d, ids, names, length_of(xy_tolerance, d.sr) if blank(xy_tolerance) is not None else 0.001 * metre)


@tool("management.FindIdentical", fixed={"z_tolerance": ("0",)})
def FindIdentical(in_dataset, out_dataset, fields, xy_tolerance=None, z_tolerance=None, output_record_option="ALL"):
    d, first = compared(in_dataset, fields, xy_tolerance)
    shared = {}
    for i, j in first.items():
        shared.setdefault(j, []).append(i)
    twice = flag(output_record_option, "ONLY_DUPLICATES", "ALL")
    out = new(out_dataset, None, None, [Field("IN_FID", "Integer"), Field("FEAT_SEQ", "Integer")])
    n = 0
    for rows in shared.values():
        if len(rows) > 1 or not twice:
            n += 1
            for i in rows:
                out.add({"IN_FID": i, "FEAT_SEQ": n})
    return Result(out.path)


@tool("management.DeleteIdentical", fixed={"z_tolerance": ("0",)})
def DeleteIdentical(in_dataset, fields, xy_tolerance=None, z_tolerance=None, out_mapping_table=None):
    d, first = compared(in_dataset, fields, xy_tolerance, True)
    gone = {i: j for i, j in first.items() if i != j}
    for i in gone:
        del d.rows[i]
    if blank(out_mapping_table) is not None:
        out = new(out_mapping_table, None, None, [Field("IN_FID", "Integer"), Field("REPR_FID", "Integer")])
        for i, j in gone.items():
            out.add({"IN_FID": i, "REPR_FID": j})
    state.say(0, "Deleted %d of %d records." % (len(gone), len(first)))
    return Result(d.path)
