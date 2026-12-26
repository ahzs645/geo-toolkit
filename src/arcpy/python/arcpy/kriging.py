"""Kriging of Spatial Analyst: a surface from points by how alike they are at each distance, and how sure it is of every cell."""
import math

import numpy as np

from .density import RadiusFixed, heights_of, radius_of
from .raster import *  # noqa: F403
from .spatial import gives, offer
from .state import ExecuteError, state

#: The share of the partial sill reached at `u`, the distance in ranges. All but two reach the sill at the range itself.
SHAPES = {
    "SPHERICAL": lambda u: np.where(u < 1, 1.5 * u - 0.5 * u ** 3, 1),
    "CIRCULAR": lambda u: np.where(u < 1, 1 - 2 / math.pi * np.arccos(np.minimum(u, 1)) + 2 * u / math.pi * np.sqrt(np.maximum(1 - u ** 2, 0)), 1),
    "EXPONENTIAL": lambda u: 1 - np.exp(-u),
    "GAUSSIAN": lambda u: 1 - np.exp(-u ** 2),
    "LINEAR": lambda u: np.minimum(u, 1),
}
#: The degree of the trend, in the two kinds of universal kriging. Both take the linear model.
DRIFTS = {"LINEARDRIFT": 1, "QUADRATICDRIFT": 2}


class _Model:
    kinds, plain = SHAPES, "SPHERICAL"

    def __init__(self, semivariogramType=None, lagSize=None, majorRange=None, partialSill=None, nugget=None):
        self.semivariogramType = chosen(semivariogramType, self.plain)
        if self.semivariogramType not in self.kinds:
            raise ExecuteError("ERROR 000800: The semivariogram %s is not one of %s." % (semivariogramType, " | ".join(self.kinds)))
        self.lagSize, self.majorRange, self.partialSill, self.nugget = (float(v) if blank(v) is not None else None for v in (lagSize, majorRange, partialSill, nugget))

    def __str__(self):
        given = [self.lagSize, self.majorRange, self.partialSill, self.nugget]
        while given and given[-1] is None:
            given.pop()
        return " ".join([self.semivariogramType.capitalize(), *("#" if v is None else "%.15g" % v for v in given)])


class KrigingModelOrdinary(_Model):
    pass


class KrigingModelUniversal(_Model):
    kinds, plain = DRIFTS, "LINEARDRIFT"


offer("sa.KrigingModelOrdinary", KrigingModelOrdinary)
offer("sa.KrigingModelUniversal", KrigingModelUniversal)


def model_of(item):
    """A model object, or its text: "Spherical 100 2500 40 3" is the kind, the lag size, the range, the partial sill and the nugget."""
    if isinstance(item, _Model):
        return item
    words = str(blank(item) or "SPHERICAL").replace(",", " ").split()
    try:
        given = [None if w == "#" else float(w) for w in words[1:5]]
    except ValueError:
        raise ExecuteError("ERROR 000800: A semivariogram is its kind, then the lag size, range, partial sill and nugget: %s" % item) from None
    return (KrigingModelUniversal if words[0].upper() in DRIFTS else KrigingModelOrdinary)(words[0], *given)


def terms(xy, degree):
    """The polynomial of the trend at places, a column for each term."""
    x, y = xy[..., 0], xy[..., 1]
    return np.stack([np.ones(x.shape), *([x, y] if degree else []), *([x * x, x * y, y * y] if degree > 1 else [])], -1)


