"""What `ogr` and `osr` share: errors told GDAL's way, geometry type codes and `Geometry`. The overlays and the questions between
shapes are answered by the page's geometry engine, through QgsGeometry."""
import json
import math
import re
import struct
import sys

from qgis import _host

_own = {'raise': False, 'said': ''}


def _state():
    """GDAL has one switch for its three modules: `gdal`'s once it is there."""
    theirs = getattr(sys.modules.get('osgeo.gdal'), '_state', None)
    if theirs is None:
        return _own
    if not _own.get('joined'):
        _own['joined'] = True
        theirs['raise'] = theirs['raise'] or _own['raise']
    return theirs


def UseExceptions():
    _state()['raise'] = True


def DontUseExceptions():
    _state()['raise'] = False


def using():
    return int(_state()['raise'])


def said(text):
    """Keeps the message; raises it if the plugin asked for exceptions."""
    state = _state()
    state['said'] = text
    if state['raise']:
        raise RuntimeError(text)
    if state.get('handlers') and callable(state['handlers'][-1]):
        state['handlers'][-1](3, 1, text)


def fail(code, text):
    said(text)
    return code


class Known:
    """Base of the classes here: what GDAL has and these don't says so when it is used."""

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        _host.absent(f'{type(self).__module__}.{type(self).__name__}.{name}')


# Geometry types

NAMES = {0: 'Unknown', 1: 'Point', 2: 'LineString', 3: 'Polygon', 4: 'MultiPoint', 5: 'MultiLineString', 6: 'MultiPolygon', 7: 'GeometryCollection',
         8: 'CircularString', 9: 'CompoundCurve', 10: 'CurvePolygon', 11: 'MultiCurve', 12: 'MultiSurface', 13: 'Curve', 14: 'Surface',
         15: 'PolyhedralSurface', 16: 'TIN', 17: 'Triangle'}
Z_BIT = -2147483648
constants = {'wkbNone': 100, 'wkbLinearRing': 101, 'wkbXDR': 0, 'wkbNDR': 1, 'wkb25DBit': Z_BIT, 'wkb25Bit': Z_BIT}
for _n, _name in NAMES.items():
    constants[f'wkb{_name}'] = _n
    if 1 <= _n <= 7:
        constants[f'wkb{_name}25D'] = _n + Z_BIT
    elif _n:
        constants[f'wkb{_name}Z'] = _n + 1000
    if _n:
        constants[f'wkb{_name}M'], constants[f'wkb{_name}ZM'] = _n + 2000, _n + 3000


def GT_Flatten(t):
    t = int(t)
    return t & 0xFF if t < 0 else t % 1000 if t >= 1000 else t


def GT_HasZ(t):
    return int(t < 0 or 1000 <= t < 2000 or 3000 <= t < 4000)


def GT_HasM(t):
    return int(2000 <= t < 4000)


def GT_SetModifier(t, z, m=0):
    flat = GT_Flatten(t)
    if flat == 100:
        return flat
    if m:
        return flat + (3000 if z else 2000)
    return flat if not z else flat + Z_BIT if flat <= 7 else flat + 1000


def _keep(t, flat):
    return t if flat == GT_Flatten(t) else GT_SetModifier(flat, GT_HasZ(t), GT_HasM(t)) if flat else 0


def GT_SetZ(t):
    return t if GT_HasZ(t) else GT_SetModifier(t, 1, GT_HasM(t))


def GT_SetM(t):
    return GT_SetModifier(t, GT_HasZ(t), 1)


def GT_GetCollection(t):
    flat = GT_Flatten(t)
    return flat if flat == 100 else _keep(t, {1: 4, 2: 5, 3: 6, 17: 16, 8: 11, 9: 11, 10: 12, 13: 11, 14: 12}.get(flat, 0))


def GT_GetSingle(t):
    flat = GT_Flatten(t)
    return _keep(t, {4: 1, 5: 2, 6: 3, 7: 0, 11: 9, 12: 10, 15: 3, 16: 17}.get(flat, flat))


def GT_IsCurve(t):
    return int(GT_Flatten(t) in (2, 8, 9, 13))


def GT_IsSurface(t):
    return int(GT_Flatten(t) in (3, 10, 14, 15, 16, 17))


def GT_IsNonLinear(t):
    return int(GT_Flatten(t) in (8, 9, 10, 11, 12, 13, 14))


def GT_GetLinear(t):
    flat = GT_Flatten(t)
    return _keep(t, {8: 2, 9: 2, 13: 2, 10: 3, 14: 3, 11: 5, 12: 6}.get(flat, flat))


def GT_GetCurve(t):
    flat = GT_Flatten(t)
    return _keep(t, {2: 9, 3: 10, 5: 11, 6: 12}.get(flat, flat))


def GT_IsSubClassOf(t, of):
    t, of = GT_Flatten(t), GT_Flatten(of)
    return int(
        of in (0, t)
        or (t, of) in {(4, 7), (5, 7), (6, 7), (11, 7), (12, 7), (5, 11), (6, 12), (3, 10), (17, 3), (17, 10), (16, 15), (16, 14), (15, 14)}
        or of == 13
        and t in (2, 8, 9)
        or of == 14
        and t in (3, 10, 17)
    )


def GeometryTypeToName(t):
    flat = GT_Flatten(t)
    if flat == 0:
        return '3D Unknown (any)' if GT_HasZ(t) else 'Unknown (any)'
    if flat == 100:
        return 'None'
    if flat not in NAMES:
        return f'Unrecognized: {t}'
    name = NAMES[flat] if flat >= 15 else re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', NAMES[flat])
    return {(0, 0): '', (1, 0): '3D ', (0, 1): 'Measured ', (1, 1): '3D Measured '}[GT_HasZ(t), GT_HasM(t)] + name


# Numbers as GDAL writes them

def number(v):
    """15 digits, whole numbers without a point (the caller says when they get one)."""
    if not math.isfinite(v):
        return 'nan' if v != v else 'inf' if v > 0 else '-inf'
    t = f'{v:.15f}' if abs(v) < 1 else f'{v:.15g}'
    if 'e' in t:
        return t.upper()
    return t.rstrip('0') + ('0' if t.rstrip('0').endswith('.') else '') if '.' in t else t + '.0'


def _whole(v):
    return math.isfinite(v) and v == int(v) and abs(v) < 2 ** 31


def _pair(x, y):
    return f'{int(x)} {int(y)}' if _whole(x) and _whole(y) else f'{number(x)} {number(y)}'


