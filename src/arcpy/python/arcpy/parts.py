"""Overlays of shapes with very many corners. GEOS goes over both whole shapes, corner by corner, which takes minutes for
millions of them. Most parts of such a shape lie wholly inside or outside the other one, which is quick to tell; only
the parts along its edge have to be cut."""
import numpy as np
import shapely

LARGE = 20_000  # corners of both shapes together, below which this saves nothing
FEW = 2_000  # corners of a shape that is small beside such a one


def corners(g):
    return int(shapely.get_num_coordinates(g))


def pieces(g):
    """The polygons of a shape. One whose outline touches or crosses itself, as files have them, is put right."""
    parts = shapely.get_parts(g)
    if corners(g) > LARGE:
        # Ring by ring: to check a polygon with ten thousand holes as a whole, or to repair it, takes a minute. Most
        # that are wrong only touch themselves, and come apart there.
        parts = np.concatenate([[g] if ok else _apart(g) for g, ok in zip(parts, _sound(parts))] or [parts])
        bad = ~_sound(parts)
    else:
        bad = ~shapely.is_valid(parts)
    if bad.any():
        fixed = shapely.get_parts(shapely.get_parts(shapely.make_valid(parts[bad])))
        parts = np.concatenate([parts[~bad], fixed[shapely.get_dimensions(fixed) == 2]])
    return parts[~shapely.is_empty(parts)]


def _marks(n, places):
    out = np.zeros(n, bool)
    out[places] = True
    return out


def touching(a, b=None):
    """The pairs (i, j) of which a[i] and b[j] touch; of one list, each pair once. The one with more corners is prepared for the question, as going
    along millions of them for each small shape beside it takes minutes."""
    a, alone = np.asarray(a, object), b is None
    b = a if alone else np.asarray(b, object)
    i, j = shapely.STRtree(b).query(a)
    if alone:
        i, j = i[i < j], j[i < j]
    more = shapely.get_num_coordinates(a)[i] >= shapely.get_num_coordinates(b)[j]
    shapely.prepare(a[np.unique(i[more])])
    shapely.prepare(b[np.unique(j[~more])])
    yes = np.zeros(len(i), bool)
    yes[more] = shapely.intersects(a[i[more]], b[j[more]])
    yes[~more] = shapely.intersects(b[j[~more]], a[i[~more]])
    return i[yes], j[yes]


def _within(a, b):
    """The pairs (i, j) of which a[i] lies inside b[j] without touching its edge."""
    j, i = shapely.STRtree(a).query(b, predicate="contains_properly")
    return i, j


def _large(a, b):
    return shapely.get_dimensions(b) == 2 and shapely.get_dimensions(a) > 0 and corners(a) + corners(b) > LARGE


def common(a, b):
    """What a and b share: parts of any kind, which `only` picks from."""
    if not _large(a, b):
        return shapely.intersection(a, b)
    area = shapely.get_dimensions(a) == 2
    p, o = pieces(a) if area else shapely.get_parts(a), pieces(b)
    inside = _marks(len(p), _within(p, o)[0])
    whole, p = [p[inside]], p[~inside]
    if area:
        held = _marks(len(o), _within(o, p)[0])
        whole.append(o[held])
        o = o[~held]
    i, j = touching(p, o)
    if len(i):
        whole.append(shapely.get_parts(shapely.intersection(_joined(p[np.unique(i)]), _joined(o[np.unique(j)]))))
    return shapely.geometrycollections(np.concatenate(whole))


def _joined(parts):
    return shapely.multipolygons(parts) if shapely.get_dimensions(parts[0]) == 2 else shapely.multilinestrings(parts)


