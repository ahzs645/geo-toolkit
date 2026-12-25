"""A ground surface from heights, contours and water lines, on plain NumPy arrays.

This is an own method, not Esri's: Topo to Raster in ArcGIS runs ANUDEM, whose program is not published. It keeps to the
published idea (Hutchinson 1989): the smoothest surface that passes through the heights, with water made to run off it.

- The surface bends as little as it can (a thin plate, with a little tension over the usual distance between heights so
  that it does not swing out beside steep ground). The heights in a cell count as one, their mean, at its own place in the
  cell rather than at the centre: contours leave no steps. The equations are solved on ever coarser grids at once (multigrid).
- A sink that nobody asked for is opened: from its lowest cell a way is found over the lowest pass to lower ground, the
  cells along it are drawn down to run downhill, and the surface is fitted again. What is left at the end is cut or filled
  in the grid itself. A way that would leave the heights by more than the first tolerance, or cut a barrier higher than the
  second, is not taken, and the sink stays.
- Along a stream the ground falls all the way, and no cell beside a stream is lower than it.
- Cells on either side of a cliff do not pull on one another. A lake is flat, at the lowest height of its shore.

Places are in cells: x to the right of the left edge, y down from the top edge.
"""
import heapq
from collections import namedtuple

import numpy as np

from .grids import STEPS, _split, fill

MOST = 2_000_000  # cells: the equations take some 900 bytes for each
Surface = namedtuple("Surface", "z ways left")


def heights(x, y, z, w, rows, cols):
    """The cells that hold heights, with the mean place and height in each. `w` is what each weighs, a length or 1."""
    c, r = np.floor(x).astype(np.intp), np.floor(y).astype(np.intp)
    c[x == cols], r[y == rows] = cols - 1, rows - 1
    ok = (c >= 0) & (c < cols) & (r >= 0) & (r < rows) & (w > 0) & ~np.isnan(z)
    cells, at = np.unique(r[ok] * cols + c[ok], return_inverse=True)
    total = np.bincount(at, w[ok], len(cells))
    return cells, *(np.bincount(at, (w * v)[ok], len(cells)) / total for v in (x, y, z))


def along(x, y):
    """The cells a line goes through, in order, with the middle and length of its piece in each."""
    _, ax, ay, bx, by = _split(x[:-1], y[:-1], x[1:], y[1:])
    return (ax + bx) / 2, (ay + by) / 2, np.hypot(bx - ax, by - ay)


def walls(lines, rows, cols):
    """The links between neighbouring cell centres that cliff lines cut, to the right and down."""
    right, down = np.zeros((rows, max(cols - 1, 0)), bool), np.zeros((max(rows - 1, 0), cols), bool)
    for x, y in lines:
        for a, b, cut in ((y - 0.5, x - 0.5, right), (x - 0.5, y - 0.5, down.T)):
            for a0, b0, a1, b1 in zip(a[:-1], b[:-1], a[1:], b[1:]):
                k = np.arange(np.ceil(min(a0, a1)), np.ceil(max(a0, a1)))
                if len(k):
                    j, k = np.floor(b0 + (k - a0) * (b1 - b0) / (a1 - a0)).astype(np.intp), k.astype(np.intp)
                    ok = (k >= 0) & (k < cut.shape[0]) & (j >= 0) & (j < cut.shape[1])
                    cut[k[ok], j[ok]] = True
    return right, down


# --- the equations


def _bending(rows, cols, cut, tension, cost):
    """The matrix of the bending and tension of a surface, without what crosses the links in `cut`."""
    from scipy.sparse import csr_matrix
    n = np.arange(rows * cols, dtype=np.int32).reshape(rows, cols)
    right, down = (np.ones((rows, cols - 1), bool), np.ones((rows - 1, cols), bool)) if cut is None else (~cut[0], ~cut[1])
    total = csr_matrix((rows * cols,) * 2)
    for use, cells, parts, k in (
            (right[:, 1:] & right[:, :-1], (n[:, :-2], n[:, 1:-1], n[:, 2:]), (1, -2, 1), cost),
            (down[1:] & down[:-1], (n[:-2], n[1:-1], n[2:]), (1, -2, 1), cost),
            (right[1:] & right[:-1] & down[:, 1:] & down[:, :-1], (n[:-1, :-1], n[:-1, 1:], n[1:, :-1], n[1:, 1:]), (1, -1, -1, 1), 2 * cost),
            (right, (n[:, :-1], n[:, 1:]), (1, -1), cost * tension),
            (down, (n[:-1], n[1:]), (1, -1), cost * tension)):
        at = np.stack([c[use] for c in cells], 1)
        m, p = at.shape
        d = csr_matrix((np.tile(np.asarray(parts, float), m), at.ravel(), np.arange(0, m * p + 1, p)), shape=(m, rows * cols))
        total = total + k * (d.T @ d)
    return total.tocsr()