def semivariances(xy, z, lag, share=0.5):
    """For each lag, up to half the way across the points: the mean distance, half the mean square of the difference, and how many pairs."""
    # Pairs further apart are few, and say more about the rim than about the distance.
    far = math.hypot(*np.ptp(xy, axis=0)) * share
    bins = min(max(int(math.ceil(far / lag)), 1), 5000)
    lag = max(lag, far / bins)
    n, h, g = np.zeros((3, bins))
    step = max(1, 4_000_000 // len(z))
    for s in range(0, len(z), step):
        i = np.arange(s, min(s + step, len(z)))
        apart = np.hypot(xy[i, 0][:, None] - xy[:, 0], xy[i, 1][:, None] - xy[:, 1])
        use = (np.arange(len(z)) > i[:, None]) & (apart < far)
        d, k = apart[use], np.minimum((apart[use] / lag).astype(np.intp), bins - 1)
        n += np.bincount(k, minlength=bins)
        h += np.bincount(k, d, bins)
        g += np.bincount(k, (np.broadcast_to(z, apart.shape)[use] - np.broadcast_to(z[i][:, None], apart.shape)[use]) ** 2 / 2, bins)
    some = n > 0
    if not some.any():  # a few points, all far apart
        return semivariances(xy, z, lag, 1.01)
    return h[some] / n[some], g[some] / n[some], n[some]


def fitted(shape, h, g, n, held):
    """Range, partial sill and nugget that come closest to the semivariances, a lag counting by its pairs. Those in `held` stay."""
    a, c, c0 = held
    top = h.max()

    def sills(a):
        """The best sill and nugget for a range, neither below 0."""
        u = shape(h / a)
        if c is not None and c0 is not None:
            s, t = c, c0
        elif c is not None:
            s, t = c, max((n * (g - c * u)).sum() / n.sum(), 0)
        elif c0 is not None:
            s, t = max((n * u * (g - c0)).sum() / max((n * u * u).sum(), 1e-300), 0), c0
        else:
            um, gm = (n * u).sum() / n.sum(), (n * g).sum() / n.sum()
            s = max((n * (u - um) * (g - gm)).sum() / max((n * (u - um) ** 2).sum(), 1e-300), 0)
            t = gm - s * um
            if t < 0:
                s, t = max((n * u * g).sum() / max((n * u * u).sum(), 1e-300), 0), 0.0
        return (n * (g - t - s * u) ** 2).sum(), s, t
    if a is None:
        tries = np.geomspace(max(h.min(), top / 1000) / 2, top * 2, 240)
        at = int(np.argmin([sills(t)[0] for t in tries]))
        low, high = tries[max(at - 1, 0)], tries[min(at + 1, len(tries) - 1)]
        for _ in range(60):  # golden section
            p, q = high - (high - low) * 0.6180339887498949, low + (high - low) * 0.6180339887498949
            if sills(p)[0] < sills(q)[0]:
                high = q
            else:
                low = p
        a = (low + high) / 2
    return (a, *sills(a)[1:])


def once(xy, z):
    """Each place once, with the first of its values."""
    _, at = np.unique(xy, axis=0, return_index=True)
    at.sort()
    if len(at) < len(z):
        note("%d points lie on others. Of each place the first point counts." % (len(z) - len(at)))
    return xy[at], z[at]


@gives(2, out="out_surface_raster")
def Kriging(in_point_features, z_field, semiVariogram_props="SPHERICAL", cell_size=None, search_radius=None, out_variance_prediction_raster=None):
    from scipy.spatial import cKDTree
    m = model_of(semiVariogram_props)
    d, g, sr = features(in_point_features)
    if d.shape not in ("Point", "Multipoint"):
        raise ExecuteError("ERROR 000840: The input has to be points.")
    f = plan(g, cell_size, sr)
    xy, z = once(*heights_of(d, g, z_field))
    degree = DRIFTS.get(m.semivariogramType, 0)
    shape = SHAPES["LINEAR" if degree else m.semivariogramType]
    least = (1, 3, 6)[degree]
    if len(z) < least + 1:
        raise ExecuteError("ERROR 010151: Kriging needs %d points or more with a value." % (least + 1))
    # Small numbers round the middle keep the sums exact.
    middle, unit = xy.mean(0), max(np.ptp(xy, axis=0).max(), 1e-300)
    at = (xy - middle) / unit
    sample_, trend = np.arange(len(z)), z
    if len(z) > 10_000:
        sample_ = np.linspace(0, len(z) - 1, 10_000).astype(np.intp)
        note("The semivariogram is made from 10,000 of the %d points." % len(z))
    if degree:
        t = terms(at, degree)
        trend = z - t @ np.linalg.lstsq(t, z, rcond=None)[0]
    held = [m.majorRange, m.partialSill, m.nugget]
    if None in held:
        lag = m.lagSize or f.cx
        if not lag > 0:
            raise ExecuteError("ERROR 000800: The lag size has to be more than 0.")
        held = fitted(shape, *semivariances(xy[sample_], trend[sample_], lag), held)
    a, c, c0 = held
    if not a > 0 or c < 0 or c0 < 0:
        raise ExecuteError("ERROR 000800: The range has to be more than 0, the partial sill and the nugget 0 or more.")
    state.say(0, "Semivariogram: %s, major range %.6g, partial sill %.6g, nugget %.6g" % (m.semivariogramType.capitalize(), a, c, c0))
    flat = not c + c0 > 1e-12 * float((z ** 2).mean())
    if flat:  # every value is the same
        c, c0 = 1.0, 0.0
    gamma = lambda h: np.where(h > 0, c0 + c * shape(h / a), 0)
    r = radius_of(search_radius)
    fixed = isinstance(r, RadiusFixed)
    if fixed:
        near, many = float(r.distance or 5 * f.cx), int(r.minNumberOfPoints or 0)
    else:
        near, many = float(r.maxDistance or math.hypot(f.cols * f.cx, f.rows * f.cy)), int(r.numberOfPoints or 12)
    tree = cKDTree(xy)
    x, y = f.x + (np.arange(f.cols) + 0.5) * f.cx, f.top - (np.arange(f.rows) + 0.5) * f.cy
    out, unsure = np.full((2, f.rows, f.cols), np.nan)
    rows = max(1, 50_000 // f.cols)
    for s in range(0, f.rows, rows):
        where = np.stack([v.ravel() for v in np.meshgrid(x, y[s:s + rows])], 1)
        got = predicted(tree, xy, at, z, where, (where - middle) / unit, gamma, degree, least, near, many, fixed)
        out[s:s + rows], unsure[s:s + rows] = got[0].reshape(-1, f.cols), got[1].reshape(-1, f.cols) * (not flat)
    if blank(out_variance_prediction_raster) is not None:
        put(made(masked(unsure, f), f), out_variance_prediction_raster)
    return made(masked(out, f), f)


def predicted(tree, xy, at, z, where, placed, gamma, degree, least, near, many, fixed):
    """The value and its variance at places, each from the points round it."""
    n = len(z)
    value, unsure = np.full((2, len(where)), np.nan)
    k = min(n, max(many, int(tree.query_ball_point(where, near, return_length=True).max()) if fixed else 0))
    if not k:
        return value, unsure
    use = np.empty((len(where), k), np.int32)
    step = max(1, 4_000_000 // k)
    for s in range(0, len(where), step):
        d, i = tree.query(where[s:s + step], k=np.arange(1, k + 1))
        taken = d <= near * (1 + 1e-12)
        if fixed:
            taken |= np.arange(k) < many
        # The same points in the same order, so that cells with the same ones share a solution. n stands for none.
        use[s:s + step] = np.sort(np.where(taken, i, n), 1)
    sets, own = np.unique(use, axis=0, return_inverse=True)
    own = own.ravel()
    order = np.argsort(own, kind="stable")
    ends = np.cumsum(np.bincount(own, minlength=len(sets)))
    side = k + (1, 3, 6)[degree]
    batch = max(1, 6_000_000 // side ** 2)
    x, t, h = np.append(xy, [[0, 0]], 0), terms(np.append(at, [[0, 0]], 0), degree), np.append(z, 0)
    for s in range(0, len(sets), batch):
        i = sets[s:s + batch]
        there = i < n
        a = np.zeros((len(i), side, side))
        apart = np.hypot(x[i, 0][:, :, None] - x[i, 0][:, None], x[i, 1][:, :, None] - x[i, 1][:, None])
        a[:, :k, :k] = np.where(there[:, :, None] & there[:, None], gamma(apart), np.eye(k))
        a[:, :k, k:] = np.where(there[:, :, None], t[i], 0)
        a[:, k:, :k] = a[:, :k, k:].transpose(0, 2, 1)
        # Too few points, or all on one line, do not carry a trend.
        good = there.sum(1) >= least
        if degree:
            good[good] = np.linalg.matrix_rank(a[good][:, :k, k:], tol=1e-9) == least
        a[~good] = np.eye(side)
        first, last = ends[s - 1] if s else 0, ends[min(s + batch, len(sets)) - 1]
        # A solution for all cells of a set pays off where many share it.
        turned = np.linalg.inv(a) if last - first > 4 * len(i) else None
        many_ = max(1, (200_000 * side if turned is not None else 6_000_000) // side ** 2)
        for c0 in range(first, last, many_):
            cells_ = order[c0:min(c0 + many_, last)]
            j = own[cells_] - s
            b = np.empty((len(cells_), side))
            b[:, :k] = np.where(there[j], gamma(np.hypot(where[cells_, 0][:, None] - x[i[j], 0], where[cells_, 1][:, None] - x[i[j], 1])), 0)
            b[:, k:] = terms(placed[cells_], degree)
            w = np.einsum("cpq,cq->cp", turned[j], b) if turned is not None else np.linalg.solve(a[j], b[:, :, None])[:, :, 0]
            ok = good[j]
            value[cells_] = np.where(ok, (w[:, :k] * h[i[j]]).sum(1), np.nan)
            unsure[cells_] = np.where(ok, np.maximum((w * b).sum(1), 0), np.nan)
    return value, unsure