def without(a, b):
    """a less what it shares with b."""
    if not _large(a, b):
        return shapely.difference(a, b)
    area = shapely.get_dimensions(a) == 2
    p, o = pieces(a) if area else shapely.get_parts(a), pieces(b)
    p = p[~_marks(len(p), _within(p, o)[0])]
    loose = np.zeros(len(o), bool)
    if area:
        # A polygon inside a that touches no other one leaves its own outline as a hole, without a cut.
        i, j = touching(o)
        loose = _marks(len(o), _within(o, p)[0]) & ~_marks(len(o), np.concatenate([i, j]))
    near = o[~loose]
    i, j = touching(p, near)
    cut = _marks(len(p), i)
    left = [p[~cut]]
    if cut.any():
        left.append(shapely.get_parts(shapely.difference(_joined(p[cut]), _joined(near[np.unique(j)]))))
    left = np.concatenate(left)
    if not loose.any():
        return shapely.geometrycollections(left)
    left = left[(shapely.get_dimensions(left) == 2) & ~shapely.is_empty(left)]
    return shapely.geometrycollections(_nested(left, o[loose]))


def _nested(polygons, gone):
    """Polygons less others that lie inside them and touch nothing: their outlines become holes, and their own holes
    polygons."""
    return _assembled(np.concatenate([shapely.get_rings(polygons), shapely.get_rings(gone)]))


def _sound(polygons):
    """Whether no ring of a polygon touches or crosses itself."""
    polygons = np.asarray(polygons, object)
    rings, at = shapely.get_rings(polygons, return_index=True)
    return np.bincount(at[~shapely.is_valid(shapely.polygons(rings))], minlength=len(polygons)) == 0


def _apart(polygon):
    """A polygon whose rings run through a place twice, as ones without."""
    rings = []
    for ring in shapely.get_rings(polygon):
        xy = shapely.get_coordinates(ring)[:-1]
        _, place, times = np.unique(xy[:, 0] + 1j * xy[:, 1], return_inverse=True, return_counts=True)
        if times.max(initial=0) < 2:
            rings.append(ring)
            continue
        # Between two visits to one place lies a loop. What is left after all loops are taken out is one too.
        left, open_, at = [], {}, 0
        for n in [*np.flatnonzero(times[place] > 1).tolist(), len(xy)]:
            left.append((at, n))
            at = n
            spot = None if n == len(xy) else int(place[n])
            if spot in open_:
                since = open_[spot]
                loop, left = left[since:], left[:since]
                rings += _ring(xy, loop)
                open_ = {s: k for s, k in open_.items() if k <= since}
            elif spot is not None:
                open_[spot] = len(left)
        rings += _ring(xy, left)
    rings = np.array(rings, object)
    # One that crosses itself between its corners is left for a full repair.
    return _assembled(rings) if shapely.is_valid(shapely.polygons(rings)).all() else [polygon]


def _ring(xy, runs):
    points = np.concatenate([xy[a:b] for a, b in runs])
    return [shapely.linearrings(points)] if len(np.unique(points, axis=0)) > 2 else []


def _assembled(rings):
    """The polygons that rings make which do not cross each other: every second one, from outside in, is a hole in the
    one around it."""
    whole = shapely.polygons(rings)
    sizes = shapely.area(whole)
    whole, rings, sizes = whole[sizes > 0], rings[sizes > 0], sizes[sizes > 0]
    around, inner = shapely.STRtree(shapely.point_on_surface(whole)).query(whole, predicate="contains")
    larger = sizes[around] > sizes[inner]
    around, inner = around[larger], inner[larger]
    hole = np.bincount(inner, minlength=len(whole)) % 2 == 1
    order = np.lexsort((sizes[around], inner))
    _, first = np.unique(inner[order], return_index=True)
    around, inner = around[order][first], inner[order][first]
    around, inner = around[hole[inner]], inner[hole[inner]]
    order = np.argsort(around, kind="stable")
    outer, starts = np.unique(around[order], return_index=True)
    for at, mine in zip(outer, np.split(inner[order], starts[1:])):
        whole[at] = shapely.polygons(rings[at], holes=rings[mine])
    return whole[~hole]