def _alone(v):
    return str(int(v)) if _whole(v) else number(v)


def json_number(v, digits=15):
    if not math.isfinite(v):
        return 'null'
    t = f'{v:.{digits}f}'
    t = t.rstrip('0') if '.' in t else t + '.'
    t += '0' if t.endswith('.') else ''
    return '0.0' if t == '-0.0' else t


_TOKEN = re.compile(r'\s*([A-Za-z]+|[(),]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|\S)')
_BY_NAME = {n.upper(): k for k, n in NAMES.items() if k not in (0, 13, 14)}
_LINES, _HOLDERS = (2, 8), (3, 4, 5, 6, 7, 9, 10, 11, 12, 15, 16, 17)
_PARTS = {
    3: (2,),
    4: (1,),
    5: (2,),
    6: (3, 17),
    7: tuple(_BY_NAME.values()),
    9: (2, 8),
    10: (2, 8, 9),
    11: (2, 8, 9),
    12: (3, 10),
    15: (3, 17),
    16: (17,),
    17: (2,),
}


def _missing(v):
    if v is None:
        raise TypeError('Received a NULL pointer.')
    if not isinstance(v, Geometry):
        raise TypeError("argument 2 of type 'OGRGeometryShadow *'")
    return v


class Geometry(Known):
    """`_pts` holds a point's or a line's positions as (x, y, z, m), `_kids` the parts of everything else."""

    def __init__(self, type=None, wkt=None, wkb=None, gml=None):
        if type is None and wkt is None and wkb is None and gml is None or type == 0:
            raise TypeError('A geometry type, WKT or WKB is needed')
        self._srs, self._ring = None, False
        if type is not None:
            flat = GT_Flatten(type)
            if flat == 101:
                flat, self._ring = 2, True
            if flat not in _BY_NAME.values():
                raise TypeError(f'Unsupported geometry type {type}')
            self._k, self._z, self._m, self._pts, self._kids = flat, bool(GT_HasZ(type)), bool(GT_HasM(type)), [], []
            return
        if gml is not None:
            _host.absent('osgeo.ogr.CreateGeometryFromGML')
        made = CreateGeometryFromWkt(wkt) if wkt is not None else CreateGeometryFromWkb(wkb)
        if made is None:
            raise TypeError('Not a geometry')
        self.__dict__.update(made.__dict__)

    @classmethod
    def _new(cls, k, z=False, m=False, pts=(), kids=(), srs=None, ring=False):
        g = cls.__new__(cls)
        g._k, g._z, g._m, g._pts, g._kids, g._srs, g._ring = k, z, m, list(pts), list(kids), srs, ring
        return g

    # To and from QgsGeometry

    def _plain(self):
        from qgis.core import _geometry as q

        if self._k in (7, 9, 10, 11, 12, 8):
            if self._k != 7:
                return self.GetLinearGeometry()._plain()
            out = q.QgsGeometryCollection()
            out._list, out._z, out._m = [k._plain() for k in self._kids if not k.IsEmpty()], self._z, self._m
            return out
        cut = {(0, 0): lambda p: p[:2], (1, 0): lambda p: p[:3], (0, 1): lambda p: (p[0], p[1], p[3]), (1, 1): lambda p: p}[
            int(self._z), int(self._m)
        ]

        def coords(g):
            if g._k == 1:
                return cut(g._pts[0]) if g._pts else (math.nan,) * (2 + self._z + self._m)
            return [cut(p) for p in g._pts] if g._k in _LINES else [coords(k) for k in g._kids]

        flat = {15: 6, 16: 6, 17: 3}.get(self._k, self._k)
        return q._make(flat, coords(self), self._z, self._m)

    def _q(self):
        from qgis.core._geometry import QgsGeometry

        return QgsGeometry(self._plain())

    @staticmethod
    def _of(shape, srs=None):
        """From a QGIS shape (`QgsAbstractGeometry`)."""
        z, m = bool(shape._z), bool(shape._m)
        if shape._flat == 7 and hasattr(shape, '_list'):
            return Geometry._new(7, z, m, kids=[Geometry._of(p, srs) for p in shape._list], srs=srs)
        full = {(0, 0): lambda p: (*p, 0.0, 0.0), (1, 0): lambda p: (*p, 0.0), (0, 1): lambda p: (p[0], p[1], 0.0, p[2]), (1, 1): tuple}[
            int(z), int(m)
        ]

        def build(k, c):
            if k == 1:
                return Geometry._new(1, z, m, [full(c)] if c[0] == c[0] else (), srs=srs)
            if k in _LINES:
                return Geometry._new(k, z, m, map(full, c), srs=srs)
            part = {3: 2, 4: 1, 5: 2, 6: 3}[k]
            kids = [build(part, p) for p in c]
            if k == 3:
                for r in kids:
                    r._ring = True
            return Geometry._new(k, z, m, kids=kids, srs=srs)

        flat = {9: 2, 10: 3, 11: 5, 12: 6, 15: 6, 16: 6, 17: 3}.get(shape._flat, shape._flat)
        return build(flat, shape._c)

    def _answer(self, got, empty):
        """The engine's shape as a geometry; an empty one keeps the kind GDAL would give."""
        if got is None or got._g is None or got.isNull():
            if got is not None and getattr(got, '_error', ''):
                said(got._error)
                return None
            return Geometry._new(empty, srs=self._srs)
        out = Geometry._of(got._g, self._srs)
        return Geometry._new(empty, srs=self._srs) if out.IsEmpty() else out

    # Writing

    def _tag(self, iso):
        return ' ' + 'Z' * self._z + 'M' * self._m if iso and (self._z or self._m) else ''

    def _body(self, iso):
        if self.IsEmpty() and not (self._k == 7 and self._kids):
            return 'EMPTY'
        if self._k == 1 or self._k in _LINES:
            m = self._m and iso
            return '(' + ','.join(_pair(p[0], p[1]) + (f' {_alone(p[2])}' if self._z else '') + (f' {_alone(p[3])}' if m else '')
                                  for p in self._pts) + ')'
        if self._k == 4:
            return '(' + ','.join(k._body(iso) if iso else k._body(iso).strip('()') for k in self._kids if k._pts) + ')'
        if self._k in (3, 5, 6, 15, 16, 17):
            return '(' + ','.join(k._body(iso) for k in self._kids) + ')'
        plain = {9: 2, 10: 2, 11: 2, 12: 3}.get(self._k)
        return '(' + ','.join(k._body(iso) if k._k == plain else k._wkt(iso) for k in self._kids) + ')'

    def _wkt(self, iso):
        body = self._body(iso)
        return f'{self.GetGeometryName()}{self._tag(iso)} {body}'

    def ExportToWkt(self):
        return self._wkt(False)

    def ExportToIsoWkt(self):
        return self._wkt(True)

    __str__ = ExportToWkt

    def __repr__(self):
        return f'<osgeo.ogr.Geometry; {self.ExportToWkt()[:80]}>'

    def _wkb(self, order, iso):
        end = '<' if order else '>'
        kind = GT_SetModifier(self._k, self._z, self._m)
        if kind < 0:
            kind = self._k + 1000 if iso else self._k | 0x80000000
        head = struct.pack(end + 'BI', order, kind)
        n = 2 + self._z + self._m
        cut = (lambda p: p[:n]) if self._z or not self._m else (lambda p: (p[0], p[1], p[3]))  # noqa: E731
        if self._k == 1:
            return head + struct.pack(f'{end}{n}d', *(cut(self._pts[0]) if self._pts else (math.nan if iso else 0.0,) * n))

        def run(g):
            return struct.pack(end + 'I', len(g._pts)) + b''.join(struct.pack(f'{end}{n}d', *cut(p)) for p in g._pts)

        if self._k in _LINES:
            return head + run(self)
        head += struct.pack(end + 'I', len(self._kids))
        return head + b''.join(run(k) if self._k in (3, 17) else k._wkb(order, iso) for k in self._kids)

    def ExportToWkb(self, byte_order=1):
        return bytearray(self._wkb(int(byte_order), False))

    def ExportToIsoWkb(self, byte_order=1):
        return bytearray(self._wkb(int(byte_order), True))

    def WkbSize(self):
        return len(self._wkb(1, False))

    def _json(self, digits, swap):
        if self._k == 1 and not self._pts:
            return None

        def at(p):
            p = (p[1], p[0], p[2]) if swap else p
            return '[ ' + ', '.join(json_number(v, digits) for v in p[:2 + self._z]) + ' ]'

        def coords(g):
            if g._k == 1:
                return at(g._pts[0]) if g._pts else '[ ]'
            inner = [at(p) for p in g._pts] if g._k in _LINES else [coords(k) for k in g._kids]
            return f'[ {", ".join(inner)} ]' if inner else '[ ]'

        if self._k == 7:
            inner = [t for t in (k._json(digits, swap) for k in self._kids) if t]
            return '{ "type": "GeometryCollection", "geometries": [ ' + ', '.join(inner) + (' ' if inner else '') + '] }'
        return f'{{ "type": "{NAMES[self._k]}", "coordinates": {coords(self)} }}'

    def ExportToJson(self, options=None):
        given = _options(options)
        g = self.GetLinearGeometry() if self.HasCurveGeometry() else self
        return g._json(int(given.get('COORDINATE_PRECISION', 15)), self._srs is not None and self._srs._swapped())

    def _tags(self, ns):
        point = lambda p: ','.join(_alone(v) for v in p[:2 + self._z])  # noqa: E731
        run = lambda g: f'<{ns}coordinates>{" ".join(map(point, g._pts))}</{ns}coordinates>'  # noqa: E731
        if self._k == 1 or self._k in _LINES:
            name = 'LinearRing' if self._ring else NAMES[self._k]
            return f'<{ns}{name}>{run(self)}</{ns}{name}>'
        if self._k == 3:
            sides = [f'{ns}outer'] + [f'{ns}inner'] * len(self._kids)
            return f'<{ns}Polygon>' + ''.join(f'<{s}BoundaryIs>{k._tags(ns)}</{s}BoundaryIs>' for s, k in zip(sides, self._kids)) + f'</{ns}Polygon>'
        if not ns:
            return '<MultiGeometry>' + ''.join(k._tags(ns) for k in self._kids) + '</MultiGeometry>'
        name = NAMES[self._k]
        member = {4: 'pointMember', 5: 'lineStringMember', 6: 'polygonMember'}.get(self._k, 'geometryMember')
        return f'<{ns}{name}>' + ''.join(f'<{ns}{member}>{k._tags(ns)}</{ns}{member}>' for k in self._kids) + f'</{ns}{name}>'

    def ExportToKML(self, altitude_mode=None):
        text = self.GetLinearGeometry()._tags('')
        return text.replace('<coordinates>', f'<altitudeMode>{altitude_mode}</altitudeMode><coordinates>') if altitude_mode else text

    def ExportToGML(self, options=None):
        if options:
            _host.absent('osgeo.ogr.Geometry.ExportToGML', 'options and GML 3 are not written')
        text = self.GetLinearGeometry()._tags('gml:')
        code = self._srs.GetAuthorityCode(None) if self._srs is not None else None
        return text.replace('>', f' srsName="{self._srs.GetAuthorityName(None)}:{code}">', 1) if code else text

    def __reduce__(self):
        return _unpickle, (bytes(self.ExportToIsoWkb()), self._srs.ExportToWkt() if self._srs is not None else None, self._ring)

    def Clone(self):
        return Geometry._new(self._k, self._z, self._m, self._pts, [k.Clone() for k in self._kids], self._srs, self._ring)

    __copy__ = Clone

    def __deepcopy__(self, _memo):
        return self.Clone()

    def Destroy(self):
        pass

    # What it is

    def GetGeometryType(self):
        return GT_SetModifier(self._k, self._z, self._m)

    def GetGeometryName(self):
        return 'LINEARRING' if self._ring else NAMES[self._k].upper()

    def GetDimension(self):
        if self._k in (7,):
            return max((k.GetDimension() for k in self._kids), default=0)
        return 0 if self._k in (1, 4) else 1 if self._k in (2, 5, 8, 9, 11) else 2

    def GetCoordinateDimension(self):
        return 3 if self._z else 2

    def CoordinateDimension(self):
        return 2 + self._z + self._m

    def Is3D(self):
        return int(self._z)

    def IsMeasured(self):
        return int(self._m)

    def _all(self):
        yield self
        for k in self._kids:
            yield from k._all()

    def _positions(self):
        for g in self._all():
            yield from g._pts

    def _dims(self, z=None, m=None):
        for g in self._all():
            if z is not None and g._z != z:
                g._z = z
                if not z:
                    g._pts = [(p[0], p[1], 0.0, p[3]) for p in g._pts]
            if m is not None and g._m != m:
                g._m = m
                if not m:
                    g._pts = [(*p[:3], 0.0) for p in g._pts]

    def SetCoordinateDimension(self, n):
        self._dims(z=int(n) == 3, m=False if int(n) == 2 else None)

    def Set3D(self, on):
        self._dims(z=bool(on))

    def SetMeasured(self, on):
        self._dims(m=bool(on))

    def FlattenTo2D(self):
        self._dims(False, False)

    def IsEmpty(self):
        return not self._pts if self._k == 1 or self._k in _LINES else all(k.IsEmpty() for k in self._kids)

    def Empty(self):
        self._pts, self._kids = [], []

    def IsRing(self):
        return self._k in _LINES and not self._ring and len(self._pts) > 3 and self._pts[0][:2] == self._pts[-1][:2] and self.IsSimple()

    def IsValid(self):
        return True if self.IsEmpty() or self._k in (1, 4) else self._ask('isValid')

    def GetInvalidityReason(self):
        return '' if self.IsValid() else str(self._ask('why') or '')

    def IsSimple(self):
        return True if self.IsEmpty() or self._k == 1 else self._ask('isSimple')

    def HasCurveGeometry(self, bLookForCircular=0):
        return int(any(g._k in (8, 9, 10, 11, 12) for g in self._all()))

    def IsClockwise(self):
        return self._turn() < 0

    def _turn(self):
        """Twice the signed area of a line's positions."""
        p = self._pts
        if not p:
            return 0.0
        x0, y0 = p[0][:2]
        return sum((a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0) for a, b in zip(p, p[1:] + p[:1]))

    # Positions

    def GetPointCount(self):
        return 1 if self._k == 1 else len(self._pts)

    def _at(self, i):
        if isinstance(i, str):
            raise TypeError("argument 2 of type 'int'")
        i = int(i)
        if self._k not in (1, *_LINES):
            said('Incompatible geometry for operation')
        elif not self._pts and self._k == 1 and i == 0:
            pass
        elif 0 <= i < len(self._pts):
            return self._pts[i]
        else:
            said('Index out of bounds')
        return (0.0,) * 4

    def GetPoint(self, iPoint=0):
        return self._at(iPoint)[:3]

    def GetPoint_2D(self, iPoint=0):
        return self._at(iPoint)[:2]

    def GetPointZM(self, iPoint=0):
        return self._at(iPoint)

    def GetX(self, point=0):
        return self._at(point)[0]

    def GetY(self, point=0):
        return self._at(point)[1]

    def GetZ(self, point=0):
        return self._at(point)[2]

    def GetM(self, point=0):
        return self._at(point)[3]

    def GetPoints(self, nCoordDimension=0):
        if self._k not in (1, *_LINES):
            return fail(None, 'Incompatible geometry for operation')
        pts = self._pts or ([(0.0,) * 4] if self._k == 1 else [])
        n = 3 if self._z and int(nCoordDimension) in (0, 3) else 2
        return [p[:n] for p in pts] or None

    def _put(self, i, p, z, m):
        if self._k not in (1, *_LINES):
            return fail(6, 'Incompatible geometry for operation')
        p = tuple(float(v) for v in p)
        if z and not self._z or m and not self._m:
            self._dims(z=z or self._z, m=m or self._m)
        if self._k == 1:
            self._pts = [p]
        elif i is None or i == len(self._pts):
            self._pts.append(p)
        else:
            if i < 0:
                return fail(6, 'Index out of bounds')
            self._pts += [(0.0,) * 4] * (i + 1 - len(self._pts))
            self._pts[i] = p
        return 0

    def AddPoint(self, x, y, z=0):
        return self._put(None, (x, y, z, 0), True, False)

    def AddPoint_2D(self, x, y):
        return self._put(None, (x, y, 0, 0), False, False)

    def AddPointM(self, x, y, m):
        return self._put(None, (x, y, 0, m), False, True)

    def AddPointZM(self, x, y, z, m):
        return self._put(None, (x, y, z, m), True, True)

    def SetPoint(self, point, x, y, z=0):
        return self._put(int(point), (x, y, z, 0), True, False)

    def SetPoint_2D(self, point, x, y):
        return self._put(int(point), (x, y, 0, 0), False, False)

    def SetPointM(self, point, x, y, m):
        return self._put(int(point), (x, y, 0, m), False, True)

    def SetPointZM(self, point, x, y, z, m):
        return self._put(int(point), (x, y, z, m), True, True)

    def SwapXY(self):
        self._map(lambda p: (p[1], p[0], *p[2:]))

    def _map(self, fn):
        for g in self._all():
            g._pts = [fn(p) for p in g._pts]

    def CloseRings(self):
        for g in self._all():
            if g._ring and g._pts and g._pts[0] != g._pts[-1]:
                g._pts.append(g._pts[0])

    # Parts

    def GetGeometryCount(self):
        return len(self._kids)

    def GetGeometryRef(self, geom=0):
        return self._kids[int(geom)] if 0 <= int(geom) < len(self._kids) else None

    def __iter__(self):
        return iter(list(self._kids))

    def __len__(self):
        raise TypeError("object of type 'Geometry' has no len()")

    def __bool__(self):
        return True

    def AddGeometry(self, other):
        return self.AddGeometryDirectly(_missing(other).Clone())

    def AddGeometryDirectly(self, other):
        if self._k not in _HOLDERS or _missing(other)._k not in _PARTS[self._k] or other._ring != (self._k in (3, 17)):
            return fail(3, 'OGR Error: Unsupported geometry type')
        z, m = self._z or other._z, self._m or other._m
        self._kids.append(other)
        self._dims(z, m)
        if self._srs is not None:
            other.AssignSpatialReference(self._srs)
        return 0

    def RemoveGeometry(self, iSubGeom):
        i = int(iSubGeom)
        if not -1 <= i < len(self._kids):
            return fail(6, 'OGR Error: General Error')
        if i < 0:
            self._kids = []
        else:
            del self._kids[i]
        return 0

    # Reference system

    def AssignSpatialReference(self, reference):
        reference = reference.Clone() if reference is not None else None
        for g in self._all():
            g._srs = reference

    def GetSpatialReference(self):
        return self._srs

    def Transform(self, transformation):
        if transformation is None:
            raise TypeError('Received a NULL pointer.')
        pts = list(self._positions())
        moved = transformation._move([p[:3] for p in pts])
        ok = all(math.isfinite(p[0]) and math.isfinite(p[1]) for p in moved)
        if not ok and self._k != 1:
            return fail(6, 'Full reprojection failed')
        at = iter(moved)
        self._map(lambda p: (*next(at)[:2], p[2], p[3]))
        if not ok:
            return fail(6, 'OGR Error: General Error')
        self.AssignSpatialReference(transformation._b)
        return 0

    def TransformTo(self, reference):
        if self._srs is None:
            return fail(6, 'Geometry has no SRS')
        if reference is None:
            raise TypeError('Received a NULL pointer.')
        from .osr import CoordinateTransformation

        return self.Transform(CoordinateTransformation(self._srs, reference))

    # Measuring

    def _bounds(self):
        xs, ys = [], []
        for p in self._positions():
            xs.append(p[0])
            ys.append(p[1])
        return (min(xs), max(xs), min(ys), max(ys)) if xs else None

    def GetEnvelope(self):
        return self._bounds() or (0.0,) * 4

    def GetEnvelope3D(self):
        z = [p[2] for p in self._positions()]
        return (*self.GetEnvelope(), min(z, default=0.0), max(z, default=0.0))

    def Area(self):
        if self._k in (8, 9, 10, 11, 12):
            return self.GetLinearGeometry().Area()
        if self._k == 2:
            return abs(self._turn()) / 2 if self._ring else 0.0
        areas = [abs(k._turn()) / 2 if k._k == 2 and self._k in (3, 17) else k.Area() for k in self._kids]
        return float(areas[0] - sum(areas[1:]) if areas and self._k in (3, 17) else sum(areas))

    GetArea = Area

    def Length(self):
        if self._k in (8, 9, 10, 11, 12):
            return self.GetLinearGeometry().Length()
        return float(sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(self._pts, self._pts[1:])) + sum(k.Length() for k in self._kids))

    def _geodesic(self, what):
        from qgis.core._crs import QgsDistanceArea

        if self._srs is None:
            return fail(-1.0, 'Geometry has no SRS')
        d = QgsDistanceArea()
        crs = self._srs._crs()
        d.setSourceCrs(crs)
        d.setEllipsoid(crs.ellipsoidAcronym())
        g = self.Clone()
        if self._srs._swapped():
            g.SwapXY()
        return abs(getattr(d, what)(g._q()))

    def GeodesicArea(self):
        return self._geodesic('measureArea')

    def GeodesicLength(self):
        return self._geodesic('measureLength') if self.GetDimension() < 2 else self._geodesic('measurePerimeter')

    def Value(self, dfDistance):
        run = 0.0
        for a, b in zip(self._pts, self._pts[1:]):
            d = math.hypot(b[0] - a[0], b[1] - a[1])
            if d and run <= dfDistance <= run + d:
                t = (dfDistance - run) / d
                return Geometry._new(1, self._z, self._m, [tuple(u + (v - u) * t for u, v in zip(a, b))], srs=self._srs)
            run += d
        if not self._pts:
            return Geometry._new(1, srs=self._srs)
        return Geometry._new(1, self._z, self._m, [self._pts[0] if dfDistance <= 0 else self._pts[-1]], srs=self._srs)

    # Questions between two shapes

    def _ask(self, op, other=None):
        from qgis.core._geometry import _need

        return _need(op, self._q(), other._q() if other is not None else None)

    def _apart(self, other):
        a, b = self._bounds(), _missing(other)._bounds()
        return a is None or b is None or a[1] < b[0] or b[1] < a[0] or a[3] < b[2] or b[3] < a[2]

    def _test(self, op, other):
        return False if self._apart(other) else bool(self._ask(op, other))

    def Intersects(self, other):
        return self._test('intersects', other)

    Intersect = Intersects

    def Contains(self, other):
        return self._test('contains', other)

    def Within(self, other):
        return self._test('within', other)

    def Touches(self, other):
        return self._test('touches', other)

    def Crosses(self, other):
        return self._test('crosses', other)

    def Overlaps(self, other):
        return self._test('overlaps', other)

    def Disjoint(self, other):
        return not self.Intersects(other)

    def Equals(self, other):
        o = _missing(other)
        return ((self._k, self._z, self._m, len(self._kids)) == (o._k, o._z, o._m, len(o._kids)) and self._pts == o._pts
                and all(a.Equals(b) for a, b in zip(self._kids, o._kids)))

    Equal = Equals

    def Distance(self, other):
        if self.IsEmpty() or _missing(other).IsEmpty():
            return 0.0
        return float(self._q().distance(other._q()))

    def Distance3D(self, other):
        _missing(other)
        return fail(-1.0, 'SFCGAL support not enabled.')

    def CreatePreparedGeometry(self):
        return PreparedGeometry(self)

    # Shapes made from others

    def _combine(self, op, other, empty):
        from qgis.core._geometry import _need

        return self._answer(_need(op, self._q(), _missing(other)._q()), empty)

    def _kind(self):
        """The simple kind an empty result is written as."""
        return {0: 1, 1: 2, 2: 3}[self.GetDimension()]

    def Intersection(self, other):
        empty = min(self._kind(), _missing(other)._kind())
        return (
            Geometry._new(empty, srs=self._agreed(other)) if self._apart(other) else self._agree(self._combine('intersection', other, empty), other)
        )

    def _agreed(self, other):
        return self._srs if self._srs is not None and other._srs is not None and self._srs.IsSame(other._srs) else None

    def _agree(self, made, other):
        if made is not None:
            made.AssignSpatialReference(self._agreed(other))
        return made

    def Union(self, other):
        return self._agree(self._combine('union', other, self._kind()), other)

    def Difference(self, other):
        return self._agree(self._combine('difference', other, self._kind()), other)

    def SymDifference(self, other):
        return self._agree(self._combine('symDifference', other, self._kind()), other)

    SymmetricDifference = SymDifference

    def _made(self, op, empty, *more):
        from qgis.core._geometry import _need

        return self._answer(_need(op, self._q(), None, *more), empty)

    def UnaryUnion(self):
        return self._made('unaryUnion', self._kind()) if not self.IsEmpty() else self.Clone()

    UnionCascaded = UnaryUnion

    def Buffer(self, distance, quadsecs=30, options=None):
        if isinstance(quadsecs, (list, dict)):
            quadsecs, options = 30, quadsecs
        given = _options(options)
        if isinstance(distance, bool) or not isinstance(distance, (int, float)):
            raise TypeError("Wrong number or type of arguments for overloaded function 'Geometry_Buffer'.")
        if self.IsEmpty():
            return Geometry._new(3, srs=self._srs)
        cap = {'ROUND': 1, 'FLAT': 2, 'BUTT': 2, 'SQUARE': 3}[given.get('ENDCAP_STYLE', 'ROUND').upper()]
        join = {'ROUND': 1, 'MITRE': 2, 'MITER': 2, 'BEVEL': 3}[given.get('JOIN_STYLE', 'ROUND').upper()]
        n = int(given.get('QUADRANT_SEGMENTS', given.get('QUAD_SEGS', quadsecs)))
        if given.get('SINGLE_SIDED', 'NO').upper() in ('YES', 'TRUE', '1'):
            _host.absent('osgeo.ogr.Geometry.Buffer', 'SINGLE_SIDED is not made')
        return self._made('buffer', 3, float(distance), n, cap, join, float(given.get('MITRE_LIMIT', 5)))

    def ConvexHull(self):
        return self._answer(self._q().convexHull(), 7)

    def ConcaveHull(self, ratio, allowHoles=False):
        return self._answer(self._q().concaveHull(float(ratio), bool(allowHoles)), 7)

    def Centroid(self):
        return Geometry._new(1, srs=self._srs) if self.IsEmpty() else self._answer(self._q().centroid(), 1)

    def PointOnSurface(self):
        return Geometry._new(1, srs=self._srs) if self.IsEmpty() else self._answer(self._q().pointOnSurface(), 1)

    def Boundary(self):
        line = lambda g: Geometry._new(2, g._z, g._m, g._pts, srs=self._srs)  # noqa: E731
        if self._k in (3, 6, 17):
            rings = [line(r) for g in self._all() if g._ring for r in [g]]
            return rings[0] if len(rings) == 1 else Geometry._new(5, self._z, self._m, kids=rings, srs=self._srs)
        if self._k in (2, 5):
            ends = {}
            for g in self._all():
                for p in (g._pts[0], g._pts[-1]) if g._pts else ():
                    ends[p[:2]] = (ends.get(p[:2], (0,))[0] + 1, p)
            odd = [Geometry._new(1, self._z, self._m, [p], srs=self._srs) for n, p in ends.values() if n % 2]
            return Geometry._new(4, self._z, self._m, kids=odd, srs=self._srs)
        return Geometry._new(7, srs=self._srs)

    GetBoundary = Boundary

    def Simplify(self, tolerance):
        from qgis.core._geometry import _simplify

        def lines(g):
            if g._k == 2 and len(g._pts) > 2:
                kept = _simplify([p[:2] for p in g._pts], float(tolerance))
                at, pts = 0, []
                for k in kept:
                    while g._pts[at][:2] != tuple(k[:2]):
                        at += 1
                    pts.append(g._pts[at])
                    at += 1
                g._pts = pts
            for k in g._kids:
                lines(k)
            return g

        if self.GetDimension() == 2:
            return self.SimplifyPreserveTopology(tolerance)
        return lines(self.Clone())

    def SimplifyPreserveTopology(self, tolerance):
        return self._made('simplify', self._k, float(tolerance)) if self._k not in (1, 4) else self.Clone()

    def MakeValid(self, options=None):
        return self.Clone() if self.IsValid() else self._made('makeValid', self._k)

    def Normalize(self):
        """Rings start at their lowest corner; outer ones run clockwise, holes the other way."""
        g = self.Clone()
        for p in g._all():
            if p._k == 3:
                for i, r in enumerate(p._kids):
                    if len(r._pts) > 3:
                        pts = r._pts[:-1] if (r._turn() < 0) == (i == 0) else r._pts[:0:-1]
                        at = pts.index(min(pts))
                        r._pts = pts[at:] + pts[:at + 1]
        return g

    def Polygonize(self):
        got = self._made('polygonize', 7)
        if got is not None and got._k in (3, 6):
            got = Geometry._new(7, got._z, got._m, kids=got._kids if got._k == 6 else [got], srs=self._srs)
        return got

    BuildArea = Polygonize

    def DelaunayTriangulation(self, dfTolerance=0.0, bOnlyEdges=False):
        got = self._made('delaunay', 7, float(dfTolerance), bool(bOnlyEdges))
        if got is not None and got._k in (3, 6):
            got = Geometry._new(7, got._z, got._m, kids=got._kids if got._k == 6 else [got], srs=self._srs)
        return got

    def Segmentize(self, dfMaxLength):
        most = float(dfMaxLength)
        if most <= 0:
            return
        for g in self._all():
            if g._k != 2:
                continue
            pts = g._pts[:1]
            for a, b in zip(g._pts, g._pts[1:]):
                n = math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / most - 1e-9)
                pts += [tuple(u + (v - u) * i / n for u, v in zip(a, b)) for i in range(1, n)]
                pts.append(b)
            g._pts = pts

    def GetLinearGeometry(self, dfMaxAngleStepSizeDegrees=0.0, options=None):
        step = math.radians(dfMaxAngleStepSizeDegrees or 4)
        if self._k == 8:
            return Geometry._new(2, self._z, self._m, _arcs(self._pts, step), srs=self._srs)
        kids = [k.GetLinearGeometry(dfMaxAngleStepSizeDegrees) for k in self._kids]
        if self._k == 9:
            pts = []
            for k in kids:
                pts += k._pts[1:] if pts else k._pts
            return Geometry._new(2, self._z, self._m, pts, srs=self._srs)
        if self._k == 10:
            for k in kids:
                k._ring = True
        return Geometry._new({10: 3, 11: 5, 12: 6}.get(self._k, self._k), self._z, self._m, self._pts, kids, self._srs, self._ring)

    def GetCurveGeometry(self, options=None):
        return self.Clone()

    def SetPrecision(self, gridSize, flags=0):
        g = self.Clone()
        if gridSize:
            g._map(lambda p: (round(p[0] / gridSize) * gridSize, round(p[1] / gridSize) * gridSize, *p[2:]))
        return g

    def RemoveLowerDimensionSubGeoms(self):
        if self._k != 7:
            return self.Clone()
        most = self.GetDimension()
        kids = [k.Clone() for k in self._kids if k.GetDimension() == most]
        return kids[0] if len(kids) == 1 else Geometry._new(7, self._z, self._m, kids=kids, srs=self._srs)


