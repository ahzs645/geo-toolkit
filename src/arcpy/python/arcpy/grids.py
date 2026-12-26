"""The arithmetic behind the raster tools, on plain NumPy arrays: rows run from the top down, NaN (or a mask) is NoData.

Nothing here knows about datasets or settings, so each function can be checked against a small grid by hand. The methods
are the ones in Esri's published descriptions; where those leave a detail open, the function says what it does.
"""
import math

import numpy as np

# The eight neighbours in the order of the D8 codes: E 1, SE 2, S 4, SW 8, W 16, NW 32, N 64, NE 128.
STEPS = ((0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1))


def blocks(rows, size=256):
    for a in range(0, rows, size):
        yield a, min(rows, a + size)


# --- surfaces


def _gradients(z, a, b, edges=False):
    """The weighted rises of Esri's 3x3 window for rows a..b, still to be divided by the cell sizes, and where they are defined.

    With `edges`, a neighbour without a height is where the ground would be if it went on from the other side, so cells beside an edge count too."""
    rows, cols = z.shape
    w = np.full((b - a + 2, cols + 2), np.nan)
    lo, hi = max(a - 1, 0), min(b + 1, rows)
    w[lo - a + 1:hi - a + 1, 1:-1] = z[lo:hi]
    known = ~np.isnan(w)
    count = np.zeros((b - a, cols), np.int8)
    for dr, dc in STEPS:
        count += known[1 + dr:w.shape[0] - 1 + dr, 1 + dc:w.shape[1] - 1 + dc]
    ok = known[1:-1, 1:-1] & (count >= 7)
    if edges:
        return _with_edges(w)
    v = np.where(known, w, 0.0)

    def side(places):
        total, weight = np.zeros(ok.shape), np.zeros(ok.shape)
        for dr, dc, k in places:
            s = np.s_[1 + dr:w.shape[0] - 1 + dr, 1 + dc:w.shape[1] - 1 + dc]
            total += k * v[s]
            weight += k * known[s]
        with np.errstate(divide="ignore", invalid="ignore"):
            return total * 4 / weight
    east = side(((-1, 1, 1), (0, 1, 2), (1, 1, 1)))
    west = side(((-1, -1, 1), (0, -1, 2), (1, -1, 1)))
    south = side(((1, -1, 1), (1, 0, 2), (1, 1, 1)))
    north = side(((-1, -1, 1), (-1, 0, 2), (-1, 1, 1)))
    return east - west, south - north, ok


def _with_edges(w):
    c = w[1:-1, 1:-1]
    at = lambda dr, dc: w[1 + dr:w.shape[0] - 1 + dr, 1 + dc:w.shape[1] - 1 + dc]
    or_else = lambda known, guess: np.where(np.isnan(known), guess, known)
    n, s, e, west = (or_else(at(dr, dc), or_else(2 * c - at(-dr, -dc), c)) for dr, dc in ((-1, 0), (1, 0), (0, 1), (0, -1)))
    ne, se, sw, nw = (or_else(at(dr, dc), up + side - c) for dr, dc, up, side in ((-1, 1, n, e), (1, 1, s, e), (1, -1, s, west), (-1, -1, n, west)))
    return (ne + 2 * e + se) - (nw + 2 * west + sw), (sw + 2 * s + se) - (nw + 2 * n + ne), ~np.isnan(c)


def slope(z, cx, cy, percent=False, zf=1.0, edges=False):
    out = np.full(z.shape, np.nan, np.float32)
    for a, b in blocks(z.shape[0]):
        x, y, ok = _gradients(z, a, b, edges)
        rise = np.hypot(x / (8 * cx), y / (8 * cy)) * zf
        out[a:b] = np.where(ok, rise * 100 if percent else np.arctan(rise) * 57.29578, np.nan)
    return out


def aspect(z, edges=False):
    """Compass degrees the slope faces, -1 where flat."""
    out = np.full(z.shape, np.nan, np.float32)
    for a, b in blocks(z.shape[0]):
        x, y, ok = _gradients(z, a, b, edges)
        turn = np.degrees(np.arctan2(y, -x))
        face = np.where(turn > 90, 450.0 - turn, 90.0 - turn)
        out[a:b] = np.where(ok, np.where((x == 0) & (y == 0), -1.0, face), np.nan)
    return out


def hillshade(z, cx, cy, azimuth=315.0, altitude=45.0, zf=1.0, edges=False):
    out = np.full(z.shape, np.nan, np.float32)
    zenith, light = math.radians(90 - altitude), math.radians((450.0 - azimuth) % 360)
    for a, b in blocks(z.shape[0]):
        x, y, ok = _gradients(z, a, b, edges)
        x, y = x / (8 * cx), y / (8 * cy)
        s = np.arctan(np.hypot(x, y) * zf)
        face = np.arctan2(y, -x)
        shade = 255 * (math.cos(zenith) * np.cos(s) + math.sin(zenith) * np.sin(s) * np.cos(light - face))
        out[a:b] = np.where(ok, np.floor(np.maximum(shade, 0) + 0.5), np.nan)
    return out


def shadows(z, cx, cy, azimuth=315.0, altitude=45.0, zf=1.0):
    """Which cells other ground keeps the sun from. The line to the sun is checked where it crosses each row or column of
    centres, with the height between the two cells there; NoData does not block."""
    hidden = np.zeros(z.shape, bool)
    known = ~np.isnan(z)
    if altitude >= 90 or not known.any():
        return hidden
    east, south = math.sin(math.radians(azimuth)) / cx, -math.cos(math.radians(azimuth)) / cy
    most = max(abs(east), abs(south))
    climb, tall = math.tan(math.radians(altitude)) / most, (z[known].max() - z[known].min()) * zf
    h = np.where(known, z, -np.inf) * zf
    byrow = abs(south) >= abs(east)
    if not byrow:
        h, hidden = h.T, hidden.T
    step, side = (int(np.sign(south)), east / most) if byrow else (int(np.sign(east)), south / most)
    rows, cols = h.shape
    for k in range(1, rows):
        if climb > 0 and k * climb > tall:
            break
        there = h[k:] if step > 0 else h[:-k]
        at = k * side
        c, part = math.floor(at), at - math.floor(at)
        part, c = (0.0, c + 1) if part > 1 - 1e-9 else (0.0 if part < 1e-9 else part, c)
        a, b = max(0, -c), min(cols, cols - c - (part > 0))
        if a >= b:
            break
        up = there[:, a + c:b + c]
        if part:
            with np.errstate(invalid="ignore"):
                up = up * (1 - part) + there[:, a + c + 1:b + c + 1] * part
        here = slice(0, rows - k) if step > 0 else slice(k, rows)
        hidden[here, a:b] |= up > h[here, a:b] + k * climb + 1e-9 * abs(tall)
    return (hidden if byrow else hidden.T) & known