def showing(shapes, r, fine=8):
    """Which of many points or lines it takes to make all of their buffers of r, dissolved into one: those that lie
    wholly under the buffers of others, as most roads of a dense network do, add nothing. Told by squares of r / fine:
    one counts as covered where it surely is, and as reached where it may be, so that none is left out wrongly."""
    keep = np.ones(len(shapes), bool)
    if len(shapes) < 1000 or r <= 0:
        return keep
    c = r / fine
    low, high = np.reshape(shapely.total_bounds(shapes), (2, 2)) / c
    room = fine + 3
    if np.prod(high - low + 2 * room + 2) > 1e7 or shapely.length(shapes).sum() / c > 1e6:
        return keep
    xy, at = shapely.get_coordinates(shapely.segmentize(shapes, c), return_index=True)
    square = np.floor(xy / c - low).astype("i8") + room
    across = int(square[:, 0].max()) + room + 1
    X, Y = np.meshgrid(*[np.arange(-room, room + 1)] * 2)
    # From anywhere in one square to anywhere in another. GEOS draws a buffer up to 1 % too narrow.
    far, slack = np.hypot(X, Y) * c, 2**0.5 * c
    covers, reaches = (X + Y * across)[far + slack <= 0.98 * r], (X + Y * across)[far - slack - c / 2 <= r]
    at, square = np.unique(np.column_stack([at, square[:, 0] + square[:, 1] * across]), axis=0).T
    ends = np.searchsorted(at, np.arange(len(shapes) + 1))
    covered = [np.unique(square[a:b, None] + covers) for a, b in zip(ends, ends[1:])]
    count = np.zeros(across * (int(square.max()) // across + room + 1), "i4")
    for squares in covered:
        count[squares] += 1
    if count.sum() < 4 * np.count_nonzero(count):
        return keep
    # The short ones go first: the long ones cover more.
    for n in np.argsort(np.diff(ends), kind="stable"):
        count[covered[n]] -= 1
        if (count[square[ends[n] : ends[n + 1], None] + reaches] > 0).all():
            keep[n] = False
        else:
            count[covered[n]] += 1
    return keep


RUN = 32  # edges of an outline that are looked up together


class Beside:
    """A shape that many others are held against. For a small one beside a large polygon only the runs of its outline
    that it meets count: they divide it into pieces, and each lies inside or outside."""

    def __init__(self, shape):
        self.shape, self.whole = shape, None
        self.large = shapely.get_dimensions(shape) == 2 and corners(shape) > LARGE

    def common(self, g):
        return self._told(g, True) if self._small(g) else common(g, self.shape)

    def without(self, g):
        return self._told(g, False) if self._small(g) else without(g, self.shape)

    def _small(self, g):
        return self.large and shapely.get_dimensions(g) > 0 and corners(g) < FEW

    def _told(self, g, inside):
        if self.whole is None:
            polygons = pieces(self.shape)
            self.whole, self.runs = _joined(polygons), _runs(shapely.get_rings(polygons))
            self.tree = shapely.STRtree(self.runs)
            shapely.prepare(self.whole)
        runs = self.runs[self.tree.query(g, predicate="intersects")]
        if shapely.get_dimensions(g) == 1:
            edge = shapely.multilinestrings(runs)
            pieces_, along = shapely.get_parts(shapely.difference(g, edge)), shapely.intersection(g, edge)
            points = shapely.line_interpolate_point(pieces_, 0.5, normalized=True)
            found = pieces_[shapely.intersects(self.whole, points) == inside]
            # What runs along the outline belongs to the polygon.
            return shapely.geometrycollections([*found, along] if inside else found)
        faces = shapely.get_parts(shapely.polygonize([shapely.union_all([shapely.boundary(g), *runs])]))
        points = shapely.point_on_surface(faces)
        return shapely.union_all(faces[shapely.intersects(g, points) & (shapely.intersects(self.whole, points) == inside)])


def _runs(rings):
    """The rings as lines of RUN edges at most."""
    xy, counts = shapely.get_coordinates(rings), shapely.get_num_coordinates(rings)
    ends = np.cumsum(counts)
    first = np.concatenate([np.arange(b - n, b - 1, RUN) for n, b in zip(counts, ends)])
    last = np.minimum(first + RUN, np.repeat(ends - 1, (counts - 2) // RUN + 1))
    sizes = last - first + 1
    run = np.repeat(np.arange(len(first)), sizes)
    return shapely.linestrings(xy[np.arange(sizes.sum()) - np.repeat(np.cumsum(sizes) - sizes, sizes) + first[run]], indices=run)