class PreparedGeometry(Known):
    def __init__(self, g):
        self._g = g.Clone()

    def Intersects(self, other):
        return self._g.Intersects(other)

    def Contains(self, other):
        return self._g.Contains(other)


def _options(given):
    """GDAL's option lists, `['NAME=value']` or a dict, with the names in capitals."""
    if not given:
        return {}
    pairs = given.items() if isinstance(given, dict) else (str(o).partition('=')[::2] for o in ([given] if isinstance(given, str) else given))
    return {str(k).upper(): str(v) for k, v in pairs}


def _arcs(pts, step):
    """An arc string's positions, a step apart along each arc."""
    out = list(pts[:1])
    for a, b, c in zip(pts[::2], pts[1::2], pts[2::2]):
        d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
        if a[:2] == c[:2]:
            x, y = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        elif abs(d) < 1e-12:
            out += [b, c]
            continue
        else:
            s = [p[0] ** 2 + p[1] ** 2 for p in (a, b, c)]
            x = (s[0] * (b[1] - c[1]) + s[1] * (c[1] - a[1]) + s[2] * (a[1] - b[1])) / d
            y = (s[0] * (c[0] - b[0]) + s[1] * (a[0] - c[0]) + s[2] * (b[0] - a[0])) / d
        r = math.hypot(a[0] - x, a[1] - y)
        t0, t1, t2 = (math.atan2(p[1] - y, p[0] - x) for p in (a, b, c))
        full = 2 * math.pi
        if (t1 - t0) % full <= (t2 - t0) % full and a[:2] != c[:2]:
            sweep = (t2 - t0) % full
        else:
            sweep = (t2 - t0) % full - full
        n = max(2, math.ceil(abs(sweep) / step - 1e-9))
        out += [(x + r * math.cos(t0 + sweep * i / n), y + r * math.sin(t0 + sweep * i / n), a[2] + (c[2] - a[2]) * i / n,
                 a[3] + (c[3] - a[3]) * i / n) for i in range(1, n)]
        out.append(c)
    return out


