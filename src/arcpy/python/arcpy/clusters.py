"""Groups of points that lie close together, by DBSCAN and HDBSCAN. No arcpy in here: points in, a group for each out (-1: none)."""
import numpy as np


def cores(tree, xy, least):
    """How far each point has to go to have `least` points round it, itself included."""
    return tree.query(xy, k=[least])[0][:, 0]


def numbered(labels):
    """Groups numbered from 1 in the order of their first point. -1 stays."""
    out, seen = np.full(len(labels), -1), {}
    for i, v in enumerate(labels.tolist()):
        if v >= 0:
            out[i] = seen.setdefault(v, len(seen) + 1)
    return out


def dbscan(xy, reach, least):
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    tree = cKDTree(xy)
    reach = reach * (1 + 1e-12)
    many = tree.query_ball_point(xy, reach, return_length=True)
    core = np.flatnonzero(many >= least)
    out = np.full(len(xy), -1)
    if not len(core):
        return out
    # Points in a square whose diagonal is the reach are all within it of each other: one pair each is enough. The others
    # are looked at in portions, each only against what it is not joined with yet.
    _, own = np.unique(np.floor((xy[core] - xy.min(0)) / (reach / 1.4143)).astype(np.int64), axis=0, return_inverse=True)
    own = own.ravel()
    among = cKDTree(xy[core])
    ends, start = np.cumsum(many[core]), 0
    while start < len(core):
        stop = max(start + 1, int(np.searchsorted(ends, (ends[start - 1] if start else 0) + 3_000_000, "right")))
        got = among.query_ball_point(xy[core[start:stop]], reach)
        a = np.repeat(np.arange(start, stop), [len(g) for g in got])
        b = np.concatenate([np.asarray(g, np.intp) for g in got])
        start = stop
        a, b = own[a], own[b]
        pairs = np.unique(np.stack([a[a != b], b[a != b]]), axis=1)
        n = own.max() + 1
        own = connected_components(coo_matrix((np.ones(pairs.shape[1]), pairs), (n, n)), directed=False)[1][own]
    out[core] = own
    # A point at the edge goes with the nearest point that is within a group.
    rest = np.flatnonzero(out < 0)
    if len(rest):
        d, i = among.query(xy[rest], distance_upper_bound=reach)
        out[rest[np.isfinite(d)]] = own[i[np.isfinite(d)]]
    return numbered(out)


def spanning(xy, core):
    """The shortest tree through all points, a step being at least the way each end needs to have enough round it (Prim)."""
    n = len(xy)
    x, y = xy[:, 0].copy(), xy[:, 1].copy()
    left, best, c = np.arange(n), np.full(n, np.inf), core.copy()
    steps, at = np.empty((n - 1, 3)), 0
    from_ = np.zeros(n, np.intp)
    for k in range(n - 1):
        i = left[at]
        px, py, pc = x[at], y[at], c[at]
        # The point just reached goes from the list, the last one takes its place.
        for v in (left, best, x, y, c, from_):
            v[at] = v[n - 1 - k]
        m = n - 1 - k
        d = np.maximum(np.maximum(np.hypot(x[:m] - px, y[:m] - py), c[:m]), pc)
        nearer = d < best[:m]
        best[:m][nearer], from_[:m][nearer] = d[nearer], i
        at = int(np.argmin(best[:m]))
        steps[k] = from_[at], left[at], best[at]
    return steps[np.argsort(steps[:, 2], kind="stable")]


def hdbscan(xy, least):
    """Groups by HDBSCAN (Campello, Moulavi and Sander, 2013), those that last longest. Gives the group of each point, how
    firmly it belongs to it, how much of an outlier it is (GLOSH) and whether it is at the heart of its group."""
    from scipy.spatial import cKDTree
    n = len(xy)
    nobody = np.full(n, -1), np.zeros(n), np.zeros(n), np.zeros(n, bool)
    if n < 2 or n < least:
        return nobody
    steps = spanning(xy, cores(cKDTree(xy), xy, least))
    tiny = max(float(np.ptp(xy)), 1e-300) * 1e-12  # points in one place still need a density
    # The joins from the closest to the farthest: node n + k joins two earlier nodes.
    up, top, size = list(range(n)), list(range(n)), [1] * n + [0] * (n - 1)

    def root(i):
        while up[i] != i:
            up[i] = up[up[i]]
            i = up[i]
        return i

    kids = []
    for k, (a, b, _) in enumerate(steps.tolist()):
        a, b = root(int(a)), root(int(b))
        kids.append((top[a], top[b]))
        size[n + k] = size[top[a]] + size[top[b]]
        up[b], top[a] = a, n + k
    density = 1 / np.maximum(steps[:, 2], tiny)

    def members(node):
        found, look = [], [node]
        while look:
            v = look.pop()
            if v < n:
                found.append(v)
            else:
                look.extend(kids[v - n])
        return found

    # From the whole down: a group goes on while only a few points leave it, and ends when it falls into two that are big enough.
    parent, birth = [-1], [0.0]
    leaves, at_density = np.zeros(n, np.intp), np.zeros(n)
    look = [(2 * n - 2, 0)]
    stay = [0.0]
    while look:
        node, group = look.pop()
        while node >= n:
            a, b = kids[node - n]
            v = density[node - n]
            if size[a] >= least and size[b] >= least:
                stay[group] += (v - birth[group]) * (size[a] + size[b])
                for part in (a, b):
                    parent.append(group), birth.append(v), stay.append(0.0)
                    look.append((part, len(parent) - 1))
                break
            if size[a] < size[b]:
                a, b = b, a
            for part in (a, b) if size[a] < least else (b,):
                gone = members(part)
                leaves[gone], at_density[gone] = group, v
                stay[group] += (v - birth[group]) * len(gone)
            if size[a] < least:
                break
            node = a
        else:  # one point that is a group of its own
            leaves[node], at_density[node] = group, birth[group]
    count = len(parent)
    peak = np.zeros(count)
    np.maximum.at(peak, leaves, at_density)
    below, chosen_ = [[] for _ in range(count)], [False] * count
    total = list(stay)
    for g in range(count - 1, 0, -1):  # a group is numbered after the one it is part of
        inner = sum(total[k] for k in below[g])
        if below[g] and inner > stay[g]:
            total[g] = inner
        else:
            chosen_[g] = True
            total[g] = stay[g]
        below[parent[g]].append(g)
    deepest = peak.copy()  # the highest density of a group or any of its parts
    for g in range(count - 1, 0, -1):
        deepest[parent[g]] = max(deepest[parent[g]], deepest[g])
    under = [-1] * count
    for g in range(1, count):
        p = parent[g]
        under[g] = under[p] if p and under[p] >= 0 else g if chosen_[g] else -1
    label = np.array(under)[leaves]
    out = numbered(label)
    firm = np.zeros(n)
    inside = label >= 0
    # Against the density where the group ends or falls apart: points that stay to then belong fully.
    end = peak.copy()
    for g in range(1, count):
        end[parent[g]] = max(end[parent[g]], birth[g])
    firm[inside] = np.minimum(at_density[inside] / end[label[inside]], 1)
    odd = np.maximum(1 - at_density / np.maximum(deepest[leaves], 1e-300), 0)
    heart = inside & np.array([not b for b in below])[leaves] & (at_density >= peak[leaves] * (1 - 1e-12))
    return out, firm, odd, heart
