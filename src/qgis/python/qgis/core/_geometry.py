"""Points, lines, polygons and QgsGeometry. Measuring and editing are worked out here; overlays, buffers and exact
relations are asked of the page's geometry engine (`bridge.geometry`, JSTS in the toolkit)."""
import json
import re
import struct
from math import acos, atan2, cos, degrees, fmod, hypot, inf, isnan, nan, pi, radians, sin, sqrt

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import QByteArray, QPointF, QRectF
from ._enums import Qgis, QgsWkbTypes

EPS = 4 * 2.220446049250313e-16  # what QGIS counts as equal


def _near(a, b, eps=EPS):
    return -eps <= a - b <= eps


# Coordinates are nested lists as in GeoJSON; each position is a tuple (x, y[, z][, m]).


def _d(a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    return sqrt(dx * dx + dy * dy)  # not hypot: the last bit decides exact vertex hits


def _along(a, b, d):
    n = _d(a, b)
    if _near(n, 0):
        return a
    k = d / n
    return tuple(p + (q - p) * k for p, q in zip(a, b))


def _length(pts):
    total = 0.0  # not sum(), which compensates rounding and so differs in the last digits
    for a, b in zip(pts, pts[1:]):
        total += _d(a, b)
    return total


def _signed_area(ring):
    if len(ring) < 3:
        return 0.0
    x0, y0 = ring[0][0], ring[0][1]
    total = 0.0
    for a, b in zip(ring, ring[1:]):
        total += (a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0)
    return total / 2


def _inside(p, ring):
    odd = False
    x, y = p[0], p[1]
    for a, b in zip(ring, ring[1:]):
        if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]:
            odd = not odd
    return odd


def _on_line(p, pts):
    for a, b in zip(pts, pts[1:]):
        if min(a[0], b[0]) <= p[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= p[1] <= max(a[1], b[1]) and (
                (b[0] - a[0]) * (p[1] - a[1]) == (b[1] - a[1]) * (p[0] - a[0])):
            return True
    return False


def _nearest(p, a, b):
    """The closest point of a segment, and its distance from `a`."""
    d = _d(a, b)
    if d == 0:
        return a, 0.0
    t = min(1, max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / d ** 2))
    return _along(a, b, t * d), t * d


def _line_angle(a, b):
    """Radians clockwise from north, 0..2 pi."""
    v = -atan2(b[1] - a[1], b[0] - a[0]) + pi / 2
    return v + 2 * pi if v < 0 else v


def _between(a, b):
    """The mean of two directions, on the side of the smaller turn."""
    turn = b - a if b >= a else b + 2 * pi - a
    v = a + turn / 2 if turn <= 2 * pi - turn else a - (2 * pi - turn) / 2
    return fmod(v, 2 * pi) if v >= 2 * pi else v + 2 * pi if v < 0 else v


def _vertex_angle(pts, i):
    n = len(pts)
    closed = n > 2 and pts[0][:2] == pts[-1][:2]
    if i in (0, n - 1) and closed:
        return _between(_line_angle(pts[-2], pts[-1]), _line_angle(pts[0], pts[1]))
    if i == 0:
        return _line_angle(pts[0], pts[1])
    if i == n - 1:
        return _line_angle(pts[-2], pts[-1])
    return _between(_line_angle(pts[i - 1], pts[i]), _line_angle(pts[i], pts[i + 1]))


def _substring(pts, start, end):
    end, start = max(start, end), max(start, 0)
    out, run = [], 0.0
    for a, b in zip(pts, pts[1:]):
        d = _d(a, b)
        if run <= start < run + d:
            out.append(_along(a, b, start - run))
        if out:
            if run + d > end:
                out.append(_along(a, b, end - run))
                return out
            out.append(b)
        run += d
        if run >= end:
            break
    if not out and _near(run, start):
        out = [pts[-1], pts[-1]]
    return out


def _merge(parts):
    """Joins parts end to end where exactly two meet, walking from the western-most (then southern-most) free end. The
    result keeps the direction most of its parts were drawn in."""
    parts = [[p for i, p in enumerate(q) if not i or p != q[i - 1]] for q in parts]
    ends = {}
    for i, p in enumerate(parts):
        for e in (p[0], p[-1]):
            ends.setdefault(e, []).append(i)
    left, out = set(range(len(parts))), []
    while left:
        free = sorted(e for e, ids in ends.items() if len(ids) != 2 and any(i in left for i in ids))
        at = free[0] if free else parts[min(left)][0]
        line, forward = [at], 0
        while True:
            nxt = [i for i in ends[at] if i in left]
            if not nxt:
                break
            i = nxt[0]
            left.discard(i)
            same = parts[i][0] == at
            line += (parts[i] if same else parts[i][::-1])[1:]
            forward += 1 if same else -1
            at = line[-1]
            if len(ends[at]) != 2:
                break
        out.append(line[::-1] if forward < 0 else line)
    return out


def _simplify(pts, tolerance):
    """Douglas-Peucker."""
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        far, at = tolerance, None
        for i in range(a + 1, b):
            d = _d(pts[i], _nearest(pts[i], pts[a], pts[b])[0])
            if d > far:
                far, at = d, i
        if at is not None:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def _hull(pts):
    pts = sorted({p[:2] for p in pts})
    if len(pts) < 3:
        return pts

    def half(points):
        out = []
        for p in points:
            while len(out) > 1 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (
                    p[0] - out[-2][0]) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]

    ring = half(pts) + half(pts[::-1])
    ring = [*ring, ring[0]][::-1]
    return ring


# Small value classes


class QgsPointXY(Checked):
    __slots__ = ('_x', '_y', '_none')

    def __init__(self, x=None, y=None):
        self._none = x is None
        if x is None:
            x = y = 0.0
        elif y is None:
            x, y = (x._p[0], x._p[1]) if isinstance(x, QgsPoint) else (x.x(), x.y())
        self._x, self._y = float(x), float(y)

    def x(self):
        return self._x

    def y(self):
        return self._y

    def setX(self, v):
        self._x, self._none = float(v), False

    def setY(self, v):
        self._y, self._none = float(v), False

    def set(self, x, y):
        self._x, self._y, self._none = float(x), float(y), False

    def isEmpty(self):
        return self._none

    def distance(self, *o):
        x, y = o if len(o) == 2 else (o[0].x(), o[0].y())
        return sqrt((self._x - x) ** 2 + (self._y - y) ** 2)

    def sqrDist(self, *o):
        x, y = o if len(o) == 2 else (o[0].x(), o[0].y())
        return (self._x - x) ** 2 + (self._y - y) ** 2

    distanceSquared = sqrDist

    def sqrDistToSegment(self, x1, y1, x2, y2, _=None, epsilon=1e-8):
        q = _nearest((self._x, self._y), (x1, y1), (x2, y2))[0]
        return self.sqrDist(*q), QgsPointXY(*q)

    def azimuth(self, o):
        return degrees(atan2(o.x() - self._x, o.y() - self._y))

    def project(self, distance, bearing):
        a = radians(bearing)
        return QgsPointXY(self._x + distance * sin(a), self._y + distance * cos(a))

    def compare(self, o, epsilon=EPS):
        return abs(self._x - o.x()) <= epsilon and abs(self._y - o.y()) <= epsilon

    def toString(self, digits=-1):
        return f'{self._x:.{digits}f},{self._y:.{digits}f}' if digits >= 0 else f'{_num(self._x)},{_num(self._y)}'

    def asWkt(self):
        return f'POINT({_num(self._x)} {_num(self._y)})'

    def toQPointF(self):
        return QPointF(self._x, self._y)

    def __getitem__(self, i):
        return (self._x, self._y)[i]

    def __len__(self):
        return 2

    def __iter__(self):
        return iter((self._x, self._y))

    def __eq__(self, o):
        return isinstance(o, QgsPointXY) and self._none == o._none and _near(self._x, o._x, 1e-8) and _near(
            self._y, o._y, 1e-8)

    def __hash__(self):
        return hash((self._x, self._y))

    def __add__(self, v):
        return QgsPointXY(self._x + v.x(), self._y + v.y())

    def __sub__(self, v):
        return QgsVector(self._x - v.x(), self._y - v.y()) if isinstance(v, QgsPointXY) else QgsPointXY(
            self._x - v.x(), self._y - v.y())

    def __mul__(self, k):
        return QgsPointXY(self._x * k, self._y * k)

    def __truediv__(self, k):
        return QgsPointXY(self._x / k, self._y / k)

    def __repr__(self):
        return f'<QgsPointXY: {self.asWkt()}>'


class QgsVector(Checked):
    def __init__(self, x=0, y=0):
        self._x, self._y = float(x), float(y)

    def x(self):
        return self._x

    def y(self):
        return self._y

    def length(self):
        return hypot(self._x, self._y)

    def normalized(self):
        n = self.length()
        if not n:
            raise ValueError('normal vector of null vector undefined')
        return QgsVector(self._x / n, self._y / n)

    def perpVector(self):
        return QgsVector(-self._y, self._x)

    def angle(self, *o):
        a = atan2(self._y, self._x)
        if o:
            return o[0].angle() - a
        return a + 2 * pi if a < 0 else a

    def rotateBy(self, a):
        n, v = self.length(), atan2(self._y, self._x) + a
        return QgsVector(n * cos(v), n * sin(v))

    def crossProduct(self, o):
        return self._x * o._y - self._y * o._x

    def __add__(self, o):
        return QgsVector(self._x + o._x, self._y + o._y)

    def __sub__(self, o):
        return QgsVector(self._x - o._x, self._y - o._y)

    def __mul__(self, k):
        return self._x * k._x + self._y * k._y if isinstance(k, QgsVector) else QgsVector(self._x * k, self._y * k)

    def __truediv__(self, k):
        return QgsVector(self._x / k, self._y / k)

    def __neg__(self):
        return QgsVector(-self._x, -self._y)

    def __eq__(self, o):
        return isinstance(o, QgsVector) and (self._x, self._y) == (o._x, o._y)

    def toString(self, digits=17):
        return f'Vector ({self._x:.{digits}g}, {self._y:.{digits}g})'