def _unpickle(wkb, srs, ring):
    g = CreateGeometryFromWkb(wkb)
    g._ring = ring
    if srs:
        from .osr import SpatialReference

        g.AssignSpatialReference(SpatialReference(srs))
    return g


# Reading

def CreateGeometryFromWkt(val, reference=None):
    if not isinstance(val, str):
        raise TypeError('not a string')
    toks, at = _TOKEN.findall(val), 0

    def take(want=None):
        nonlocal at
        t = toks[at]
        at += 1
        if want and t not in want:
            raise ValueError(t)
        return t

    def position(z, m):
        nonlocal at
        v = []
        while toks[at] not in '(),':
            v.append(float(take()))
        if not 2 <= len(v) <= 4 or not all(math.isfinite(x) or x != x for x in v):
            raise ValueError('coordinates')
        if z is None:
            z, m = len(v) > 2, len(v) > 3
        v = v[:2 + z + m] + [0.0] * (2 + z + m - len(v))
        return ((v[0], v[1], v[2] if z else 0.0, v[-1] if m else 0.0), z, m)

    def body(k, z, m):
        nonlocal at
        g = Geometry._new(k, bool(z), bool(m))
        if toks[at].upper() == 'EMPTY':
            at += 1
            return g
        take('(')
        while True:
            if k == 1 or k in _LINES:
                p, pz, pm = position(z, m)
                g._z, g._m = g._z or pz, g._m or pm
                g._pts.append(p)
            else:
                word = toks[at].upper()
                if word in _BY_NAME and word != 'EMPTY' or k == 7:
                    part = shape()
                elif k == 4 and toks[at] != '(' and word != 'EMPTY':
                    p, pz, pm = position(z, m)
                    part = Geometry._new(1, pz, pm, [p])
                else:
                    part = body({3: 2, 4: 1, 5: 2, 6: 3, 9: 2, 10: 2, 11: 2, 12: 3, 15: 3, 16: 17, 17: 2}[k], z, m)
                if part._k not in _PARTS[k]:
                    raise ValueError(word)
                part._ring = k in (3, 17)
                g._kids.append(part)
            if take('),') == ')':
                break
        if k == 1 and len(g._pts) > 1:
            raise ValueError('point')
        if g._kids:
            g._dims(g._z or any(p._z for p in g._kids), g._m or any(p._m for p in g._kids))
        return g

    def shape():
        nonlocal at
        name, z, m = take().upper(), None, None
        for end, zz, mm in (('ZM', 1, 1), ('Z', 1, 0), ('M', 0, 1)):
            if name not in _BY_NAME and name.endswith(end) and name[:-len(end)] in _BY_NAME:
                name, z, m = name[:-len(end)], zz, mm
        if name not in _BY_NAME and name != 'LINEARRING':
            raise LookupError(name)
        flag = toks[at].upper()
        if flag in ('Z', 'M', 'ZM'):
            at += 1
            z, m = 'Z' in flag, 'M' in flag
        g = body(_BY_NAME.get(name, 2), z, m)
        g._ring = name == 'LINEARRING'
        return g

    try:
        g = shape()
    except (ValueError, LookupError) as e:
        return fail(None, 'OGR Error: Unsupported geometry type' if type(e) is LookupError or not val.strip() else 'OGR Error: Corrupt data')
    if reference is not None:
        g.AssignSpatialReference(reference)
    return g


