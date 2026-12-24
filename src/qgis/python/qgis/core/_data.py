"""Fields, features, requests, spatial trees and the stores that hold a layer's rows."""
import csv
import io
import json
import math
import os
import re

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QDate, QDateTime, QTime
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsCsException
from ._enums import (BOOL, BYTES, DATE, DATETIME, DOUBLE, INT, LIST, LONG, MAP, STRING, TIME, TYPE_NAMES, UINT, Named, Qgis,
                     QgsWkbTypes, field_type)
from ._geometry import QgsGeometry, QgsPointXY, QgsRectangle, _from_json


class QgsEditorWidgetSetup(Checked):
    def __init__(self, kind='', config=None):
        self._kind, self._config = kind, dict(config or {})

    def type(self):
        return self._kind

    def config(self, *a):
        return self._config.get(*a) if a else self._config

    def isNull(self):
        return not self._kind


class QgsDefaultValue(Checked):
    def __init__(self, expression='', applyOnUpdate=False):
        self._x, self._on = expression, applyOnUpdate

    def expression(self):
        return self._x

    def setExpression(self, v):
        self._x = v

    def applyOnUpdate(self):
        return self._on

    def setApplyOnUpdate(self, v):
        self._on = v

    def isValid(self):
        return bool(self._x)

    def __bool__(self):
        return bool(self._x)


class QgsFieldConstraints(Named):
    _start = dict(constraints=0, constraintExpression='', constraintDescription='')

    def setConstraint(self, c, *_):
        self._v['constraints'] |= int(c)

    def setConstraintStrength(self, *_):
        pass


scoped(QgsFieldConstraints, 'Constraint', flag=True, ConstraintNotNull=1, ConstraintUnique=2, ConstraintExpression=4)
scoped(QgsFieldConstraints, 'ConstraintStrength', _='ConstraintStrengthNotSet ConstraintStrengthHard ConstraintStrengthSoft')
scoped(QgsFieldConstraints, 'ConstraintOrigin', _='ConstraintOriginNotSet ConstraintOriginProvider ConstraintOriginLayer')

_WORDS = {'integer': INT, 'int': INT, 'int4': INT, 'int2': INT, 'smallint': INT, 'serial': INT, 'int8': LONG, 'integer64': LONG,
          'long': LONG, 'bigint': LONG, 'double': DOUBLE, 'real': DOUBLE, 'float': DOUBLE, 'float8': DOUBLE, 'numeric': DOUBLE,
          'decimal': DOUBLE, 'string': STRING, 'text': STRING, 'varchar': STRING, 'char': STRING, 'date': DATE, 'time': TIME,
          'datetime': DATETIME, 'timestamp': DATETIME, 'bool': BOOL, 'boolean': BOOL, 'binary': BYTES, 'blob': BYTES, 'map': MAP,
          'json': MAP, 'list': LIST}
_INT_LIMIT = 2 ** 31


class QgsField(Checked):
    def __init__(self, name='', type=0, typeName='', len=0, prec=0, comment='', subType=0):
        if isinstance(name, QgsField):
            self.__dict__.update(name.__dict__)
            return
        self._name, self._type, self._type_name = name, field_type(type), typeName
        self._len, self._prec, self._comment, self._sub = len, prec, comment, field_type(subType)
        self._alias, self._default, self._widget, self._read_only = '', QgsDefaultValue(), QgsEditorWidgetSetup(), False
        self._limits, self._meta = QgsFieldConstraints(), {}

    def name(self):
        return self._name

    def setName(self, v):
        self._name = v

    def type(self):
        return self._type

    def setType(self, v):
        self._type = field_type(v)

    def subType(self):
        return self._sub

    def setSubType(self, v):
        self._sub = field_type(v)

    def typeName(self):
        return self._type_name

    def setTypeName(self, v):
        self._type_name = v

    def length(self):
        return self._len

    def setLength(self, v):
        self._len = v

    def precision(self):
        return self._prec

    def setPrecision(self, v):
        self._prec = v

    def comment(self):
        return self._comment

    def setComment(self, v):
        self._comment = v

    def alias(self):
        return self._alias

    def setAlias(self, v):
        self._alias = v

    def displayName(self):
        return self._alias or self._name

    def displayNameWithAlias(self):
        return f'{self._name} ({self._alias})' if self._alias else self._name

    def displayType(self, showConstraints=False):
        size = f'({self._len}, {self._prec})' if self._len and self._prec else f'({self._len})' if self._len else ''
        return f'{self._type_name}{size}'

    def friendlyTypeString(self):
        return {INT: 'Integer (32 bit)', LONG: 'Integer (64 bit)', DOUBLE: 'Decimal (double)', STRING: 'Text (string)', BOOL: 'Boolean',
                DATE: 'Date', TIME: 'Time', DATETIME: 'Date & Time', BYTES: 'Binary (BLOB)', LIST: 'List', MAP: 'Map'}.get(
            self._type, self._type_name)

    def isNumeric(self):
        return self._type in (INT, LONG, DOUBLE, UINT, 5)

    def isDateOrTime(self):
        return self._type in (DATE, TIME, DATETIME)

    def isReadOnly(self):
        return self._read_only

    def setReadOnly(self, v):
        self._read_only = v

    def constraints(self):
        return self._limits

    def setConstraints(self, v):
        self._limits = v

    def defaultValueDefinition(self):
        return self._default

    def setDefaultValueDefinition(self, v):
        self._default = v

    def editorWidgetSetup(self):
        return self._widget

    def setEditorWidgetSetup(self, v):
        self._widget = v

    def metadata(self, *a):
        return self._meta.get(*a) if a else self._meta

    def setMetadata(self, *a):
        if len(a) == 1:
            self._meta = dict(a[0])
        else:
            self._meta[a[0]] = a[1]

    def splitPolicy(self):
        return Qgis.FieldDomainSplitPolicy.Duplicate

    def displayString(self, v):
        if v is None or v == NULL:
            return 'NULL'
        if isinstance(v, bool):
            return str(v).lower()
        if self._type == DOUBLE and isinstance(v, (int, float)):
            return f'{v:.{self._prec}f}' if self._prec > 0 else _short(v)
        if isinstance(v, QDateTime):
            return v.toString('yyyy-MM-dd HH:mm:ss')
        if isinstance(v, (QDate, QTime)):
            return v.toString('yyyy-MM-dd' if isinstance(v, QDate) else 'HH:mm:ss')
        if isinstance(v, (list, tuple)):
            return ', '.join(map(str, v))
        return str(v)

    def convertCompatible(self, v):
        """The value as this field holds it; a ValueError when it can't."""
        ok, fits = self._fit(v)
        if not ok:
            raise ValueError(self._refusal(v))
        return v if v is None else fits

    def _refusal(self, v):
        if self._type == STRING:
            return f'String of length {len(str(v))} exceeds maximum field length ({self._len})'
        return f'Value "{v}" is not a number' if self._type in (INT, LONG, UINT, DOUBLE) else f'Could not convert value "{v}" to target type'

    def _fit(self, v):
        """Whether a value fits this field, and the value as the field holds it."""
        t = self._type
        if v is None or v == NULL:
            return True, NULL
        try:
            if t == STRING:
                v = v if isinstance(v, str) else _text(v)
                return (True, v) if not self._len or len(v) <= self._len else (False, v[:self._len])
            if t in (INT, LONG, UINT):
                if isinstance(v, str) and not v.strip():
                    return True, NULL
                n = float(v) if isinstance(v, str) else v
                n = int(math.copysign(math.floor(abs(n) + 0.5), n)) if isinstance(n, float) else int(n)
                return (True, n) if t != INT or -_INT_LIMIT <= n < _INT_LIMIT else (False, NULL)
            if t == DOUBLE:
                if isinstance(v, str) and not v.strip():
                    return True, NULL
                n = float(v)
                return True, round(n, self._prec) if self._prec > 0 and self._len > 0 else n
            if t == BOOL:
                if isinstance(v, str):
                    low = v.lower()
                    return (True, low in ('true', 't', '1', 'yes')) if low in ('true', 'false', 't', 'f', '1', '0', 'yes', 'no') else (
                        False, NULL)
                return True, bool(v)
            if t in (DATE, TIME, DATETIME):
                d = _when(v, t)
                return (True, d) if d != NULL else (False, NULL)
        except (TypeError, ValueError, OverflowError):
            return False, NULL
        return True, v

    def __eq__(self, o):
        return isinstance(o, QgsField) and (self._name, self._type, self._len, self._prec, self._alias) == (
            o._name, o._type, o._len, o._prec, o._alias)

    __hash__ = object.__hash__

    def __repr__(self):
        return f'<QgsField: {self._name} ({self._type_name})>' if self._name else '<QgsField: >'