class QgsRectangle(Checked):
    def __init__(self, *a, normalize=True, **kw):
        a = [v for v in a if not isinstance(v, bool)] or [kw[k] for k in ('xMin', 'yMin', 'xMax', 'yMax') if k in kw]
        if not a:
            self._b, self._null = [inf, inf, -inf, -inf], True
            return
        if len(a) == 1:
            r = a[0]
            a = r._b if isinstance(r, QgsRectangle) else [r.x(), r.y(), r.x() + r.width(), r.y() + r.height()]
        elif len(a) == 2:
            a = [a[0].x(), a[0].y(), a[1].x(), a[1].y()]
        self._b = [float(v) for v in a]
        self._null = False
        if normalize and self._b[0] <= self._b[2] + inf:
            self.normalize() if not (len(a) == 4 and self._b == [inf, inf, -inf, -inf]) else None

    @staticmethod
    def fromCenterAndSize(c, w, h):
        return QgsRectangle(c.x() - w / 2, c.y() - h / 2, c.x() + w / 2, c.y() + h / 2)

    @staticmethod
    def fromWkt(text):
        return QgsGeometry.fromWkt(text).boundingBox()

    def normalize(self):
        b = self._b
        if not self.isNull():
            self._b = [min(b[0], b[2]), min(b[1], b[3]), max(b[0], b[2]), max(b[1], b[3])]

    def set(self, *a):
        self.__init__(*a)

    def setNull(self):
        self._b, self._null = [inf, inf, -inf, -inf], True

    setMinimal = setNull

    def xMinimum(self):
        return self._b[0]

    def yMinimum(self):
        return self._b[1]

    def xMaximum(self):
        return self._b[2]

    def yMaximum(self):
        return self._b[3]

    def _put(self, i, v):
        self._b[i], self._null = float(v), False

    def setXMinimum(self, v):
        self._put(0, v)

    def setYMinimum(self, v):
        self._put(1, v)

    def setXMaximum(self, v):
        self._put(2, v)

    def setYMaximum(self, v):
        self._put(3, v)

    def width(self):
        return self._b[2] - self._b[0]

    def height(self):
        return self._b[3] - self._b[1]

    def area(self):
        return self.width() * self.height()

    def perimeter(self):
        return 2 * (self.width() + self.height())

    def center(self):
        return QgsPointXY((self._b[0] + self._b[2]) / 2, (self._b[1] + self._b[3]) / 2)

    def isNull(self):
        return self._b == [inf, inf, -inf, -inf] or any(isnan(v) for v in self._b) or self._null

    def isEmpty(self):
        return self._b[2] <= self._b[0] or self._b[3] <= self._b[1]

    def isFinite(self):
        return not any(isnan(v) or v in (inf, -inf) for v in self._b)

    def scale(self, k, c=None):
        c = c or self.center()
        w, h = self.width() * k / 2, self.height() * k / 2
        self._b = [c.x() - w, c.y() - h, c.x() + w, c.y() + h]

    def scaled(self, k, c=None):
        r = QgsRectangle(self)
        r.scale(k, c)
        return r

    def grow(self, d):
        b = self._b
        self._b = [b[0] - d, b[1] - d, b[2] + d, b[3] + d]

    def buffered(self, d):
        r = QgsRectangle(self)
        r.grow(d)
        return r

    def include(self, p):
        self.combineExtentWith(p.x(), p.y())

    def combineExtentWith(self, *a):
        o = a[0]._b if len(a) == 1 else [a[0], a[1], a[0], a[1]] if len(a) == 2 else a
        if len(a) == 1 and a[0].isNull():
            return
        if self.isNull():
            self._b = [float(v) for v in o]
        else:
            b = self._b
            self._b = [min(b[0], o[0]), min(b[1], o[1]), max(b[2], o[2]), max(b[3], o[3])]
        self._null = False

    def intersect(self, o):
        r = QgsRectangle()
        if self.intersects(o):
            a, b = self._b, o._b
            r._b, r._null = [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])], False
        return r

    def intersects(self, o):
        a, b = self._b, o._b
        return not (b[0] > a[2] or b[2] < a[0] or b[1] > a[3] or b[3] < a[1])

    def contains(self, *o):
        a = self._b
        if len(o) == 2:
            x, y = o
        elif isinstance(o[0], QgsRectangle):
            b = o[0]._b
            return b[0] >= a[0] and b[2] <= a[2] and b[1] >= a[1] and b[3] <= a[3]
        else:
            x, y = o[0].x(), o[0].y()
        return a[0] <= x <= a[2] and a[1] <= y <= a[3]

    def distance(self, p):
        b = self._b
        return hypot(max(b[0] - p.x(), 0, p.x() - b[2]), max(b[1] - p.y(), 0, p.y() - b[3]))

    def invert(self):
        b = self._b
        self._b = [b[1], b[0], b[3], b[2]]

    def snappedToGrid(self, n):
        return QgsRectangle(*(round(v / n) * n for v in self._b))

    def toString(self, digits=16):
        if self.isNull():
            return 'Null'
        if self.isEmpty():
            return 'Empty'
        t = [f'{v:.{digits}f}' for v in self._b]
        return f'{t[0]},{t[1]} : {t[2]},{t[3]}'

    def asWktCoordinates(self):
        b = [_num(v) for v in self._b]
        return f'{b[0]} {b[1]}, {b[2]} {b[3]}'

    def asWktPolygon(self):
        a, b, c, d = (_num(v) for v in self._b)
        return f'Polygon (({a} {b}, {c} {b}, {c} {d}, {a} {d}, {a} {b}))'

    def asPolygon(self):
        a, b, c, d = (f'{v:.8f}' for v in self._b)
        return f'{a} {b}, {a} {d}, {c} {d}, {c} {b}, {a} {b}'

    def toRectF(self):
        return QRectF(self._b[0], self._b[1], self.width(), self.height())

    def __eq__(self, o):
        return isinstance(o, QgsRectangle) and (self.isNull() and o.isNull() or all(_near(a, b, 1e-8) for a, b in zip(
            self._b, o._b)))

    def __hash__(self):
        return hash(tuple(self._b))

    def __add__(self, v):
        b = self._b
        return QgsRectangle(b[0] + v.x(), b[1] + v.y(), b[2] + v.x(), b[3] + v.y())

    def __repr__(self):
        return '<QgsRectangle()>' if self.isNull() else f'<QgsRectangle: {self.asWktCoordinates()}>'


def _num(v, digits=17):
    """A number as QGIS writes it in WKT: the shortest text that reads back the same, or rounded to `digits`."""
    if digits < 17:
        t = f'{v:.{digits}f}'
        t = t.rstrip('0').rstrip('.') if '.' in t else t
        return '0' if t in ('-0', '') else t
    if isnan(v):
        return 'nan'
    if v == int(v) and abs(v) < 1e17:
        return str(int(v))
    t = f'{v:.17g}'
    return t


# Geometry classes

_NAMES = {1: 'Point', 2: 'LineString', 3: 'Polygon', 4: 'MultiPoint', 5: 'MultiLineString', 6: 'MultiPolygon',
          7: 'GeometryCollection', 8: 'CircularString', 9: 'CompoundCurve', 10: 'CurvePolygon', 11: 'MultiCurve',
          12: 'MultiSurface', 17: 'Triangle', 15: 'PolyhedralSurface', 16: 'TIN'}


def _flat(kind):
    return int(kind) & 0xff if int(kind) < 0 else int(kind) % 1000


def _has_z(kind):
    return int(kind) < 0 or int(kind) // 1000 in (1, 3)


def _has_m(kind):
    return int(kind) // 1000 in (2, 3)


def _walk(c):
    """Every position in nested coordinates."""
    if c and isinstance(c[0], (int, float)):
        yield c
    else:
        for part in c:
            yield from _walk(part)


def _map(c, fn):
    if isinstance(c, tuple):
        return fn(c)
    return [_map(p, fn) for p in c]


class QgsVertexId(Checked):
    def __init__(self, part=-1, ring=-1, vertex=-1, type=0):
        self.part, self.ring, self.vertex, self.type = part, ring, vertex, type

    def isValid(self):
        return self.part >= 0 and self.ring >= 0 and self.vertex >= 0


class QgsAbstractGeometry(Checked):
    """`_c`: coordinates nested as in GeoJSON. `_z`, `_m`: what follows x and y."""

    _flat = 0
    _c = ()

    def __init__(self):
        self._c, self._z, self._m = [], False, False

    def wkbType(self):
        return Qgis.WkbType((self._flat + (1000 if self._z else 0) + (2000 if self._m else 0)))

    def geometryType(self):
        return _NAMES[self._flat]

    def wktTypeStr(self):
        return self.geometryType() + (' ' if self._z or self._m else '') + ('Z' if self._z else '') + ('M' if self._m else '')

    def dimension(self):
        return {1: 0, 4: 0, 2: 1, 5: 1, 8: 1, 9: 1, 11: 1}.get(self._flat, 2)

    def is3D(self):
        return self._z

    def isMeasure(self):
        return self._m

    def isEmpty(self):
        return next(self._positions(), None) is None

    def _positions(self):
        return _walk(self._c)

    def clone(self):
        g = object.__new__(type(self))
        g.__dict__.update(self.__dict__)
        g._c = _map(self._c, lambda p: p)
        return g

    def createEmptyWithSameType(self):
        g = object.__new__(type(self))
        g.__dict__.update(_c=(nan, nan) if self._flat == 1 else [], _z=self._z, _m=self._m)
        return g

    def boundingBox(self):
        ps = list(self._positions())
        if not ps:
            return QgsRectangle()
        xs, ys = [p[0] for p in ps], [p[1] for p in ps]
        return QgsRectangle(min(xs), min(ys), max(xs), max(ys))

    def vertices(self):
        return iter([QgsPoint._of(p, self._z, self._m) for p in self._positions()])

    def nCoordinates(self):
        return sum(1 for _ in self._positions())

    def coordinateSequence(self):
        return [[[QgsPoint._of(p, self._z, self._m) for p in r] for r in part] for part in QgsGeometry(self.clone())._rings()]

    def partCount(self):
        return 1

    def ringCount(self, part=0):
        return 1

    def vertexCount(self, part=0, ring=0):
        return self.nCoordinates()

    def parts(self):
        return iter([self])

    def length(self):
        return 0.0

    def perimeter(self):
        return 0.0

    def area(self):
        return 0.0

    def centroid(self):
        return QgsGeometry(self.clone()).centroid().constGet()

    def segmentLength(self, *_):
        return 0.0

    def addZValue(self, z=0):
        if self._z:
            return False
        self._c = _map(self._c, lambda p: (p[0], p[1], float(z), *p[2:]))
        self._z = True
        return True

    def addMValue(self, m=0):
        if self._m:
            return False
        self._c = _map(self._c, lambda p: (*p, float(m)))
        self._m = True
        return True

    def dropZValue(self):
        if not self._z:
            return False
        self._c = _map(self._c, lambda p: (p[0], p[1], *p[3:]))
        self._z = False
        return True

    def dropMValue(self):
        if not self._m:
            return False
        self._c = _map(self._c, lambda p: p[:-1])
        self._m = False
        return True

    def convertTo(self, kind):
        for want, have, add, drop in ((_has_z(kind), self._z, self.addZValue, self.dropZValue),
                                      (_has_m(kind), self._m, self.addMValue, self.dropMValue)):
            if want != have:
                (add if want else drop)()
        return True

    def transform(self, ct, *_):
        self._c = QgsGeometry(self)._moved(ct)

    def swapXy(self):
        self._c = _map(self._c, lambda p: (p[1], p[0], *p[2:]))

    def asWkt(self, precision=17):
        if self.isEmpty():
            return self.wktTypeStr() + ' EMPTY'
        return self.wktTypeStr() + ' ' + self._body(self._c, precision)

    def _body(self, c, n):
        if isinstance(c, tuple):
            return '(' + ' '.join(_num(v, n) for v in c) + ')'
        if c and isinstance(c[0], tuple) and self._flat != 4:
            return '(' + ', '.join(' '.join(_num(v, n) for v in p) for p in c) + ')'
        return '(' + ', '.join(self._body(p, n) for p in c) + ')'

    def asWkb(self, *_):
        return QByteArray(_to_wkb(self))

    def asJson(self, precision=17):
        return json.dumps(self._json(precision), separators=(',', ':'), sort_keys=True)

    def _json(self, precision=17):
        r = (lambda v: round(v, precision)) if precision < 17 else (lambda v: v)
        n = 3 if self._z else 2
        kind = {8: 'LineString', 17: 'Polygon'}.get(self._flat, _NAMES[self._flat])

        def out(c):
            return [r(v) for v in c[:n]] if isinstance(c, tuple) else [out(p) for p in c]

        return {'type': kind, 'coordinates': out(self._c)}

    def isValid(self, *_):
        return QgsGeometry(self.clone()).isGeosValid(), ''

    def simplifiedTypeRef(self):
        return self

    def hasCurvedSegments(self):
        return self._flat in (8, 9, 10)

    def segmentize(self, *_):
        return self.clone()

    toCurveType = clone

    def boundary(self):
        g = QgsGeometry(self.clone())._boundary()
        return g.constGet().clone() if g._g else None

    def __eq__(self, o):
        return isinstance(o, QgsAbstractGeometry) and self.wkbType() == o.wkbType() and self._c == o._c

    __hash__ = object.__hash__

    def __repr__(self):
        t = self.asWkt()
        return f'<{type(self).__name__}: {t if len(t) < 1000 else t[:1000] + "..."}>'