def CreateGeometryFromWkb(nLen, reference=None):
    data = nLen
    if isinstance(data, str):
        data = b''
    data, at = bytes(data), 0

    def read():
        nonlocal at
        end = '<' if data[at] else '>'
        kind, = struct.unpack_from(end + 'I', data, at + 1)
        at += 5 + (4 if kind & 0x20000000 else 0)
        code = kind & 0x1FFFFFFF
        z, m = bool(kind & 0x80000000) or code // 1000 in (1, 3), bool(kind & 0x40000000) or code // 1000 in (2, 3)
        k, n = code % 1000, 2 + z + m
        if k not in _PARTS and k not in (1, *_LINES):
            raise ValueError(k)

        def count():
            nonlocal at
            v, = struct.unpack_from(end + 'I', data, at)
            at += 4
            return v

        def points(c):
            nonlocal at
            v = struct.unpack_from(f'{end}{c * n}d', data, at)
            at += 8 * c * n
            return [(v[i], v[i + 1], v[i + 2] if z else 0.0, v[i + n - 1] if m else 0.0) for i in range(0, c * n, n)]

        g = Geometry._new(k, z, m)
        if k == 1:
            g._pts = [p for p in points(1) if p[0] == p[0]]
        elif k in _LINES:
            g._pts = points(count())
        elif k in (3, 17):
            g._kids = [Geometry._new(2, z, m, points(count()), ring=True) for _ in range(count())]
        else:
            g._kids = [read() for _ in range(count())]
        return g

    try:
        g = read()
    except (struct.error, IndexError, ValueError):
        return fail(None, 'OGR Error: Not enough data to deserialize')
    if reference is not None:
        g.AssignSpatialReference(reference)
    return g