def _places(x, y, rows, cols, cut):
    """How the height at a place follows from the four cell centres round it; from its own cell beside a cliff."""
    from scipy.sparse import coo_matrix
    c, r = np.clip(x - 0.5, 0, cols - 1), np.clip(y - 0.5, 0, rows - 1)
    c0, r0 = np.minimum(np.floor(c).astype(np.intp), max(cols - 2, 0)), np.minimum(np.floor(r).astype(np.intp), max(rows - 2, 0))
    c1, r1 = np.minimum(c0 + 1, cols - 1), np.minimum(r0 + 1, rows - 1)
    fc, fr = c - c0, r - r0
    if cut is not None and cols > 1 and rows > 1:
        near = cut[0][r0, c0] | cut[0][r1, c0] | cut[1][r0, c0] | cut[1][r0, c1]
        fc, fr = np.where(near, np.minimum(x.astype(np.intp), cols - 1) - c0, fc), np.where(near, np.minimum(y.astype(np.intp), rows - 1) - r0, fr)
    k = np.arange(len(x))
    parts = [(r0 * cols + c0, (1 - fr) * (1 - fc)), (r0 * cols + c1, (1 - fr) * fc), (r1 * cols + c0, fr * (1 - fc)), (r1 * cols + c1, fr * fc)]
    return coo_matrix((np.concatenate([p for _, p in parts]), (np.tile(k, 4), np.concatenate([i for i, _ in parts]))), shape=(len(x), rows * cols)).tocsr()


def _halves(n):
    """From a grid of half as many cells to one of n, straight between centres."""
    from scipy.sparse import coo_matrix
    k = (n + 1) // 2
    at = np.clip((np.arange(n) + 0.5) / 2 - 0.5, 0, k - 1)
    i = np.minimum(at.astype(np.intp), max(k - 2, 0))
    w, here = at - i, np.arange(n)
    return coo_matrix((np.concatenate([1 - w, w]), (np.tile(here, 2), np.concatenate([i, np.minimum(i + 1, k - 1)]))), shape=(n, k)).tocsr()


class _Grids:
    """One round over ever coarser grids: a quick rough answer to a @ x = b, which conjugate gradients then make exact."""

    def __init__(self, a, rows, cols):
        from scipy.sparse import kron
        from scipy.sparse.linalg import splu
        self.levels = []
        while rows * cols > 6000:
            up, d = kron(_halves(rows), _halves(cols)).tocsr(), 1 / a.diagonal()
            v = np.random.default_rng(1).random(len(d))
            for _ in range(8):
                v = d * (a @ v)
                v /= np.linalg.norm(v)
            self.levels.append((a, up, d, 1.05 * np.linalg.norm(d * (a @ v))))
            a = (up.T @ a @ up).tocsr()
            rows, cols = (rows + 1) // 2, (cols + 1) // 2
        self.last = splu(a.tocsc())

    @staticmethod
    def _smooth(a, d, high, b, x):
        """Three Chebyshev steps on the eight finest octaves of what is wrong."""
        mid, half = high * 9 / 16, high * 7 / 16
        r = d * b if x is None else d * (b - a @ x)
        s, step = mid / half, r / mid
        rho, x = 1 / s, step if x is None else x + step
        for _ in range(2):
            r = r - d * (a @ step)
            old, rho = rho, 1 / (2 * s - rho)
            step = rho * old * step + 2 * rho / half * r
            x = x + step
        return x

    def __call__(self, b, k=0):
        if k == len(self.levels):
            return self.last.solve(b)
        a, up, d, high = self.levels[k]
        x = self._smooth(a, d, high, b, None)
        x = x + up @ self(up.T @ (b - a @ x), k + 1)
        return self._smooth(a, d, high, b, x)


class _Sheet:
    """The surface through a set of heights, to which others can be added."""

    def __init__(self, places, z, rows, cols, cut, tension, cost, weight):
        from scipy.sparse import identity
        self.shape, self.cut, self.middle = (rows, cols), cut, float(z.mean())
        self.x, self.bend = None, _bending(rows, cols, cut, tension, cost) + 1e-9 * identity(rows * cols)
        self.places, self.z, self.weight = _places(*places, rows, cols, cut), z - self.middle, weight

    def fit(self, use=None, more=None):
        """`use` leaves heights out; `more` holds cells, their heights and what these weigh."""
        from scipy.sparse import diags
        from scipy.sparse.linalg import LinearOperator, cg
        w = self.weight if use is None else self.weight * use
        a, b = self.bend + self.places.T @ diags(w) @ self.places, self.places.T @ (w * self.z)
        if more is not None and len(more[0]):
            on = np.bincount(more[0], more[2], a.shape[0])
            a, b = a + diags(on), b + np.bincount(more[0], more[2] * (more[1] - self.middle), a.shape[0])
        a = a.tocsr()
        rough = LinearOperator(a.shape, matvec=_Grids(a, *self.shape))
        self.x, _ = cg(a, b, x0=self.x, rtol=1e-6, maxiter=300, M=rough)
        return (self.x + self.middle).reshape(self.shape)