def curvature(z, cx, cy, kind="STANDARD", zf=1.0):
    """How the ground bends, times 100, by the surface of Zevenbergen and Thorne through a cell and its neighbours.

    Standard: above 0 where the ground is a hump. Profile: along the slope, under 0 where it is a hump. Planform: across
    the slope, above 0 where it is a hump. A neighbour without a value has the height of the cell itself.
    """
    p = _padded(z) * zf
    e = p[1:-1, 1:-1]

    def at(dr, dc):
        there = p[1 + dr:p.shape[0] - 1 + dr, 1 + dc:p.shape[1] - 1 + dc]
        return np.where(np.isnan(there), e, there)
    n, s, w, o = at(-1, 0), at(1, 0), at(0, -1), at(0, 1)
    d, k = ((w + o) / 2 - e) / cx ** 2, ((n + s) / 2 - e) / cy ** 2
    if kind == "STANDARD":
        return -200 * (d + k)
    f = (-at(-1, -1) + at(-1, 1) + at(1, -1) - at(1, 1)) / (4 * cx * cy)
    g, h = (o - w) / (2 * cx), (n - s) / (2 * cy)
    steep = g ** 2 + h ** 2
    top = d * g ** 2 + k * h ** 2 + f * g * h if kind == "PROFILE" else -(d * h ** 2 + k * g ** 2 - f * g * h)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(np.isnan(e), np.nan, np.where(steep == 0, 0.0, 200 * top / steep))


# --- neighbourhoods