def from_json(j, srs=None):
    """A GeoJSON geometry object. Raises ValueError, KeyError, TypeError or IndexError for what isn't one."""
    if j['type'] == 'GeometryCollection':
        kids = [from_json(p, srs) for p in j['geometries']]
        g = Geometry._new(7, kids=kids, srs=srs)
        g._dims(any(k._z for k in kids))
        return g
    k, z = _BY_NAME[j['type'].upper()], False

    def point(c):
        nonlocal z
        z = z or len(c) > 2
        return float(c[0]), float(c[1]), float(c[2]) if len(c) > 2 else 0.0, 0.0

    def build(k, c):
        if k == 1:
            return Geometry._new(1, pts=[point(c)] if c else (), srs=srs)
        if k == 2:
            return Geometry._new(2, pts=map(point, c), srs=srs)
        kids = [build({3: 2, 4: 1, 5: 2, 6: 3}[k], p) for p in c]
        for p in kids:
            p._ring = k == 3
        return Geometry._new(k, kids=kids, srs=srs)

    g = build(k, j['coordinates'])
    if z:
        g._dims(True)
    return g


def CreateGeometryFromJson(input_string):
    from .osr import OAMS_TRADITIONAL_GIS_ORDER, SpatialReference

    if input_string is None:
        return None
    try:
        srs = SpatialReference('EPSG:4326')
        srs.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER)
        return from_json(json.loads(input_string), srs)
    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
        return fail(None, 'GeoJSON parsing error')


