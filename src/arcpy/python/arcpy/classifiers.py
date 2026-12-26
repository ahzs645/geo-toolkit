"""Classes from numbers: the mathematics of image classification. No arcpy in here: rows of samples in, classes out."""
import numpy as np


# --- normal distributions (maximum likelihood)


def spread(x):
    """The covariance of some rows, kept from being flat so that it has an inverse."""
    c = np.atleast_2d(np.cov(x, rowvar=False)) if len(x) > 1 else np.zeros((x.shape[1],) * 2)
    return c


def sturdy(c):
    return c + np.eye(len(c)) * max(float(np.trace(c)) / len(c) * 1e-6, 1e-6)


def likelihoods(x, means, covariances, weights=None):
    """How likely each row belongs to each class, as logarithms, and how far from its middle it is (Mahalanobis, squared)."""
    out, far = np.empty((len(x), len(means))), np.empty((len(x), len(means)))
    for k, (m, c) in enumerate(zip(means, covariances)):
        low = np.linalg.cholesky(sturdy(np.asarray(c, float)))
        z = np.linalg.solve(low, (x - np.asarray(m, float)).T)
        far[:, k] = (z * z).sum(0)
        out[:, k] = -np.log(np.diag(low)).sum() - far[:, k] / 2 + (np.log(weights[k]) if weights is not None else 0)
    return out, far


def migrating(x, count, rounds=20, least=20, merges=5, near=0.5):
    """ISODATA: middles that move to the mean of the samples nearest to them, until few samples change. Small groups go, and
    groups closer than `near` join. Gives the group of each sample, from 0 in the order of their brightness."""
    s = x.std(0)
    scale = np.where(s > 0, s, 1)
    at = starts(x / scale, count) * scale
    was = None
    for turn in range(max(1, rounds)):
        own = nearest(x, at, scale)
        size = np.bincount(own, minlength=len(at))
        keep = size >= min(least, max(size))
        if not keep.all():
            at = at[keep]
            own = nearest(x, at, scale)
            size = np.bincount(own, minlength=len(at))
        at = np.stack([np.bincount(own, x[:, b], len(at)) for b in range(x.shape[1])], 1) / np.maximum(size, 1)[:, None]
        for _ in range(merges):
            if len(at) < 2 or near <= 0:
                break
            d = np.sqrt((((at[:, None] - at[None]) / scale) ** 2).sum(-1))
            d[np.tril_indices(len(at))] = np.inf
            a, b = np.unravel_index(np.argmin(d), d.shape)
            if d[a, b] >= near * 0.2:
                break
            at[a] = (at[a] * size[a] + at[b] * size[b]) / (size[a] + size[b])
            size[a] += size[b]
            at, size = np.delete(at, b, 0), np.delete(size, b)
        if was is not None and len(was) == len(own) and (was != own).mean() < 0.002:
            break
        was = own
    own = nearest(x, at, scale)
    order = np.argsort(at.sum(1), kind="stable")
    turn = np.empty(len(at), int)
    turn[order] = np.arange(len(at))
    # A middle that no sample chose at the end is no group.
    return np.unique(turn[own], return_inverse=True)[1].ravel()