def _short(v):
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    return str(v)


def _text(v):
    if isinstance(v, bool):
        return str(v).lower()
    if isinstance(v, QDateTime):
        return v.toString('yyyy-MM-ddTHH:mm:ss')
    if isinstance(v, (QDate, QTime)):
        return v.toString('yyyy-MM-dd' if isinstance(v, QDate) else 'HH:mm:ss')
    if isinstance(v, (list, dict)):
        return json.dumps(v, default=_text)
    return _short(v)


def _when(v, t):
    import datetime

    if isinstance(v, str):
        v = v.strip()
        found = re.match(r'(\d{4})[-/](\d\d?)[-/](\d\d?)(?:[T ](\d\d?):(\d\d)(?::(\d\d)(?:\.(\d+))?)?)?', v)
        if found:
            y, m, d, h, mi, s, ms = (int((g or '0')[:3]) if i == 6 else int(g or 0) for i, g in enumerate(found.groups()))
            v = QDateTime(QDate(y, m, d), QTime(h, mi, s, ms))
        else:
            found = re.match(r'(\d\d?):(\d\d)(?::(\d\d))?', v)
            if not found:
                return NULL
            v = QTime(*(int(g or 0) for g in found.groups()))
    elif isinstance(v, datetime.datetime):
        v = QDateTime(QDate(v.year, v.month, v.day), QTime(v.hour, v.minute, v.second, v.microsecond // 1000))
    elif isinstance(v, datetime.date):
        v = QDate(v.year, v.month, v.day)
    elif isinstance(v, datetime.time):
        v = QTime(v.hour, v.minute, v.second)
    if t == DATE:
        v = v.date() if isinstance(v, QDateTime) else v if isinstance(v, QDate) else NULL
    elif t == TIME:
        v = v.time() if isinstance(v, QDateTime) else v if isinstance(v, QTime) else NULL
    elif isinstance(v, QDate) and not isinstance(v, QDateTime):
        v = QDateTime(v, QTime(0, 0, 0))
    return v if v != NULL and v.isValid() else NULL


class QgsFields(Checked):
    def __init__(self, other=None):
        self._f, self._from, self._by = list(other or []), {}, None
        if isinstance(other, QgsFields):
            self._from = dict(other._from)

    def _where(self):
        if self._by is None or len(self._by[1]) != len(self._f) or self._by[1] != [f._name for f in self._f]:
            names = [f._name for f in self._f]
            self._by = ({n: i for i, n in reversed(list(enumerate(names)))}, names)
        return self._by[0]

    def append(self, f, origin=1, originIndex=-1):
        if isinstance(f, QgsFields):
            return all([self.append(x) for x in f])
        if f._name in self._where():
            return False
        self._f.append(QgsField(f))
        self._from[f._name] = (int(origin), len(self._f) - 1 if originIndex < 0 else originIndex)
        return True

    def appendExpressionField(self, f, i):
        return self.append(f, 4, i)

    def rename(self, i, name):
        self._f[i] = QgsField(self._f[i])
        self._f[i].setName(name)
        return True

    def remove(self, i):
        del self._f[i]

    def clear(self):
        self._f = []

    def at(self, i):
        return self._f[i]

    field = lambda self, i: self[i]  # noqa: E731

    def __setitem__(self, i, field):
        if not -len(self._f) <= i < len(self._f):
            raise IndexError(i)
        self._f[i] = QgsField(field)

    def __getitem__(self, i):
        if isinstance(i, str):
            n = self.lookupField(i)
            if n < 0:
                raise KeyError(i)
            return self._f[n]
        if isinstance(i, int) and not -len(self._f) <= i < len(self._f):
            raise IndexError(i)
        return self._f[i]

    def __delitem__(self, i):
        del self._f[i]

    def __len__(self):
        return len(self._f)

    count = size = __len__

    def isEmpty(self):
        return not self._f

    def __iter__(self):
        return iter(list(self._f))

    def __contains__(self, name):
        return name in self._where()

    def exists(self, i):
        return 0 <= i < len(self._f)

    def names(self):
        return [f._name for f in self._f]

    def toList(self):
        return list(self._f)

    def indexFromName(self, name):
        return self._where().get(name, -1)

    indexOf = indexFromName

    def lookupField(self, name):
        if name in self._where():
            return self._by[0][name]
        low = str(name).lower()
        for i, f in enumerate(self._f):
            if f._name.lower() == low:
                return i
        for i, f in enumerate(self._f):
            if f._alias and f._alias.lower() == low:
                return i
        return -1

    def fieldOrigin(self, i):
        return QgsFields.FieldOrigin(self._from.get(self._f[i]._name, (1, i))[0])

    def fieldOriginIndex(self, i):
        return self._from.get(self._f[i]._name, (1, i))[1]

    def allAttributesList(self):
        return list(range(len(self._f)))

    def __eq__(self, o):
        return isinstance(o, QgsFields) and self._f == o._f

    __hash__ = object.__hash__

    def __repr__(self):
        return f'<QgsFields: {len(self._f)} fields>'


scoped(QgsFields, 'FieldOrigin', OriginUnknown=0, OriginProvider=1, OriginJoin=2, OriginEdit=3, OriginExpression=4)


class QgsFeature(Checked):
    __slots__ = ('_id', '_a', '_f', '_g', '_ok')

    def __init__(self, a=None, b=None):
        self._ok, self._f, self._a, self._id, self._g = False, None, [], -9223372036854775808, None
        if isinstance(a, QgsFeature):
            self._ok, self._f, self._a, self._id = a._ok, a._f, list(a._a), a._id
            self._g = QgsGeometry(a._g) if a._g is not None else None
        elif isinstance(a, QgsFields):
            self._f, self._a = a, [NULL] * len(a)
        if isinstance(a, int):
            self._id = a
        elif isinstance(b, int):
            self._id = b

    def id(self):
        return self._id

    def setId(self, i):
        self._id = i

    def isValid(self):
        return self._ok

    def setValid(self, v):
        self._ok = v

    def fields(self):
        return self._f if self._f is not None else QgsFields()

    def setFields(self, f, initAttributes=False):
        self._f = f
        if initAttributes:
            self._a = [NULL] * len(f)

    def initAttributes(self, n):
        self._a = [NULL] * n

    def resizeAttributes(self, n):
        self._a = (self._a + [NULL] * n)[:n]

    def padAttributes(self, n):
        self._a += [NULL] * n

    def attributes(self):
        return list(self._a)

    def attributeCount(self):
        return len(self._a)

    def attributeMap(self):
        return dict(zip(self.fields().names(), self._a))

    def setAttributes(self, values):
        self._ok = True
        self._a = [NULL if v is None else v for v in values]

    def _at(self, key):
        if isinstance(key, str):
            i = self._f.lookupField(key) if self._f is not None else -1
            if i < 0:
                raise KeyError(key)
            return i
        if not 0 <= key < len(self._a):
            raise KeyError(str(key))
        return key

    def attribute(self, key):
        try:
            return self._a[self._at(key)]
        except IndexError:
            return NULL
        except KeyError:
            if isinstance(key, str) and self._f is None:
                return NULL
            raise

    def setAttribute(self, key, v):
        i = self._at(key)
        if i >= len(self._a):
            self._a += [NULL] * (i + 1 - len(self._a))
        self._a[i] = NULL if v is None else v
        self._ok = True
        return True

    def deleteAttribute(self, key):
        self._a[self._at(key)] = NULL
        return True

    __getitem__ = attribute
    __setitem__ = setAttribute
    __delitem__ = deleteAttribute

    def __iter__(self):
        return iter(self._a)

    def isUnsetValue(self, i):
        return False

    def fieldNameIndex(self, name):
        return self._f.lookupField(name) if self._f is not None else -1

    def geometry(self):
        return QgsGeometry(self._g) if self._g is not None else QgsGeometry()

    def hasGeometry(self):
        return self._g is not None and not self._g.isNull()

    def setGeometry(self, g):
        self._g = QgsGeometry(g)
        self._ok = True

    def clearGeometry(self):
        self._g = None

    def embeddedSymbol(self):
        return None

    def approximateMemoryUsage(self):
        return 200

    @property
    def __geo_interface__(self):
        return {'type': 'Feature', 'properties': self.attributeMap(),
                'geometry': json.loads(self._g.asJson()) if self.hasGeometry() else None}

    def __eq__(self, o):
        return isinstance(o, QgsFeature) and self._id == o._id and self._a == o._a and (self._g is o._g or (
            self.geometry().equals(o.geometry())))

    def __hash__(self):
        return hash(self._id)

    def __repr__(self):
        return f'<qgis._core.QgsFeature object at {id(self):#x}>'


class QgsFeatureStore(Checked):
    def __init__(self, fields=None, crs=None):
        self._f, self._crs, self._list = fields or QgsFields(), crs or QgsCoordinateReferenceSystem(), []

    def fields(self):
        return self._f

    def crs(self):
        return self._crs

    def addFeature(self, f, *_):
        self._list.append(QgsFeature(f))
        return True

    def addFeatures(self, fs, *_):
        return all([self.addFeature(f) for f in fs])

    def features(self):
        return self._list

    def __len__(self):
        return len(self._list)

    count = __len__


# Spatial tree: packed once (sorted into strips), with later additions kept beside it until they are many


class _Tree:
    def __init__(self, items=()):
        self.boxes = dict(items)  # id -> (x0, y0, x1, y1)
        self._leaves, self._new, self._stale = None, {}, 0

    def add(self, key, box):
        self.boxes[key] = box
        self._new[key] = box

    def remove(self, key):
        if key not in self.boxes:
            return False
        del self.boxes[key]
        self._new.pop(key, None)
        return True

    def _pack(self):
        if self._leaves is not None and len(self._new) < 64 + len(self.boxes) / 8:
            return
        items = sorted(self.boxes.items(), key=lambda i: i[1][0] + i[1][2])
        n, size = len(items), 16
        strip = max(size, math.ceil(math.sqrt(n / size)) * size)
        level = []
        for s in range(0, n, strip):
            part = sorted(items[s:s + strip], key=lambda i: i[1][1] + i[1][3])
            level += [(self._cover([b for _, b in part[i:i + size]]), None, part[i:i + size]) for i in range(0, len(part), size)]
        while len(level) > 1:
            level = [(self._cover([c[0] for c in level[i:i + size]]), level[i:i + size], None) for i in range(0, len(level), size)]
        self._leaves, self._new = level, {}

    @staticmethod
    def _cover(b):
        return min(x[0] for x in b), min(x[1] for x in b), max(x[2] for x in b), max(x[3] for x in b)

    def hits(self, x0, y0, x1, y1):
        self._pack()
        out, stack, boxes = [], list(self._leaves), self.boxes
        while stack:
            b, kids, items = stack.pop()
            if b[0] <= x1 and b[2] >= x0 and b[1] <= y1 and b[3] >= y0:
                if kids:
                    stack += kids
                else:
                    out += [k for k, c in items if c[0] <= x1 and c[2] >= x0 and c[1] <= y1 and c[3] >= y0 and boxes.get(k) is c]
        out += [k for k, c in self._new.items() if c[0] <= x1 and c[2] >= x0 and c[1] <= y1 and c[3] >= y0]
        return out

    def near(self, box, n, limit=0, exact=None):
        import heapq

        def gap(b):
            return math.hypot(max(b[0] - box[2], 0, box[0] - b[2]), max(b[1] - box[3], 0, box[1] - b[3]))

        self._pack()
        count = 0
        heap = [(gap(c[0]), 0, count := count + 1, c) for c in self._leaves]
        heap += [(gap(b), 1, count := count + 1, k) for k, b in self._new.items()]
        heapq.heapify(heap)
        out, last = [], None
        while heap:
            d, kind, _, thing = heapq.heappop(heap)
            if limit and d > limit:
                break
            if len(out) >= n and d > last:
                break
            if kind == 0:
                for c in thing[1] or ():
                    heapq.heappush(heap, (gap(c[0]), 0, count := count + 1, c))
                for k, b in thing[2] or ():
                    if self.boxes.get(k) is b:
                        heapq.heappush(heap, (gap(b), 1, count := count + 1, k))
            elif kind == 1 and exact:
                heapq.heappush(heap, (exact(thing), 2, count := count + 1, thing))
            else:
                out.append(thing)
                last = d
        return out


def _box(g):
    if g is None or g.isNull():
        return None
    r = g.boundingBox()
    b = r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum()
    return b if b[0] <= b[2] and all(map(math.isfinite, b)) else None


class QgsSpatialIndex(Checked):
    def __init__(self, source=None, feedback=None, flags=0):
        if isinstance(source, QgsSpatialIndex):
            self.__dict__.update(source.__dict__)
            return
        self._keep, self._tree, self._geoms = bool(int(flags or 0) if not callable(flags) else 0), _Tree(), {}
        if source is not None and not isinstance(source, type(QgsSpatialIndex.Flag.FlagStoreFeatureGeometries)):
            for f in source.getFeatures() if hasattr(type(source), 'getFeatures') else source:
                if feedback is not None and feedback.isCanceled():
                    break
                self.addFeature(f)
        elif source is not None:
            self._keep = bool(int(source))

    def addFeature(self, f, bounds=None, *_):
        if isinstance(f, QgsFeature):
            box, key = _box(f._g), f.id()
            if self._keep and f._g is not None:
                self._geoms[key] = QgsGeometry(f._g)
        else:
            key, box = f, (bounds.xMinimum(), bounds.yMinimum(), bounds.xMaximum(), bounds.yMaximum())
        if box is None:
            return False
        self._tree.add(key, box)
        return True

    insertFeature = addFeature

    def addFeatures(self, fs, *_):
        return all([self.addFeature(f) for f in fs])

    def deleteFeature(self, f):
        self._geoms.pop(f.id(), None)
        return self._tree.remove(f.id())

    def intersects(self, r):
        return self._tree.hits(r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum())

    def nearestNeighbor(self, what, neighbors=1, maxDistance=0):
        g = what if isinstance(what, QgsGeometry) else QgsGeometry.fromPointXY(QgsPointXY(what))
        exact = (lambda k: self._geoms[k].distance(g)) if self._keep else None
        return self._tree.near(_box(g), neighbors, maxDistance, exact)

    def geometry(self, key):
        return QgsGeometry(self._geoms[key]) if key in self._geoms else QgsGeometry()

    def refs(self):
        return 1

    def size(self):
        return len(self._tree.boxes)


scoped(QgsSpatialIndex, 'Flag', FlagStoreFeatureGeometries=1, flag=True)


class QgsSpatialIndexKDBush(Checked):
    def __init__(self, source, *_):
        self._points = [(f.id(), f.geometry().asPoint()) for f in (source.getFeatures() if hasattr(source, 'getFeatures') else source)
                        if f.hasGeometry()]

    def _found(self, test):
        out = []
        for i, p in self._points:
            if test(p):
                d = QgsSpatialIndexKDBushData()
                d.id, d._p = i, p
                out.append(d)
        return out

    def intersects(self, r):
        return self._found(r.contains)

    def within(self, p, radius):
        return self._found(lambda q: p.distance(q) <= radius)

    def size(self):
        return len(self._points)


class QgsSpatialIndexKDBushData(Checked):
    def point(self):
        return self._p


# Requests


class _Clause(Checked):
    def __init__(self, x, asc=True, nullsFirst=None):
        from ._expression import QgsExpression

        self._x, self._asc = QgsExpression(x), asc
        self._nulls = (not asc) if nullsFirst is None else nullsFirst

    def expression(self):
        return self._x

    def ascending(self):
        return self._asc

    def nullsFirst(self):
        return self._nulls


class QgsFeatureRequest(Checked):
    OrderByClause = _Clause
    OrderBy = list

    def __init__(self, a=None, b=None):
        self._fid = self._fids = self._rect = self._x = self._within = None
        self._ctx, self._limit, self._flags, self._subset, self._order = None, -1, 0, None, []
        self._crs, self._tc, self._check, self._on_invalid, self._feedback = None, None, 0, None, None
        if isinstance(a, QgsFeatureRequest):
            self.__dict__.update(a.__dict__)
            self._order = list(a._order)
        elif isinstance(a, QgsRectangle):
            self._rect = a
        elif isinstance(a, int):
            self._fid = a
        elif a is not None:
            self.setFilterExpression(a.expression() if not isinstance(a, str) else a)
            self._ctx = b

    def setFilterFid(self, i):
        self._fid, self._fids, self._x = i, None, None
        return self

    def setFilterFids(self, ids):
        self._fids, self._fid, self._x = list(ids), None, None
        return self

    def filterFid(self):
        return self._fid if self._fid is not None else -1

    def filterFids(self):
        return set(self._fids or [])

    def setInvalidGeometryCallback(self, fn):
        self._on_invalid = fn
        return self

    def setInvalidGeometryCheck(self, c):
        self._check = int(c)
        return self

    def invalidGeometryCheck(self):
        return QgsFeatureRequest.InvalidGeometryCheck(self._check)

    def setFilterExpression(self, x):
        from ._expression import QgsExpression

        self._x = QgsExpression(x) if x else None
        self._fid = self._fids = None
        return self

    def combineFilterExpression(self, x):
        return self.setFilterExpression(f'({self._x.expression()}) AND ({x})' if self._x else x)

    def filterExpression(self):
        return self._x

    def setExpressionContext(self, c):
        self._ctx = c
        return self

    def expressionContext(self):
        from ._expression import QgsExpressionContext

        self._ctx = self._ctx or QgsExpressionContext()
        return self._ctx

    def setFilterRect(self, r):
        self._rect = r if r is not None and not r.isNull() else None
        return self

    def filterRect(self):
        return self._rect or QgsRectangle()

    def setDistanceWithin(self, g, d):
        self._within = (QgsGeometry(g), d)
        return self

    def setLimit(self, n):
        self._limit = n
        return self

    def limit(self):
        return self._limit

    def setFlags(self, f):
        self._flags = int(f)
        return self

    def flags(self):
        return QgsFeatureRequest.Flag(self._flags)

    def setSubsetOfAttributes(self, names, fields=None):
        names = list(names)
        if fields is not None and names and isinstance(names[0], str):
            names = [i for i in map(fields.lookupField, names) if i >= 0]
        self._subset = names
        return self

    def subsetOfAttributes(self):
        return self._subset or []

    def setNoAttributes(self):
        self._subset = []
        return self

    def addOrderBy(self, x, ascending=True, nullsfirst=None):
        self._order.append(_Clause(x, ascending, nullsfirst))
        return self

    def setOrderBy(self, o):
        self._order = list(o)
        return self

    def orderBy(self):
        return self._order

    def setDestinationCrs(self, crs, context=None):
        self._crs = QgsCoordinateReferenceSystem(crs)
        return self

    def destinationCrs(self):
        return self._crs or QgsCoordinateReferenceSystem()

    def setCoordinateTransform(self, t):
        self._tc = t
        return self

    def coordinateTransform(self):
        return self._tc or QgsCoordinateTransform()

    def setTransformErrorCallback(self, fn):
        self._on_error = fn
        return self

    def setFeedback(self, f):
        self._feedback = f

    def setTimeout(self, *_):
        return self

    setRequestMayBeNested = setSimplifyMethod = setTimeout

    def filterType(self):
        return QgsFeatureRequest.FilterType(1 if self._fid is not None else 3 if self._fids is not None else 2 if self._x else 0)

    def acceptFeature(self, f):
        return next(_filtered([f], self, f.fields(), None, True), None) is not None


scoped(QgsFeatureRequest, 'Flag', NoFlags=0, NoGeometry=1, SubsetOfAttributes=2, ExactIntersect=4, IgnoreStaticNodesDuringExpressionCompilation=8,
       EmbeddedSymbols=16, flag=True)
QgsFeatureRequest.Flags = QgsFeatureRequest.Flag
scoped(QgsFeatureRequest, 'FilterType', _='FilterNone FilterFid FilterExpression FilterFids', FilterRect=1)
scoped(QgsFeatureRequest, 'InvalidGeometryCheck', _='GeometryNoCheck GeometrySkipInvalid GeometryAbortOnInvalid')


def _filtered(rows, q, fields, crs, whole=False):
    """The rows a request keeps, in order, still the store's own (copy before handing out)."""
    from ._expression import QgsExpressionContext

    if not whole and q._fid is not None:
        rows = [r for r in rows if r._id == q._fid]
    elif not whole and q._fids is not None:
        want = set(q._fids)
        rows = (r for r in rows if r._id in want)
    elif whole and (q._fid is not None or q._fids is not None):
        want = {q._fid} if q._fid is not None else set(q._fids)
        rows = [r for r in rows if r._id in want]
    if q._rect is not None and whole:
        b = q._rect.xMinimum(), q._rect.yMinimum(), q._rect.xMaximum(), q._rect.yMaximum()
        rows = [r for r in rows if (c := _box(r._g)) and c[0] <= b[2] and c[2] >= b[0] and c[1] <= b[3] and c[3] >= b[1]]
    if q._rect is not None and q._flags & 4:
        shape = QgsGeometry.fromRect(q._rect)
        rows = (r for r in rows if r._g is not None and r._g.intersects(shape))
    if q._within is not None:
        g, d = q._within
        rows = (r for r in rows if r._g is not None and r._g.distance(g) <= d)
    if q._x is not None:
        ctx = QgsExpressionContext(q._ctx) if q._ctx is not None else QgsExpressionContext()
        ctx.setFields(fields)
        q._x.prepare(ctx)
        source, x = rows, q._x

        def tested():
            for r in source:
                ctx.setFeature(r)
                v = x.evaluate(ctx)
                if x.hasEvalError():
                    return
                if v != NULL and v:
                    yield r

        rows = tested()
    if q._check:
        rows = _checked(rows, q)
    if q._order:
        rows = list(rows)
        for c in reversed(q._order):
            ctx = QgsExpressionContext(q._ctx) if q._ctx is not None else QgsExpressionContext()
            ctx.setFields(fields)
            values = {}
            for r in rows:
                ctx.setFeature(r)
                values[id(r)] = c._x.evaluate(ctx)
            nulls = [r for r in rows if values[id(r)] == NULL]
            rest = [r for r in rows if values[id(r)] != NULL]
            try:
                rest.sort(key=lambda r: _sort_key(values[id(r)]), reverse=not c._asc)
            except TypeError:
                rest.sort(key=lambda r: str(values[id(r)]), reverse=not c._asc)
            rows = nulls + rest if c._nulls else rest + nulls
    if q._limit is not None and q._limit >= 0:
        import itertools

        rows = itertools.islice(rows, q._limit)
    return iter(rows)


def _sort_key(v):
    return (v.lower(), v) if isinstance(v, str) else v


def _checked(rows, q):
    for r in rows:
        if r._g is not None and not r._g.isNull() and not r._g.isGeosValid():
            if q._on_invalid:
                q._on_invalid(QgsFeature(r))
            if q._check == 2:
                return
            continue
        yield r


class QgsFeatureIterator(Checked):
    def __init__(self, make=None):
        self._make = make
        self._it = make() if make else iter(())
        self._closed = make is None

    def __iter__(self):
        return self

    def __next__(self):
        try:
            return next(self._it)
        except StopIteration:
            self._closed = True
            raise

    def nextFeature(self, f):
        try:
            got = next(self._it)
        except StopIteration:
            self._closed = True
            f.setValid(False)
            return False
        f._ok, f._f, f._a, f._id, f._g = True, got._f, got._a, got._id, got._g
        return True

    def rewind(self):
        self._it, self._closed = self._make(), False
        return True

    def close(self):
        self._it, self._closed = iter(()), True
        return True

    def isClosed(self):
        return self._closed

    def isValid(self):
        return self._make is not None


def _deliver(rows, q, fields, crs):
    """Copies of the rows as the caller gets them: fields, wanted attributes, target projection."""
    ct = q._tc or (QgsCoordinateTransform(crs, q._crs) if q._crs is not None and crs is not None else None)
    if ct is not None and ct.isShortCircuited():
        ct = None
    no_shape = q._flags & 1 and not q._flags & 4
    want = set(q._subset) if q._subset is not None else None
    n = len(fields)
    for r in rows:
        f = QgsFeature.__new__(QgsFeature)
        f._ok, f._id, f._f = True, r._id, fields
        f._a = r._a[:n] if want is None else [v if i in want else NULL for i, v in enumerate(r._a[:n])]
        f._g = None if no_shape or r._g is None else QgsGeometry(r._g)
        if ct is not None and f._g is not None:
            try:
                f._g.transform(ct)
            except QgsCsException:
                if getattr(q, '_on_error', None):
                    q._on_error(f)
                continue
        yield f


# Stores: what a vector layer's provider keeps


class _Store:
    """Rows of one layer. `load` fills it the first time they are needed."""

    def __init__(self, wkb=0, crs=None, fields=None, load=None):
        self.wkb, self.crs = wkb, crs or QgsCoordinateReferenceSystem()
        self.fields, self._rows, self._load = fields or QgsFields(), {}, load
        self.next, self.version, self._tree, self._extent = 1, 0, None, None
        self.known = None  # (count, box) from the page, before the rows are here

    @property
    def rows(self):
        if self._load:
            load, self._load = self._load, None
            load(self)
        return self._rows

    def changed(self):
        self.version += 1
        self._tree = self._extent = None

    def _boxes(self):
        return [(k, b) for k, r in self.rows.items() if (b := _box(r._g))]

    def tree(self):
        if self._tree is None:
            self._tree = _Tree(self._boxes())
        return self._tree

    def extent(self):
        if self._load and self.known and self.known[1]:
            return QgsRectangle(*self.known[1])
        if self._extent is None:
            b = self.tree().boxes.values() if self._tree else [b for _, b in self._boxes()]
            self._extent = _Tree._cover(list(b)) if b else None
        return QgsRectangle(*self._extent) if self._extent else QgsRectangle()

    def count(self):
        return self.known[0] if self._load and self.known and self.known[0] is not None else len(self.rows)

    def pick(self, q):
        rows = self.rows
        if q._fid is not None:
            r = rows.get(q._fid)
            rows = [r] if r is not None else []
            if q._rect is None:
                return rows
        if q._rect is not None:
            t = q._rect
            keys = self.tree().hits(t.xMinimum(), t.yMinimum(), t.xMaximum(), t.yMaximum())
            if q._fid is not None:
                return [r for r in rows if r._id in keys]
            keys.sort()
            return [rows[k] for k in keys]
        return list(rows.values())

    def add(self, features, keep_ids=False, strict=False):
        """Copies features in. `strict` is a memory layer's way: what doesn't fit is refused, the rest is kept as it is."""
        ok, out = True, []
        for f in features:
            wrong = None
            r = QgsFeature.__new__(QgsFeature)
            r._ok, r._f = True, self.fields
            r._a = []
            for i, fd in enumerate(self.fields._f):
                fits, v = fd._fit(f._a[i] if i < len(f._a) else NULL)
                if strict:
                    given = f._a[i] if i < len(f._a) else NULL
                    if not fits:
                        wrong = f'Could not store attribute "{fd._name}": {fd._refusal(given)}'
                        break
                    v = float(given) if fd._type == DOUBLE and isinstance(given, (int, float)) else v
                elif not fits and v == NULL and fd._type != STRING:
                    ok = False
                r._a.append(v)
            if wrong:
                self.error, ok = wrong, False
                continue
            r._g = QgsGeometry(f._g) if f._g is not None and not f._g.isNull() else None
            if r._g is not None and self.wkb not in (0, 100):
                have, need = int(r._g.type()), int(QgsWkbTypes.geometryType(self.wkb))
                if have != need:
                    self.error = (f'Could not add feature with geometry type {QgsWkbTypes.displayString(r._g.wkbType())} to layer of '
                                  f'type {QgsWkbTypes.displayString(self.wkb)}')
                    ok = False
                    continue
                if not strict and QgsWkbTypes.isMultiType(self.wkb) and not r._g.isMultipart():
                    r._g.convertToMultiType()
            if keep_ids and f._id is not None and f._id not in self.rows:
                r._id = f._id
                self.next = max(self.next, r._id + 1)
            else:
                r._id = self.next
                self.next += 1
            self.rows[r._id] = r
            out.append(r)
        if out:
            self.changed()
        return ok, out

    error = ''

    def add_fields(self, fields):
        ok = True
        for f in fields:
            f = QgsField(f)
            if not f._type_name:
                f._type_name = {INT: 'integer', LONG: 'int8', DOUBLE: 'double', STRING: 'string', BOOL: 'boolean', DATE: 'date',
                                TIME: 'time', DATETIME: 'datetime'}.get(f._type, TYPE_NAMES.get(f._type, ''))
            if self.fields.append(f):
                for r in self.rows.values():
                    r._a.append(NULL)
            else:
                ok = False
        self.version += 1
        return ok

    def drop_fields(self, ids):
        for i in sorted(set(ids), reverse=True):
            if 0 <= i < len(self.fields):
                self.fields.remove(i)
                for r in self.rows.values():
                    if i < len(r._a):
                        del r._a[i]
        self.version += 1
        return True


def _memory(uri):
    """A store from a "memory" layer's address: `Polygon?crs=EPSG:4326&field=id:integer&field=name:string(20)`."""
    from urllib.parse import parse_qsl, unquote

    kind, _, query = uri.partition('?')
    if kind.startswith('memory:'):
        kind = kind[7:]
    kind = kind.strip().lower()
    wkb = QgsWkbTypes.parseType(kind) if kind not in ('', 'none', 'nogeometry', 'no geometry') else QgsWkbTypes.Type.NoGeometry
    fields, crs = QgsFields(), None
    for key, value in parse_qsl(query.replace('+', '%2B'), keep_blank_values=True):
        if key == 'geometry':
            wkb = QgsWkbTypes.parseType(value) if value.lower() not in ('none', 'nogeometry') else QgsWkbTypes.Type.NoGeometry
        elif key == 'crs':
            crs = QgsCoordinateReferenceSystem(unquote(value))
        elif key == 'field':
            m = re.fullmatch(r'(.*?)(?::\s*(\w[\w ]*?)\s*(?:\(\s*(-?\d+)\s*(?:,\s*(-?\d+)\s*)?\))?\s*(\[\])?)?', value.strip())
            word = (m[2] or 'string').lower()
            t = _WORDS.get(word, STRING)
            size, prec = int(m[3] or (20 if t == DOUBLE else 255)), int(m[4] or (5 if t == DOUBLE else 0))
            fields.append(QgsField(m[1], LIST if m[5] else t, {'int': 'integer', 'long': 'int8', 'bool': 'boolean'}.get(word, word), size, prec))
    return _Store(wkb, crs, fields)


# Reading: GeoJSON (what the page hands over too) and delimited text


def _guess(values):
    kinds = {type(v) for v in values if v is not None}
    if not kinds:
        return STRING
    if kinds == {bool}:
        return BOOL
    if kinds <= {int, bool}:
        return INT if all(-_INT_LIMIT <= int(v) < _INT_LIMIT for v in values if v is not None) else LONG
    if kinds <= {int, float, bool}:
        return DOUBLE
    if kinds == {str}:
        some = [v for v in values if v is not None]
        for t, pattern in ((DATE, r'\d{4}[-/]\d\d[-/]\d\d'), (DATETIME, r'\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?'),
                           (TIME, r'\d\d:\d\d:\d\d(\.\d+)?')):
            if all(re.fullmatch(pattern, v) for v in some):
                return t
        return STRING
    if kinds == {list}:
        return 11 if all(isinstance(x, str) for v in values if v for x in v) else LIST
    return MAP if dict in kinds else STRING


def _fill(store, collection, typed=False):
    """Rows from GeoJSON-shaped features. `typed`: the store's fields are given; otherwise they are worked out."""
    features = collection.get('features', [])
    if not typed:
        names, seen = [], set()
        for f in features:
            for k in f.get('properties') or {}:
                if k not in seen:
                    seen.add(k)
                    names.append(k)
        for n in names:
            t = _guess([(f.get('properties') or {}).get(n) for f in features])
            store.fields.append(QgsField(n, t, TYPE_NAMES.get(t, 'String')))
    names = [f._name for f in store.fields._f]
    fits = [f._fit if f._type in (DATE, TIME, DATETIME) else None for f in store.fields._f]
    kinds, rows = set(), store._rows
    for i, f in enumerate(features):
        r = QgsFeature.__new__(QgsFeature)
        given = f.get('properties') or {}
        r._ok, r._f, r._g = True, store.fields, None
        r._a = [NULL if (v := given.get(n)) is None else fit(v)[1] if fit else v for n, fit in zip(names, fits)]
        r._id = f['id'] if isinstance(f.get('id'), int) and f['id'] not in rows else i
        if f.get('geometry'):
            g = _from_json(f['geometry'])
            if g is not None:
                r._g = QgsGeometry(g)
                kinds.add(int(r._g.wkbType()))
        rows[r._id] = r
    store.next = max(rows, default=-1) + 1
    if not store.wkb:
        flat = {k % 1000 for k in kinds}
        up = 1000 if any(k >= 1000 for k in kinds) else 0
        if not kinds:
            store.wkb = QgsWkbTypes.Type.NoGeometry
        elif len(flat) == 1:
            store.wkb = QgsWkbTypes.Type(flat.pop() + up)
        elif len({k + 3 if k < 4 else k for k in flat}) == 1:
            store.wkb = QgsWkbTypes.Type(max(flat) + up)
        else:
            store.wkb = QgsWkbTypes.Type.Unknown
        if store.wkb in (4, 5, 6, 1004, 1005, 1006):
            for r in rows.values():
                if r._g is not None and not r._g.isMultipart():
                    r._g.convertToMultiType()
    store.changed()


def _geojson(text):
    data = json.loads(text)
    if data.get('type') == 'Feature':
        data = {'features': [data]}
    elif data.get('type') != 'FeatureCollection':
        if 'coordinates' not in data and 'geometries' not in data:
            raise ValueError('not GeoJSON')
        data = {'features': [{'geometry': data, 'properties': {}}]}
    crs = ((data.get('crs') or {}).get('properties') or {}).get('name') if isinstance(data.get('crs'), dict) else None
    store = _Store(0, QgsCoordinateReferenceSystem(crs or 'EPSG:4326'))
    if store.crs.authid() == 'OGC:CRS84':
        store.crs = QgsCoordinateReferenceSystem('EPSG:4326')
    _fill(store, data)
    return store


def _number(text):
    try:
        return int(text)
    except ValueError:
        return float(text)


def _delimited(text, options):
    """Delimited text as its provider's address describes it: `delimiter`, `xField`/`yField`, `wktField`, `crs`, `skipLines`."""
    sep = {'\\t': '\t', 'tab': '\t'}.get(options.get('delimiter', ','), options.get('delimiter', ',')) or ','
    lines = text.splitlines(True)[int(options.get('skipLines', 0)):]
    rows = [r for r in csv.reader(io.StringIO(''.join(lines)), delimiter=sep[0], quotechar=(options.get('quote') or '"')[0]) if r]
    if options.get('useHeader', 'yes').lower() in ('no', 'false'):
        names = [f'field_{i + 1}' for i in range(max(map(len, rows), default=0))]
    else:
        names = rows.pop(0) if rows else []
    if options.get('trimFields', 'no').lower() in ('yes', 'true'):
        names, rows = [n.strip() for n in names], [[v.strip() for v in r] for r in rows]
    names[:1] = [n.lstrip('\ufeff') for n in names[:1]]
    detect = options.get('detectTypes', 'yes').lower() not in ('no', 'false')
    crs = QgsCoordinateReferenceSystem(options.get('crs') or None)
    x, y, w, z = (options.get(k) for k in ('xField', 'yField', 'wktField', 'zField'))
    store = _Store(0 if x or w else QgsWkbTypes.Type.NoGeometry, crs)
    columns = [[(r[i] if i < len(r) and r[i] != '' else None) for r in rows] for i in range(len(names))]
    for i, n in enumerate(names):
        t = STRING
        some = [v for v in columns[i] if v is not None]
        if detect and some:
            try:
                values = [None if v is None else _number(v) for v in columns[i]]
                t = _guess(values)
                columns[i] = values
            except ValueError:
                t = _guess(some)
        if n == w:
            continue
        store.fields.append(QgsField(n or f'field_{i + 1}', t, {INT: 'integer', LONG: 'longlong', DOUBLE: 'double', DATE: 'date',
                                                               DATETIME: 'datetime', TIME: 'time'}.get(t, 'text')))
    kept = [i for i, n in enumerate(names) if n != w]
    for k in range(len(rows)):
        r = QgsFeature()
        r._ok, r._f, r._id = True, store.fields, k + 1
        r._a = [store.fields._f[j]._fit(columns[i][k])[1] for j, i in enumerate(kept)]
        try:
            if w:
                r._g = QgsGeometry.fromWkt(columns[names.index(w)][k] or '')
            elif x:
                px, py = columns[names.index(x)][k], columns[names.index(y)][k]
                if px is not None and py is not None:
                    r._g = QgsGeometry.fromPointXY(QgsPointXY(float(px), float(py)))
        except (ValueError, TypeError):
            continue
        store._rows[r._id] = r
    shapes = {int(r._g.wkbType()) for r in store._rows.values() if r._g is not None and not r._g.isNull()}
    if not store.wkb:
        store.wkb = QgsWkbTypes.Type(max(shapes)) if shapes else QgsWkbTypes.Type.Unknown
    store.next = len(rows) + 1
    store.changed()
    return store


def _asked(meta, key):
    """A store for a layer the page described: its rows are fetched when first used."""
    fields = QgsFields()
    for f in meta.get('fields') or []:
        t = _WORDS.get(str(f.get('type', 'string')).lower(), STRING) if not isinstance(f.get('type'), int) else f['type']
        fd = QgsField(f['name'], t, f.get('typeName') or TYPE_NAMES.get(t, ''), f.get('length', 0), f.get('precision', 0))
        fd.setAlias(f.get('alias', ''))
        fields.append(fd)

    def load(store):
        text = _host.bridge.readLayer(key)
        if hasattr(text, 'then'):
            text = _host.wait_for(text)
        _fill(store, json.loads(text), typed=meta.get('fields') is not None)

    crs = QgsCoordinateReferenceSystem(meta.get('crs') or None)
    wkb = QgsWkbTypes.parseType(meta['geometry']) if meta.get('geometry') else 0
    if meta.get('geometry') in ('None', 'NoGeometry'):
        wkb = QgsWkbTypes.Type.NoGeometry
    store = _Store(wkb, crs, fields, load)
    store.known = (meta.get('count'), meta.get('extent'))
    if not wkb or meta.get('fields') is None:
        store.rows
    return store


def _path_of(uri):
    """The file part and options of a file layer's address: `/a/b.gpkg|layername=roads|subset=x > 1`."""
    path, *more = str(uri).split('|')
    options = dict(m.partition('=')[::2] for m in more)
    if path.startswith('file://'):
        from urllib.parse import unquote, urlsplit

        parts = urlsplit(path)
        path = unquote(parts.path)
        options.update((k, unquote(v)) for k, _, v in (q.partition('=') for q in parts.query.split('&')) if k)
    return path, options


def _open(uri, provider):
    """The store behind an address, or None. The page is asked for what isn't read here."""
    if provider == 'memory':
        return _memory(uri)
    path, options = _path_of(uri)
    if provider == 'delimitedtext' or os.path.exists(path):
        ext = os.path.splitext(path)[1].lower()
        if provider == 'delimitedtext' or ext in ('.csv', '.tsv'):
            if not os.path.exists(path):
                return None
            with open(path, encoding='utf-8-sig', errors='replace', newline='') as f:
                text = f.read()
            if provider != 'delimitedtext':
                store = _delimited(text, {'delimiter': '\t' if ext == '.tsv' else ',', 'detectTypes': 'no'})
                return store
            return _delimited(text, options)
        if ext in ('.geojson', '.json'):
            with open(path, encoding='utf-8-sig') as f:
                try:
                    return _geojson(f.read())
                except ValueError:
                    return None
        if ext in ('.gpkg', '.shp', '.dbf'):
            from ._files import _beside, read_gpkg, read_shp

            if ext == '.dbf':
                path = _beside(path, '.shp') or path

            store = (read_gpkg if ext == '.gpkg' else read_shp)(path, {k.lower(): v for k, v in options.items()})
            for f in store.fields if store is not None and ext != '.gpkg' else ():
                f._len -= f._prec > 0  # QGIS doesn't count the decimal point
            if store is not None:
                return store
    if _host.bridge is None or not getattr(_host.bridge, 'openLayer', None):
        return None
    files = {}
    if os.path.isfile(path):
        stem, folder = os.path.splitext(os.path.basename(path))[0], os.path.dirname(path) or '.'
        shp = path.lower().endswith('.shp')
        for n in os.listdir(folder) if shp else [os.path.basename(path)]:
            if not shp or os.path.splitext(n)[0].lower() == stem.lower():
                with open(os.path.join(folder, n), 'rb') as f:
                    files[n] = f.read()
    from pyodide.ffi import to_js

    got = _host.bridge.openLayer(uri, provider, to_js(files))
    if hasattr(got, 'then'):
        got = _host.wait_for(got)
    if not got:
        return None
    meta = json.loads(got)
    return _asked(meta, meta['key'])


__all__ = [n for n in dir() if n.startswith('Qgs') and n not in ('QgsWkbTypes', 'QgsGeometry', 'QgsPointXY', 'QgsRectangle',
                                                               'QgsCoordinateReferenceSystem', 'QgsCoordinateTransform', 'QgsCsException')]