def CreateGeometryFromEnvelope(xmin, ymin, xmax, ymax, srs=None):
    a, b, c, d = map(float, (xmin, ymin, xmax, ymax))
    ring = Geometry._new(2, pts=[(a, b, 0.0, 0.0), (a, d, 0.0, 0.0), (c, d, 0.0, 0.0), (c, b, 0.0, 0.0), (a, b, 0.0, 0.0)], ring=True)
    g = Geometry._new(3, kids=[ring])
    if srs is not None:
        g.AssignSpatialReference(srs)
    return g


# Changing the kind

def ForceToMultiPolygon(geom):
    if geom._k == 3:
        return Geometry._new(6, geom._z, geom._m, kids=[geom], srs=geom._srs)
    if geom._k == 7 and geom._kids and all(k._k in (3, 6) for k in geom._kids):
        return Geometry._new(6, geom._z, geom._m, kids=[p for k in geom._kids for p in (k._kids if k._k == 6 else [k])], srs=geom._srs)
    return geom


def ForceToPolygon(geom):
    if geom._k in (6, 7) and geom._kids and all(k._k == 3 for k in geom._kids):
        return Geometry._new(3, geom._z, geom._m, kids=[r for k in geom._kids for r in k._kids], srs=geom._srs)
    return geom


def ForceToMultiPoint(geom):
    return Geometry._new(4, geom._z, geom._m, kids=[geom], srs=geom._srs) if geom._k == 1 else geom