def starts(x, count, tries=4, most=5000):
    """Samples to start from that lie apart: each is drawn the likelier the further it is from those there are (Arthur and
    Vassilvitskii, 2007). The best of a few draws, and the same ones each time."""
    rng, x = np.random.default_rng(1), x[:: max(1, len(x) // most)]
    best, least = None, np.inf
    for _ in range(tries):
        at = [x[rng.integers(len(x))]]
        d = ((x - at[0]) ** 2).sum(1)
        while len(at) < count and d.sum() > 0:
            # Of some candidates, the one that leaves the samples nearest to a start.
            some = rng.choice(len(x), 5, p=d / d.sum())
            left = [np.minimum(d, ((x - x[i]) ** 2).sum(1)) for i in some]
            k = int(np.argmin([v.sum() for v in left]))
            at.append(x[some[k]])
            d = left[k]
        if d.sum() < least:
            best, least = np.array(at), d.sum()
    return best


def nearest(x, at, scale):
    out = np.empty(len(x), int)
    for a in range(0, len(x), 200_000):
        p = x[a:a + 200_000]
        out[a:a + 200_000] = np.argmin(sum(((p[:, b, None] - at[None, :, b]) / scale[b]) ** 2 for b in range(x.shape[1])), 1)
    return out


# --- nearest neighbours


def neighbours(x, y, k, ask):
    """The class most of the k nearest samples have; of equals, the one with the nearest sample."""
    from scipy.spatial import cKDTree
    k = min(k, len(x))
    near = cKDTree(x).query(ask, k=np.arange(1, k + 1))[1]
    got = y[near]
    if k == 1:
        return got[:, 0]
    votes = (got[:, :, None] == got[:, None, :]).sum(2)
    return got[np.arange(len(got)), np.argmax(votes, 1)]


# --- random trees


def grow(x, y, classes, rng, deepest, tries):
    """One tree on whole-number columns of at most 64 steps: rows of (column, step, left, right, class)."""
    nodes, look = [[-1, 0, 0, 0, 0]], [(0, np.arange(len(y)), 0)]
    while look:
        node, own, depth = look.pop()
        have = np.bincount(y[own], minlength=classes)
        nodes[node][4] = int(np.argmax(have))
        if depth >= deepest or len(own) < 2 or np.count_nonzero(have) < 2:
            continue
        best, choice = -1.0, None
        for c in rng.permutation(x.shape[1]):
            if tries <= 0 and choice:
                break
            left = np.cumsum(np.bincount(x[own, c] * classes + y[own], minlength=64 * classes).reshape(64, classes), 0)[:-1]
            n = left.sum(1)
            ok = (n > 0) & (n < len(own))
            if not ok.any():
                continue  # one value only: another column has its turn
            tries -= 1
            right = have - left
            # The purest split: the highest sum of squares on each side over the number there (Gini).
            pure = np.where(ok, (left.astype(float) ** 2).sum(1) / np.maximum(n, 1) + (right.astype(float) ** 2).sum(1) / np.maximum(len(own) - n, 1), -1)
            s = int(np.argmax(pure))
            if pure[s] > best:
                best, choice = pure[s], (int(c), s)
        tries = max(1, int(np.sqrt(x.shape[1])))
        if choice is None:
            continue
        c, s = choice
        goes = x[own, c] <= s
        nodes[node][:4] = c, s, len(nodes), len(nodes) + 1
        for part in (own[goes], own[~goes]):
            nodes.append([-1, 0, 0, 0, 0])
            look.append((len(nodes) - 1, part, depth + 1))
    return np.array(nodes)


class Forest:
    """Random trees (Breiman, 2001): each on samples drawn anew, trying a few columns at each split. The most votes win."""

    def __init__(self, x, y, trees=50, deepest=30, seed=1):
        rng = np.random.default_rng(seed)
        self.classes = int(y.max()) + 1
        self.steps = [np.unique(np.quantile(x[:, c], np.linspace(0, 1, 65)[1:-1])) for c in range(x.shape[1])]
        b = self.stepped(x)
        tries = max(1, int(np.sqrt(x.shape[1])))
        self.trees = []
        for _ in range(max(1, trees)):
            own = rng.integers(0, len(y), len(y))
            self.trees.append(grow(b[own], y[own], self.classes, rng, deepest, tries))

    def stepped(self, x):
        return np.stack([np.searchsorted(s, x[:, c], "left") for c, s in enumerate(self.steps)], 1)

    def classify(self, x):
        b, votes = self.stepped(x), np.zeros((len(x), self.classes), np.int32)
        rows = np.arange(len(x))
        for t in self.trees:
            at = np.zeros(len(x), int)
            go = rows
            while len(go):
                n = t[at[go]]
                go, n = go[n[:, 0] >= 0], n[n[:, 0] >= 0]
                at[go] = np.where(b[go, n[:, 0]] <= n[:, 1], n[:, 2], n[:, 3])
            votes[rows, t[at, 4]] += 1
        return np.argmax(votes, 1)


# --- support vectors


def margin(k, y, c, tolerance=1e-3, rounds=20_000):
    """The weights of the samples of two classes (y is -1 or 1) with a margin between them, by sequential minimal
    optimization of the pair that is furthest from right (Keerthi and others, 2001)."""
    a, g = np.zeros(len(y)), -np.ones(len(y))
    d = np.diag(k)
    for _ in range(rounds):
        f = -y * g
        up, low = np.where(y > 0, a < c, a > 0), np.where(y > 0, a > 0, a < c)
        i = int(np.argmax(np.where(up, f, -np.inf)))
        gap = f[i] - f
        curve = np.maximum(d[i] + d - 2 * k[i], 1e-12)
        j = int(np.argmax(np.where(low & (gap > 0), gap * gap / curve, -np.inf)))
        if f[i] - np.min(np.where(low, f, np.inf)) < tolerance:
            break
        step = gap[j] / curve[j]
        step = min(step, c - a[i] if y[i] > 0 else a[i], a[j] if y[j] > 0 else c - a[j])
        a[i] += y[i] * step
        a[j] -= y[j] * step
        g += y * step * (k[i] - k[j])
    f = -y * g
    free = (a > 1e-9 * c) & (a < c * (1 - 1e-9))
    up, low = np.where(y > 0, a < c, a > 0), np.where(y > 0, a > 0, a < c)
    b = f[free].mean() if free.any() else (np.max(f[up]) + np.min(f[low])) / 2
    return a * y, b


class Support:
    """Support vector machine with a radial kernel, a machine for each pair of classes (Cortes and Vapnik, 1995)."""

    def __init__(self, x, y, c=10.0):
        self.classes = int(y.max()) + 1
        self.x, self.reach = x, 1.0 / max(x.shape[1] * float(x.var()), 1e-12)
        self.pairs, held, self.b = [], [], []
        own = [np.flatnonzero(y == k) for k in range(self.classes)]
        whole = self.kernel(x) if len(x) <= 4000 else None
        for p in range(self.classes):
            for q in range(p + 1, self.classes):
                at = np.concatenate([own[p], own[q]])
                k = whole[np.ix_(at, at)] if whole is not None else self.kernel(x[at], x[at])
                w, b = margin(k, np.repeat([1.0, -1.0], [len(own[p]), len(own[q])]), c)
                row = np.zeros(len(x))
                row[at] = w
                self.pairs.append((p, q)), held.append(row), self.b.append(b)
        w = np.array(held).reshape(len(self.pairs), len(x)).T
        used = np.abs(w).max(1) > 1e-9 if len(self.pairs) else np.zeros(len(x), bool)
        self.x, self.w = x[used], w[used]

    def kernel(self, a, b=None):
        b = self.x if b is None else b
        return np.exp(-self.reach * np.maximum((a * a).sum(1)[:, None] + (b * b).sum(1)[None] - 2 * a @ b.T, 0))

    def classify(self, x):
        out = np.zeros(len(x), int)
        if not self.pairs:
            return out
        size = max(1, 20_000_000 // max(1, len(self.x)))
        for s in range(0, len(x), size):
            f = self.kernel(x[s:s + size]) @ self.w + self.b
            votes = np.zeros((len(f), self.classes))
            for n, (p, q) in enumerate(self.pairs):
                votes[:, p] += f[:, n] > 0
                votes[:, q] += f[:, n] <= 0
            out[s:s + size] = np.argmax(votes, 1)
        return out


# --- segments


def settled(v, known, away, near, rounds=6):
    """Mean shift on the grid: each cell takes the mean of the cells round it whose colour is within `near`, again and again."""
    rows, cols, bands = v.shape
    v = np.where(known[..., None], v, 0.0)
    first = v.copy()
    moves = [(a, b) for a in range(-away, away + 1) for b in range(-away, away + 1) if a * a + b * b <= away * away + 0.5]
    for _ in range(rounds):
        total, n = np.zeros_like(v), np.zeros((rows, cols))
        for a, b in moves:
            here = np.s_[max(0, -a):rows - max(0, a), max(0, -b):cols - max(0, b)]
            there = np.s_[max(0, a):rows - max(0, -a), max(0, b):cols - max(0, -b)]
            like = known[here] & known[there] & (((first[there] - v[here]) ** 2).sum(-1) <= near * near)
            total[here] += first[there] * like[..., None]
            n[here] += like
        new = np.where((n > 0)[..., None], total / np.maximum(n, 1)[..., None], v)
        moved = np.abs(new - v).max() if v.size else 0
        v = new
        if moved < 0.1:
            break
    return v


def segments(v, known, near, least):
    """Patches of like cells, none smaller than `least` where it has a neighbour: a number for each cell, and -1 for none.
    Two patches become one where their means differ by `near` at most, the most alike first. Were cells joined by their own
    difference, a row of small steps would lead from a dark roof to a bright one."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    rows, cols, bands = v.shape
    at = np.full(rows * cols, -1)
    inside = np.flatnonzero(known.ravel())
    at[inside] = np.arange(len(inside))
    at = at.reshape(rows, cols)
    a, b = (np.concatenate(s) for s in zip((at[:, :-1].ravel(), at[:, 1:].ravel()), (at[:-1].ravel(), at[1:].ravel())))
    ok = (a >= 0) & (b >= 0)
    a, b = a[ok], b[ok]
    flat = v.reshape(-1, bands)[inside]

    def joined(i, j, n):
        return connected_components(coo_matrix((np.ones(len(i), np.int8), (i, j)), (n, n)), directed=False)[1]
    same = ((flat[a] - flat[b]) ** 2).sum(1) <= min(near, 1e-6) ** 2
    label = joined(a[same], b[same], len(inside))

    rounds = 0

    def merge(limit, below):
        """Joins patches with the neighbour whose mean is nearest, or only those that are smaller. False where none is left to join."""
        nonlocal label, a, b, rounds
        n = int(label.max()) + 1 if len(label) else 0
        size = np.bincount(label, minlength=n)
        if below and (not n or size.min() >= below):
            return False
        mean = [np.bincount(label, flat[:, k], n) / size for k in range(bands)]
        p, q = label[a], label[b]
        ok = p != q
        a, b, p, q = a[ok], b[ok], p[ok], q[ok]
        rounds += 1
        if rounds % 4 == 0:  # one of the many places where two patches meet is enough
            one = np.unique(np.minimum(p, q).astype(np.int64) * n + np.maximum(p, q), return_index=True)[1]
            a, b, p, q = a[one], b[one], p[one], q[one]
        d = sum((m[p] - m[q]) ** 2 for m in mean)
        ok = d <= limit * limit
        if below:
            ok &= (size[p] < below) | (size[q] < below)
        p, q, d = p[ok], q[ok], d[ok]
        if not len(p):
            return False
        # Which of several that are equally near comes first is shuffled, else they would all look the same way.
        d = d + (np.minimum(p, q).astype(np.int64) * 2654435761 % 1000003 + np.maximum(p, q).astype(np.int64) * 40503 % 1000033) * 1e-10
        best = np.full(n, np.inf)
        np.minimum.at(best, p, d)
        np.minimum.at(best, q, d)
        ours, theirs = d == best[p], d == best[q]
        # The smaller of two goes to the larger, which stays as it is: rows of three would again join what is far apart.
        less = (size[p] < size[q]) | (size[p] == size[q]) & (p < q)
        goes = np.zeros(n, bool)
        goes[p[ours & less]] = True
        goes[q[theirs & ~less]] = True
        if below:
            goes &= size < below
        ok = ours & less & goes[p] & ~goes[q] | theirs & ~less & goes[q] & ~goes[p]
        label = joined(p[ok], q[ok], n)[label]
        return True
    if near > 1e-3:
        for share in (0.25, 0.5, 0.75, 1):
            while merge(near * share, 0):
                pass
    while merge(np.inf, least):
        pass
    out = np.full(rows * cols, -1)
    out[inside] = label
    return out.reshape(rows, cols)