# --- water


def _around(cell, rows, cols):
    r, c = divmod(cell, cols)
    for dr, dc in STEPS:
        if 0 <= r + dr < rows and 0 <= c + dc < cols:
            yield cell + dr * cols + dc


def way_out(z, pit, limit=200_000):
    """From a pit over the lowest pass to the first cell that is lower than it, or to the edge: the cells of the way."""
    rows, cols = z.shape
    flat, low = z.ravel(), z.flat[pit]
    before, heap = {pit: -1}, [(low, pit)]
    while heap and len(before) < limit:
        h, cell = heapq.heappop(heap)
        r, c = divmod(cell, cols)
        if h < low or r in (0, rows - 1) or c in (0, cols - 1):
            way = [cell]
            while before[way[-1]] >= 0:
                way.append(before[way[-1]])
            return np.array(way[::-1])
        for n in _around(cell, rows, cols):
            if n not in before:
                before[n] = cell
                heapq.heappush(heap, (max(flat[n], h) if flat[n] >= low else flat[n], n))
    return None


def sinks(z, keep=()):
    """The lowest cell of every hollow without a way out, but for those that hold a cell of `keep`."""
    from scipy.ndimage import label
    deep = fill(z) > z
    if not deep.any():
        return np.zeros(0, np.intp)
    names, n = label(deep, np.ones((3, 3)))
    flat = names.ravel()
    order = np.argsort(z.ravel()[deep.ravel()], kind="stable")
    cells = np.flatnonzero(deep.ravel())[order]
    of, first = np.unique(flat[cells], return_index=True)
    return cells[first[~np.isin(of, flat[np.asarray(keep, np.intp)])]] if len(keep) else cells[first]


def _run(z, way, drop):
    """Heights that let water out along a way with the least digging: from its pit down by `drop` a cell."""
    return np.minimum(z.flat[way], z.flat[way[0]] - drop * np.arange(len(way)))


def falling(z, w):
    """The nearest heights to z that never rise (by weighted squares)."""
    out = []
    for v, k in zip(z, w):
        out.append([v, k, 1])
        while len(out) > 1 and out[-2][0] < out[-1][0]:
            v2, k2, n2 = out.pop()
            v1, k1, n1 = out.pop()
            out.append([(v1 * k1 + v2 * k2) / (k1 + k2), k1 + k2, n1 + n2])
    return np.repeat([v for v, _, _ in out], [n for _, _, n in out])