def convolve(z, kernel):
    """Each cell's neighbours times the weights at their places, added up. Past the edge the last cells go on; a cell
    beside NoData is NoData."""
    fr, fc = kernel.shape
    p = np.pad(z, ((fr // 2,) * 2, (fc // 2,) * 2), mode="edge")
    out = np.zeros(z.shape)
    for (r, c), k in np.ndenumerate(kernel):
        if k:
            out += k * p[r:r + z.shape[0], c:c + z.shape[1]]
    return np.where(np.isnan(z), np.nan, out)


# What of whole numbers is whole again.
STAYS_WHOLE = ("MAXIMUM", "MINIMUM", "RANGE", "SUM", "VARIETY", "MAJORITY", "MINORITY")
STATISTICS = STAYS_WHOLE + ("MEAN", "MEDIAN", "PERCENTILE", "STD")
ORDERED = ("MEDIAN", "VARIETY", "PERCENTILE", "MAJORITY", "MINORITY")


def ordered(s, n, stat, percentile=90, whole=False):
    """A statistic of values sorted along the last axis, NaN last, `n` of them known. A percentile is the nearest value for whole numbers, else between two."""
    k = s.shape[-1]
    pick = lambda i: np.take_along_axis(s, np.clip(i, 0, k - 1).astype(np.int64)[..., None], -1)[..., 0]
    if stat == "MEDIAN":
        return (pick(n // 2) + pick((n - 1) // 2)) / 2
    if stat == "PERCENTILE":
        at = np.maximum(n - 1, 0) * percentile / 100
        if whole:
            return pick(np.floor(at + 0.5))
        low = np.floor(at + 1e-9)
        return pick(low) + (pick(np.minimum(low + 1, np.maximum(n - 1, 0))) - pick(low)) * np.clip(at - low, 0, 1)
    with np.errstate(invalid="ignore"):
        if stat == "VARIETY":
            return np.sum(s[..., 1:] > s[..., :-1], -1) + 1.0
        # Along the sorted values, how long each run of equals is. The first of the longest or shortest is the lowest value.
        out, best, run = np.full(n.shape, np.nan), np.zeros(n.shape, int) if stat == "MAJORITY" else np.full(n.shape, k + 1), np.zeros(n.shape, int)
        for j in range(k):
            run += 1
            ends = ~np.isnan(s[..., j]) & ((s[..., j] != s[..., j + 1]) if j + 1 < k else True)
            better = ends & (run > best if stat == "MAJORITY" else run < best)
            out[better], best[better] = s[..., j][better], run[better]
            run[ends] = 0
    return out


def together(v, stat, skip_nodata=True, percentile=90, whole=False):
    """A statistic along the last axis, NaN where nothing is known, or with skip_nodata off where anything is not."""
    s = np.sort(v, -1)
    n = np.sum(~np.isnan(s), -1)
    known = ~np.isnan(s)
    x = np.where(known, s, 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        if stat in ORDERED:
            out = ordered(s, n, stat, percentile, whole)
        elif stat in ("MINIMUM", "MAXIMUM", "RANGE"):
            low, high = s[..., 0], np.take_along_axis(s, np.maximum(n - 1, 0)[..., None], -1)[..., 0]
            out = low if stat == "MINIMUM" else high if stat == "MAXIMUM" else high - low
        elif stat == "SUM":
            out = x.sum(-1)
        elif stat == "MEAN":
            out = x.sum(-1) / n
        elif stat == "STD":
            out = np.sqrt((np.where(known, s - (x.sum(-1) / n)[..., None], 0) ** 2).sum(-1) / n)
        else:
            raise ValueError(stat)
    return np.where(n < (1 if skip_nodata else v.shape[-1]), np.nan, out)


def focal(z, foot, at, stat, keep_nodata=False, percentile=90, whole=False):
    """A statistic of the cells under `foot` (a mask whose processing cell is `at`), ignoring NoData unless keep_nodata."""
    rows, cols = z.shape
    fr, fc = foot.shape
    up, left = at
    out = np.full(z.shape, np.nan)
    places = np.argwhere(foot)
    k = len(places)
    for a, b in blocks(rows, max(1, int(3e7 / (cols * k)) if stat in ORDERED else 256)):
        w = np.full((b - a + fr - 1, cols + fc - 1), np.nan)
        lo, hi = max(a - up, 0), min(b + fr - 1 - up, rows)
        w[lo - a + up:hi - a + up, left:left + cols] = z[lo:hi]
        views = [w[r:r + b - a, c:c + cols] for r, c in places]
        if stat in ORDERED:
            s = np.sort(np.stack(views, -1), -1)  # NaN last
            n = np.sum(~np.isnan(s), -1)
            got = ordered(s, n, stat, percentile, whole)
            if stat in ("MAJORITY", "MINORITY"):  # of equals, the value of the cell itself stays
                own, x = z[a:b], got
                many = lambda v: np.sum(s == v[..., None], -1)
                got = np.where(~np.isnan(own) & (many(own) > 0) & (many(own) == many(x)), own, x)
        else:
            n = np.zeros((b - a, cols), np.int32)
            total = np.zeros((b - a, cols))
            low, high = np.full((b - a, cols), np.inf), np.full((b - a, cols), -np.inf)
            for v in views:
                known = ~np.isnan(v)
                n += known
                if stat in ("MEAN", "SUM", "STD"):
                    total += np.where(known, v, 0)
                else:
                    low, high = np.fmin(low, v), np.fmax(high, v)
            with np.errstate(divide="ignore", invalid="ignore"):
                if stat == "STD":
                    mean, square = total / n, np.zeros((b - a, cols))
                    for v in views:
                        square += np.where(np.isnan(v), 0, (v - mean) ** 2)
                    got = np.sqrt(square / n)
                else:
                    got = {"MEAN": lambda: total / n, "SUM": lambda: total, "MINIMUM": lambda: low, "MAXIMUM": lambda: high, "RANGE": lambda: high - low}[stat]()
        got = np.where(n > 0, got, np.nan)
        out[a:b] = np.where(n == k, got, np.nan) if keep_nodata else got
    return out


def weighted(z, kernel, at, stat, keep_nodata=False):
    """The weighted mean, standard deviation or sum of the cells under a kernel, as Esri's reference writes them out. Cells of weight 0 don't count."""
    rows, cols = z.shape
    fr, fc = kernel.shape
    up, left = at
    w = np.full((rows + fr - 1, cols + fc - 1), np.nan)
    w[up:up + rows, left:left + cols] = z
    places = np.argwhere(kernel)
    views = [(kernel[r, c], w[r:r + rows, c:c + cols]) for r, c in places]
    n, total, share = np.zeros(z.shape, np.int32), np.zeros(z.shape), np.zeros(z.shape)
    for k, v in views:
        known = ~np.isnan(v)
        n += known
        total += np.where(known, k * v, 0)
        share += np.where(known, k, 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        got = total if stat == "SUM" else total / share
        if stat == "STD":
            square = np.zeros(z.shape)
            for k, v in views:
                square += np.where(np.isnan(v), 0, k * (v - got) ** 2)
            got = np.sqrt(square / share)
    return np.where(n == len(views) if keep_nodata else n > 0, got, np.nan)


# --- water


def _padded(z):
    p = np.full((z.shape[0] + 2, z.shape[1] + 2), np.nan)
    p[1:-1, 1:-1] = z
    return p


def _rim(known):
    """Cells on the edge of the raster or beside NoData, on a padded mask."""
    rim = np.zeros(known.shape, bool)
    for dr, dc in STEPS:
        rim[1:-1, 1:-1] |= ~known[1 + dr:known.shape[0] - 1 + dr, 1 + dc:known.shape[1] - 1 + dc]
    return rim & known


def fill(z):
    """Raises every sink to its pour point: the lowest level at which water can leave towards the edge or NoData.

    Every cell runs down to a pit; pits are joined over the lowest cell pairs between their basins (a spanning tree), and
    each takes the highest pass on its way out. The result is the exact priority-flood surface, without a loop over cells.
    """
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import breadth_first_order, minimum_spanning_tree
    p = _padded(z)
    shape, known = p.shape, ~np.isnan(p)
    w = p.ravel()
    offs = [dr * shape[1] + dc for dr, dc in STEPS]
    cells = np.flatnonzero(known)
    low, to = w[cells].copy(), cells.astype(np.intp)
    for o in offs:
        n = w[cells + o]
        less = n < low  # False for NaN
        low[less] = n[less]
        to[less] = (cells + o)[less]
    del low
    into = np.arange(w.size, dtype=np.intp)
    into[cells] = to
    while True:
        nxt = into[into[cells]]
        if np.array_equal(nxt, into[cells]):
            break
        into[cells] = nxt
    pits = np.flatnonzero(known.ravel() & (into == np.arange(w.size)))
    label = np.zeros(w.size, np.intp)
    label[pits] = np.arange(1, len(pits) + 1)  # 0 is outside
    label[cells] = label[into[cells]]
    del into, to
    size, keys, passes = len(pits) + 1, [], []

    def shortest(k, v):
        order = np.lexsort((v, k))
        k, v = k[order], v[order]
        first = np.ones(len(k), bool)
        first[1:] = k[1:] != k[:-1]
        return k[first], v[first]
    for o in offs[:4]:
        other = cells + o
        a, b = label[cells], label[other]
        use = (a != b) & (b > 0)
        a, b, c = a[use], b[use], np.maximum(w[cells[use]], w[other[use]])
        k, v = shortest(np.minimum(a, b).astype(np.int64) * size + np.maximum(a, b), c)
        keys.append(k)
        passes.append(v)
    rim = np.flatnonzero(_rim(known).ravel())
    k, v = shortest(label[rim], w[rim])
    keys.append(k)
    passes.append(v)
    k, v = shortest(np.concatenate(keys), np.concatenate(passes))
    levels, rank = np.unique(v, return_inverse=True)
    tree = minimum_spanning_tree(coo_matrix((rank + 1.0, (k // size, k % size)), shape=(size, size)).tocsr())
    order, before = breadth_first_order(tree, 0, directed=False)
    t = tree.tocoo()
    over = np.zeros(size, np.intp)
    down = before[t.col] == t.row
    over[t.col[down]] = t.data[down]
    down = before[t.row] == t.col
    over[t.row[down]] = t.data[down]
    before = np.where(before < 0, 0, before)
    while before.any():
        over = np.maximum(over, over[before])
        before = before[before]
    level = np.concatenate([[-np.inf], levels])[over]
    out = np.full(w.size, np.nan)
    out[cells] = np.maximum(w[cells], level[label[cells]])
    return out.reshape(shape)[1:-1, 1:-1]


def flow_direction(z, cx, cy, force=False):
    """D8 codes; 0 where NoData. Undefined cells hold the sum of the codes they could take, as Jenson and Domingue have it.

    Of two equally steep ways down, the first in the order E, SE, S... is taken (Esri does not publish its order).
    """
    p = _padded(z)
    shape, known = p.shape, ~np.isnan(p)
    w, live = p.ravel(), np.flatnonzero(known)
    offs = [dr * shape[1] + dc for dr, dc in STEPS]
    far = [math.hypot(dr * cy, dc * cx) for dr, dc in STEPS]
    rim = _rim(known).ravel()
    least = np.full(len(live), np.inf)
    for o in offs:
        least = np.fmin(least, w[live + o])
    pit = ~rim[live] & (least > w[live])
    w = w.copy()
    w[live[pit]] = least[pit]  # one-cell sinks are noise: raised to their lowest neighbour
    best, code = np.zeros(len(live)), np.zeros(len(live), np.int32)
    for k, o in enumerate(offs):
        drop = (w[live] - w[live + o]) / far[k]
        more = drop > best
        best[more] = drop[more]
        code[more] = 1 << k
    out = np.zeros(w.size, np.int32)
    out[live] = code
    # Edge cells with nothing lower inside run off the raster; "force" sends them all out.
    off = live[rim[live] & (force | (code == 0))]
    if force:
        r, c = np.divmod(off, shape[1])
        off = off[(r == 1) | (r == shape[0] - 2) | (c == 1) | (c == shape[1] - 2) | (out[off] == 0)]
    done = np.zeros(len(off), bool)
    for k in (0, 2, 4, 6, 1, 3, 5, 7):
        go = ~done & np.isnan(w[off + offs[k]])
        out[off[go]] = 1 << k
        done |= go
    # Flats drain towards their outlets, ring by ring.
    front = live[out[live] > 0]
    open_ = out == 0
    open_ &= known.ravel()
    if open_.any():
        while len(front):
            new = []
            for k in (0, 2, 4, 6, 1, 3, 5, 7):
                n = front - offs[k]  # the cell that would flow along k into the front
                go = n[open_[n] & (w[n] == w[front])]
                out[go] = 1 << k
                open_[go] = False
                new.append(go)
            front = np.unique(np.concatenate(new))
        left = np.flatnonzero(open_)
        total = np.zeros(len(left), np.int32)
        for k, o in enumerate(offs):
            total += np.where(w[left + o] <= w[left], 1 << k, 0)
        out[left] = np.where(total > 0, total, 255)
    return out.reshape(shape)[1:-1, 1:-1]


def downstream(code):
    """The index of the cell each cell flows into, -1 where it leaves the raster, meets NoData or is undefined."""
    rows, cols = code.shape
    to = np.full(rows * cols, -1, np.intp)
    flat = code.ravel()
    for k, (dr, dc) in enumerate(STEPS):
        i = np.flatnonzero(flat == 1 << k)
        r, c = np.divmod(i, cols)
        r, c = r + dr, c + dc
        good = (r >= 0) & (r < rows) & (c >= 0) & (c < cols)
        n = r[good] * cols + c[good]
        real = flat[n] != 0
        to[i[good][real]] = n[real]
    return to


def flow_accumulation(code, weight=None):
    """How many cells (or how much weight) drain into each, not counting itself."""
    to = downstream(code)
    waits = np.bincount(to[to >= 0], minlength=to.size).astype(np.int32)
    own = np.ones(to.size) if weight is None else np.nan_to_num(weight.ravel().astype(float))
    total = np.zeros(to.size)
    front = np.flatnonzero((waits == 0) & (code.ravel() != 0))
    while len(front):
        go = front[to[front] >= 0]
        n = to[go]
        np.add.at(total, n, total[go] + own[go])
        np.subtract.at(waits, n, 1)
        front = np.unique(n[waits[n] == 0])
    return np.where(code == 0, np.nan, total.reshape(code.shape))


def flow_distance(code, stream, z, cx, cy, vertical):
    """Along the D8 path to the first stream cell; NaN where the path never meets one."""
    to = downstream(code)
    here = np.arange(to.size)
    s = stream.ravel()
    far = np.zeros(to.size)
    for k, (dr, dc) in enumerate(STEPS):
        far[code.ravel() == 1 << k] = math.hypot(dr * cy, dc * cx)
    stop = s | (to < 0)
    p, d = np.where(stop, here, to), np.where(stop, 0.0, far)
    for _ in range(int(math.log2(max(2, to.size))) + 2):
        if not (p[p] != p).any():
            break
        d = d + d[p]
        p = p[p]
    got = np.where(s[p], (z.ravel() - z.ravel()[p]) if vertical else d, np.nan)
    return got.reshape(code.shape)


# --- shapes to cells. Coordinates are in cells: x to the right from the left edge, y down from the top edge.


def _split(ax, ay, bx, by):
    """Segments cut at every cell boundary they cross: (segment, x0, y0, x1, y1), in order along each."""
    seg, t = [np.arange(len(ax)), np.arange(len(ax))], [np.zeros(len(ax)), np.ones(len(ax))]
    for a, b in ((ax, bx), (ay, by)):
        first = np.floor(np.minimum(a, b)) + 1
        n = np.maximum(np.ceil(np.maximum(a, b)) - first, 0).astype(np.intp)
        i = np.repeat(np.arange(len(a)), n)
        line = first[i] + (np.arange(len(i)) - np.repeat(np.cumsum(n) - n, n))
        seg.append(i)
        t.append((line - a[i]) / (b[i] - a[i]))
    seg, t = np.concatenate(seg), np.concatenate(t)
    order = np.lexsort((t, seg))
    seg, t = seg[order], t[order]
    same = (seg[1:] == seg[:-1]) & (t[1:] > t[:-1])
    i, s, e = seg[:-1][same], t[:-1][same], t[1:][same]
    dx, dy = (bx - ax)[i], (by - ay)[i]
    return i, ax[i] + s * dx, ay[i] + s * dy, ax[i] + e * dx, ay[i] + e * dy


def _segments(geometry, x0, top, cx, cy):
    import shapely
    if shapely.get_dimensions(geometry) == 2:
        rings = shapely.get_rings(shapely.orient_polygons(shapely.get_parts(geometry)))
    else:
        rings = shapely.get_parts(geometry)
    xy, who = shapely.get_coordinates(rings, return_index=True)
    x, y = (xy[:, 0] - x0) / cx, (top - xy[:, 1]) / cy
    same = who[1:] == who[:-1]
    return x[:-1][same], y[:-1][same], x[1:][same], y[1:][same]


def _window(x, y, X, Y, rows, cols):
    r0, r1 = int(max(0, math.floor(min(y.min(), Y.min())))), int(min(rows, math.ceil(max(y.max(), Y.max()))))
    c0, c1 = int(max(0, math.floor(min(x.min(), X.min())))), int(min(cols, math.ceil(max(x.max(), X.max()))))
    return r0, r1, c0, c1


def cells_by_centre(geometry, x0, top, cx, cy, rows, cols):
    """Row and column of the cells whose centre is inside a polygon."""
    none = np.zeros(0, np.intp)
    x, y, X, Y = _segments(geometry, x0, top, cx, cy)
    if not len(x):
        return none, none
    lo, hi = np.minimum(y, Y), np.maximum(y, Y)
    first = np.maximum(np.ceil(lo - 0.5), 0).astype(np.intp)  # centres r + 0.5 in [lo, hi)
    last = np.minimum(np.ceil(hi - 0.5), rows).astype(np.intp)
    n = np.maximum(last - first, 0)
    i = np.repeat(np.arange(len(x)), n)
    if not len(i):
        return none, none
    r = first[i] + (np.arange(len(i)) - np.repeat(np.cumsum(n) - n, n))
    at = x[i] + (r + 0.5 - y[i]) * (X[i] - x[i]) / (Y[i] - y[i])
    order = np.lexsort((at, r))
    r, at = r[order], at[order]
    a = np.clip(np.ceil(at[0::2] - 0.5), 0, cols).astype(np.intp)
    b = np.clip(np.ceil(at[1::2] - 0.5), 0, cols).astype(np.intp)
    n = np.maximum(b - a, 0)
    i = np.repeat(np.arange(len(n)), n)
    return r[0::2][i], a[i] + (np.arange(len(i)) - np.repeat(np.cumsum(n) - n, n))


def coverage(geometry, x0, top, cx, cy, rows, cols):
    """The share of each cell a polygon covers, exact: (first row, first column, shares)."""
    s = _segments(geometry, x0, top, cx, cy)
    if not len(s[0]):
        return 0, 0, np.zeros((0, 0))
    r0, r1, c0, c1 = _window(*s, rows, cols)
    if r1 <= r0 or c1 <= c0:
        return 0, 0, np.zeros((0, 0))
    _, x, y, X, Y = _split(s[0] - c0, s[1] - r0, s[2] - c0, s[3] - r0)
    h, w = r1 - r0, c1 - c0
    x, X, y, Y = np.clip(x, 0, w), np.clip(X, 0, w), np.clip(y, 0, h), np.clip(Y, 0, h)
    r = np.minimum(np.floor((y + Y) / 2), h - 1).astype(np.intp)
    c = np.minimum(np.floor((x + X) / 2), w).astype(np.intp)
    dy, inside = Y - y, (x + X) / 2 - c
    size = h * (w + 2)
    area = np.bincount(r * (w + 2) + c, dy * (1 - inside), size) + np.bincount(r * (w + 2) + c + 1, dy * inside, size)
    return r0, c0, np.abs(np.cumsum(area.reshape(h, w + 2), 1)[:, :w])


def lengths(geometry, x0, top, cx, cy, rows, cols):
    """Row, column and length of a line in each cell it passes through."""
    s = _segments(geometry, x0, top, cx, cy)
    if not len(s[0]):
        return (np.zeros(0, np.intp),) * 2 + (np.zeros(0),)
    _, x, y, X, Y = _split(*s)
    r, c = np.floor((y + Y) / 2).astype(np.intp), np.floor((x + X) / 2).astype(np.intp)
    good = (r >= 0) & (r < rows) & (c >= 0) & (c < cols)
    k, back = np.unique(r[good] * cols + c[good], return_inverse=True)
    n = np.bincount(back, np.hypot((X - x) * cx, (Y - y) * cy)[good], len(k))
    return k // cols, k % cols, n


# --- cells to shapes


def _double(nxt, d, how):
    """Pointer doubling round closed or open chains."""
    p = nxt
    for _ in range(64):
        n = how(d, d[p])
        q = p[p]
        if np.array_equal(n, d) and (q == p).all():
            break
        if np.array_equal(n, d) and how is np.minimum:
            break
        d, p = n, q
    return d


def polygons(codes, x0, top, cx, cy):
    """Outlines of the areas of equal code (joined by sides, not by corners). Codes under 0 are NoData. Gives (codes, polygons)."""
    import shapely
    rows, cols = codes.shape
    area_of = regions(codes)
    p = np.full((rows + 2, cols + 2), -1, np.intp)
    p[1:-1, 1:-1] = np.where(codes < 0, -1, area_of)
    wide = cols + 2
    f = p.ravel()
    # Sides of a cell walked with the cell on the left: 0 bottom going east, 1 right going north, 2 top going west, 3 left going south.
    across, along = (wide, 1, -wide, -1), (1, -wide, -1, wide)
    number = np.full(f.size * 4, -1, np.intp)
    parts = []
    for s in range(4):
        cell = np.flatnonzero(f >= 0)
        cell = cell[f[cell] != f[cell + across[s]]]
        parts.append(cell * 4 + s)
    edges = np.sort(np.concatenate(parts))
    del parts
    if not len(edges):
        return np.zeros(0, np.intp), []
    number[edges] = np.arange(len(edges))
    cell, side = edges // 4, edges % 4
    ahead = np.take(along, side)
    left, right = cell + ahead, cell + ahead + np.take(across, side)
    here = f[cell]
    # Where an area meets itself at a corner, the outline crosses to the other cell: inside and outside stay apart there.
    to = np.where(f[right] == here, right * 4 + (side + 3) % 4, np.where(f[left] == here, left * 4 + side, cell * 4 + (side + 1) % 4))
    nxt = number[to]
    del number, to
    ring = _double(nxt, np.arange(len(edges)), np.minimum)
    # Rank along each ring from its lowest edge.
    tail = ring[nxt] == nxt
    q = np.where(tail, np.arange(len(edges)), nxt)
    d = np.where(tail, 0, 1).astype(np.intp)
    while (q[q] != q).any():
        d = d + d[q]
        q = q[q]
    order = np.lexsort((-d, ring))
    # Only corners: where the side changes from the edge before.
    before = np.empty(len(edges), np.intp)
    before[nxt] = side
    order = order[before[order] != side[order]]
    r, c = cell[order] // wide - 1, cell[order] % wide - 1
    s = side[order]  # start of each side: bottom-left, bottom-right, top-right, top-left
    X = x0 + (c + ((s == 1) | (s == 2))) * cx
    Y = top - (r + ((s == 0) | (s == 1))) * cy
    heads, which = np.unique(ring[order], return_inverse=True)
    rings = shapely.linearrings(np.column_stack([X, Y]), indices=which)
    first = np.flatnonzero(np.r_[True, which[1:] != which[:-1]])
    last = np.r_[first[1:], len(which)] - 1
    ahead_ = np.arange(1, len(which) + 1)
    ahead_[last] = first
    u, v = X - x0, Y - top
    area = np.bincount(which, u * v[ahead_] - u[ahead_] * v)
    outer = area > 0
    region = here[heads]
    value = codes[cell[heads] // wide - 1, cell[heads] % wide - 1]
    if outer.all():
        return value, list(shapely.polygons(rings))
    outs = np.flatnonzero(outer)
    outs = outs[np.argsort(region[outs])]
    holes = np.flatnonzero(~outer)
    own = np.searchsorted(region[outs], region[holes])
    seq = np.argsort(own, kind="stable")
    made = shapely.polygons(rings[outs])
    with_holes, first = np.unique(own[seq], return_index=True)
    for k, mine in zip(with_holes, np.split(holes[seq], first[1:])):
        made[k] = shapely.Polygon(rings[outs[k]], list(rings[mine]))
    back = np.argsort(outs)
    return value[outs][back], list(made[back])


def boundary_clean(rank, twice=True):
    """Classes by rank (0: none, the highest wins) with smoother edges: each spreads by a cell and draws back, and with `twice` the lowest do so after it.

    What draws back keeps its class where some neighbour still has it. The second time, only cells amid one class take it.
    """
    around = [(a, b) for a in (-1, 0, 1) for b in (-1, 0, 1) if a or b]
    rows, cols = rank.shape

    def beside(a, edge):
        p = np.pad(a, 1, constant_values=edge)
        return [p[1 + r:1 + r + rows, 1 + c:1 + c + cols] for r, c in around]
    spread, kept = rank.copy(), np.zeros(rank.shape, bool)
    for b in beside(rank, -1):
        spread = np.maximum(spread, b)
    for b in beside(spread, -1):
        kept |= b == rank
    out = np.where(kept, rank, spread)
    if not twice:
        return out
    top = out.max() + 1
    spread, amid = out.copy(), np.ones(rank.shape, bool)
    for b in beside(out, top):
        spread = np.minimum(spread, b)
    for b in beside(spread, top):
        amid &= (b == spread) | (b == top)
    return np.where(amid, spread, out)


def majority(v, corners=False, half=False):
    """The value that enough of the cells around share, side by side, in place of a cell's own. Without one a cell stays as it is.

    Of four neighbours that is 3 (2 for half), of eight 5 (4). At an edge it is 2 of four and 3 of eight, and in a corner all.
    """
    rows, cols = v.shape
    ring = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)][::1 if corners else 2]
    p = np.pad(v, 1, constant_values=np.nan)
    around = [p[1 + r:1 + r + rows, 1 + c:1 + c + cols] for r, c in ring]
    n = len(ring)
    beside = np.zeros((rows, cols), int)
    for at in (np.s_[0], np.s_[-1], np.s_[:, 0], np.s_[:, -1]):
        beside[at] += 1
    inner = (4 if half else 5) if corners else (2 if half else 3)
    need = np.where(beside == 0, inner, 3 if corners else 2)
    out, keeps = np.full(v.shape, np.inf), np.isnan(v)
    for start in range(n):
        first, run = around[start], np.ones(v.shape, bool) & ~np.isnan(around[start])
        for k in range(1, max(need.max(), inner) + 1):
            if k > 1:
                run = run & (around[(start + k - 1) % n] == first)
            won = run & (need == k)
            if corners:
                # Along an edge one of them has to lie on it as well.
                on = np.zeros(v.shape, bool)
                for j in range(k):
                    r, c = ring[(start + j) % n]
                    if not r:
                        on[[0, -1]] = True
                    if not c:
                        on[:, [0, -1]] = True
                won &= (beside != 1) | on
            keeps |= won & (first == v)
            out = np.where(won, np.minimum(out, first), out)
    return np.where(keeps | np.isinf(out), v, out)


def _most(count, value):
    """Of layers of counts, one for each value from the smallest up, the value with the most: the smallest of equals."""
    return np.asarray(value, float)[np.argmax(count, 0)]


def _around(on):
    """How many of the eight cells around are on."""
    from scipy.ndimage import convolve as sums
    return sums(on.astype(np.int16), np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], np.int16), mode="constant")


def _taken(cells, values, held, reach):
    """What `cells` become by the nearest of `values` within `reach`: of equals the one with the most cells, then the smallest."""
    out, far, size = held.copy(), np.full(held.shape, reach + 1e-6), np.zeros(held.shape)
    for value in values:
        on = np.isnan(held) if np.isnan(value) else held == value
        d, much = distance(on, 1, 1), on.sum()
        better = cells & ((d < far - 1e-9) | ((np.abs(d - far) <= 1e-9) & (much > size)))
        out[better], far[better], size[better] = value, d[better], much
    return out


def expand(v, zones, n, straight=False):
    """The zones of these values grown by n cells: a cell at a time to all eight sides, or by straight-line distance."""
    zones = np.unique(zones)
    if straight:
        return _taken(~np.isin(v, zones), zones, v, n)
    for _ in range(n):
        around = np.array([_around(v == z) for z in zones])
        v = np.where(~np.isin(v, zones) & around.any(0), _most(around, zones), v)
    return v


def shrink(v, zones, n, straight=False):
    """The zones of these values drawn back by n cells, where they meet others that are not among them. NoData counts as another."""
    for _ in range(1 if straight else n):
        own = np.isin(v, zones)
        others = [z for z in np.unique(v) if not np.isin(z, zones)]
        if straight:
            return _taken(own, others, v, n)
        edge = own & (_around(~own) > 0)
        at = np.nonzero(edge)
        if not len(at[0]):
            break
        most, new = np.zeros(len(at[0]), int), v[at]
        for z in others:
            much = _around(np.isnan(v) if np.isnan(z) else v == z)[at]
            new = np.where(much > most, z, new)
            most = np.maximum(most, much)
        v = v.copy()
        v[at] = new
    return v


def regions(codes, corners=False):
    """A number for each area of equal code joined by its sides, or by its corners as well."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    rows, cols = codes.shape
    start = np.ones(codes.shape, bool)
    start[:, 1:] = codes[:, 1:] != codes[:, :-1]
    run = np.cumsum(start.ravel()).reshape(codes.shape) - 1
    same = codes[1:] == codes[:-1]
    a, b = [run[:-1][same]], [run[1:][same]]
    if corners:
        for up, down in ((np.s_[:-1, :-1], np.s_[1:, 1:]), (np.s_[:-1, 1:], np.s_[1:, :-1])):
            same = codes[up] == codes[down]
            a.append(run[up][same])
            b.append(run[down][same])
    a, b = np.concatenate(a), np.concatenate(b)
    n = int(run[-1, -1]) + 1
    _, label = connected_components(coo_matrix((np.ones(len(a), np.int8), (a, b)), shape=(n, n)), directed=False)
    return label[run]


def contours(z, x0, top, cx, cy, levels):
    """Lines of equal height between the cell centres: straight across four triangles that meet at the mean of each four cells."""
    import shapely
    rows, cols = z.shape
    a, b, c, d = z[:-1, :-1], z[:-1, 1:], z[1:, 1:], z[1:, :-1]
    low, high = np.minimum(np.minimum(a, b), np.minimum(c, d)), np.maximum(np.maximum(a, b), np.maximum(c, d))
    out = []
    for level in levels:
        r, k = np.nonzero((low < level) & (high >= level))  # False with NaN
        if not len(r):
            continue
        mid = (a[r, k] + b[r, k] + c[r, k] + d[r, k]) / 4
        cr, ck = np.array([0, 0, 1, 1, 0.5]), np.array([0, 1, 1, 0, 0.5])
        v = np.stack([a[r, k], b[r, k], c[r, k], d[r, k], mid], 1)

        def cross(i, j):
            t = (level - v[:, i]) / (v[:, j] - v[:, i])
            return ck[i] + t * (ck[j] - ck[i]) + k, cr[i] + t * (cr[j] - cr[i]) + r
        up = v >= level
        lines = []
        with np.errstate(divide="ignore", invalid="ignore"):
            # Shared sides are worked from the same end by both squares, so their points match exactly.
            on = {(0, 1): cross(0, 1), (1, 2): cross(1, 2), (3, 2): cross(3, 2), (0, 3): cross(0, 3), **{(i, 4): cross(i, 4) for i in range(4)}}
        for i, j, side in ((0, 1, (0, 1)), (1, 2, (1, 2)), (3, 2, (3, 2)), (0, 3, (0, 3))):
            for one, two, odd in (((i, 4), (j, 4), up[:, i] == up[:, j]), (side, (j, 4), (up[:, i] != up[:, j]) & (up[:, i] == up[:, 4])), (side, (i, 4), (up[:, i] != up[:, j]) & (up[:, j] == up[:, 4]))):
                hit = odd & ((up[:, i] != up[:, 4]) if one != side else True)
                if hit.any():
                    p, q = on[one], on[two]
                    lines.append(np.stack([p[0][hit], p[1][hit], q[0][hit], q[1][hit]], 1))
        s = np.concatenate(lines)
        s = s[(s[:, 0] != s[:, 2]) | (s[:, 1] != s[:, 3])]
        if not len(s):
            continue
        s = np.stack([x0 + (s[:, 0] + 0.5) * cx, top - (s[:, 1] + 0.5) * cy, x0 + (s[:, 2] + 0.5) * cx, top - (s[:, 3] + 0.5) * cy], 1).reshape(-1, 2, 2)
        joined = shapely.line_merge(shapely.multilinestrings(shapely.linestrings(s)))
        out += [(level, g) for g in shapely.get_parts(joined)]
    return out


def thin_lines(on, value, x0, top, cx, cy):
    """Lines through the centres of the marked cells, split where three or more meet. Corners link only where no side does."""
    import shapely
    rows, cols = on.shape
    p = np.zeros((rows + 2, cols + 2), bool)
    p[1:-1, 1:-1] = on
    links = []
    r, c = np.nonzero(p)
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        hit = p[r + dr, c + dc]
        if dr and dc:
            hit &= ~p[r + dr, c] & ~p[r, c + dc]
        links.append(np.stack([r[hit], c[hit], r[hit] + dr, c[hit] + dc], 1))
    s = np.concatenate(links) - 1
    if not len(s):
        return []
    line = shapely.linestrings(np.stack([x0 + (s[:, 1] + 0.5) * cx, top - (s[:, 0] + 0.5) * cy, x0 + (s[:, 3] + 0.5) * cx, top - (s[:, 2] + 0.5) * cy], 1).reshape(-1, 2, 2))
    return list(shapely.get_parts(shapely.line_merge(shapely.multilinestrings(line))))


# --- distance


def distance(source, cx, cy):
    """Straight-line distance from each cell centre to the nearest source cell centre."""
    from scipy.ndimage import distance_transform_edt
    return distance_transform_edt(~source, sampling=(cy, cx))


def nearest(source, cx, cy):
    """The same with the row and the column of that source cell."""
    from scipy.ndimage import distance_transform_edt
    far, (row, col) = distance_transform_edt(~source, sampling=(cy, cx), return_indices=True)
    return far, row, col


def bearing(row, col, cx, cy):
    """The compass bearing from each cell to one at a row and a column of its own: 90 is east, 360 north, and 0 the cell itself."""
    r, c = np.indices(row.shape)
    east, north = (col - c) * cx, (r - row) * cy
    way = np.degrees(np.arctan2(east, north)) % 360
    return np.where((east == 0) & (north == 0), 0.0, np.where(way == 0, 360.0, way))


def cost_steps(source, cost, cx, cy, most=math.inf):
    """Least cost from cell to neighbouring cell, a step costing its length times the mean of its two cells, as the older cost tools have it.

    Gives the cost, the source cell each cell belongs to and the next cell on the way there, as flat indices (-1: none).
    """
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    known = ~np.isnan(cost)
    at = np.arange(cost.size).reshape(cost.shape)
    i, j, w = [], [], []
    rows, cols = cost.shape
    for dr, dc in STEPS[:4]:
        a = np.s_[:rows - dr, max(0, -dc):cols - max(0, dc)]
        b = np.s_[dr:, max(0, dc):cols - max(0, -dc)]
        both = known[a] & known[b]
        i.append(at[a][both])
        j.append(at[b][both])
        w.append((cost[a][both] + cost[b][both]) / 2 * math.hypot(dr * cy, dc * cx))
    graph = coo_matrix((np.concatenate(w), (np.concatenate(i), np.concatenate(j))), shape=(cost.size,) * 2).tocsr()
    far, before, root = dijkstra(graph, directed=False, indices=np.flatnonzero(source & known), min_only=True, return_predecessors=True, limit=most)
    far[np.isinf(far)] = np.nan
    return tuple(np.where(v < 0, -1, v).reshape(cost.shape) if v is not far else v.reshape(cost.shape) for v in (far, root, before))


def accumulate(source, cost, cx, cy, roots=False):
    """Least accumulated cost over an even surface, and the compass bearing back (0 at a source); with `roots`, the source cell each belongs to as well.

    Esri's published scheme: a cell takes the least of eight straight steps (neighbour + distance x its own cost) and four
    planes through two side neighbours whose steepness is its cost; repeated for cells beside a change until nothing moves.
    """
    rows, cols = cost.shape
    w = cols + 2
    s = np.full((rows + 2) * w, np.nan)
    s.reshape(rows + 2, w)[1:-1, 1:-1] = np.where(cost <= 0, 1e-6, cost)
    known = ~np.isnan(s)
    far = np.full(s.size, np.inf)
    back = np.zeros(s.size, np.float32)
    next_ = np.arange(s.size) if roots else None
    src = np.zeros((rows + 2, w), bool)
    src[1:-1, 1:-1] = source
    src = src.ravel() & known
    far[src] = 0
    offs = [dr * w + dc for dr, dc in STEPS]
    step = [math.hypot(dr * cy, dc * cx) for dr, dc in STEPS]
    bearing = [math.degrees(math.atan2(dc * cx, -dr * cy)) % 360 or 360.0 for dr, dc in STEPS]
    free = known & ~src
    front = np.flatnonzero(src)
    mark = np.zeros(s.size, bool)

    def beside(cells):
        n = np.concatenate([cells + o for o in offs])
        n = n[free[n]]
        mark[n] = True
        n = np.unique(n) if len(n) < 200000 else np.flatnonzero(mark)
        mark[n] = False
        return n
    # Nearest first: only changes within a step of the lowest open value are passed on, so few cells are worked twice.
    queue, queued, width = front, np.zeros(s.size, bool), float(np.median(s[known])) * max(cx, cy) if known.any() else 1.0
    while len(queue):
        value = far[queue]
        now = value <= value.min() + width
        front, queue = queue[now], queue[~now]
        queued[front] = False
        waiting = beside(front)
        S = s[waiting]
        best, way = far[waiting].copy(), back[waiting].copy()
        to = next_[waiting] if roots else None
        z = [far[waiting + o] for o in offs]
        for k in range(8):
            got = z[k] + step[k] * S
            less = got < best
            best[less] = got[less]
            way[less] = bearing[k]
            if roots:
                to[less] = waiting[less] + offs[k]
        for ew in (0, 4):
            for ns in (2, 6):
                a, b = z[ew], z[ns]
                # (u-a)^2/cx^2 + (u-b)^2/cy^2 = S^2, for u above both
                with np.errstate(invalid="ignore"):
                    A = 1 / cx ** 2 + 1 / cy ** 2
                    B = a / cx ** 2 + b / cy ** 2
                    C = a * a / cx ** 2 + b * b / cy ** 2 - S * S
                    root = B * B - A * C
                    u = (B + np.sqrt(np.maximum(root, 0))) / A
                    less = np.isfinite(a) & np.isfinite(b) & (root >= 0) & (u >= a) & (u >= b) & (u < best)
                if less.any():
                    best[less] = u[less]
                    east = (u - a)[less] / cx * (1 if ew == 0 else -1)
                    south = (u - b)[less] / cy * (1 if ns == 2 else -1)
                    way[less] = np.degrees(np.arctan2(east, -south)) % 360
                    if roots:  # the way back passes between the two side neighbours, closer to one
                        to[less] = waiting[less] + np.where(np.abs(east) >= np.abs(south), offs[ew], offs[ns])
        better = best < far[waiting] * (1 - 1e-12) - 1e-12
        better |= np.isinf(far[waiting]) & np.isfinite(best)
        moved = waiting[better]
        far[moved], back[moved] = best[better], way[better]
        if roots:
            next_[moved] = to[better]
        moved = moved[~queued[moved]]
        queued[moved] = True
        queue = np.concatenate([queue, moved])
    back[(back == 0) & free & np.isfinite(far)] = 360
    pick = lambda a: a.reshape(rows + 2, w)[1:-1, 1:-1]
    f = pick(far)
    gone = np.isinf(f)
    far, back = np.where(gone, np.nan, f), np.where(gone, np.nan, pick(back))
    if not roots:
        return far, back
    while (next_[next_] != next_).any():
        next_ = next_[next_]
    r, c = np.divmod(pick(next_), w)
    return far, back, np.where(gone, -1, (r - 1) * cols + c - 1)


def trace_back(back, far, source, row, col, cx, cy):
    """The path from a cell's centre along the bearings to a source, crossing the lattice of cell centres. In cells (x, y down)."""
    rows, cols = back.shape
    x, y, path = float(col), float(row), [(float(col), float(row))]
    r, c = row, col
    for _ in range(8 * (rows + cols) + rows * cols):
        if source[r, c]:
            if path[-1] != (float(c), float(r)):
                path.append((float(c), float(r)))
            return path
        turn = math.radians(float(back[r, c]))
        dx, dy = math.sin(turn) / cx, -math.cos(turn) / cy
        dx, dy = (0.0 if abs(dx) * cx < 1e-9 else dx), (0.0 if abs(dy) * cy < 1e-9 else dy)
        ts = []
        for v, d in ((x, dx), (y, dy)):
            if d:
                line = math.floor(v + 1e-9) + 1 if d > 0 else math.ceil(v - 1e-9) - 1
                ts.append((line - v) / d)
        if not ts:
            return None
        t = min(ts)
        nx, ny = x + t * dx, y + t * dy
        nx, ny = (round(nx) if abs(nx - round(nx)) < 1e-7 else nx), (round(ny) if abs(ny - round(ny)) < 1e-7 else ny)
        # The closest cell on the line just met; never one further from the source than here.
        near = [(abs(ny - rr) + abs(nx - cc), rr, cc) for rr in {math.floor(ny), math.ceil(ny)} for cc in {math.floor(nx), math.ceil(nx)} if 0 <= rr < rows and 0 <= cc < cols and not math.isnan(far[rr, cc])]
        near.sort()
        if near and far[near[0][1], near[0][2]] <= far[r, c]:
            x, y, (_, r, c) = float(nx), float(ny), near[0]
        else:  # the closest cell is dearer (the rim of a barrier): step to the cheapest neighbour's centre
            _, r, c = min((far[a, b], a, b) for a in range(max(r - 1, 0), min(r + 2, rows)) for b in range(max(c - 1, 0), min(c + 2, cols)) if not math.isnan(far[a, b]))
            x, y = float(c), float(r)
        path.append((x, y))
    return None


# --- sight lines


def sight(z, cx, cy, ox, oy, oz, target=0.0, radius=(0.0, math.inf), flat_radius=True, bearings=(0.0, 360.0), tilt=(90.0, -90.0), curve=None):
    """Which cell centres a point at (ox, oy) in cells and height oz sees. The line is checked where it crosses each row or
    column of centres, with the height between the two cells there; NoData between does not block."""
    rows, cols = z.shape
    r, c = np.indices(z.shape)
    dx, dy = (c - ox) * cx, (r - oy) * cy
    flat = np.hypot(dx, dy)
    ground = z if curve is None else z - flat ** 2 * curve
    with np.errstate(divide="ignore", invalid="ignore"):
        rise = (ground + target - oz) / flat
    want = ~np.isnan(z) & (flat <= radius[1]) & (flat >= radius[0]) if flat_radius else ~np.isnan(z) & (np.hypot(flat, ground - oz) <= radius[1]) & (np.hypot(flat, ground - oz) >= radius[0])
    if bearings != (0.0, 360.0):
        b, (lo, hi) = np.degrees(np.arctan2(dx, -dy)) % 360, bearings
        want &= (b >= lo) & (b <= hi) if lo <= hi else (b >= lo) | (b <= hi)
    if tilt != (90.0, -90.0):
        v = np.degrees(np.arctan2(ground + target - oz, flat))
        want &= (v <= tilt[0]) & (v >= tilt[1])
    seen = np.zeros(z.shape, bool)
    seen[want & (flat == 0)] = True
    for byrow in (False, True):
        # Lines nearer the row direction cross every column, the others every row.
        far = np.abs(r - oy) if byrow else np.abs(c - ox)
        other = np.abs(c - ox) if byrow else np.abs(r - oy)
        pick = np.argwhere(want & (flat > 0) & ((far > other) if byrow else (far >= other)))
        g = ground if not byrow else ground.T
        o, q = (oy, ox) if byrow else (ox, oy)          # along, across
        ca, cb = (cy, cx) if byrow else (cx, cy)
        for sign in (1, -1):
            a, b = (pick[:, 0], pick[:, 1]) if byrow else (pick[:, 1], pick[:, 0])
            keep = (a - o) * sign > 0
            a, b = a[keep], b[keep]
            order = np.argsort(np.abs(a - o), kind="stable")
            a, b = a[order], b[order]
            slope_ = (b - q) / (a - o)
            limit = (rise if not byrow else rise.T)[b, a]
            clear = np.ones(len(a), bool)
            alive = np.arange(len(a))
            step_ = (math.floor(o) + 1) if sign > 0 else (math.ceil(o) - 1)
            n = 0
            while len(alive):
                at = step_ + sign * n
                n += 1
                alive = alive[(a[alive] - at) * sign > 0]
                if not len(alive) or not 0 <= at < g.shape[1]:
                    if not len(alive):
                        break
                    continue
                m = slope_[alive]
                y = q + m * (at - o)
                lo = np.clip(np.floor(y), 0, g.shape[0] - 1).astype(np.intp)
                hi = np.minimum(lo + 1, g.shape[0] - 1)
                f = y - lo
                col = g[:, at]
                h = np.where(f <= 1e-12, col[lo], col[lo] * (1 - f) + col[hi] * f)
                with np.errstate(invalid="ignore"):
                    stop = (h - oz) / (abs(at - o) * np.hypot(ca, m * cb)) > limit[alive] + 1e-12
                clear[alive[stop]] = False
                alive = alive[~stop]
            good = clear
            if byrow:
                seen[a[good], b[good]] = True
            else:
                seen[b[good], a[good]] = True
    return seen


# --- density


def line_density(lines, weights, x0, top, cx, cy, rows, cols, radius, kernel=False):
    """Length of the lines within a circle round each cell centre, times their weight, over the circle's area (map units). With
    `kernel` each bit of a line counts by its distance, as a point does in Silverman's quartic kernel."""
    import shapely
    parts, own = shapely.get_parts(lines, return_index=True)
    xy, who = shapely.get_coordinates(parts, return_index=True)
    same = who[1:] == who[:-1]
    a, b, k = xy[:-1][same], xy[1:][same], np.asarray(weights, float)[own[who[:-1][same]]]
    total, hit = np.zeros(rows * cols), np.zeros(rows * cols, bool)
    c0 = np.floor((np.minimum(a[:, 0], b[:, 0]) - radius - x0) / cx).astype(np.intp)
    c1 = np.ceil((np.maximum(a[:, 0], b[:, 0]) + radius - x0) / cx).astype(np.intp)
    r0 = np.floor((top - np.maximum(a[:, 1], b[:, 1]) - radius) / cy).astype(np.intp)
    r1 = np.ceil((top - np.minimum(a[:, 1], b[:, 1]) + radius) / cy).astype(np.intp)
    c0, r0, c1, r1 = np.maximum(c0, 0), np.maximum(r0, 0), np.minimum(c1, cols), np.minimum(r1, rows)
    n = np.maximum(c1 - c0, 0) * np.maximum(r1 - r0, 0)
    ends = np.cumsum(n)
    start = 0
    while start < len(n):
        stop = max(start + 1, int(np.searchsorted(ends, (ends[start - 1] if start else 0) + 4_000_000, "right")))
        s = np.arange(start, stop)
        i = np.repeat(s, n[s])
        j = np.arange(len(i)) - np.repeat(np.cumsum(n[s]) - n[s], n[s])
        wide = (c1 - c0)[i]
        r, c = r0[i] + j // np.maximum(wide, 1), c0[i] + j % np.maximum(wide, 1)
        px, py = x0 + (c + 0.5) * cx - a[i, 0], top - (r + 0.5) * cy - a[i, 1]
        dx, dy = (b - a)[i, 0], (b - a)[i, 1]
        L = np.hypot(dx, dy)
        with np.errstate(divide="ignore", invalid="ignore"):
            t = (px * dx + py * dy) / L
            off = np.abs(px * dy - py * dx) / L
        half = np.sqrt(np.maximum(radius ** 2 - off ** 2, 0))
        ends_at = np.clip(t - half, 0, L) - t, np.clip(t + half, 0, L) - t
        if kernel:  # the integral of 3 (h² - s²)² / r⁴ along the line, s from the foot of the cell centre
            ends_at = [3 * (half ** 4 * s - 2 * half ** 2 * s ** 3 / 3 + s ** 5 / 5) / radius ** 4 for s in ends_at]
        got = np.where(off < radius, ends_at[1] - ends_at[0], 0)
        cell = r * cols + c
        good = got > 0
        np.add.at(total, cell[good], got[good] * k[i[good]])
        hit[cell[good]] = True
        start = stop
    return np.where(hit, total / (math.pi * radius ** 2), np.nan).reshape(rows, cols)