class QgsPoint(QgsAbstractGeometry):
    _flat = 1

    def __init__(self, x=nan, y=nan, z=nan, m=nan, wkbType=None, **_):
        if hasattr(x, 'x'):
            p = x
            self._p = (*p._p,) if isinstance(p, QgsPoint) else (float(p.x()), float(p.y()))
            self._z, self._m = (p._z, p._m) if isinstance(p, QgsPoint) else (False, False)
            return
        kind = wkbType
        z = nan if z is None else z
        m = nan if m is None else m
        self._z = _has_z(kind) if kind else not isnan(z)
        self._m = _has_m(kind) if kind else not isnan(m)
        self._p = tuple(float(v) for v in (x, y, *([z] if self._z else []), *([m] if self._m else [])))

    @staticmethod
    def _of(p, z=False, m=False):
        g = object.__new__(QgsPoint)
        g.__dict__.update(_p=p, _z=z, _m=m)
        return g

    @property
    def _c(self):
        return self._p

    @_c.setter
    def _c(self, v):
        self._p = v or (nan, nan)

    def clone(self):
        return QgsPoint._of(self._p, self._z, self._m)

    def _positions(self):
        return iter(() if isnan(self._p[0]) or isnan(self._p[1]) else (self._p,))

    def x(self):
        return self._p[0]

    def y(self):
        return self._p[1]

    def z(self):
        return self._p[2] if self._z else nan

    def m(self):
        return self._p[-1] if self._m else nan

    def _put(self, i, v):
        self._p = (*self._p[:i], float(v), *self._p[i + 1:])

    def setX(self, v):
        self._put(0, v)

    def setY(self, v):
        self._put(1, v)

    def setZ(self, v):
        if self._z:
            self._put(2, v)

    def setM(self, v):
        if self._m:
            self._put(len(self._p) - 1, v)

    def distance(self, *o):
        return _d(self._p, o if len(o) == 2 else (o[0].x(), o[0].y()))

    def distanceSquared(self, *o):
        return self.distance(*o) ** 2

    def distance3D(self, *o):
        x, y, z = o if len(o) == 3 else (o[0].x(), o[0].y(), o[0].z())
        return sqrt((x - self._p[0]) ** 2 + (y - self._p[1]) ** 2 + (0 if isnan(z - self.z()) else z - self.z()) ** 2)

    def azimuth(self, o):
        return degrees(atan2(o.x() - self._p[0], o.y() - self._p[1]))

    def inclination(self, o):
        d = self.distance3D(o)
        return degrees(acos((o.z() - self.z()) / d)) if d else 90.0

    def project(self, distance, azimuth, inclination=90):
        a, i = radians(azimuth), radians(inclination)
        p = (self._p[0] + distance * sin(i) * sin(a), self._p[1] + distance * sin(i) * cos(a))
        z = self._z or inclination != 90
        return QgsPoint._of((*p, *([(self.z() if self._z else 0) + distance * cos(i)] if z else []), *(
            [self.m()] if self._m else [])), z, self._m)

    def toQPointF(self):
        return QPointF(*self._p[:2])

    def vertexAt(self, *_):
        return self.clone()

    def __getitem__(self, i):
        return self._p[i]

    def __add__(self, v):
        return QgsPoint._of((self._p[0] + v.x(), self._p[1] + v.y(), *self._p[2:]), self._z, self._m)

    def __sub__(self, v):
        if isinstance(v, QgsPoint):
            return QgsVector(self._p[0] - v.x(), self._p[1] - v.y())
        return QgsPoint._of((self._p[0] - v.x(), self._p[1] - v.y(), *self._p[2:]), self._z, self._m)


def _pos(p, z, m):
    """A position with the wanted dimensions, from any point."""
    a = getattr(p, 'z', None)
    zv = a() if a and z else nan
    b = getattr(p, 'm', None)
    mv = b() if b and m else nan
    return (float(p.x()), float(p.y()), *([0.0 if isnan(zv) and not a else zv] if z else []), *([mv] if m else []))


class QgsCurve(QgsAbstractGeometry):
    pass


class QgsLineString(QgsCurve):
    _flat = 2

    def __init__(self, *a):
        super().__init__()
        if not a:
            return
        if isinstance(a[0], QgsLineString):
            self.__dict__.update(a[0].clone().__dict__)
        elif isinstance(a[0], QgsLineSegment2D):
            self._c = [tuple(a[0].start()), tuple(a[0].end())]
        elif len(a) == 2 and hasattr(a[0], 'x'):
            self.setPoints(list(a))
        elif len(a) > 1 or a[0] and isinstance(a[0][0], (int, float)) and len(a) > 1:
            self._z, self._m = len(a) > 2 and bool(len(a[2])), len(a) > 3 and bool(len(a[3]))
            self._c = [tuple(map(float, p)) for p in zip(*[v for v in a[:4] if len(v)])]
        else:
            self.setPoints(a[0])

    def setPoints(self, points):
        points = [p if hasattr(p, 'x') else QgsPointXY(*p[:2]) if len(p) < 3 else QgsPoint(*p) for p in points]
        self._z = any(getattr(p, '_z', False) for p in points[:1])
        self._m = any(getattr(p, '_m', False) for p in points[:1])
        self._c = [_pos(p, self._z, self._m) for p in points]

    def points(self):
        return [QgsPoint._of(p, self._z, self._m) for p in self._c]

    def numPoints(self):
        return len(self._c)

    __len__ = numPoints

    def __bool__(self):
        return True

    def pointN(self, i):
        if not -len(self._c) <= i < len(self._c):
            raise IndexError(str(i))
        return QgsPoint._of(self._c[i], self._z, self._m)

    __getitem__ = pointN

    def vertexAt(self, v):
        return self.pointN(v.vertex if isinstance(v, QgsVertexId) else v)

    def xAt(self, i):
        return self._c[i][0]

    def yAt(self, i):
        return self._c[i][1]

    def zAt(self, i):
        return self._c[i][2] if self._z else nan

    def mAt(self, i):
        return self._c[i][-1] if self._m else nan

    def _set(self, i, k, v):
        p = self._c[i]
        self._c[i] = (*p[:k], float(v), *p[k + 1:])

    def setXAt(self, i, v):
        self._set(i, 0, v)

    def setYAt(self, i, v):
        self._set(i, 1, v)

    def setZAt(self, i, v):
        if self._z:
            self._set(i, 2, v)

    def setMAt(self, i, v):
        if self._m:
            self._set(i, len(self._c[i]) - 1, v)

    def startPoint(self):
        return self.pointN(0)

    def endPoint(self):
        return self.pointN(-1)

    def addVertex(self, p):
        if not self._c:
            self._z, self._m = getattr(p, '_z', False), getattr(p, '_m', False)
        self._c.append(_pos(p, self._z, self._m))

    def insertVertex(self, v, p):
        self._c.insert(v.vertex, _pos(p, self._z, self._m))
        return True

    def moveVertex(self, v, p):
        self._c[v.vertex] = _pos(p, self._z, self._m)
        return True

    def deleteVertex(self, v):
        del self._c[v.vertex]
        return True

    def append(self, o):
        more = o._c[1:] if self._c and o._c and self._c[-1] == o._c[0] else o._c
        self._c += list(more)

    def extend(self, before, after):
        if len(self._c) > 1:
            a, b = self._c[0], self._c[1]
            k = before / (_d(a, b) or 1)
            self._c[0] = (a[0] + (a[0] - b[0]) * k, a[1] + (a[1] - b[1]) * k, *a[2:])
            a, b = self._c[-1], self._c[-2]
            k = after / (_d(a, b) or 1)
            self._c[-1] = (a[0] + (a[0] - b[0]) * k, a[1] + (a[1] - b[1]) * k, *a[2:])

    def isClosed(self):
        return len(self._c) > 0 and self._c[0] == self._c[-1]

    isClosed2D = isClosed

    def isRing(self):
        return self.isClosed() and len(self._c) >= 4

    def close(self):
        if self._c and not self.isClosed():
            self._c.append(self._c[0])

    def length(self):
        return _length(self._c)

    def length3D(self):
        return sum(sqrt(sum((q - p) ** 2 for p, q in zip(a[:3], b[:3]))) for a, b in zip(self._c, self._c[1:]))

    def segmentLength(self, start):
        i = start.vertex
        return _d(self._c[i], self._c[i + 1]) if 0 <= i < len(self._c) - 1 else 0.0

    def reversed(self):
        g = self.clone()
        g._c.reverse()
        return g

    def interpolatePoint(self, d):
        c = _interpolate(self._c, d)
        return QgsPoint._of(c, self._z, self._m) if c else None

    def curveSubstring(self, start, end):
        g = self.clone()
        g._c = _substring(self._c, start, end)
        return g

    def vertexAngle(self, v):
        return _vertex_angle(self._c, v.vertex)

    def centroid(self):
        return QgsAbstractGeometry.centroid(self)

    def curveToLine(self, *_):
        return self.clone()

    def asQPolygonF(self):
        from ..PyQt.QtGui import QPolygonF

        return QPolygonF([QPointF(*p[:2]) for p in self._c])

    asQPolygon = asQPolygonF

    def splitCurveAtVertex(self, i):
        a, b = self.clone(), self.clone()
        a._c, b._c = a._c[:i + 1], b._c[i:]
        return a, b

    def sumUpArea(self):
        return _signed_area(self._c)

    def orientation(self):
        return Qgis.AngularDirection.CounterClockwise if _signed_area(self._c) > 0 else Qgis.AngularDirection.Clockwise

    def removeDuplicateNodes(self, epsilon=EPS, *_):
        out = [p for i, p in enumerate(self._c) if not i or _d(p, self._c[i - 1]) > epsilon]
        changed, self._c = len(out) != len(self._c), out
        return changed


class QgsCircularString(QgsLineString):
    """An arc through each three points. Kept as given; measured and drawn as short straight pieces."""

    _flat = 8

    @staticmethod
    def fromTwoPointsAndCenter(p1, p2, centre, shortest=True):
        r = centre.distance(p1)
        a, b = atan2(p1.y() - centre.y(), p1.x() - centre.x()), atan2(p2.y() - centre.y(), p2.x() - centre.x())
        turn = (b - a) % (2 * pi)
        if shortest and turn > pi or not shortest and turn < pi:
            turn -= 2 * pi
        m = a + turn / 2
        return QgsCircularString([p1, QgsPoint(centre.x() + r * cos(m), centre.y() + r * sin(m)), p2])

    def _straight(self, step=radians(1)):
        out = self._c[:1]
        for i in range(0, len(self._c) - 2, 2):
            a, m, b = self._c[i:i + 3]
            c = _centre(a, m, b)
            if c is None:
                out += [m, b]
                continue
            r = _d(a, c)
            a0, a1, a2 = (atan2(p[1] - c[1], p[0] - c[0]) for p in (a, m, b))
            ccw = (a1 - a0) % (2 * pi) < (a2 - a0) % (2 * pi) or a[:2] == b[:2]
            turn = 2 * pi if a[:2] == b[:2] else (a2 - a0) % (2 * pi) if ccw else -((a0 - a2) % (2 * pi))
            n = max(2, int(abs(turn) / step + 0.5))
            out += [(c[0] + r * cos(a0 + turn * k / n), c[1] + r * sin(a0 + turn * k / n), *(
                p + (q - p) * k / n for p, q in zip(a[2:], b[2:]))) for k in range(1, n)] + [b]
        return out

    def curveToLine(self, tolerance=radians(1), *_):
        g = QgsLineString()
        g._z, g._m, g._c = self._z, self._m, self._straight(tolerance or radians(1))
        return g

    segmentize = curveToLine

    def length(self):
        return _length(self._straight(radians(0.05)))

    def _json(self, precision=17):
        return self.curveToLine()._json(precision)