def surface(rows, cols, x, y, z, w, streams=(), sunk=(), lakes=(), cliffs=(), enforce=True, smoothing=1.0, error=0.0, near=2.5, far=100.0, turns=20, low=-np.inf, high=np.inf, lines=True):
    """The surface through heights z at x, y. `streams` are lists of cells in the direction of the water, `lakes` arrays of
    cells, `sunk` the cells of hollows that belong there. Gives the surface, the ways cut for water and the sinks left."""
    cells, *places, z = heights(x, y, z, w, rows, cols)
    if not len(cells):
        raise ValueError("no heights")
    # Between lines the usual distance is area over length, between spots its square root.
    gap = rows * cols / len(cells)
    gap = max(4.0, gap if lines else gap ** 0.5)
    # What bending costs beside missing a height. It grows with the distance, so that the heights are missed by the same
    # hundredths of the interval on a fine grid as on a coarse one: a tighter fit follows their rounding, not the ground.
    cost = min(max((gap / 50) ** 3, 0.01), 5.0)
    weight = np.full(len(z), 1 / smoothing ** 2)
    sheet = _Sheet(places, z, rows, cols, walls(cliffs, rows, cols) if len(cliffs) else None, 1 / (gap if lines else 2 * gap) ** 2, cost, weight)
    ground = sheet.fit()
    if error > 0:  # a height that may be off counts less, by how much the surface bends from cell to cell
        bend = np.concatenate([np.diff(ground, 2, 0).ravel(), np.diff(ground, 2, 1).ravel()])
        typical = cost * smoothing ** 2 * float(np.mean(bend ** 2))
        sheet.weight = weight * typical / (typical + error ** 2) if typical > 0 else weight
        ground = sheet.fit()
    given = np.full(rows * cols, np.nan)
    given[cells] = z
    wet, inside = np.zeros(rows * cols, bool), np.zeros(rows * cols, bool)
    for s in streams:
        wet[s] = True
    for s in lakes:
        inside[s] = True
    wet &= ~inside
    drop = max(1e-6 * float(np.ptp(z)), 4 * float(np.spacing(np.float32(np.abs(z).max() + 1))))
    use, opened, stuck = np.ones(len(z), bool), {}, set()

    def beside(ground):
        """The lowest dry cell beside each cell."""
        p = np.full((rows + 2, cols + 2), np.inf)
        p[1:-1, 1:-1] = np.where((wet | inside).reshape(rows, cols), np.inf, ground)
        return np.min([p[1 + dr:rows + 1 + dr, 1 + dc:cols + 1 + dc] for dr, dc in STEPS], 0).ravel()

    def may(ground, way, run):
        """Whether water may be let out along a way."""
        over = ground.flat[way] - run
        told = given[way]
        return over.max() <= far and not (np.abs(told - run)[~np.isnan(told)] > near + drop).any()

    for turn in range(int(turns) if enforce or len(streams) or len(lakes) else 0):
        targets = []
        if len(streams) or len(lakes):
            low_side = beside(ground)
            for s in streams:
                s = s[~inside[s]]
                if len(s) > 1:
                    t = falling(np.minimum(ground.flat[s], low_side[s]), np.ones(len(s)))
                    targets.append((s, t, np.full(len(s), 4.0)))
            for s in lakes:
                shore = low_side[s]
                if np.isfinite(shore).any():
                    targets.append((s, np.full(len(s), shore.min()), np.full(len(s), 4.0)))
        found, before = 0, len(opened)
        if enforce:
            for pit in sinks(ground, sunk):
                if pit in stuck:
                    continue
                way = way_out(ground, pit)
                if way is None or len(way) < 2:
                    continue
                run = _run(ground, way, drop)
                if not may(ground, way, run):
                    stuck.add(pit)
                    continue
                found += 1
                for cell, h in zip(way, run):
                    opened[cell] = min(h, opened.get(cell, np.inf))
            if opened:
                at = np.fromiter(opened, np.intp)
                targets.append((at, np.fromiter(opened.values(), float), np.ones(len(at))))
        # The ways hold within a little; the rest is made exact at the end. So it stops once hardly a new one is needed.
        if not targets or turn >= 3 and len(opened) - before <= 0.02 * len(opened):
            break
        targets = [np.concatenate(t) for t in zip(*targets)]
        if len(streams):  # heights that go against the water are left out
            fell = np.full(rows * cols, np.nan)
            on = wet[targets[0]]
            fell[targets[0][on]] = targets[1][on]
            use = ~(np.abs(z - fell[cells]) > near)
        ground = sheet.fit(use, targets)
    ground, ways, left = _finish(np.clip(ground, low, high), streams, lakes, inside, sunk, enforce, beside, may, drop, near, given)
    return Surface(ground, ways, left)


def _finish(ground, streams, lakes, inside, sunk, enforce, beside, may, drop, near, given):
    """What the fitted surface keeps to nearly, made exact in the cells: streams that fall, flat lakes and no sinks."""
    ground = ground.astype(np.float32).astype(float)
    flat, ways, tried = ground.ravel(), {}, set()

    def water():
        for s in lakes:
            shore = beside(ground)[s]
            if np.isfinite(shore).any():
                flat[s] = shore.min()
        if len(streams):
            side = beside(ground)
            for _ in range(len(streams) + 1):  # a stream can lower the next one's start
                moved = False
                for s in streams:
                    out = s[~inside[s]]
                    t = np.minimum.accumulate(np.minimum(flat[out], side[out]) + drop * np.arange(len(out))) - drop * np.arange(len(out))
                    moved |= bool((t < flat[out]).any())
                    flat[out] = t
                if not moved:
                    break
    water()
    for _ in range(12 if enforce else 0):
        pits = [p for p in sinks(ground, sunk) if p not in tried]
        if not pits:
            break
        for pit in pits:
            way = way_out(ground, pit)
            if way is None or len(way) < 2:
                tried.add(pit)
                continue
            run = _run(ground, way, drop)
            if may(ground, way, run):
                flat[way] = np.minimum(flat[way], run)
                ways[pit] = way
            else:
                tried.add(pit)
        water()
        ground[:] = ground.astype(np.float32)
    if enforce:  # shallow ones that are left are filled, where no height says otherwise
        full = fill(ground)
        for pit in sinks(ground, sunk):
            level, group, front = full.flat[pit], {pit}, [pit]
            while front:
                front = [n for c in front for n in _around(c, *ground.shape) if n not in group and flat[n] < level and not group.add(n)]
            group = np.fromiter(group, np.intp)
            if not (np.abs(given[group] - level) > near).any() and level - flat[pit] <= max(near, 10 * drop):
                flat[group] = level
    return ground, list(ways.values()), sinks(ground, sunk) if enforce else np.zeros(0, np.intp)
