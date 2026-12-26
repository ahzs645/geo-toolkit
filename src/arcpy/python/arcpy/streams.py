"""Methods that follow water over D8 flow directions, on plain arrays. NoData is 0 in a direction grid; `to` is grids.downstream()."""
import math

import numpy as np

from . import grids


def _steps(code, cx, cy):
    """How far it is from each cell to the one it flows into."""
    far = np.zeros(code.size)
    for k, (dr, dc) in enumerate(grids.STEPS):
        far[code.ravel() == 1 << k] = math.hypot(dr * cy, dc * cx)
    return far


def _ends(to, stop):
    """For each cell the first one down its path that is marked in `stop`, or where the path ends."""
    at = np.where(stop | (to < 0), np.arange(to.size), to)
    for _ in range(int(math.log2(max(2, to.size))) + 2):
        further = at[at]
        if (further == at).all():
            break
        at = further
    return at


def _fronts(to, live):
    """The cells in an order in which every cell comes after all that flow into it, in groups that do not depend on each other."""
    waits = np.bincount(to[live & (to >= 0)], minlength=to.size)
    front = np.flatnonzero(live & (waits == 0))
    while len(front):
        yield front
        n = to[front]
        n = n[n >= 0]
        np.subtract.at(waits, n, 1)
        n = np.unique(n)
        front = n[(waits[n] == 0) & live[n]]


def flow_length(code, cx, cy, weight=None, upstream=False):
    """Along the flow path to where it ends, or up to the furthest cell that drains here. A weight counts for its half of each step."""
    to, far, live = grids.downstream(code), _steps(code, cx, cy), code.ravel() != 0
    if weight is not None:
        w = weight.ravel()
        live = live & ~np.isnan(w)
        to = np.where(live & (to >= 0) & live[to], to, -1)
        far = np.where(to >= 0, far * (w + w[to]) / 2, 0)
    total = np.zeros(to.size)
    if upstream:
        for front in _fronts(to, live):
            go = front[to[front] >= 0]
            np.maximum.at(total, to[go], total[go] + far[go])
    else:
        # From the ends up: the same groups the other way round.
        for front in reversed(list(_fronts(to, live))):
            go = front[to[front] >= 0]
            total[go] = far[go] + total[to[go]]
    return np.where(live, total, np.nan).reshape(code.shape)


def watershed(code, pour):
    """The number of the first pour point (NaN: none) that the water of each cell reaches."""
    p = pour.ravel()
    v = p[_ends(grids.downstream(code), ~np.isnan(p))]
    return np.where((code.ravel() != 0) | ~np.isnan(p), v, np.nan).reshape(code.shape)


def basins(code):
    """A number, from 1, for all cells that drain to the same end."""
    end = _ends(grids.downstream(code), np.zeros(code.size, bool))
    live = code.ravel() != 0
    out = np.full(code.size, np.nan)
    out[live] = np.unique(end[live], return_inverse=True)[1].ravel() + 1
    return out.reshape(code.shape)


def _network(on, code):
    """Of stream cells: which cell each flows into along the stream, and how many flow into it."""
    s = on.ravel() & (code.ravel() != 0)
    to = grids.downstream(code)
    to = np.where(s & (to >= 0) & s[to], to, -1)
    return s, to, np.bincount(to[to >= 0], minlength=to.size)


def links(on, code):
    """A number, from 1, for each piece of stream between springs, meeting points and ends. A meeting point is the start of the piece below it."""
    s, to, above = _network(on, code)
    first = s & (above != 1)
    up = np.arange(to.size)
    go = np.flatnonzero(s & (to >= 0))
    up[to[go]] = go
    up[~s | first] = np.flatnonzero(~s | first)
    label = np.zeros(to.size)
    label[first] = np.arange(1, first.sum() + 1)
    label = label[_ends(up, first)]
    return np.where(s, label, np.nan).reshape(on.shape)


def order(on, code, shreve=False):
    """Strahler's order, which rises where two of the highest order meet, or Shreve's, which adds up."""
    s, to, above = _network(on, code)
    out, top, twice = (np.zeros(to.size, np.int64) for _ in range(3))
    for front in _fronts(to, s):
        out[front] = np.maximum(top[front] + (0 if shreve else twice[front]), 1)
        go = front[to[front] >= 0]
        n = to[go]
        if shreve:
            np.add.at(top, n, out[go])
            continue
        for i, j in _apart(go, n):
            twice[j] = np.where(out[i] > top[j], 0, np.where(out[i] == top[j], 1, twice[j]))
            top[j] = np.maximum(top[j], out[i])
    return np.where(s, out, np.nan).reshape(on.shape)


def _apart(a, b):
    """Pairs in batches in which no `b` comes twice."""
    if not len(b):
        return
    sort = np.argsort(b, kind="stable")
    a, b = a[sort], b[sort]
    new = np.r_[True, b[1:] != b[:-1]]
    turn = np.arange(len(b)) - np.maximum.accumulate(np.where(new, np.arange(len(b)), 0))
    for k in range(int(turn.max()) + 1):
        yield a[turn == k], b[turn == k]


def routes(on, code):
    """Each piece of stream as the cells it passes, downstream, up to and with the one where the next begins: (cells, whether it begins at a spring)."""
    s, to, above = _network(on, code)
    for i in np.flatnonzero(s & (above != 1)):
        path = [int(i)]
        while to[path[-1]] >= 0:
            path.append(int(to[path[-1]]))
            if above[path[-1]] != 1:
                break
        yield path


def snap(points, flow, radius_x, radius_y):
    """The cell with the most flow within a distance of each (row, column). Of equal ones the nearest."""
    rows, cols = flow.shape
    R, C = int(radius_y + 1e-9), int(radius_x + 1e-9)
    y, x = np.mgrid[-R:R + 1, -C:C + 1]
    with np.errstate(divide="ignore", invalid="ignore"):
        d = np.where(y == 0, 0, y / radius_y) ** 2 + np.where(x == 0, 0, x / radius_x) ** 2
    near = d <= 1 + 1e-9
    y, x, d = y[near], x[near], d[near]
    sort = np.argsort(d, kind="stable")
    y, x = y[sort], x[sort]
    out = []
    for r, c in points:
        a, b = r + y, c + x
        ok = (a >= 0) & (a < rows) & (b >= 0) & (b < cols)
        a, b = a[ok], b[ok]
        v = flow[a, b]
        if np.isnan(v).all():
            out.append(None)
            continue
        k = int(np.nanargmax(v))
        out.append((int(a[k]), int(b[k])))
    return out