def ForceToMultiLineString(geom):
    if geom._k == 2:
        return Geometry._new(5, geom._z, geom._m, kids=[geom], srs=geom._srs)
    if geom._k in (3, 6):
        return Geometry._new(
            5, geom._z, geom._m, kids=[Geometry._new(2, g._z, g._m, g._pts, srs=geom._srs) for g in geom._all() if g._ring], srs=geom._srs
        )
    if geom._k == 7 and geom._kids and all(k._k in (2, 5) for k in geom._kids):
        return Geometry._new(5, geom._z, geom._m, kids=[p for k in geom._kids for p in (k._kids if k._k == 5 else [k])], srs=geom._srs)
    return geom


def ForceToLineString(geom):
    if geom._k == 3 and len(geom._kids) == 1:
        return Geometry._new(2, geom._z, geom._m, geom._kids[0]._pts, srs=geom._srs)
    if geom._k != 5 or not geom._kids:
        return geom
    runs = [list(k._pts) for k in geom._kids if k._pts]
    out = runs.pop(0)
    while runs:
        near = next((r for r in runs if r[0][:2] == out[-1][:2]), None)
        if near is None:
            return geom
        out += near[1:]
        runs.remove(near)
    return Geometry._new(2, geom._z, geom._m, out, srs=geom._srs)


def ForceTo(geom_in, eTargetType, options=None):
    flat, g = GT_Flatten(eTargetType), geom_in
    if g._k != flat:
        if g._k == 6 and flat == 3 and len(g._kids) != 1 or g._k in (4, 5) and flat in (1, 2) and len(g._kids) != 1:
            return g
        change = {6: ForceToMultiPolygon, 3: ForceToPolygon, 4: ForceToMultiPoint, 5: ForceToMultiLineString, 2: ForceToLineString}.get(flat)
        if g._k in (4, 5, 6) and len(g._kids) == 1 and g._kids[0]._k == flat:
            g = g._kids[0]
        elif flat == 7:
            g = Geometry._new(7, g._z, g._m, kids=g._kids if g._k in (4, 5, 6) else [g], srs=g._srs)
        elif flat == 3 and g._k == 2 and len(g._pts) > 3 and g._pts[0] == g._pts[-1]:
            g = Geometry._new(3, g._z, g._m, kids=[Geometry._new(2, g._z, g._m, g._pts, srs=g._srs, ring=True)], srs=g._srs)
        elif change:
            g = change(g)
    if flat:
        g._dims(bool(GT_HasZ(eTargetType)), bool(GT_HasM(eTargetType)))
    return g


def BuildPolygonFromEdges(hLineCollection, bBestEffort=0, bAutoClose=0, dfTolerance=0.0):
    runs = [list(g._pts) for g in hLineCollection._all() if g._k == 2 and g._pts]
    near = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1]) <= dfTolerance  # noqa: E731
    rings = []
    while runs:
        out, on = runs.pop(0), True
        while on and not (len(out) > 3 and near(out[0], out[-1])):
            on = False
            for i, r in enumerate(runs):
                if near(r[0], out[-1]) or near(r[-1], out[-1]):
                    r = runs.pop(i)
                    out += (r if near(r[0], out[-1]) else r[::-1])[1:]
                    on = True
                    break
        if not near(out[0], out[-1]):
            if not bAutoClose:
                return fail(None, 'OGR Error: General Error')
            out.append(out[0])
        rings.append(Geometry._new(2, hLineCollection._z, hLineCollection._m, out, ring=True))
    rings.sort(key=lambda r: -abs(r._turn()))
    return Geometry._new(3, hLineCollection._z, hLineCollection._m, kids=rings, srs=hLineCollection._srs)