def _centre(a, b, c):
    d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
    if a[:2] == c[:2]:
        return (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    if not d:
        return None
    s = [p[0] ** 2 + p[1] ** 2 for p in (a, b, c)]
    return ((s[0] * (b[1] - c[1]) + s[1] * (c[1] - a[1]) + s[2] * (a[1] - b[1])) / d,
            (s[0] * (c[0] - b[0]) + s[1] * (a[0] - c[0]) + s[2] * (b[0] - a[0])) / d)


class QgsLineSegment2D(Checked):
    def __init__(self, a, b):
        self._a, self._b = QgsPointXY(a), QgsPointXY(b)

    def start(self):
        return self._a

    def end(self):
        return self._b

    def length(self):
        return self._a.distance(self._b)


class QgsCurvePolygon(QgsAbstractGeometry):
    _flat = 10

    def __init__(self, exterior=None, interiors=()):
        super().__init__()
        if isinstance(exterior, QgsCurvePolygon):
            self.__dict__.update(exterior.clone().__dict__)
        elif exterior is not None:
            self.setExteriorRing(exterior)
            for r in interiors or ():
                self.addInteriorRing(r)

    def _ring(self, i):
        g = QgsLineString()
        g._z, g._m, g._c = self._z, self._m, self._c[i]
        return g

    @staticmethod
    def _closed(ring, z, m):
        ring = ring.curveToLine() if isinstance(ring, QgsCircularString) else ring
        g = ring.clone()
        g.convertTo((1000 if z else 0) + (2000 if m else 0) + 2)
        g.close()
        return g._c

    def setExteriorRing(self, ring):
        self._z, self._m = ring._z, ring._m
        self._c = [self._closed(ring, ring._z, ring._m), *self._c[1:]]

    def exteriorRing(self):
        return self._ring(0) if self._c else None

    def interiorRing(self, i):
        return self._ring(i + 1) if 0 <= i < len(self._c) - 1 else None

    def numInteriorRings(self):
        return max(len(self._c) - 1, 0)

    def ringCount(self, part=0):
        return len(self._c)

    def vertexCount(self, part=0, ring=0):
        return len(self._c[ring])

    def addInteriorRing(self, ring):
        self._c.append(self._closed(ring, self._z, self._m))

    def setInteriorRings(self, rings):
        self._c = self._c[:1]
        for r in rings:
            self.addInteriorRing(r)

    def removeInteriorRing(self, i):
        if not 0 <= i < self.numInteriorRings():
            return False
        del self._c[i + 1]
        return True

    def removeInteriorRings(self, smallest=-1):
        self._c = self._c[:1] + [r for r in self._c[1:] if smallest > 0 and abs(_signed_area(r)) >= smallest]

    def area(self):
        return max(abs(_signed_area(self._c[0])) - sum(abs(_signed_area(r)) for r in self._c[1:]), 0.0) if self._c else 0.0

    def perimeter(self):
        return sum(_length(r) for r in self._c)

    def vertexAt(self, v):
        return QgsPoint._of(self._c[v.ring][v.vertex], self._z, self._m)

    def forceRHR(self):
        self._c = [r if (_signed_area(r) < 0) == (not i) else r[::-1] for i, r in enumerate(self._c)]

    forceClockwise = forceRHR

    def forceCounterClockwise(self):
        self._c = [r if (_signed_area(r) > 0) == (not i) else r[::-1] for i, r in enumerate(self._c)]

    def surfaceToPolygon(self):
        return self.toPolygon()

    def toPolygon(self, *_):
        g = QgsPolygon()
        g._z, g._m, g._c = self._z, self._m, _map(self._c, lambda p: p)
        return g


class QgsPolygon(QgsCurvePolygon):
    _flat = 3


class QgsTriangle(QgsPolygon):
    _flat = 17

    def __init__(self, *a):
        super().__init__(QgsLineString([QgsPoint(p) for p in a]) if len(a) == 3 else a[0] if a else None)


class QgsGeometryCollection(QgsAbstractGeometry):
    _flat, _one = 7, None

    def __init__(self, other=None):
        super().__init__()
        if other is not None:
            self.__dict__.update(other.clone().__dict__)

    def _wrap(self, c):
        g = object.__new__(self._one)
        g.__dict__.update(_z=self._z, _m=self._m)
        g._c = c
        return g

    def geometryN(self, i):
        return self._wrap(self._c[i])

    def __getitem__(self, i):
        if not -len(self._c) <= i < len(self._c):
            raise IndexError(str(i))
        return self.geometryN(i)

    def numGeometries(self):
        return len(self._c)

    partCount = __len__ = numGeometries

    def __bool__(self):
        return True

    def __iter__(self):
        return iter([self.geometryN(i) for i in range(len(self._c))])

    parts = __iter__

    def addGeometry(self, g):
        if g is None:
            return False
        if self._one and not isinstance(g, self._one):
            return False
        if not self._c:
            self._z, self._m = g._z, g._m
        g = g.clone()
        g.convertTo((1000 if self._z else 0) + (2000 if self._m else 0))
        self._c.append(g._c)
        return True

    def addGeometries(self, gs):
        return all([self.addGeometry(g) for g in gs])

    def insertGeometry(self, g, i):
        self.addGeometry(g)
        self._c.insert(i, self._c.pop())
        return True

    def removeGeometry(self, i):
        if not 0 <= i < len(self._c):
            return False
        del self._c[i]
        return True

    def ringCount(self, part=0):
        return self.geometryN(part).ringCount()

    def vertexCount(self, part=0, ring=0):
        return self.geometryN(part).vertexCount(0, ring)

    def vertexAt(self, v):
        return self.geometryN(v.part).vertexAt(v)

    def length(self):
        return sum(g.length() for g in self)

    def area(self):
        return sum(g.area() for g in self)

    def perimeter(self):
        return sum(g.perimeter() for g in self)


class QgsMultiPoint(QgsGeometryCollection):
    _flat, _one = 4, QgsPoint

    def pointN(self, i):
        return self.geometryN(i)


class QgsMultiCurve(QgsGeometryCollection):
    _flat, _one = 11, QgsLineString

    def curveN(self, i):
        return self.geometryN(i)


class QgsMultiLineString(QgsMultiCurve):
    _flat = 5

    lineStringN = QgsGeometryCollection.geometryN


class QgsMultiSurface(QgsGeometryCollection):
    _flat, _one = 12, QgsPolygon

    def surfaceN(self, i):
        return self.geometryN(i)


class QgsMultiPolygon(QgsMultiSurface):
    _flat = 6

    polygonN = QgsGeometryCollection.geometryN


class _Mixed(QgsGeometryCollection):
    """A collection of different kinds: `_c` holds the geometries themselves."""

    def __init__(self, other=None):
        self._list = [g.clone() for g in other._list] if other is not None else []
        self._z, self._m = (other._z, other._m) if other is not None else (False, False)

    @property
    def _c(self):
        return [g._c for g in self._list]

    @_c.setter
    def _c(self, v):
        for g, c in zip(self._list, v):
            g._c = c

    def _positions(self):
        for g in self._list:
            yield from g._positions()

    def geometryN(self, i):
        return self._list[i]

    def numGeometries(self):
        return len(self._list)

    partCount = __len__ = numGeometries

    def __iter__(self):
        return iter(self._list)

    parts = __iter__

    def addGeometry(self, g):
        if not self._list:
            self._z, self._m = g._z, g._m
        self._list.append(g.clone())
        return True

    def removeGeometry(self, i):
        del self._list[i]
        return True

    def clone(self):
        return QgsGeometryCollection(self)

    def createEmptyWithSameType(self):
        return QgsGeometryCollection()

    def addZValue(self, z=0):
        self._z = True
        return all([g.addZValue(z) for g in self._list])

    def dropZValue(self):
        self._z = False
        return all([g.dropZValue() for g in self._list])

    def addMValue(self, m=0):
        self._m = True
        return all([g.addMValue(m) for g in self._list])

    def dropMValue(self):
        self._m = False
        return all([g.dropMValue() for g in self._list])

    def asWkt(self, precision=17):
        if not self._list:
            return self.wktTypeStr() + ' EMPTY'
        return self.wktTypeStr() + ' (' + ','.join(g.asWkt(precision) for g in self._list) + ')'

    def _json(self, precision=17):
        return {'type': 'GeometryCollection', 'geometries': [g._json(precision) for g in self._list]}


_collection = QgsGeometryCollection
QgsGeometryCollection = type('QgsGeometryCollection', (_Mixed,), {'_flat': 7, '__module__': __name__})
QgsCompoundCurve = type('QgsCompoundCurve', (QgsLineString,), {'__module__': __name__})
_CLASS = {1: QgsPoint, 2: QgsLineString, 3: QgsPolygon, 4: QgsMultiPoint, 5: QgsMultiLineString, 6: QgsMultiPolygon,
          7: QgsGeometryCollection, 8: QgsCircularString, 9: QgsCompoundCurve, 10: QgsCurvePolygon, 11: QgsMultiCurve,
          12: QgsMultiSurface, 17: QgsTriangle, 15: QgsMultiPolygon, 16: QgsMultiPolygon}


def _make(flat, coords, z=False, m=False):
    g = object.__new__(_CLASS[flat])
    g.__dict__.update(_z=z, _m=m)
    g._c = coords
    return g


# Reading and writing


def _from_json(j):
    if j is None:
        return None
    if j['type'] == 'GeometryCollection':
        g = QgsGeometryCollection()
        for part in j['geometries']:
            g.addGeometry(_from_json(part))
        return g
    flat = next(k for k, v in _NAMES.items() if v == j['type'])
    deep = {1: 0, 2: 1, 3: 2, 4: 1, 5: 2, 6: 3}[flat]
    first = j['coordinates']
    for _ in range(deep):
        first = first[0] if first else None
        if first is None:
            break
    z = bool(first) and len(first) > 2

    def read(c, n):
        if n:
            return [read(p, n - 1) for p in c]
        return (float(c[0]), float(c[1]), float(c[2]) if len(c) > 2 else 0.0) if z else (float(c[0]), float(c[1]))

    if deep == 0 and not j['coordinates']:
        return _make(1, (nan, nan))
    return _make(flat, read(j['coordinates'], deep), z)


def _to_wkb(g):
    kind = int(g.wkbType())
    head = struct.pack('<BI', 1, kind)
    pack = lambda pts: b''.join(struct.pack(f'<{len(p)}d', *p) for p in pts)  # noqa: E731
    if g._flat == 1:
        return head + pack([g._p])
    if g._flat in (2, 8, 9):
        return head + struct.pack('<I', len(g._c)) + pack(g._c)
    if g._flat in (3, 10, 17):
        return head + struct.pack('<I', len(g._c)) + b''.join(struct.pack('<I', len(r)) + pack(r) for r in g._c)
    return head + struct.pack('<I', len(g)) + b''.join(_to_wkb(p) for p in g)


def _from_wkb(data):
    at = 0

    def read():
        nonlocal at
        end = '<' if data[at] else '>'
        kind, = struct.unpack_from(end + 'I', data, at + 1)
        at += 5
        srid, high = kind & 0x20000000, kind & 0xC0000000
        kind &= 0x1FFFFFFF
        z, m = bool(high & 0x80000000) or kind // 1000 in (1, 3), bool(high & 0x40000000) or kind // 1000 in (2, 3)
        flat, n = kind % 1000, 2 + z + m
        if srid:
            at += 4

        def count():
            nonlocal at
            v, = struct.unpack_from(end + 'I', data, at)
            at += 4
            return v

        def points(k):
            nonlocal at
            v = struct.unpack_from(f'{end}{k * n}d', data, at)
            at += 8 * k * n
            return [v[i:i + n] for i in range(0, k * n, n)]

        if flat == 1:
            return _make(1, points(1)[0], z, m)
        if flat in (2, 8):
            return _make(flat, points(count()), z, m)
        if flat in (3, 17):
            return _make(flat, [points(count()) for _ in range(count())], z, m)
        parts = [read() for _ in range(count())]
        if flat == 7:
            g = QgsGeometryCollection()
            for p in parts:
                g.addGeometry(p)
            g._z, g._m = z, m
            return g
        if flat == 9:
            pts = []
            for p in parts:
                p = p.curveToLine()
                pts += p._c[1:] if pts else p._c
            return _make(2, pts, z, m)
        if flat == 10:
            return _make(3, [p.curveToLine()._c for p in parts], z, m)
        flat = {11: 5, 12: 6, 15: 6, 16: 6}.get(flat, flat)
        return _make(flat, [p.curveToLine()._c if isinstance(p, QgsLineString) else p._c for p in parts], z, m)

    return read()


_WKT = re.compile(r'\s*([A-Za-z]+|[(),]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|\S)')


def _from_wkt(text):
    toks, at = _WKT.findall(text), 0
    names = {v.upper(): k for k, v in _NAMES.items()}

    def peek():
        return toks[at] if at < len(toks) else ''

    def take(want=None):
        nonlocal at
        t = peek()
        if not t or want and t != want:
            raise ValueError(f'Expected {want or "more"} in WKT, found {t or "the end"}')
        at += 1
        return t

    def position():
        out = []
        while peek() not in (',', ')', ''):
            t = take()
            out.append(nan if t.lower() == 'nan' else float(t))
        if len(out) < 2:
            raise ValueError('A position needs x and y')
        return tuple(out)

    def group(read):
        take('(')
        out = [read()]
        while peek() == ',':
            take()
            out.append(read())
        take(')')
        return out

    def loose():
        return group(position)[0] if peek() == '(' else position()

    def line():
        return group(position)

    def polygon():
        return group(line)

    def one():
        word, z, m = take().upper(), False, False
        for end in ('ZM', 'Z', 'M'):
            if word not in names and word.endswith(end) and word[:-len(end)] in names:
                word, z, m = word[:-len(end)], 'Z' in end, 'M' in end
        if word not in names:
            raise ValueError(f'Unknown geometry type {word}')
        flat = names[word]
        if peek().upper() in ('Z', 'M', 'ZM'):
            t = take().upper()
            z, m = 'Z' in t, 'M' in t
        if peek().upper() == 'EMPTY':
            take()
            return _make(flat, (nan, nan) if flat == 1 else [], z, m)
        if flat == 7:
            g = QgsGeometryCollection()
            for p in group(one):
                g.addGeometry(p)
            return g
        if flat in (9, 10, 11, 12):
            kind = {9: 2, 10: 3, 11: 5, 12: 6}[flat]

            def part():
                if peek() == '(':
                    return (polygon if flat == 12 else line)()
                return (lambda g: g.curveToLine()._c if isinstance(g, QgsLineString) else g._c)(one())

            c = group(part)
            if flat == 9:
                c = [p for i, q in enumerate(c) for p in (q[1:] if i else q)]
        else:
            kind = flat
            c = {1: loose, 2: line, 8: line, 3: polygon, 17: polygon, 4: lambda: group(loose), 5: polygon,
                 6: lambda: group(polygon)}[flat]()
        if kind == 1:
            c = tuple(c)
        n = len(next(_walk(c), ()))
        if not z and not m and n > 2:
            z, m = True, n > 3
        if n != 2 + z + m:
            raise ValueError('Positions do not match the dimensions named')
        return _make(kind, c, z, m)

    g = one()
    if at < len(toks):
        raise ValueError(f'Unexpected {peek()} after the geometry')
    return g


def _interpolate(pts, distance):
    if distance < 0 or not pts:
        return None
    if _near(distance, 0):
        return pts[0]
    eps, run = EPS * distance, 0.0
    for a, b in zip(pts, pts[1:]):
        d = _d(a, b)
        if distance < run + d or _near(distance, run + d, eps):
            return _along(a, b, min(distance - run, d))
        run += d
    return None


# QgsGeometry


def _need(op, a, b=None, *more):
    """Asks the page's geometry engine. Heights are not carried through it."""
    if _host.bridge is None or not getattr(_host.bridge, 'geometry', None):
        _host.absent(f'QgsGeometry.{op}', 'no geometry engine is connected')
    from pyodide.ffi import JsException

    try:
        out = _host.bridge.geometry(op, a._flat_json(), b._flat_json() if b is not None else None, *more)
    except JsException as e:
        g = QgsGeometry()
        g._error = str(e).removeprefix('Error: ')
        return g if op not in _QUESTIONS else False
    if op in _QUESTIONS:
        return out
    return QgsGeometry(_from_json(json.loads(out))) if out else QgsGeometry()


_QUESTIONS = {'intersects', 'contains', 'within', 'touches', 'crosses', 'overlaps', 'disjoint', 'equals', 'covers', 'isValid',
              'isSimple', 'hausdorffDistance', 'relate', 'why'}


class QgsGeometry(Checked):
    def __init__(self, g=None):
        self._error, self._cache, self._lent = '', None, False
        if isinstance(g, QgsGeometry):
            self._g, self._cache = g._lend(), g._cache
            self._lent = self._g is not None
        else:
            self._g = g.clone() if isinstance(g, QgsPoint) else g

    # Copies share their coordinate lists until one of them is changed in place

    def _lend(self):
        if self._g is None:
            return None
        self._lent = True
        if isinstance(self._g, (_Mixed, QgsPoint)):
            return self._g.clone()
        g = object.__new__(type(self._g))
        g.__dict__.update(self._g.__dict__)
        return g

    def _own(self):
        if self._lent and self._g is not None:
            self._g = self._g.clone()
        self._lent, self._cache = False, None
        return self._g

    # Making one

    @staticmethod
    def fromPointXY(p):
        return QgsGeometry(QgsPoint._of((float(p.x()), float(p.y()))))

    @staticmethod
    def _flat_points(pts):
        return [(float(p[0]), float(p[1])) if isinstance(p, (tuple, list)) else (float(p.x()), float(p.y())) for p in pts]

    @staticmethod
    def fromPolylineXY(pts):
        return QgsGeometry(_make(2, QgsGeometry._flat_points(pts)))

    @staticmethod
    def fromPolyline(pts):
        return QgsGeometry(QgsLineString(pts))

    @staticmethod
    def fromPolygonXY(rings):
        return QgsGeometry(_make(3, QgsGeometry._closed(rings)))

    @staticmethod
    def _closed(rings):
        out = []
        for r in rings:
            r = QgsGeometry._flat_points(r)
            out.append(r + [r[0]] if r and r[0] != r[-1] else r)
        return out

    @staticmethod
    def fromMultiPointXY(pts):
        return QgsGeometry(_make(4, QgsGeometry._flat_points(pts)))

    @staticmethod
    def fromMultiPolylineXY(lines):
        return QgsGeometry(_make(5, [QgsGeometry._flat_points(p) for p in lines]))

    @staticmethod
    def fromMultiPolygonXY(polygons):
        return QgsGeometry(_make(6, [QgsGeometry._closed(p) for p in polygons]))

    @staticmethod
    def fromRect(r):
        a, b, c, d = r._b
        return QgsGeometry() if r.isNull() else QgsGeometry(_make(3, [[(a, b), (c, b), (c, d), (a, d), (a, b)]]))

    @staticmethod
    def fromWkt(text):
        try:
            return QgsGeometry(_from_wkt(text))
        except (ValueError, KeyError, IndexError):
            return QgsGeometry()

    def fromWkb(self, data):
        self._set(_from_wkb(bytes(data)))

    @staticmethod
    def fromQPointF(p):
        return QgsGeometry.fromPointXY(p)

    @staticmethod
    def fromQPolygonF(p):
        return QgsGeometry.fromPolygonXY([p]) if p[0] == p[-1] else QgsGeometry.fromPolylineXY(p)

    @staticmethod
    def collectGeometry(gs):
        parts = [p for g in gs if g._g is not None for p in g._g.parts()]
        kinds = {p._flat for p in parts}
        if not parts:
            return QgsGeometry()
        if len(kinds) == 1 and next(iter(kinds)) in (1, 2, 3):
            z, m = parts[0]._z, parts[0]._m
            return QgsGeometry(_make(parts[0]._flat + 3, [p._c for p in parts], z, m))
        g = QgsGeometryCollection()
        for p in parts:
            g.addGeometry(p)
        return QgsGeometry(g)

    @staticmethod
    def unaryUnion(gs, *_):
        gs = [g for g in gs if g._g is not None and not g.isEmpty()]
        return _need('unaryUnion', QgsGeometry.collectGeometry(gs)) if gs else QgsGeometry()

    @staticmethod
    def polygonize(gs):
        return _need('polygonize', QgsGeometry.collectGeometry(gs))

    @staticmethod
    def createWedgeBuffer(centre, azimuth, width, outer, inner=0):
        n = max(8, int(width / 2))
        turn = [radians(azimuth - width / 2 + width * i / n) for i in range(n + 1)]
        at = lambda r, a: (centre.x() + r * sin(a), centre.y() + r * cos(a))  # noqa: E731
        ring = [at(outer, a) for a in turn] + ([at(inner, a) for a in reversed(turn)] if inner else [(centre.x(), centre.y())])
        return QgsGeometry(_make(3, [ring + [ring[0]]]))

    # What it is

    def _set(self, g):
        self._g, self._cache, self._error = g, None, ''

    def constGet(self):
        return self._g

    def get(self):
        return self._own()

    geometry = constGet

    def set(self, g):
        self._set(g)

    def isNull(self):
        return self._g is None

    def isEmpty(self):
        return self._g is None or self._g.isEmpty()

    def __bool__(self):
        return self._g is not None

    def wkbType(self):
        return self._g.wkbType() if self._g is not None else Qgis.WkbType.Unknown

    def type(self):
        return QgsWkbTypes.geometryType(self.wkbType())

    def isMultipart(self):
        return self._g is not None and self._g._flat in (4, 5, 6, 7, 11, 12)

    def lastError(self):
        return self._error

    def equals(self, g):
        return self._g is not None and g._g is not None and self._g == g._g

    __eq__ = lambda self, o: isinstance(o, QgsGeometry) and (self._g is o._g is None or self.equals(o))  # noqa: E731
    __hash__ = object.__hash__

    def isGeosEqual(self, g):
        return self._ask('equals', g)

    def isGeosValid(self, *_):
        return bool(self._g is not None and not self.isEmpty() and _need('isValid', self))

    def isSimple(self):
        return bool(self._g is not None and _need('isSimple', self))

    def validateGeometry(self, *_):
        why = _need('why', self)
        return [QgsGeometry.Error(*w) for w in json.loads(why)] if why else []

    class Error(Checked):
        def __init__(self, what='', x=None, y=None):
            self._w, self._at = what, QgsPointXY(x, y) if x is not None else None

        def what(self):
            return self._w

        def where(self):
            return self._at or QgsPointXY()

        def hasWhere(self):
            return self._at is not None

    # Reading the coordinates

    def _rings(self):
        """Coordinates as parts of rings of positions."""
        g = self._g
        if g is None:
            return []
        return [{1: lambda p: [[p._p]], 2: lambda p: [p._c]}.get(1 if p._flat == 1 else 2 if isinstance(p, QgsLineString) else 3,
                                                                lambda p: p._c)(p) for p in g.parts()]

    def _lines(self):
        """Every line and ring."""
        return [r for part in self._rings() for r in part if len(r) > 1]

    def _wrong(self, want):
        name = self._g.wktTypeStr().split()[0] if self._g is not None else 'Null'
        if self._g is None:
            raise ValueError(f'Null geometry cannot be converted to a {want}.')
        raise TypeError(f'{name} geometry cannot be converted to a {want}. Only {_ONLY[want]} types are permitted.')

    def asPoint(self):
        if self._g is None or self._g._flat not in (1, 4) or self._g._flat == 4 and len(self._g) != 1:
            self._wrong('point')
        p = self._g._p if self._g._flat == 1 else self._g._c[0]
        return QgsPointXY() if isnan(p[0]) else QgsPointXY(p[0], p[1])

    def asPolyline(self):
        g = self._g
        if g is not None and g._flat in (5, 11) and len(g) == 1:
            g = g.geometryN(0)
        if not isinstance(g, QgsLineString):
            self._wrong('polyline')
        return [QgsPointXY(p[0], p[1]) for p in g.curveToLine()._c]

    def asPolygon(self):
        g = self._g
        if g is not None and g._flat in (6, 12) and len(g) == 1:
            g = g.geometryN(0)
        if not isinstance(g, QgsCurvePolygon):
            self._wrong('polygon')
        return [[QgsPointXY(p[0], p[1]) for p in r] for r in g._c]

    def asMultiPoint(self):
        if self._g is None or self._g._flat not in (1, 4):
            self._wrong('multipoint')
        return [QgsPointXY(p[0], p[1]) for p in self._g._positions()]

    def asMultiPolyline(self):
        if self._g is None or self._g._flat not in (2, 5, 8, 9, 11):
            self._wrong('multilinestring')
        return [[QgsPointXY(p[0], p[1]) for p in g.curveToLine()._c] for g in self._g.parts()]

    def asMultiPolygon(self):
        if self._g is None or self._g._flat not in (3, 6, 10, 12, 17):
            self._wrong('multipolygon')
        return [[[QgsPointXY(p[0], p[1]) for p in r] for r in g._c] for g in self._g.parts()]

    def asGeometryCollection(self):
        return [QgsGeometry(p.clone()) for p in self._g.parts()] if self._g is not None else []

    def parts(self):
        return self._g.parts() if self._g is not None else iter(())

    constParts = parts

    def vertices(self):
        return self._g.vertices() if self._g is not None else iter(())

    def _index(self):
        """Flat vertex numbers, rings and parts one after another."""
        return [(a, b, c) for a, part in enumerate(self._rings()) for b, r in enumerate(part) for c in range(len(r))]

    def vertexAt(self, i):
        ps = list(self._g._positions()) if self._g is not None else []
        return QgsPoint._of(ps[i], self._g._z, self._g._m) if 0 <= i < len(ps) else QgsPoint()

    def vertexIdFromVertexNr(self, i):
        ids = self._index()
        return (True, QgsVertexId(*ids[i])) if 0 <= i < len(ids) else (False, QgsVertexId())

    def vertexNrFromVertexId(self, v):
        ids = self._index()
        return ids.index((v.part, v.ring, v.vertex)) if (v.part, v.ring, v.vertex) in ids else -1

    def adjacentVertices(self, i):
        ids = self._index()
        a, b, c = ids[i]
        first = i - c
        last = first + sum(1 for x in ids if x[:2] == (a, b)) - 1
        if self.type() == 2:
            return (last - 1 if i == first else i - 1), (first + 1 if i == last else i + 1)
        return (i - 1 if i > first else -1), (i + 1 if i < last else -1)

    def _ring_at(self, i):
        a, b, c = self._index()[i]
        return self._rings_rw()[a][b], c

    def _rings_rw(self):
        g = self._own()
        if g._flat == 1 or g._flat == 4:
            return [[[p]] for p in g._positions()]
        if isinstance(g, QgsLineString):
            return [[g._c]]
        if isinstance(g, QgsCurvePolygon):
            return [g._c]
        return [[c] for c in g._c] if g._flat in (5, 11) else g._c

    def moveVertex(self, *a):
        i = a[-1]
        if self._g is None or not 0 <= i < self._g.nCoordinates():
            return False
        p = (float(a[0]), float(a[1])) if len(a) == 3 else (a[0].x(), a[0].y())
        self._cache = None
        if self._g._flat == 1:
            self._g._p = (*p, *self._g._p[2:])
            return True
        if self._g._flat == 4:
            self._own()._c[i] = (*p, *self._g._c[i][2:])
            return True
        ring, k = self._ring_at(i)
        ring[k] = (*p, *ring[k][2:])
        if self.type() == 2 and k in (0, len(ring) - 1):
            ring[0] = ring[-1] = ring[k]
        return True

    def insertVertex(self, *a):
        i = a[-1]
        p = (float(a[0]), float(a[1])) if len(a) == 3 else (a[0].x(), a[0].y())
        n = self._g.nCoordinates()
        if not 0 <= i <= n or self.type() == 0:
            return False
        ring, k = self._ring_at(min(i, n - 1))
        k += i == n
        ring.insert(k, (*p, *ring[min(k, len(ring) - 1)][2:]))
        if self.type() == 2 and k == 0:
            ring[-1] = ring[0]
        self._cache = None
        return True

    def deleteVertex(self, i):
        if self._g is None or not 0 <= i < self._g.nCoordinates() or self._g._flat == 1:
            return False
        self._cache = None
        if self._g._flat == 4:
            del self._own()._c[i]
            return True
        ring, k = self._ring_at(i)
        if len(ring) <= (4 if self.type() == 2 else 2):
            return False
        del ring[k]
        if self.type() == 2:
            if k == 0:
                ring[-1] = ring[0]
            elif k == len(ring):
                ring[0] = ring[-1]
        return True

    def boundingBox(self):
        if self._cache is None:
            self._cache = self._g.boundingBox() if self._g is not None else QgsRectangle()
        return QgsRectangle(self._cache)

    def boundingBoxIntersects(self, o):
        return self.boundingBox().intersects(o if isinstance(o, QgsRectangle) else o.boundingBox())

    # Measuring

    def area(self):
        return self._g.area() if self._g is not None else -1.0

    def length(self):
        if self._g is None:
            return -1.0
        return self._g.perimeter() if self.type() == 2 else self._g.length()

    def _locate(self, p):
        """Of a point: (distance, distance along the line, nearest position, vertex after)."""
        best, n = (inf, 0.0, None, -1), 0
        if self.type() == 0:
            for i, q in enumerate(self._g._positions()):
                best = min(best, (_d(p, q), 0.0, q, i), key=lambda v: v[0])
            return best
        run = 0.0
        for part in self._rings():
            for r in part:
                for a, b in zip(r, r[1:]):
                    q, along = _nearest(p, a, b)
                    d = _d(p, q)
                    if d < best[0]:
                        best = (d, run + along, q, n + 1)
                    run += _d(a, b)
                    n += 1
                n += 1
        return best

    def distance(self, g):
        if self.isEmpty() or g.isEmpty():
            return -1.0
        a, b = self, g
        if a.type() == 0 and b.type() != 0:
            a, b = b, a
        if b.type() == 0:
            return min(0.0 if a.type() == 2 and a._holds(p) else a._locate(p)[0] for p in b._g._positions())
        if a.boundingBoxIntersects(b) and a.intersects(b):
            return 0.0
        return min(min(a._locate(p)[0] for p in b._g._positions()), min(b._locate(p)[0] for p in a._g._positions()))

    def hausdorffDistance(self, g):
        return _need('hausdorffDistance', self, g)

    def _holds(self, p):
        """A point in or on the edge of the polygons."""
        return any(_on_line(p, r) for part in self._rings() for r in part) or self._interior(p)

    def _interior(self, p):
        return any(_inside(p, part[0]) and not any(_inside(p, h) for h in part[1:]) for part in self._rings() if part)

    def closestVertex(self, p):
        best, at = inf, -1
        ps = list(self._g._positions())
        for i, q in enumerate(ps):
            d = _d(p, q) if isinstance(p, tuple) else p.distance(q[0], q[1])
            if d < best:
                best, at = d, i
        if at < 0:
            return QgsPointXY(), -1, -1, -1, -1.0
        before, after = self.adjacentVertices(at) if self.type() else (-1, -1)
        return QgsPointXY(ps[at][0], ps[at][1]), at, before, after, best ** 2

    def closestVertexWithContext(self, p):
        _, at, _, _, d = self.closestVertex(p)
        return d, at

    def closestSegmentWithContext(self, p, epsilon=EPS):
        d, _, q, after = self._locate((p.x(), p.y()))
        if q is None:
            return -1.0, QgsPointXY(), -1, 0
        ps = list(self._g._positions())
        a, b = ps[after - 1], ps[after]
        side = (b[0] - a[0]) * (p.y() - a[1]) - (b[1] - a[1]) * (p.x() - a[0])
        return d * d, QgsPointXY(q[0], q[1]), after, -1 if side > 0 else 1 if side < 0 else 0

    def nearestPoint(self, g):
        if self.isEmpty() or g.isEmpty():
            return QgsGeometry()
        q = self.shortestLine(g)
        return QgsGeometry(QgsPoint._of(q._g._c[0][:2])) if q._g is not None else q

    def shortestLine(self, g):
        if self.isEmpty() or g.isEmpty():
            return QgsGeometry()
        for point, area in ((g, self), (self, g)):
            if point.type() == 0 and area.type() == 2 and area._holds(next(point._g._positions())):
                p = next(point._g._positions())[:2]
                return QgsGeometry(_make(2, [p, p]))
        if self.type() and g.type() and self.intersects(g):
            p = next(self.intersection(g)._g._positions())[:2]
            return QgsGeometry(_make(2, [p, p]))
        a = min(((*self._locate(p)[:3:2], p) for p in g._g._positions()), key=lambda v: v[0])
        b = min(((*g._locate(p)[:3:2], p) for p in self._g._positions()), key=lambda v: v[0])
        ends = [a[1], a[2]] if a[0] <= b[0] else [b[2], b[1]]
        return QgsGeometry(_make(2, [e[:2] for e in ends]))

    def lineLocatePoint(self, g):
        if self.type() != 1:
            return -1.0
        return self._locate(next(g._g._positions()))[1]

    def interpolate(self, distance):
        if self._g is None:
            return QgsGeometry()
        if self.type() not in (1, 2):
            return QgsGeometry()
        parts = self._lines()
        run = distance
        for i, pts in enumerate(parts):
            n = _length(pts)
            if run <= n or i == len(parts) - 1:
                p = _interpolate(pts, run)
                return QgsGeometry(QgsPoint._of(p, self._g._z, self._g._m)) if p else QgsGeometry()
            run -= n
        return QgsGeometry()

    def interpolateAngle(self, distance):
        """The segment's bearing in radians; at a vertex hit exactly, the mean of its two segments'; 0 past the end."""
        run = 0.0
        ring = self.type() == 2  # a closed line still has a start and an end
        for pts in self._lines():
            if _near(distance, run):
                return _vertex_angle(pts, 0) if ring else _line_angle(pts[0], pts[1])
            for i in range(1, len(pts)):
                run += _d(pts[i - 1], pts[i])
                if _near(run, distance):
                    return _vertex_angle(pts, i) if ring or i < len(pts) - 1 else _line_angle(pts[i - 1], pts[i])
                if run > distance:
                    return _line_angle(pts[i - 1], pts[i])
        return 0.0

    def angleAtVertex(self, i):
        ring, k = self._ring_at(i)
        return _vertex_angle(ring, k)

    def sqrDistToVertexAt(self, p, i):
        return p.sqrDist(QgsPointXY(self.vertexAt(i)))

    # Relations

    def _ask(self, op, g):
        if self._g is None or g._g is None:
            return False
        return bool(_need(op, self, g))

    def _with(self, g):
        return QgsGeometry(_make(1, (g.x(), g.y()))) if isinstance(g, QgsPointXY) else QgsGeometry.fromRect(g) if isinstance(
            g, QgsRectangle) else g

    def _point_in(self, g):
        """(polygon, position) when one side is a single point and the other polygons."""
        for a, b in ((self, g), (g, self)):
            if a.type() == 2 and b._g is not None and b._g._flat == 1 and not b.isEmpty():
                return a, b._g._p
        return None

    def intersects(self, g):
        g = self._with(g)
        if self.isEmpty() or g.isEmpty() or not self.boundingBoxIntersects(g):
            return False
        quick = self._point_in(g)
        return quick[0]._holds(quick[1]) if quick else self._ask('intersects', g)

    def disjoint(self, g):
        return self._g is not None and g._g is not None and not self.intersects(g)

    def contains(self, *a):
        g = QgsGeometry(_make(1, (float(a[0]), float(a[1])))) if len(a) == 2 else self._with(a[0])
        if self.isEmpty() or g.isEmpty() or not self.boundingBox().contains(g.boundingBox()):
            return False
        if self.type() == 2 and g._g._flat == 1:
            p = g._g._p
            return self._interior(p) and not any(_on_line(p, r) for part in self._rings() for r in part)
        return self._ask('contains', g)

    def within(self, g):
        return g.contains(self)

    def touches(self, g):
        return self.boundingBoxIntersects(g) and self._ask('touches', g)

    def crosses(self, g):
        return self.boundingBoxIntersects(g) and self._ask('crosses', g)

    def overlaps(self, g):
        return self.boundingBoxIntersects(g) and self._ask('overlaps', g)

    # Overlays and buffers

    def _over(self, op, g, *_):
        if self._g is None or g._g is None:
            return QgsGeometry()
        return _need(op, self, g)

    def intersection(self, g, *_):
        return self._over('intersection', g)

    def combine(self, g, *_):
        return self._over('union', g)

    def difference(self, g, *_):
        return self._over('difference', g)

    def symDifference(self, g, *_):
        return self._over('symDifference', g)

    def clipped(self, r):
        return self._over('intersection', QgsGeometry.fromRect(r))

    def buffer(self, distance, segments, cap=1, join=1, mitre=2.0):
        """`segments` is per quarter circle."""
        if self._g is None:
            return QgsGeometry()
        return _need('buffer', self, None, float(distance), int(segments), int(cap), int(join), float(mitre))

    def singleSidedBuffer(self, distance, segments, side, join=1, mitre=2.0):
        return _need('singleSidedBuffer', self, None, float(distance), int(segments), int(side), int(join), float(mitre))

    def offsetCurve(self, distance, segments, join=1, mitre=2.0):
        return _need('offsetCurve', self, None, float(distance), int(segments), int(join), float(mitre))

    def makeValid(self, *_, **__):
        return _need('makeValid', self) if self._g is not None else QgsGeometry()

    def convexHull(self):
        if self.isEmpty():
            return QgsGeometry()
        ring = _hull(self._g._positions())
        return QgsGeometry(_make(1, ring[0]) if len(ring) == 1 else _make(2, ring) if len(ring) == 2 else _make(3, [ring]))

    def concaveHull(self, ratio, holes=False):
        return _need('concaveHull', self, None, float(ratio), bool(holes))

    def delaunayTriangulation(self, tolerance=0, edges=False):
        return _need('delaunay', self, None, float(tolerance), bool(edges))

    def voronoiDiagram(self, extent=None, tolerance=0, edges=False):
        return _need('voronoi', self, extent, float(tolerance), bool(edges))

    def snapped(self, *_):
        return _need('snap', self, _[0], float(_[1]))

    def subdivide(self, limit=256, *_):
        return _need('subdivide', self, None, int(limit))

    def node(self):
        return _need('node', self)

    def pointOnSurface(self):
        return _need('pointOnSurface', self) if not self.isEmpty() else QgsGeometry()

    def poleOfInaccessibility(self, precision):
        g = _need('pole', self, None, float(precision))
        return g, g.distance(self._boundary()) if g._g is not None else 0.0

    def _boundary(self):
        lines = self._lines()
        if self.type() == 2:
            return QgsGeometry(_make(2, lines[0]) if len(lines) == 1 else _make(5, lines))
        ends = [p for pts in lines for p in (pts[0], pts[-1])]
        ends = [p for p in ends if ends.count(p) % 2]
        return QgsGeometry(_make(4, ends)) if ends else QgsGeometry()

    def centroid(self):
        """Of the parts with the highest dimension, as GEOS does."""
        if self.isEmpty():
            return QgsGeometry()
        parts = self._rings()
        x0, y0 = next(self._g._positions())[:2]
        if self.type() == 2 or any(isinstance(p, QgsCurvePolygon) for p in self._g.parts()):
            sx = sy = total = 0.0
            for part in parts:
                for n, r in enumerate(part):
                    ax = ay = a2 = 0.0
                    for a, b in zip(r, r[1:]):
                        px, py, qx, qy = a[0] - x0, a[1] - y0, b[0] - x0, b[1] - y0
                        c = px * qy - qx * py
                        a2 += c
                        ax += (px + qx) * c
                        ay += (py + qy) * c
                    k = (1 if a2 > 0 else -1) * (-1 if n else 1)
                    sx, sy, total = sx + k * ax, sy + k * ay, total + k * a2
            if total:
                return QgsGeometry(_make(1, (x0 + sx / (3 * total), y0 + sy / (3 * total))))
        lines = self._lines()
        total = sum(_length(p) for p in lines)
        if total:
            pairs = [(a, b, _d(a, b)) for p in lines for a, b in zip(p, p[1:])]
            return QgsGeometry(_make(1, tuple(sum((a[i] + b[i]) / 2 * d for a, b, d in pairs) / total for i in (0, 1))))
        ps = list(self._g._positions())
        return QgsGeometry(_make(1, tuple(sum(p[i] for p in ps) / len(ps) for i in (0, 1))))

    # Changing the shape

    def transform(self, ct, *_, **__):
        if self._g is None:
            return Qgis.GeometryOperationResult.InvalidBaseGeometry
        self._g._c = self._moved(ct)
        self._cache = None
        return Qgis.GeometryOperationResult.Success

    def _moved(self, ct):
        ps = list(self._g._positions())
        if hasattr(ct, '_many'):
            moved = ct._many([p[:2] for p in ps], self._reverse if hasattr(self, '_reverse') else 0)
        else:
            moved = [ct.map(p[0], p[1]) for p in ps]
        at = iter(moved)
        return _map(self._g._c, lambda p: (*next(at), *p[2:])) if ps else self._g._c

    def translate(self, dx, dy, dz=0, dm=0):
        self._g._c = _map(self._g._c, lambda p: (p[0] + dx, p[1] + dy, *([p[2] + dz] if self._g._z else []), *(
            [p[-1] + dm] if self._g._m else [])))
        self._cache = None
        return Qgis.GeometryOperationResult.Success

    def rotate(self, angle, centre):
        a, cx, cy = -radians(angle), centre.x(), centre.y()
        c, s = cos(a), sin(a)
        self._g._c = _map(self._g._c, lambda p: (cx + (p[0] - cx) * c - (p[1] - cy) * s, cy + (p[0] - cx) * s + (
            p[1] - cy) * c, *p[2:]))
        self._cache = None
        return Qgis.GeometryOperationResult.Success

    def simplify(self, tolerance):
        if self.type() == 0 or self._g is None:
            return QgsGeometry(self)
        if self.type() == 2:
            return _need('simplify', self, None, float(tolerance))
        return self._each(lambda pts: _simplify(pts, tolerance))

    def _each(self, fn):
        """Every line and ring through `fn`."""
        g = QgsGeometry(self)
        c = g._g
        if isinstance(c, QgsLineString):
            c._c = fn(c._c)
        elif isinstance(c, QgsCurvePolygon) or c._flat in (5, 11):
            c._c = [fn(r) for r in c._c]
        elif c._flat in (6, 12):
            c._c = [[fn(r) for r in part] for part in c._c]
        return g

    def densifyByCount(self, n):
        return self._each(lambda pts: [q for a, b in zip(pts, pts[1:]) for q in (a, *(
            tuple(p + (r - p) * k / (n + 1) for p, r in zip(a, b)) for k in range(1, n + 1)))] + pts[-1:])

    def densifyByDistance(self, d):
        def fn(pts):
            out = []
            for a, b in zip(pts, pts[1:]):
                k = max(int(-(-_d(a, b) // d)), 1)
                out += [tuple(p + (q - p) * i / k for p, q in zip(a, b)) for i in range(k)]
            return out + pts[-1:]

        return self._each(fn)

    def smooth(self, iterations=1, offset=0.25, minimumDistance=-1, maxAngle=180):
        closed = self.type() == 2

        def fn(pts):
            for _ in range(iterations):
                out = [] if closed else [pts[0]]
                last = len(pts) - 2
                for i, (a, b) in enumerate(zip(pts, pts[1:])):
                    if closed or i:
                        out.append(tuple(p + (q - p) * offset for p, q in zip(a, b)))
                    if closed or i < last:
                        out.append(tuple(p + (q - p) * (1 - offset) for p, q in zip(a, b)))
                pts = out + ([out[0]] if closed else [pts[-1]])
            return pts

        return self._each(fn)

    def snappedToGrid(self, h, v, d=0, m=0):
        r = lambda x, n: round(x / n) * n if n else x  # noqa: E731
        g = QgsGeometry(self)
        g._g._c = _map(g._g._c, lambda p: (r(p[0], h), r(p[1], v), *p[2:]))
        return g._each(lambda pts: [p for i, p in enumerate(pts) if not i or p != pts[i - 1]]) if g.type() else g

    def removeDuplicateNodes(self, epsilon=EPS, *_):
        n = self._g.nCoordinates()
        self._set(self._each(lambda pts: [p for i, p in enumerate(pts) if not i or _d(p, pts[i - 1]) > epsilon])._g)
        return self._g.nCoordinates() != n

    def extendLine(self, before, after):
        def fn(pts):
            g = _make(2, list(pts))
            g.extend(before, after)
            return g._c

        return self._each(fn) if self.type() == 1 else QgsGeometry()

    def orientedMinimumBoundingBox(self):
        """The smallest rectangle around, its area, the bearing of its longer side, its width and its height (the longer)."""
        hull = _hull(self._g._positions())
        best = (inf,)
        for a, b in zip(hull, hull[1:]):
            t = atan2(b[1] - a[1], b[0] - a[0])
            c, s = cos(t), sin(t)
            us, vs = [p[0] * c + p[1] * s for p in hull], [-p[0] * s + p[1] * c for p in hull]
            w, h = max(us) - min(us), max(vs) - min(vs)
            if w * h < best[0]:
                box = [(u * c - v * s, u * s + v * c) for u, v in ((min(us), min(vs)), (max(us), min(vs)), (max(us), max(vs)), (
                    min(us), max(vs)))]
                best = (w * h, box, degrees(t) if w >= h else degrees(t) + 90, min(w, h), max(w, h))
        if len(best) == 1:
            return QgsGeometry(), 0.0, 0.0, 0.0, 0.0
        return QgsGeometry(_make(3, [[*best[1], best[1][0]]])), best[0], (90 - best[2]) % 180, best[3], best[4]

    def minimalEnclosingCircle(self, segments=36):
        pts = _hull(self._g._positions())
        c = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        import itertools

        best = None
        for group in [*itertools.combinations(pts, 2), *itertools.combinations(pts, 3)] if len(pts) > 1 else []:
            q = ((group[0][0] + group[1][0]) / 2, (group[0][1] + group[1][1]) / 2) if len(group) == 2 else _centre(*group)
            if q is None:
                continue
            r = _d(q, group[0])
            if (best is None or r < best[1]) and all(_d(q, p) <= r * (1 + 1e-9) for p in pts):
                best = (q, r)
        c, r = best or (c, 0)
        ring = [(c[0] + r * sin(2 * pi * i / (4 * segments)), c[1] + r * cos(2 * pi * i / (4 * segments))) for i in range(
            4 * segments)]
        return QgsGeometry(_make(3, [[*ring, ring[0]]])), QgsPointXY(*c), r

    def mergeLines(self, *_):
        if self._g is None or self._g._flat not in (2, 5, 8, 9, 11):
            return QgsGeometry()
        if self._g._flat == 2:
            return QgsGeometry(self)
        lines = _merge(self._lines())
        return QgsGeometry(_make(2, lines[0]) if len(lines) == 1 else _make(5, lines))

    def convertToMultiType(self):
        g = self._g
        if g is None:
            return False
        if not self.isMultipart():
            self._set(_make({1: 4, 2: 5, 8: 5, 9: 5}.get(g._flat, 6), [g._c], g._z, g._m))
        return True

    def convertToSingleType(self):
        g = self._g
        if g is None:
            return False
        if self.isMultipart() and len(g):
            self._set(g.geometryN(0).clone())
        return True

    def convertToType(self, kind, multi=False):
        kind, own = int(kind), int(self.type())
        ps = [p[:2] for p in self._g._positions()]
        g = QgsGeometry(self)
        if kind == own:
            (g.convertToMultiType if multi else g.convertToSingleType)()
            return g if multi or not self.isMultipart() or len(self._g) == 1 else QgsGeometry()
        if kind == 0:
            return QgsGeometry(_make(4, ps)) if multi else QgsGeometry()
        if kind == 1:
            lines = self._lines()
            return QgsGeometry() if not lines else QgsGeometry(_make(5, lines) if multi or len(lines) > 1 else _make(2, lines[0]))
        rings = [r if r[0] == r[-1] else r + [r[0]] for r in self._lines()]
        if not rings or any(len(r) < 4 for r in rings):
            return QgsGeometry()
        return QgsGeometry(_make(6, [[r] for r in rings]) if multi or len(rings) > 1 else _make(3, [rings[0]]))

    def coerceToType(self, kind, *_):
        flat, g = _flat(kind), QgsGeometry(self)
        want = QgsWkbTypes.geometryType(Qgis.WkbType(int(kind)))
        if int(want) != int(self.type()):
            g = self.convertToType(want, True)
            if g._g is None:
                return []
        out = [g]
        if flat in (4, 5, 6):
            g.convertToMultiType()
        elif g.isMultipart():
            out = g.asGeometryCollection()
        for p in out:
            p._g.convertTo(kind)
        return out

    def forceRHR(self):
        return self._turned(lambda p: p.forceRHR())

    forcePolygonClockwise = forceRHR

    def forcePolygonCounterClockwise(self):
        return self._turned(lambda p: p.forceCounterClockwise())

    def _turned(self, fn):
        g = QgsGeometry(self)
        parts = [p.clone() for p in g._g.parts()]
        for p in parts:
            if isinstance(p, QgsCurvePolygon):
                fn(p)
        g._g._c = [p._c for p in parts] if g.isMultipart() else parts[0]._c
        return g

    def removeInteriorRings(self, smallest=-1):
        return self._turned(lambda p: p.removeInteriorRings(smallest))

    def fillRings(self, *_):
        return self.removeInteriorRings()

    def addRing(self, ring):
        c = [(p.x(), p.y()) for p in ring]
        c = c + [c[0]] if c[0] != c[-1] else c
        for part in self._rings_rw():
            if _inside(c[0], part[0]):
                part.append(c)
                self._cache = None
                return Qgis.GeometryOperationResult.Success
        return Qgis.GeometryOperationResult.AddRingNotInExistingFeature

    def deleteRing(self, n, part=0):
        rings = self._rings_rw()
        if n <= 0 or part >= len(rings) or n >= len(rings[part]):
            return False
        del rings[part][n]
        return True

    def deletePart(self, n):
        return self.isMultipart() and self._own().removeGeometry(n)

    def addPart(self, points, kind=None):
        g = points._g if isinstance(points, QgsGeometry) else points if isinstance(points, QgsAbstractGeometry) else None
        if g is None:
            pts = [(p.x(), p.y()) for p in points]
            kind = int(self.type() if self._g is not None else kind)
            g = _make(1, pts[0]) if kind == 0 else _make(2, pts) if kind == 1 else _make(3, [
                pts + [pts[0]] if pts[0] != pts[-1] else pts])
        if self._g is None:
            self._set(_make(g._flat + 3, []))
        self.convertToMultiType()
        self._own()
        for p in g.parts():
            self._g.addGeometry(p)
        self._cache = None
        return Qgis.GeometryOperationResult.Success

    addPartGeometry = addPointsXY = addPointsV2 = addPart

    def splitGeometry(self, line, *_):
        """Cuts itself along a line: (result, the other pieces, test points)."""
        cut = QgsGeometry.fromPolylineXY(line) if not isinstance(line, QgsLineString) else QgsGeometry(line)
        found = _need('split', self, cut)
        pieces = found.asGeometryCollection() if found._g is not None else []
        if len(pieces) < 2:
            return Qgis.GeometryOperationResult.NothingHappened, [], []
        if self.isMultipart():
            for p in pieces:
                p.convertToMultiType()
        self._set(pieces[0]._g)
        return Qgis.GeometryOperationResult.Success, pieces[1:], []

    def reshapeGeometry(self, line):
        _host.absent('QgsGeometry.reshapeGeometry')

    # Text and bytes

    def _flat_json(self):
        g = self._g
        if g is None:
            return None
        if g._z or g._m:
            g = g.clone()
            g.convertTo(g._flat)
        return json.dumps(g._json(), separators=(',', ':'))

    def asWkt(self, precision=17):
        return self._g.asWkt(precision) if self._g is not None else ''

    def asWkb(self, *_):
        return self._g.asWkb() if self._g is not None else QByteArray()

    def asJson(self, precision=17):
        return self._g.asJson(precision) if self._g is not None else 'null'

    def asQPointF(self):
        return QPointF(self.asPoint().x(), self.asPoint().y())

    def asQPolygonF(self):
        return self._g.parts().__next__().asQPolygonF() if self.type() == 1 else self._g.geometryN(0).exteriorRing().asQPolygonF(
        ) if self.isMultipart() else self._g.exteriorRing().asQPolygonF()

    @staticmethod
    def createGeometryEngine(g, *_):
        return _Engine(g)

    @staticmethod
    def compare(a, b, epsilon=EPS):
        return a == b

    def __repr__(self):
        if self._g is None:
            return '<QgsGeometry: null>'
        t = self.asWkt()
        return f'<QgsGeometry: {t if len(t) < 1000 else t[:1000] + "..."}>'

    def __getstate__(self):
        return bytes(self.asWkb()) if self._g is not None else b''

    def __setstate__(self, data):
        self.__init__(_from_wkb(data) if data else None)


_ONLY = {'point': 'Point', 'polyline': 'single line or curve', 'polygon': 'single polygon or curve polygon',
         'multipoint': 'MultiPoint', 'multilinestring': 'multi linestring or curves', 'multipolygon': 'multi polygon or curves'}
scoped(QgsGeometry, 'EndCapStyle', CapRound=1, CapFlat=2, CapSquare=3)
scoped(QgsGeometry, 'JoinStyle', JoinStyleRound=1, JoinStyleMiter=2, JoinStyleBevel=3)
scoped(QgsGeometry, 'BufferSide', SideLeft=0, SideRight=1)
scoped(QgsGeometry, 'ValidationMethod', ValidatorQgisInternal=0, ValidatorGeos=1)
QgsGeometry.OperationResult = Qgis.GeometryOperationResult
for _k, _v in Qgis.GeometryOperationResult.__members__.items():
    setattr(QgsGeometry, _k, _v)


class _Engine(Checked):
    """QgsGeometryEngine: one geometry against many."""

    def __init__(self, g):
        self._g = QgsGeometry(g)

    def prepareGeometry(self):
        pass

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        run = getattr(self._g, name)

        def call(o=None, *a):
            out = run(QgsGeometry(o), *a) if isinstance(o, QgsAbstractGeometry) else run(*([o] if o is not None else []), *a)
            return out._g if isinstance(out, QgsGeometry) else out

        return call


class QgsGeometryUtils:
    @staticmethod
    def sqrDistance2D(a, b):
        return (a.x() - b.x()) ** 2 + (a.y() - b.y()) ** 2

    @staticmethod
    def distance2D(a, b):
        return _d((a.x(), a.y()), (b.x(), b.y()))

    @staticmethod
    def lineAngle(x1, y1, x2, y2):
        return _line_angle((x1, y1), (x2, y2))

    @staticmethod
    def interpolatePointOnLine(*a):
        if len(a) == 5:
            x1, y1, x2, y2, k = a
            return QgsPointXY(x1 + (x2 - x1) * k, y1 + (y2 - y1) * k)
        return QgsPoint(*(p + (q - p) * a[2] for p, q in zip(a[0]._p, a[1]._p)))

    @staticmethod
    def pointOnLineWithDistance(a, b, d):
        return QgsPoint._of(_along(a._p, b._p, d), a._z, a._m)

    @staticmethod
    def midpoint(a, b):
        return QgsPoint._of(tuple((p + q) / 2 for p, q in zip(a._p, b._p)), a._z, a._m)

    @staticmethod
    def segmentIntersection(p1, p2, q1, q2, tolerance=1e-8, accept=False):
        d = (p2.x() - p1.x()) * (q2.y() - q1.y()) - (p2.y() - p1.y()) * (q2.x() - q1.x())
        if not d:
            return False, QgsPoint(), False
        t = ((q1.x() - p1.x()) * (q2.y() - q1.y()) - (q1.y() - p1.y()) * (q2.x() - q1.x())) / d
        u = ((q1.x() - p1.x()) * (p2.y() - p1.y()) - (q1.y() - p1.y()) * (p2.x() - p1.x())) / d
        at = QgsPoint(p1.x() + t * (p2.x() - p1.x()), p1.y() + t * (p2.y() - p1.y()))
        return 0 <= t <= 1 and 0 <= u <= 1, at, True

    @staticmethod
    def projectPointOnSegment(p, a, b):
        return QgsPoint._of(_nearest(p._p, a._p, b._p)[0])

    @staticmethod
    def circleCenterRadius(a, b, c):
        q = _centre(a._p, b._p, c._p)
        return _d(q, a._p), *q
