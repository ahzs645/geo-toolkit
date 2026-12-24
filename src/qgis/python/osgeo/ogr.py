"""Vector files and layers with GDAL's calls: rows are held in memory and written when the dataset is closed or flushed.
GeoJSON and CSV are read and written here, GeoPackages and shapefiles through `qgis.core._files`, the rest through the page."""
import csv
import io
import json
import math
import os
import re
import sys
import weakref

from qgis import _host
from qgis._raster import file_path

from . import _vector, fill
from ._vector import *  # noqa: F401,F403
from ._vector import (Geometry, GeometryTypeToName, GT_Flatten, GT_HasM, GT_HasZ, GT_SetModifier, Known, _alone, _options, _pair, constants, fail,
                      from_json, said)

__getattr__ = fill('ogr', globals())
UseExceptions, DontUseExceptions, GetUseExceptions = _vector.UseExceptions, _vector.DontUseExceptions, _vector.using
globals().update(constants)

OFTInteger, OFTIntegerList, OFTReal, OFTRealList, OFTString, OFTStringList, OFTWideString, OFTWideStringList, OFTBinary = range(9)
OFTDate, OFTTime, OFTDateTime, OFTInteger64, OFTInteger64List = range(9, 14)
OFSTNone, OFSTBoolean, OFSTInt16, OFSTFloat32, OFSTJSON, OFSTUUID = range(6)
OJUndefined, OJLeft, OJRight = range(3)
OGRERR_NONE, OGRERR_NOT_ENOUGH_DATA, OGRERR_NOT_ENOUGH_MEMORY, OGRERR_UNSUPPORTED_GEOMETRY_TYPE, OGRERR_UNSUPPORTED_OPERATION = range(5)
OGRERR_CORRUPT_DATA, OGRERR_FAILURE, OGRERR_UNSUPPORTED_SRS, OGRERR_INVALID_HANDLE, OGRERR_NON_EXISTING_FEATURE = range(5, 10)
ALTER_NAME_FLAG, ALTER_TYPE_FLAG, ALTER_WIDTH_PRECISION_FLAG, ALTER_NULLABLE_FLAG, ALTER_DEFAULT_FLAG, ALTER_UNIQUE_FLAG = 1, 2, 4, 8, 16, 32
ALTER_DOMAIN_FLAG, ALTER_ALTERNATIVE_NAME_FLAG, ALTER_COMMENT_FLAG, ALTER_ALL_FLAG = 64, 128, 256, 511
ALTER_GEOM_FIELD_DEFN_NAME_FLAG, ALTER_GEOM_FIELD_DEFN_TYPE_FLAG, ALTER_GEOM_FIELD_DEFN_NULLABLE_FLAG = 4096, 8192, 16384
ALTER_GEOM_FIELD_DEFN_SRS_FLAG, ALTER_GEOM_FIELD_DEFN_SRS_COORD_EPOCH_FLAG, ALTER_GEOM_FIELD_DEFN_ALL_FLAG = 32768, 65536, 126976
F_VAL_NULL, F_VAL_GEOM_TYPE, F_VAL_WIDTH, F_VAL_ALLOW_NULL_WHEN_DEFAULT, F_VAL_ALL = 1, 2, 4, 8, -1
NullFID = -1
TZFLAG_UNKNOWN, TZFLAG_LOCALTIME, TZFLAG_MIXED_TZ, TZFLAG_UTC = 0, 1, 2, 100
OFDT_CODED, OFDT_RANGE, OFDT_GLOB = range(3)
OFDSP_DEFAULT, OFDSP_DUPLICATE, OFDSP_GEOMETRY_RATIO = range(3)
OFDMP_DEFAULT, OFDMP_SUM, OFDMP_GEOMETRY_WEIGHTED = range(3)
for _n in (
    'RandomRead SequentialWrite RandomWrite FastSpatialFilter FastFeatureCount FastGetExtent FastGetExtent3D CreateField DeleteField ReorderFields '
    'AlterFieldDefn AlterGeomFieldDefn Transactions DeleteFeature UpsertFeature UpdateFeature FastSetNextByIndex StringsAsUTF8 IgnoreFields '
    'CreateGeomField CurveGeometries MeasuredGeometries ZGeometries Rename FastGetArrowStream FastWriteArrowBatch'
).split():
    globals()['OLC' + _n] = _n
for _n in ('CreateLayer DeleteLayer CreateGeomFieldAfterCreateLayer CurveGeometries Transactions EmulatedTransactions MeasuredGeometries ZGeometries '
           'RandomLayerRead AddFieldDomain DeleteFieldDomain UpdateFieldDomain AddRelationship DeleteRelationship UpdateRelationship').split():
    globals()['ODsC' + _n] = _n
ODsCRandomLayerWrite = 'RandomLayerWrite '
ODrCCreateDataSource, ODrCDeleteDataSource = 'CreateDataSource', 'DeleteDataSource'
del _n

_TYPES = {0: 'Integer', 1: 'IntegerList', 2: 'Real', 3: 'RealList', 4: 'String', 5: 'StringList', 8: 'Binary', 9: 'Date', 10: 'Time', 11: 'DateTime',
          12: 'Integer64', 13: 'Integer64List'}
_LISTS, _INTS, _TIMES = (1, 3, 5, 13), (0, 12), (9, 10, 11)


class _Unset:
    """A field nothing was put in, which isn't the same as a null one."""

    def __deepcopy__(self, _memo):
        return self


UNSET = _Unset()


def GetFieldTypeName(type):  # noqa: A002
    return _TYPES.get(type, '(unknown)')


def GetFieldSubTypeName(type):  # noqa: A002
    return ('None', 'Boolean', 'Int16', 'Float32', 'JSON', 'UUID')[type] if 0 <= type < 6 else 'None'


# Values

_WHEN = re.compile(r'\s*(?:(-?\d{4})[-/](\d\d?)[-/](\d\d?))?(?:(?:^|[T ]+)(\d\d?):(\d\d)(?::(\d\d(?:\.\d*)?))?)?\s*(Z|[+-]\d\d(?::?\d\d)?)?\s*$')


def _date(text):
    """(year, month, day, hour, minute, second, zone) or UNSET."""
    m = _WHEN.match(text)
    if (
        not m
        or m[1] is None
        and m[4] is None
        or m[1]
        and not (re.search(r'\d{4}[-/]\d\d[-/]\d\d', text) and 1 <= int(m[2]) <= 12 and 1 <= int(m[3]) <= 31)
    ):
        return UNSET
    zone = 0
    if m[7]:
        d = m[7].replace(':', '')
        zone = 100 if d == 'Z' else 100 + (-1 if d[0] == '-' else 1) * (int(d[1:3]) * 4 + int(d[3:5] or 0) // 15)
    s = float(m[6] or 0)
    return int(m[1] or 0), int(m[2] or 0), int(m[3] or 0), int(m[4] or 0), int(m[5] or 0), s, zone


def _zone(z, colon=''):
    if z < 2:
        return ''
    n = abs(z - 100) * 15
    return f'{"-" if z < 100 else "+"}{n // 60:02d}' + (f'{colon}{n % 60:02d}' if n % 60 or colon else '')


def _clock(v):
    return f'{v[3]:02d}:{v[4]:02d}:' + (f'{v[5]:02.0f}' if v[5] == int(v[5]) else f'{v[5]:06.3f}')


def _when_text(v, kind):
    day = f'{v[0]:04d}/{v[1]:02d}/{v[2]:02d}'
    return day if kind == OFTDate else _clock(v) if kind == OFTTime else f'{day} {_clock(v)}{_zone(v[6])}'


def _iso(v, kind, utc='Z'):
    day = f'{v[0]:04d}-{v[1]:02d}-{v[2]:02d}'
    if kind != OFTDateTime:
        return day if kind == OFTDate else _clock(v)
    return f'{day}T{_clock(v)}' + (utc if v[6] == 100 else _zone(v[6], ':'))


def _lead(text, pattern):
    m = re.match(r'\s*' + pattern, text)
    return m[0] if m else '0'


def _whole(v, bits=32):
    if isinstance(v, str):
        v = int(_lead(v, r'[-+]?\d+'))
    elif isinstance(v, float) and not math.isfinite(v):
        v = 0
    top = 1 << bits - 1
    return max(-top, min(top - 1, int(v)))


def _real(v):
    return float(_lead(v, r'[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|\s*[-+]?(?:nan|inf)')) if isinstance(v, str) else float(v)


def _plain_text(v):
    return str(int(v)) if isinstance(v, (bool, int)) else f'{v:.16g}' if isinstance(v, float) else v


def _as(d, v):
    """A value as a field of this definition holds it."""
    if v is None or v is UNSET:
        return v
    t, many = d._type, isinstance(v, (list, tuple)) and not (d._type in _TIMES and isinstance(v, tuple))
    if t in _LISTS:
        one = {1: _whole, 3: _real, 5: _plain_text, 13: lambda x: _whole(x, 64)}[t]
        return [one(x) for x in (v if many else [v])]
    if t == OFTBinary:
        return v.encode() if isinstance(v, str) else bytes(v) if isinstance(v, (bytes, bytearray)) else str(v).encode()
    if t in _TIMES:
        if isinstance(v, tuple):
            v = (*v[:3], 0, 0, 0.0, 0) if t == OFTDate else v
            return v
        return _date(v) if isinstance(v, str) else UNSET
    if many:
        return _list_text(v) if t == OFTString else _as(d, v[0]) if len(v) == 1 else UNSET
    if isinstance(v, tuple):
        v = _when_text(v, OFTDateTime)
    if isinstance(v, (bytes, bytearray)):
        v = bytes(v).hex().upper()
    if t in _INTS:
        v = _whole(v, 64 if t == OFTInteger64 else 32)
        return int(bool(v)) if d._sub == OFSTBoolean else max(-32768, min(32767, v)) if d._sub == OFSTInt16 else v
    if t == OFTReal:
        return _real(v)
    return _plain_text(v)


def _list_text(v):
    return f'({len(v)}:{",".join(_plain_text(x) if not isinstance(x, float) else f"{x:.16g}" for x in v)})'


def _text(d, v):
    """A value as GetFieldAsString says it."""
    if v is None or v is UNSET:
        return ''
    if d._type == OFTReal:
        return f'{v:.{d._prec}f}' if d._width else f'{v:.15g}'
    if d._type in _TIMES:
        return _when_text(v, d._type)
    return _list_text(v) if d._type in _LISTS else v.hex().upper() if d._type == OFTBinary else _plain_text(v)


def _python(d, v):
    """A value as GetField gives it."""
    if v is None or v is UNSET:
        return None
    if d._type in _TIMES or d._type == OFTBinary:
        return _text(d, v)
    return bool(v) if d._sub == OFSTBoolean and d._type == OFTInteger else list(v) if isinstance(v, list) else v


# Definitions

class FieldDefn(Known):
    def __init__(self, name_null_ok='unnamed', field_type=OFTString):
        if not isinstance(name_null_ok, str):
            raise TypeError('A field needs a name')
        self._name, self._type, self._sub, self._width, self._prec = name_null_ok, int(field_type), OFSTNone, 0, 0
        self._null, self._unique, self._default, self._alias, self._comment, self._domain, self._skip = 1, 0, None, '', '', '', 0
        if self._type not in _TYPES:
            raise TypeError('Unsupported field type')

    def _copy(self):
        d = FieldDefn.__new__(FieldDefn)
        d.__dict__.update(self.__dict__)
        return d

    def GetName(self):
        return self._name

    GetNameRef = GetName

    def SetName(self, name):
        self._name = name

    def GetType(self):
        return self._type

    def SetType(self, type):  # noqa: A002
        self._type = int(type)

    def GetSubType(self):
        return self._sub

    def SetSubType(self, type):  # noqa: A002
        self._sub = int(type)

    def GetTypeName(self):
        return GetFieldTypeName(self._type)

    def GetFieldTypeName(self, type):  # noqa: A002
        return GetFieldTypeName(type)

    def GetWidth(self):
        return self._width

    def SetWidth(self, width):
        self._width = max(0, int(width))

    def GetPrecision(self):
        return self._prec

    def SetPrecision(self, precision):
        self._prec = int(precision)

    def IsNullable(self):
        return int(self._null)

    def SetNullable(self, bNullable):
        self._null = int(bool(bNullable))

    def IsUnique(self):
        return int(self._unique)

    def SetUnique(self, bUnique):
        self._unique = int(bool(bUnique))

    def GetDefault(self):
        return self._default

    def SetDefault(self, pszValue):
        self._default = pszValue

    def IsDefaultDriverSpecific(self):
        return 0

    def GetAlternativeName(self):
        return self._alias

    GetAlternativeNameRef = GetAlternativeName

    def SetAlternativeName(self, alternativeName):
        self._alias = alternativeName or ''

    def GetComment(self):
        return self._comment

    def SetComment(self, comment):
        self._comment = comment or ''

    def GetDomainName(self):
        return self._domain

    def SetDomainName(self, name):
        self._domain = name or ''

    def GetJustify(self):
        return 0

    def SetJustify(self, justify):
        pass

    def IsIgnored(self):
        return int(self._skip)

    def SetIgnored(self, bIgnored):
        self._skip = int(bool(bIgnored))

    def GetTZFlag(self):
        return 0

    def SetTZFlag(self, tzflag):
        pass

    def Destroy(self):
        pass

    name, type, width = property(GetName, SetName), property(GetType, SetType), property(GetWidth, SetWidth)
    precision, justify = property(GetPrecision, SetPrecision), property(GetJustify, SetJustify)


class GeomFieldDefn(Known):
    def __init__(self, name_null_ok='', field_type=0):
        self._name, self._type, self._srs, self._null = name_null_ok or '', int(field_type), None, 1

    def GetName(self):
        return self._name

    GetNameRef = GetName

    def SetName(self, name):
        self._name = name

    def GetType(self):
        return self._type

    def SetType(self, type):  # noqa: A002
        self._type = int(type)

    def GetSpatialRef(self):
        return self._srs

    def SetSpatialRef(self, srs):
        self._srs = srs.Clone() if srs is not None else None

    def IsNullable(self):
        return int(self._null)

    def SetNullable(self, bNullable):
        self._null = int(bool(bNullable))

    def IsIgnored(self):
        return 0

    def SetIgnored(self, bIgnored):
        pass

    name, type = property(GetName, SetName), property(GetType, SetType)
    srs = property(GetSpatialRef, SetSpatialRef)


class FeatureDefn(Known):
    def __init__(self, name_null_ok='unnamed'):
        self._name, self._f, self._g = name_null_ok, [], GeomFieldDefn()

    def _copy(self):
        d = FeatureDefn(self._name)
        d._f = [f._copy() for f in self._f]
        d._g.__dict__.update(self._g.__dict__)
        return d

    def _index(self, name):
        """A field by name (any case) or number; -1 without one."""
        if isinstance(name, str):
            low = name.lower()
            return next((i for i, f in enumerate(self._f) if f._name == name), next((i for i, f in enumerate(self._f) if f._name.lower() == low), -1))
        return int(name) if 0 <= int(name) < len(self._f) else -1

    def GetName(self):
        return self._name

    def GetFieldCount(self):
        return len(self._f)

    def GetFieldDefn(self, i):
        i = self._index(i)
        return self._f[i] if i >= 0 else fail(None, 'Invalid index')

    def GetFieldIndex(self, field_name):
        if not isinstance(field_name, str):
            raise TypeError('not a string')
        return self._index(field_name)

    def AddFieldDefn(self, defn):
        self._f.append(defn._copy())

    def DeleteFieldDefn(self, idx):
        if self._index(idx) < 0:
            return fail(6, 'Invalid index')
        del self._f[idx]
        return 0

    def GetGeomType(self):
        return self._g._type

    def SetGeomType(self, geom_type):
        self._g._type = int(geom_type)

    def GetGeomFieldCount(self):
        return int(self._g._type != 100)

    def GetGeomFieldDefn(self, i=0):
        return self._g if self._g._type != 100 and (i == 0 or i == self._g._name) else fail(None, 'Invalid index')

    def GetGeomFieldIndex(self, field_name):
        return 0 if self._g._type != 100 and self._g._name.lower() == field_name.lower() else -1

    def AddGeomFieldDefn(self, defn):
        if self._g._type != 100:
            _host.absent('osgeo.ogr.FeatureDefn.AddGeomFieldDefn', 'a layer has one geometry column')
        self._g.__dict__.update(defn.__dict__)

    def IsGeometryIgnored(self):
        return 0

    def SetGeometryIgnored(self, bIgnored):
        pass

    def IsStyleIgnored(self):
        return 0

    def SetStyleIgnored(self, bIgnored):
        pass

    def IsSame(self, other):
        return int(
            [(f._name, f._type, f._sub, f._width, f._prec) for f in self._f] == [(f._name, f._type, f._sub, f._width, f._prec) for f in other._f]
            and self._g._type == other._g._type
        )

    def GetReferenceCount(self):
        return 1

    def Destroy(self):
        pass


class Feature(Known):
    def __init__(self, feature_def):
        if not isinstance(feature_def, FeatureDefn):
            raise TypeError("Received a NULL pointer." if feature_def is None else 'A feature needs a FeatureDefn')
        put = object.__setattr__
        put(self, '_d', feature_def)
        put(self, '_v', [UNSET] * len(feature_def._f))
        for name, v in (('_fid', NullFID), ('_g', None), ('_shared', None), ('_style', None)):
            put(self, name, v)

    # Fields as attributes and items

    def __getattr__(self, key):
        if key.startswith('_'):
            raise AttributeError(key)
        i = self._d._index(key)
        if i >= 0:
            return self.GetField(i)
        if self._d._g._name and self._d._g._name == key:
            return self.GetGeometryRef()
        raise AttributeError(key)

    def __setattr__(self, key, value):
        if key.startswith('_') or (i := self._d._index(key)) < 0:
            object.__setattr__(self, key, value)
        else:
            self[i] = value

    def __getitem__(self, key):
        i = self._d._index(key)
        if i >= 0:
            return self.GetField(i)
        if isinstance(key, str) and self._d._g._name and self._d._g._name.lower() == key.lower():
            return self.GetGeometryRef()
        raise (KeyError if isinstance(key, str) else IndexError)('Illegal field requested in GetField()')

    def __setitem__(self, key, value):
        i = self._d._index(key)
        if i < 0:
            if isinstance(value, Geometry) and self._d._g._type != 100 and key == self._d._g._name:
                self.SetGeometry(value)
                return
            raise KeyError('Illegal field requested in SetField()')
        self._put(i, value)

    def __iter__(self):
        for i in range(len(self._d._f)):
            yield self.GetField(i)
        if self._d._g._type != 100 and self._geometry() is not None:
            yield self.GetGeometryRef()

    def __contains__(self, key):
        return self._d._index(key) >= 0

    def keys(self):
        return [f._name for f in self._d._f]

    def items(self):
        return {f._name: self.GetField(i) for i, f in enumerate(self._d._f)}

    def _put(self, i, value):
        self._fill()
        d = self._d._f[i]
        if hasattr(value, 'isoformat') and d._type in (*_TIMES, OFTString):
            value = value.isoformat()
        elif hasattr(value, 'tolist'):
            value = value.tolist()
        self._v[i] = _as(d, value)

    def _fill(self):
        self._v.extend([UNSET] * (len(self._d._f) - len(self._v)))

    def _at(self, which):
        """The definition and value of a field, or (None, UNSET) and a message."""
        i = self._d._index(which)
        if i < 0:
            said(f"No such field: '{which}'")
            return None, UNSET
        self._fill()
        return self._d._f[i], self._v[i]

    def GetField(self, fld_index):
        i = self._d._index(fld_index)
        if i < 0:
            raise KeyError('Illegal field requested in GetField()')
        self._fill()
        return _python(self._d._f[i], self._v[i])

    def SetField(self, *args):
        if len(args) not in (2, 8):
            raise TypeError("Wrong number or type of arguments for overloaded function 'Feature_SetField'.")
        which, value = args[0], args[1] if len(args) == 2 else tuple(args[1:])
        if len(args) == 2:
            value = value.item() if hasattr(value, 'item') and getattr(value, 'ndim', 1) == 0 else value
            if value is not None and not isinstance(value, (str, int, float)):
                raise TypeError("Wrong number or type of arguments for overloaded function 'Feature_SetField'.")
        else:
            y, m, d, h, mi, s, z = value
            value = (int(y), int(m), int(d), int(h), int(mi), float(s), int(z))
        i = self._d._index(which)
        if i < 0:
            return fail(None, f"No such field: '{which}'")
        self._put(i, value)

    def _set_as(self, which, value):
        i = self._d._index(which)
        if i < 0:
            return fail(None, f"No such field: '{which}'")
        self._put(i, value)

    SetFieldInteger64 = SetFieldString = SetFieldDouble = SetFieldInteger = _set_as
    SetFieldStringList = SetFieldIntegerList = SetFieldInteger64List = SetFieldDoubleList = SetFieldBinary = _set_as

    def SetFieldBinaryFromHexString(self, which, value):
        self._set_as(which, bytes.fromhex(value))

    def GetFieldAsString(self, which):
        d, v = self._at(which)
        return _text(d, v) if d else None

    def GetFieldAsInteger(self, which):
        d, v = self._at(which)
        return _whole(v) if d and isinstance(v, (int, float, str)) else 0 if d else None

    def GetFieldAsInteger64(self, which):
        d, v = self._at(which)
        return _whole(v, 64) if d and isinstance(v, (int, float, str)) else 0 if d else None

    def GetFieldAsDouble(self, which):
        d, v = self._at(which)
        return _real(v) if d and isinstance(v, (int, float, str)) else 0.0 if d else None

    def GetFieldAsDateTime(self, which):
        d, v = self._at(which)
        return list(v) if isinstance(v, tuple) else [0, 0, 0, 0, 0, 0.0, 0]

    def GetFieldAsISO8601DateTime(self, which, options=None):
        d, v = self._at(which)
        return _iso(v, OFTDateTime) if isinstance(v, tuple) else ''

    def GetFieldAsBinary(self, which):
        d, v = self._at(which)
        return bytearray(v) if isinstance(v, bytes) else bytearray((v or '').encode()) if isinstance(v, str) else None

    def _list(self, which, kinds):
        d, v = self._at(which)
        return list(v) if d and d._type in kinds and isinstance(v, list) else []

    def GetFieldAsStringList(self, which):
        return self._list(which, (OFTStringList,))

    def GetFieldAsIntegerList(self, which):
        return self._list(which, (OFTIntegerList,))

    def GetFieldAsInteger64List(self, which):
        return self._list(which, (OFTInteger64List, OFTIntegerList))

    def GetFieldAsDoubleList(self, which):
        return self._list(which, (OFTRealList,))

    def IsFieldSet(self, which):
        return self._at(which)[1] is not UNSET

    def IsFieldNull(self, which):
        return self._at(which)[1] is None

    def IsFieldSetAndNotNull(self, which):
        return self._at(which)[1] not in (None, UNSET)

    def UnsetField(self, which):
        if self._at(which)[0]:
            self._v[self._d._index(which)] = UNSET

    def SetFieldNull(self, which):
        if self._at(which)[0]:
            self._v[self._d._index(which)] = None

    def GetFieldCount(self):
        return len(self._d._f)

    def GetFieldIndex(self, field_name):
        return self._d.GetFieldIndex(field_name)

    def GetFieldDefnRef(self, which):
        return self._d.GetFieldDefn(which)

    def GetFieldType(self, which):
        d = self._at(which)[0]
        return d._type if d else None

    def GetDefnRef(self):
        return self._d

    def GetFID(self):
        return self._fid

    def SetFID(self, fid):
        self._fid = int(fid)
        return 0

    def FillUnsetWithDefault(self, bNotNullableOnly=False, options=None):
        self._fill()
        for i, d in enumerate(self._d._f):
            if self._v[i] is UNSET and d._default is not None and not (bNotNullableOnly and d._null):
                self._v[i] = _as(d, d._default.strip("'"))

    def Validate(self, flags=F_VAL_ALL, bEmitError=True):
        self._fill()
        return all(d._null or v is not None and v is not UNSET for d, v in zip(self._d._f, self._v))

    # Geometry

    def _geometry(self):
        """The feature's own geometry; what it shares with its layer is copied the first time it is asked for."""
        if self._shared is not None:
            self._g, self._shared = _shape(self._shared, self._d._g._srs).Clone(), None
        return self._g

    def GetGeometryRef(self):
        return self._geometry()

    def geometry(self):
        return self._geometry()

    def SetGeometry(self, geom):
        return self.SetGeometryDirectly(geom.Clone() if geom is not None else None)

    def SetGeometryDirectly(self, geom):
        if geom is not None and not isinstance(geom, Geometry):
            raise TypeError("argument 2 of type 'OGRGeometryShadow *'")
        self._g, self._shared = geom, None
        return 0

    def StealGeometry(self, *_):
        g = self._geometry()
        self._g = None
        return g

    def GetGeomFieldCount(self):
        return self._d.GetGeomFieldCount()

    def GetGeomFieldDefnRef(self, i):
        return self._d.GetGeomFieldDefn(i)

    def GetGeomFieldIndex(self, field_name):
        return self._d.GetGeomFieldIndex(field_name)

    def GetGeomFieldRef(self, which):
        return self._geometry() if which in (0, self._d._g._name) else None

    def SetGeomField(self, which, geom):
        return self.SetGeometry(geom) if which in (0, self._d._g._name) else fail(6, 'Invalid index')

    SetGeomFieldDirectly = SetGeomField

    # The rest

    def GetStyleString(self):
        return self._style

    def SetStyleString(self, the_string):
        self._style = the_string

    def GetNativeData(self):
        return None

    GetNativeMediaType = GetNativeData

    def Clone(self):
        f = Feature(self._d)
        self._fill()
        f._v, f._fid, f._style = list(self._v), self._fid, self._style
        f._g = self._geometry().Clone() if self._geometry() is not None else None
        return f

    def SetFrom(self, other, forgiving=1):
        return self.SetFromWithMap(other, forgiving, [self._d._index(f._name) for f in other._d._f])

    def SetFromWithMap(self, other, forgiving, field_map):
        self._fill()
        other._fill()
        if not forgiving and -1 in field_map:
            return fail(6, 'OGR Error: General Error')
        for v, i in zip(other._v, field_map):
            if i >= 0:
                self._v[i] = _as(self._d._f[i], v)
        self._style = other._style
        return self.SetGeometry(other._geometry())

    def Equal(self, feature):
        a, b = self._geometry(), feature._geometry()
        self._fill()
        feature._fill()
        return bool(self._fid == feature._fid and self._d.IsSame(feature._d) and self._v == feature._v and (a is None) == (b is None) and (
            a is None or a.Equals(b)))

    def ExportToJson(self, as_object=False, options=None):
        g = self._geometry()
        shape = g.ExportToJson(options) if g is not None else None
        out = {'type': 'Feature', 'geometry': json.loads(shape) if shape else None, 'properties': {
            f._name: v if (v := self.GetField(i)) is not None or f._sub != OFSTBoolean else False for i, f in enumerate(self._d._f)}}
        if self._fid != NullFID:
            out['id'] = self._fid
        return out if as_object else json.dumps(out)

    def DumpReadableAsString(self, options=None):
        self._fill()
        out = [f'OGRFeature({self._d._name}):{self._fid}']
        for d, v in zip(self._d._f, self._v):
            if v is not UNSET:
                kind = d.GetTypeName() + (f'({GetFieldSubTypeName(d._sub)})' if d._sub else '')
                out.append(f'  {d._name} ({kind}) = {"(null)" if v is None else _text(d, v)}')
        if self._style:
            out.append(f'  Style = {self._style}')
        if self._geometry() is not None:
            out.append('  ' + self._geometry().ExportToIsoWkt())
        return '\n'.join(out) + '\n\n'

    __str__ = DumpReadableAsString

    def __repr__(self):
        return self.DumpReadableAsString()

    def DumpReadable(self):
        print(self.DumpReadableAsString())

    def __reduce__(self):
        raise TypeError("cannot pickle 'Feature' object")

    def __copy__(self):
        return self.Clone()

    def __deepcopy__(self, _memo):
        return self.Clone()

    def Destroy(self):
        pass


# The rows behind a layer

def _shape(raw, srs=None):
    """A row's geometry, which is kept as its file had it until it is asked for."""
    if isinstance(raw, Geometry):
        return raw
    if isinstance(raw, bytes):
        g = _vector.CreateGeometryFromWkb(raw[8 + (0, 32, 48, 48, 64)[raw[3] >> 1 & 7]:]) if raw[:2] == b'GP' else _vector.CreateGeometryFromWkb(raw)
    elif isinstance(raw, dict):
        g = from_json(raw)
    else:
        g = Geometry._of(raw._g)
    if g is not None and srs is not None:
        for p in g._all():
            p._srs = srs
    return g


class _Table:
    """`rows` holds [values, geometry] by number; `load` fills it the first time they are needed."""

    def __init__(self, name, defn=None, load=None, first=0):
        self.defn = defn or FeatureDefn(name)
        self.defn._name = name
        self._rows, self._load, self.next = {}, load, first
        self.first, self.version, self.dirty, self.fid, self.options = first, 0, False, '', {}
        self.notes, self.holes, self.given = {}, 0, set()

    @property
    def rows(self):
        if self._load:
            load, self._load = self._load, None
            load(self)
            self.next = max(self._rows, default=self.first - 1) + 1
        return self._rows

    def geom(self, fid):
        row = self.rows[fid]
        if row[1] is not None and not isinstance(row[1], Geometry):
            row[1] = _shape(row[1], self.defn._g._srs)
        return row[1]

    def touch(self):
        self.version += 1
        self.dirty = True

    def pack(self):
        """Numbers the rows again, as a shapefile without its deleted rows is."""
        self._rows = dict(enumerate(self.rows.values(), self.first))
        self.next, self.holes = self.first + len(self._rows), 0
        self.touch()

    def add(self, values, geometry, fid=None):
        rows = self.rows
        if fid is None:
            while self.next in rows:
                self.next += 1
            fid = self.next
            self.next += 1
        elif self.fid:
            self.next = max(self.next, fid + 1)
        late = rows and fid < next(reversed(rows))
        rows[fid] = [values, geometry]
        if late:
            self._rows = dict(sorted(rows.items()))
        return fid


def _in_order(srs):
    """A layer's own copy of a reference system: its data are x, y whatever the authority says."""
    from .osr import OAMS_CUSTOM, OAMS_TRADITIONAL_GIS_ORDER

    if srs is None:
        return None
    srs = srs.Clone()
    if srs.GetAxisMappingStrategy() != OAMS_CUSTOM:
        srs.SetAxisMappingStrategy(OAMS_TRADITIONAL_GIS_ORDER)
    return srs


class Layer(Known):
    def __init__(self, table, ds=None):
        self._t, self._ds = table, weakref.ref(ds) if ds is not None else lambda: None
        self._alive = None
        self._where, self._picked, self._around, self._box = None, None, None, None
        self._keys, self._pos = None, 0

    # What it is

    @property
    def _d(self):
        return self._t.defn

    def _kind(self):
        ds = self._ds()
        return ds._driver._name if ds is not None else 'Memory'

    def _locked(self):
        ds = self._ds()
        return ds is not None and not ds._update

    def _refuse(self, what):
        return fail(6, f'{what} : unsupported operation on a read-only datasource.')

    def GetName(self):
        return self._d._name

    GetDescription = GetName

    def GetGeomType(self):
        return self._d._g._type

    def GetLayerDefn(self):
        return self._d

    @property
    def schema(self):
        return list(self._d._f)

    def GetSpatialRef(self):
        return self._d._g._srs

    def GetFIDColumn(self):
        return self._t.fid

    def GetGeometryColumn(self):
        return self._d._g._name

    def GetMetadata(self, domain=''):
        return dict(self._t.notes) if not domain else {}

    GetMetadata_Dict = GetMetadata

    def GetMetadata_List(self, domain=''):
        return [f'{k}={v}' for k, v in self.GetMetadata(domain).items()]

    def GetMetadataItem(self, name, domain=''):
        return self.GetMetadata(domain).get(name)

    def SetMetadata(self, metadata, domain=''):
        self._t.notes = {k: v for k, v in (metadata.items() if isinstance(metadata, dict) else (m.partition('=')[::2] for m in metadata or ()))}
        return 0

    def SetMetadataItem(self, name, value, domain=''):
        self._t.notes[name] = value
        return 0

    def GetRefCount(self):
        return 1

    def GetDataset(self):
        return self._ds()

    def TestCapability(self, cap):
        can = {'RandomRead', 'FastFeatureCount', 'FastGetExtent', 'FastSetNextByIndex', 'FastSpatialFilter', 'StringsAsUTF8', 'MeasuredGeometries',
               'CurveGeometries', 'ZGeometries'}
        if not self._locked():
            can |= {'SequentialWrite', 'RandomWrite', 'CreateField', 'DeleteField', 'ReorderFields', 'AlterFieldDefn', 'DeleteFeature', 'Rename',
                    'UpdateFeature', 'UpsertFeature'} | ({'Transactions'} if self._kind() == 'GPKG' else set())
        return cap in can

    def Rename(self, new_name):
        if self._locked():
            return self._refuse('Rename')
        ds = self._ds()
        if ds is not None:
            ds._gone.append(self._d._name)
        self._d._name = new_name
        self._t.touch()
        return 0

    # Reading

    def _matching(self):
        """The numbers of the rows the filters let through."""
        rows = self._t.rows
        keys = rows.keys()
        if self._where is not None:
            if self._picked is None or self._picked[0] != self._t.version:
                self._picked = self._t.version, _pick(self._t, self._where, self._kind() == 'GPKG') or []
            keys = self._picked[1]
        if self._around is not None:
            return [k for k in keys if k in rows and self._near(self._t.geom(k))]
        return [k for k in keys if k in rows]

    def _near(self, g):
        b = g._bounds() if g is not None else None
        f = self._box
        if b is None or b[0] > f[1] or b[1] < f[0] or b[2] > f[3] or b[3] < f[2]:
            return False
        if self._rect and (b[0] >= f[0] and b[1] <= f[1] and b[2] >= f[2] and b[3] <= f[3] or any(
                f[0] <= p[0] <= f[1] and f[2] <= p[1] <= f[3] for p in g._positions())):
            return True
        return bool(g.Intersects(self._around))

    def _feature(self, fid):
        values, shape = self._t.rows[fid]
        f = Feature(self._d)
        f._v, f._fid, f._shared = list(values), fid, shape
        return f

    def ResetReading(self):
        self._keys, self._pos = None, 0
        if self._t.holes:
            self._t.pack()

    def GetNextFeature(self):
        if self._keys is None:
            self._keys, self._pos = self._matching(), 0
        while self._pos < len(self._keys):
            self._pos += 1
            if self._keys[self._pos - 1] in self._t.rows:
                return self._feature(self._keys[self._pos - 1])
        return None

    def SetNextByIndex(self, new_index):
        keys = self._matching()
        self._keys, self._pos = keys, min(max(0, int(new_index)), len(keys))
        return 0 if 0 <= new_index < len(keys) else fail(9, 'OGR Error: Non existing feature')

    def GetFeature(self, fid):
        return self._feature(fid) if fid in self._t.rows else None

    def GetFeatureCount(self, force=1):
        return len(self._matching()) if self._where is not None or self._around is not None else len(self._t.rows) + self._t.holes

    def GetFeaturesRead(self):
        return self._pos

    def __iter__(self):
        self.ResetReading()
        while (f := self.GetNextFeature()) is not None:
            yield f

    def __len__(self):
        return self.GetFeatureCount()

    def __bool__(self):
        return True

    def __getitem__(self, value):
        if isinstance(value, slice):
            return [self.GetFeature(i) for i in range(*value.indices(len(self)))]
        if not isinstance(value, int):
            raise TypeError('Input %s is not of IntType or SliceType' % type(value))
        if value > len(self) - 1:
            raise IndexError
        return self.GetFeature(value)

    def GetExtent(self, *args, can_return_null=False, **_):
        boxes = [b for k in self._matching() if (g := self._t.geom(k)) is not None and (b := g._bounds())]
        if not boxes:
            return None if can_return_null else (0.0,) * 4
        return min(b[0] for b in boxes), max(b[1] for b in boxes), min(b[2] for b in boxes), max(b[3] for b in boxes)

    def GetExtent3D(self, *_, **__):
        z = [p[2] for k in self._matching() if (g := self._t.geom(k)) is not None and g._z for p in g._positions()]
        return (*self.GetExtent(), min(z, default=math.inf), max(z, default=-math.inf))

    def GetGeometryTypes(self, *_, **__):
        out = {}
        for k in self._matching():
            g = self._t.geom(k)
            t = g.GetGeometryType() if g is not None else 100
            out[t] = out.get(t, 0) + 1
        return out

    def SetAttributeFilter(self, filter_string):
        self.ResetReading()
        if not filter_string:
            self._where = self._picked = None
            return 0
        found = _pick(self._t, filter_string, self._kind() == 'GPKG')
        if found is None:
            self._where = self._picked = None
            return fail(5, f'SQL Expression Parsing Error: {filter_string}')
        self._where, self._picked = filter_string, (self._t.version, found)
        return 0

    def SetSpatialFilter(self, *args):
        g = args[-1]
        if g is not None and not isinstance(g, Geometry):
            raise TypeError("argument 2 of type 'OGRGeometryShadow *'")
        self.ResetReading()
        self._around = g.Clone() if g is not None else None
        self._box = g.GetEnvelope() if g is not None else None
        ring = g._kids[0]._pts if g is not None and g._k == 3 and len(g._kids) == 1 else []
        self._rect = len(ring) == 5 and all(p[0] in self._box[:2] and p[1] in self._box[2:] for p in ring) and all(
            (a[0] == b[0]) != (a[1] == b[1]) for a, b in zip(ring, ring[1:]))

    def SetSpatialFilterRect(self, *args):
        self.SetSpatialFilter(_vector.CreateGeometryFromEnvelope(*args[-4:]))

    def GetSpatialFilter(self):
        return self._around

    def SetIgnoredFields(self, options):
        return 0

    # Writing

    def _row(self, feature):
        """A feature's values in this layer's fields."""
        feature._fill()
        if feature._d is self._d:
            return [_as(d, v) for d, v in zip(self._d._f, feature._v)]
        at = {f._name.lower(): v for f, v in reversed(list(zip(feature._d._f, feature._v)))}
        return [_as(d, at.get(d._name.lower(), UNSET)) for d in self._d._f]

    def _held(self, feature):
        g = feature._geometry()
        if g is None or self._d._g._type == 100:
            return None
        g = g.Clone()
        srs = self._d._g._srs
        for p in g._all():
            p._srs = srs
        return g

    def CreateFeature(self, feature):
        if feature is None:
            raise TypeError('Received a NULL pointer.')
        if self._locked():
            return self._refuse('CreateFeature')
        kind, t = self._kind(), self._t
        values, g = self._row(feature), self._held(feature)
        if kind == 'ESRI Shapefile' and g is not None and not g.IsEmpty():
            want, is_ = GT_Flatten(self._d._g._type), GT_Flatten(g.GetGeometryType())
            if want == 0:
                self._d._g._type = g.GetGeometryType()
            elif {5: 2, 6: 3}.get(want, want) != {5: 2, 6: 3, 7: want}.get(is_, is_):
                return fail(3, f'Attempt to write non-{GeometryTypeToName(want).lower()} ({g.GetGeometryName()}) geometry to a shapefile.')
        fid = feature._fid
        own = self._d._index(t.fid) if kind == 'GPKG' and t.fid else -1
        if own >= 0 and isinstance(values[own], int):
            if fid not in (NullFID, values[own]):
                return fail(6, 'Inconsistent values of FID and field of same name')
            fid = values[own]
        if fid == NullFID or kind == 'ESRI Shapefile':
            fid = None
        elif fid in t.rows:
            if kind == 'GPKG':
                return fail(6, 'failed to execute insert : UNIQUE constraint failed')
            fid = None
        if kind != 'Memory' and kind != 'MEM':
            for i, d in enumerate(self._d._f):
                if values[i] is UNSET:
                    values[i] = (
                        _as(d, d._default.strip("'")) if d._default and 'CURRENT' not in d._default else None if kind == 'ESRI Shapefile' else UNSET
                    )
        fid = t.add(values, g, fid)
        if own >= 0:
            values[own] = fid
        if kind not in ('GeoJSON', 'CSV'):
            feature._fid = fid
        t.touch()
        return 0

    def SetFeature(self, feature):
        if self._locked():
            return self._refuse('SetFeature')
        if not isinstance(feature, Feature):
            raise TypeError(f"in method 'Layer_SetFeature', argument 2 of type 'OGRFeatureShadow *', not {type(feature).__name__}")
        fid = feature._fid
        if fid not in self._t.rows:
            if self._kind() in ('Memory', 'MEM') and fid >= 0:
                self._t.add(self._row(feature), self._held(feature), fid)
                self._t.touch()
                return 0
            return fail(9, 'OGR Error: Non existing feature')
        self._t.rows[fid] = [self._row(feature), self._held(feature)]
        self._t.touch()
        return 0

    def UpsertFeature(self, feature):
        return self.SetFeature(feature) if feature._fid in self._t.rows else self.CreateFeature(feature)

    def UpdateFeature(self, feature, updated_fields_idx, updated_geom_fields_idx, update_style=False):
        if self._locked():
            return self._refuse('UpdateFeature')
        old = self._t.rows.get(feature._fid)
        if old is None:
            return fail(9, 'OGR Error: Non existing feature')
        new = self._row(feature)
        self._t.rows[feature._fid] = [[new[i] if i in updated_fields_idx else v for i, v in enumerate(old[0])],
                                      self._held(feature) if updated_geom_fields_idx else old[1]]
        self._t.touch()
        return 0

    def DeleteFeature(self, fid):
        if self._locked():
            return self._refuse('DeleteFeature')
        if fid not in self._t.rows:
            return fail(6 if self._kind() in ('Memory', 'MEM') else 9, 'OGR Error: Non existing feature')
        del self._t.rows[fid]
        self._t.holes += self._kind() == 'ESRI Shapefile'
        self._t.touch()
        return 0

    def CreateField(self, field_def, approx_ok=1):
        if self._locked():
            return self._refuse('CreateField')
        kind, d = self._kind(), field_def._copy()
        if kind == 'GPKG':
            if self._d._index(d._name) >= 0 or d._name.lower() == self._d._g._name.lower() != '':
                return fail(6, f'Field {d._name} already exists')
            if d._type in _LISTS or d._type == OFTTime:
                d._type, d._sub = OFTString, OFSTNone
            if d._type != OFTString:
                d._width = d._prec = 0
        elif kind == 'ESRI Shapefile' and not self._shp_field(d):
            return fail(6, f"Can't create field {d._name} with type {field_def.GetTypeName()} on shapefile layers.")
        self._d._f.append(d)
        for row in self._t.rows.values():
            row[0].append(None if kind == 'ESRI Shapefile' else UNSET)
        self._t.touch()
        return 0

    def _shp_field(self, d):
        if d._type in _LISTS or d._type in (OFTTime, OFTBinary):
            return False
        taken, name, n = {f._name.lower() for f in self._d._f}, d._name.encode()[:10].decode('utf-8', 'ignore'), 1
        while name.lower() in taken:
            name, n = f'{d._name[:8 if n < 10 else 7]}_{n}', n + 1
        d._name = name
        if d._type == OFTInteger:
            d._width = 1 if d._sub == OFSTBoolean else d._width or 9
        elif d._type == OFTInteger64:
            d._width = d._width or 18
        elif d._type == OFTReal:
            d._width, d._prec = (d._width, d._prec) if d._width else (24, 15)
        elif d._type == OFTDate:
            d._width = 10
        elif d._type == OFTDateTime:
            d._type, d._width = OFTString, 29
        else:
            d._width = min(d._width, 254) or 80
        d._sub = OFSTBoolean if d._sub == OFSTBoolean else OFSTNone
        return True

    def CreateFields(self, field_defs):
        for d in field_defs:
            self.CreateField(d)

    def CreateGeomField(self, field_def, approx_ok=1):
        if self._locked() or self._d._g._type != 100:
            return fail(4, 'CreateGeomField() not supported by this layer.')
        self._d._g.__dict__.update(field_def.__dict__)
        self._t.touch()
        return 0

    def DeleteField(self, iField):
        if self._locked():
            return self._refuse('DeleteField')
        if self._d._index(iField) < 0:
            return fail(6, 'Invalid field index')
        i = self._d._index(iField)
        del self._d._f[i]
        for row in self._t.rows.values():
            del row[0][i]
        self._t.touch()
        return 0

    def ReorderFields(self, nList):
        if self._locked():
            return self._refuse('ReorderFields')
        if sorted(nList) != list(range(len(self._d._f))):
            return fail(6, 'Bad value for element')
        self._d._f[:] = [self._d._f[i] for i in nList]
        for row in self._t.rows.values():
            row[0] = [row[0][i] for i in nList]
        self._t.touch()
        return 0

    def ReorderField(self, iOldFieldPos, iNewFieldPos):
        order = list(range(len(self._d._f)))
        order.insert(iNewFieldPos, order.pop(iOldFieldPos))
        return self.ReorderFields(order)

    def AlterFieldDefn(self, iField, field_def, nFlags):
        if self._locked():
            return self._refuse('AlterFieldDefn')
        if self._d._index(iField) < 0:
            return fail(6, 'Invalid field index')
        d, i = self._d._f[iField], self._d._index(iField)
        for flag, names in ((ALTER_NAME_FLAG, ('_name',)), (ALTER_TYPE_FLAG, ('_type', '_sub')), (ALTER_WIDTH_PRECISION_FLAG, ('_width', '_prec')),
                            (ALTER_NULLABLE_FLAG, ('_null',)), (ALTER_DEFAULT_FLAG, ('_default',)), (ALTER_UNIQUE_FLAG, ('_unique',)),
                            (ALTER_ALTERNATIVE_NAME_FLAG, ('_alias',)), (ALTER_COMMENT_FLAG, ('_comment',))):
            if nFlags & flag:
                for n in names:
                    setattr(d, n, getattr(field_def, n))
        if nFlags & ALTER_NAME_FLAG and self._kind() == 'ESRI Shapefile':
            d._name = d._name[:10]
        for row in self._t.rows.values():
            row[0].extend([UNSET] * (len(self._d._f) - len(row[0])))
            row[0][i] = _as(d, row[0][i])
        self._t.touch()
        return 0

    def AlterGeomFieldDefn(self, iGeomField, field_def, nFlags):
        if self._locked():
            return self._refuse('AlterGeomFieldDefn')
        if nFlags & ALTER_GEOM_FIELD_DEFN_NAME_FLAG:
            self._d._g._name = field_def._name
        if nFlags & ALTER_GEOM_FIELD_DEFN_TYPE_FLAG:
            self._d._g._type = field_def._type
        if nFlags & ALTER_GEOM_FIELD_DEFN_SRS_FLAG:
            self._d._g._srs = _in_order(field_def._srs)
        self._t.touch()
        return 0

    def FindFieldIndex(self, pszFieldName, bExactMatch):
        if bExactMatch:
            return next((i for i, f in enumerate(self._d._f) if f._name == pszFieldName), self._d._index(pszFieldName))
        return self._d._index(pszFieldName)

    def SyncToDisk(self):
        ds = self._ds()
        return ds.FlushCache() if ds is not None else 0

    def StartTransaction(self):
        ds = self._ds()
        return ds.StartTransaction() if ds is not None and self._kind() == 'GPKG' else 0

    def CommitTransaction(self):
        ds = self._ds()
        return ds.CommitTransaction() if ds is not None and self._kind() == 'GPKG' else 0

    def RollbackTransaction(self):
        ds = self._ds()
        return ds.RollbackTransaction() if ds is not None and self._kind() == 'GPKG' else fail(4, 'OGR Error: Unsupported operation')

    # Overlays of two layers

    def _over(self, method, result, options, callback, sides, cut=False):
        """`sides`: 'a' what is only here, 'b' what is only in the other, 'x' where both are, 'm' the other's own shapes."""
        given = _options(options)
        there = [(f, g) for f in method if (g := f.GetGeometryRef()) is not None]
        here = [(f, g) for f in self if (g := f.GetGeometryRef()) is not None]
        both = not cut and 'm' not in sides
        mine, others = [f._name for f in self._d._f], [f._name for f in method._d._f] if both else []
        low = {n.lower() for n in mine} & {n.lower() for n in others}
        ahead, behind = given.get('INPUT_PREFIX'), given.get('METHOD_PREFIX')
        names = [(ahead or ('' if cut or n.lower() not in low and both else 'input_' if n.lower() in low or not cut and not both and n.lower() in {
            m._name.lower() for m in method._d._f} else '')) + n for n in mine]
        names += [(behind or ('method_' if n.lower() in low else '')) + n for n in others]
        if result._d._f:
            at = [(result._d._index(n), i) for i, n in enumerate(mine + others)]
        else:
            for n, d in zip(names, self._d._f + (method._d._f if others else [])):
                d = d._copy()
                d._name = n
                result.CreateField(d)
            at = [(i, i) for i in range(len(names))]
        keep = given.get('KEEP_LOWER_DIMENSION_GEOMETRIES', 'YES' if GT_Flatten(result.GetGeomType()) == 0 else 'NO').upper() == 'YES'
        many = given.get('PROMOTE_TO_MULTI', 'NO').upper() == 'YES'
        blank_a, blank_b = [UNSET] * len(mine), [UNSET] * len(others)

        def put(g, a, b, least=0):
            if g is None or g.IsEmpty() or not keep and g.GetDimension() < least:
                return
            f = Feature(result._d)
            values = (list(a._v) if a is not None else blank_a) + (list(b._v) if b is not None else blank_b)
            for to, i in at:
                if to >= 0 and values[i] is not UNSET:
                    f._put(to, values[i])
            f.SetGeometryDirectly(
                _vector.ForceToMultiPolygon(g) if many and g._k == 3 else _vector.ForceToMultiLineString(g) if many and g._k == 2 else g
            )
            result.CreateFeature(f)

        def rest(g, them):
            for _f, h in them:
                if g is not None and not g.IsEmpty() and g.Intersects(h):
                    g = g.Difference(h)
            return g

        for n, (f, g) in enumerate(here):
            near = [(o, h) for o, h in there if g.Intersects(h)]
            if cut and 'x' in sides:
                if near:
                    whole = near[0][1]
                    for _o, h in near[1:]:
                        whole = whole.Union(h)
                    put(g.Intersection(whole), f, None, g.GetDimension())
            elif 'x' in sides:
                for o, h in near:
                    put(g.Intersection(h), f, o, min(g.GetDimension(), h.GetDimension()))
            if 'a' in sides:
                put(rest(g, near).Clone(), f, None, g.GetDimension())
            if callable(callback):
                callback((n + 1) / len(here), '', None)
        for o, h in there if 'b' in sides or 'm' in sides else ():
            put((h if 'm' in sides else rest(h, here)).Clone(), None, o, h.GetDimension())
        return 0

    def Intersection(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'x')

    def Union(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'xab')

    def SymDifference(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'ab')

    def Identity(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'xa')

    def Update(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'am')

    def Clip(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'x', cut=True)

    def Erase(self, method_layer, result_layer, options=None, callback=None, callback_data=None):
        return self._over(method_layer, result_layer, options, callback, 'a', cut=True)


# Filters and SQL, answered by SQLite

_WORDS = re.compile(r"""('(?:[^']|'')*')|("(?:[^"]|"")*"|`[^`]*`|\[\w[^\]]*\])|(\w+)|(\s+|.)""", re.S)
_CLASSES = {OFTInteger: 'INTEGER', OFTInteger64: 'INTEGER', OFTReal: 'REAL', OFTBinary: 'BLOB'}
_SPECIAL = {'OGR_GEOMETRY': lambda g: g.GetGeometryName(), 'OGR_GEOM_WKT': lambda g: g.ExportToWkt(), 'OGR_GEOM_AREA': lambda g: g.Area()}


def _name(n):
    return '"' + str(n).replace('"', '""') + '"'


def _cell(d, v):
    if v is None or v is UNSET:
        return None
    return _text(d, v) if d._type in _TIMES or d._type in _LISTS else v


def _blob(g):
    return b'GP\0\1\0\0\0\0' + g._wkb(1, True) if g is not None else None


def _functions(db):
    def of(fn):
        def run(*a):
            a = [_shape(v) if isinstance(v, bytes) and v[:2] == b'GP' else v for v in a]
            if a[0] is None:
                return None
            v = fn(*a)
            return _blob(v) if isinstance(v, Geometry) else int(v) if isinstance(v, bool) else v
        return run

    def like(b, a):
        if a is None or b is None:
            return None
        pattern = ''.join('.*' if c == '%' else '.' if c == '_' else re.escape(c) for c in str(b))
        return int(bool(re.fullmatch(pattern, str(a), re.I | re.S)))

    db.create_function('match', 2, like)
    db.create_function('concat', -1, lambda *a: ''.join('' if v is None else str(v) for v in a))
    for names, n, fn in (
        ('ST_Area', 1, lambda g: g.Area()),
        ('ST_Length', 1, lambda g: g.Length() if g.GetDimension() < 2 else 0.0),
        ('ST_Perimeter', 1, lambda g: g.Length() if g.GetDimension() == 2 else 0.0),
        ('ST_X', 1, lambda g: g.GetX()),
        ('ST_Y', 1, lambda g: g.GetY()),
        ('ST_Z', 1, lambda g: g.GetZ()),
        ('ST_MinX MbrMinX', 1, lambda g: g.GetEnvelope()[0]),
        ('ST_MaxX MbrMaxX', 1, lambda g: g.GetEnvelope()[1]),
        ('ST_MinY MbrMinY', 1, lambda g: g.GetEnvelope()[2]),
        ('ST_MaxY MbrMaxY', 1, lambda g: g.GetEnvelope()[3]),
        ('ST_AsText AsText', 1, lambda g: g.ExportToIsoWkt()),
        ('ST_AsBinary AsBinary', 1, lambda g: g._wkb(1, True)),
        ('ST_GeometryType GeometryType', 1, lambda g: g.GetGeometryName()),
        ('ST_IsEmpty', 1, lambda g: g.IsEmpty()),
        ('ST_IsValid', 1, lambda g: g.IsValid()),
        ('ST_NumPoints ST_NPoints', 1, lambda g: sum(1 for _ in g._positions())),
        ('ST_GeomFromText GeomFromText', 1, _vector.CreateGeometryFromWkt),
        ('ST_GeomFromText GeomFromText', 2, lambda t, _srid: _vector.CreateGeometryFromWkt(t)),
        ('ST_Centroid', 1, lambda g: g.Centroid()),
        ('ST_PointOnSurface', 1, lambda g: g.PointOnSurface()),
        ('ST_ConvexHull', 1, lambda g: g.ConvexHull()),
        ('ST_Boundary', 1, lambda g: g.Boundary()),
        ('ST_Buffer', 2, lambda g, d: g.Buffer(float(d))),
        ('ST_MakeValid', 1, lambda g: g.MakeValid()),
        ('ST_Simplify', 2, lambda g, d: g.Simplify(d)),
        ('ST_MakePoint MakePoint', 2, lambda x, y: Geometry._new(1, pts=[(float(x), float(y), 0.0, 0.0)])),
        ('ST_MakePoint MakePoint', 3, lambda x, y, _s: Geometry._new(1, pts=[(float(x), float(y), 0.0, 0.0)])),
        *(
            (f'ST_{n}', 2, lambda a, b, n=n: getattr(a, n)(b) if b is not None else None)
            for n in (
                'Intersects',
                'Contains',
                'Within',
                'Touches',
                'Crosses',
                'Overlaps',
                'Disjoint',
                'Equals',
                'Distance',
                'Intersection',
                'Union',
                'Difference',
                'SymDifference',
            )
        ),
    ):
        for word in names.split():
            db.create_function(word, n, of(fn))

    class Together:
        def __init__(self):
            self.g = None

        def step(self, v):
            if v is not None:
                self.g = _shape(v) if self.g is None else self.g.Union(_shape(v))

        def finalize(self):
            return _blob(self.g)

    db.create_aggregate('ST_Union', 1, Together)


def _load(db, t, text, exact, geometry=False):
    """A layer as an SQLite table: `__fid` and `__g` are its number and shape; GDAL's special columns are made if the text names them."""
    words, own = text.lower(), {f._name.lower() for f in t.defn._f}
    more = [('__fid', 'INTEGER PRIMARY KEY', lambda k: k)]
    names = {t.fid or 'FID', *(() if exact else ('FID',))}
    more += [
        (n, 'INTEGER', lambda k: k)
        for n in names
        if n.lower() not in own and (exact and geometry or re.search(rf'\b{re.escape(n.lower())}\b', words))
    ]
    more += [(n, 'REAL' if n.endswith('AREA') else 'TEXT', lambda k, fn=fn: fn(g) if (g := t.geom(k)) is not None else None)
             for n, fn in _SPECIAL.items() if n.lower() in words]
    column = t.defn._g._name or '_ogr_geometry_'
    if t.defn._g._type != 100 and (geometry or column.lower() in words or 'geometry' in words) and column.lower() not in own:
        more.append((column, 'BLOB', lambda k: _blob(t.geom(k))))
    fields = []
    for i, f in enumerate(t.defn._f):
        if f._name.lower() not in {d._name.lower() for _, d in fields}:
            fields.append((i, f))
    nocase = '' if exact else ' COLLATE NOCASE'
    db.execute(f'CREATE TABLE {_name(t.defn._name)} (' + ', '.join([f'{_name(n)} {k}' for n, k, _ in more] + [
        f'{_name(f._name)} {_CLASSES.get(f._type, "TEXT" + nocase)}' for _, f in fields]) + ')')
    marks = ', '.join('?' * (len(more) + len(fields)))
    db.executemany(f'INSERT INTO {_name(t.defn._name)} VALUES ({marks})', (
        [fn(k) for _, _, fn in more] + [_cell(f, r[0][i] if i < len(r[0]) else None) for i, f in fields] for k, r in t.rows.items()))
    return {n.lower() for n, _, _ in more} | own


def _database(exact):
    import sqlite3

    db = sqlite3.connect(':memory:')
    db.isolation_level = None
    if not exact:
        db.execute('PRAGMA case_sensitive_like = ON')
    _functions(db)
    return db


def _said(text, known):
    """SQL as SQLite reads it: ILIKE, dates written as they are stored; ValueError for a quoted name nothing has."""
    out = []
    for string, quoted, word, rest in _WORDS.findall(text):
        if string:
            out.append(re.sub(r"^'(\d{4})-(\d\d)-(\d\d)(?=[ T']|$)T?", r"'\1/\2/\3", string))
        elif quoted:
            if known is not None and quoted[0] == '"' and quoted[1:-1].replace('""', '"').lower() not in known:
                raise ValueError(quoted)
            out.append(quoted)
        else:
            out.append('MATCH' if word.upper() == 'ILIKE' else word or rest)
    return ''.join(out)


def _pick(t, where, exact):
    """The numbers of the rows a filter lets through, or None if it can't be read."""
    import sqlite3

    db = _database(exact)
    try:
        known = _load(db, t, where, exact)
        return [k for k, in db.execute(f'SELECT __fid FROM {_name(t.defn._name)} WHERE ({_said(where, known)}) ORDER BY __fid')]
    except (sqlite3.Error, ValueError):
        return None
    finally:
        db.close()


_PLAIN = re.compile(r'\s*select\s+(?!distinct\b)(.*?)\s+from\s+("[^"]+"|\'[^\']+\'|[\w.]+)(.*)$', re.I | re.S)
_SUMS = re.compile(r'\b(count|sum|avg|min|max|total|group_concat|st_union)\s*\(', re.I)


def _select(ds, text, dialect):
    import sqlite3

    exact = ds._driver._name == 'GPKG' and dialect != 'OGRSQL' or dialect in ('SQLITE', 'INDIRECT_SQLITE')
    tables = {t.defn._name.lower(): t for t in ds._tables}
    words = {w.lower() for _, q, w, _ in _WORDS.findall(text) for w in ([q[1:-1]] if q else [w])}
    used = [t for n, t in tables.items() if n in words or not n.isidentifier() and n in text.lower()]
    if not used:
        return fail(None, 'SELECT from an unknown table')
    db = _database(exact)
    try:
        known, first = {''}, used[0]
        for t in used:
            known |= _load(db, t, text, exact, True) | {t.defn._name.lower()}
        body = text.strip().rstrip(';')
        aliases = {q[1:-1].lower() for q in re.findall(r'\bas\s+("[^"]+")', body, re.I)} | {
            q[1:-1].lower() for q in re.findall(r'("[^"]+")\s*\.', body)
        }
        plain = _PLAIN.match(body)
        shape = first.defn._g._name or '_ogr_geometry_'
        everything = ', '.join([*([_name(first.fid or 'fid')] if exact and first.fid else []),
                                *([_name(shape)] if first.defn._g._type != 100 else []), *(_name(f._name) for f in first.defn._f)])
        single = plain and len(used) == 1 and not re.search(r'\b(join|union|group\s+by)\b', plain[3], re.I) and not _SUMS.search(plain[1])
        if single:
            wanted = re.sub(r'(^|,)\s*(?:\w+\.|"[^"]+"\.)?\*\s*(?=,|$)', lambda m: f'{m[1]} {everything}', plain[1])
            body = (
                f'SELECT {wanted}{"" if exact else f", __fid, {_name(shape)}" if first.defn._g._type != 100 else ", __fid"} FROM {plain[2]}{plain[3]}'
            )
        at = db.execute(_said(body, known | aliases))
        rows, heads = at.fetchall(), [c[0] for c in at.description]
    except (sqlite3.Error, ValueError) as e:
        return fail(None, f'SQL: {e}')
    finally:
        db.close()
    sources = {f._name.lower(): f for t in reversed(used) for f in t.defn._f}
    out = _Table('SELECT' if exact else first.defn._name)
    fid = next((i for i, h in enumerate(heads) if h == '__fid' or exact and first.fid and h.lower() == first.fid.lower()), None)
    shape_at = next(
        (i for i in range(len(heads) - 1, -1, -1) if heads[i] == shape or any(isinstance(r[i], bytes) and r[i][:4] == b'GP\0\1' for r in rows)), None
    )
    kept = [i for i in range(len(heads)) if i != fid and i != shape_at and heads[i] != shape]
    for i in kept:
        h = heads[i]
        said_as = _SUMS.match(h)
        source = sources.get(h.lower())
        if source is None and re.search(rf'("?)(\w+)\1\s+as\s+"?{re.escape(h)}"?(?=\s*(?:,|from\b))', text, re.I):
            source = sources.get(re.search(rf'("?)(\w+)\1\s+as\s+"?{re.escape(h)}"?(?=\s*(?:,|from\b))', text, re.I)[2].lower())
        if source is not None:
            d = source._copy()
        else:
            values = [r[i] for r in rows if r[i] is not None]
            d = FieldDefn(
                h,
                OFTReal
                if any(isinstance(v, float) for v in values)
                else OFTString
                if any(isinstance(v, str) for v in values) or not values
                else OFTBinary
                if any(isinstance(v, bytes) for v in values)
                else OFTInteger64
                if any(abs(v) >= 2**31 for v in values)
                else OFTInteger,
            )
        d._name = f'{said_as[1].upper()}_{h[said_as.end():-1].strip()}' if said_as and not exact else h
        out.defn._f.append(d)
    out.defn._g._type, out.defn._g._srs = first.defn._g._type if shape_at is not None else 100, first.defn._g._srs if shape_at is not None else None
    out.defn._g._name, out.fid = first.defn._g._name, first.fid if fid is not None else ''
    if shape_at is not None and heads[shape_at] != shape:
        out.defn._g._type = 0
    seen = set()
    for n, r in enumerate(rows):
        k = r[fid] if fid is not None and r[fid] is not None and r[fid] not in seen else n
        seen.add(k)
        out._rows[k] = [[_as(d, r[i]) for d, i in zip(out.defn._f, kept)], r[shape_at] if shape_at is not None else None]
    return Layer(out)


def _change(ds, text):
    """UPDATE, DELETE and INSERT: done in SQLite, then the rows are taken back."""
    import sqlite3

    m = re.match(r'\s*(?:update|delete\s+from|insert\s+(?:or\s+\w+\s+)?into)\s+("[^"]+"|[\w.]+)', text, re.I)
    layer = ds.GetLayerByName(m[1].strip('"')) if m else None
    if layer is None:
        return fail(None, 'SQL: no such table')
    if layer._locked():
        return layer._refuse('SQL') and None
    t, exact, db = layer._t, ds._driver._name == 'GPKG', None
    try:
        db = _database(exact)
        known = _load(db, t, text, exact, True)
        db.execute(_said(text, known))
        fields = [f._name for f in t.defn._f]
        shape = t.defn._g._name or '_ogr_geometry_'
        rows = db.execute(f'SELECT __fid, {_name(shape) if t.defn._g._type != 100 else "NULL"}{"".join(", " + _name(n) for n in fields)} FROM '
                          f'{_name(t.defn._name)} ORDER BY __fid').fetchall()
    except (sqlite3.Error, ValueError) as e:
        return fail(None, f'SQL: {e}')
    finally:
        if db is not None:
            db.close()
    t._rows = {k: [[_as(d, v) for d, v in zip(t.defn._f, values)], g] for k, g, *values in rows}
    t.next = max(t._rows, default=t.first - 1) + 1
    t.touch()
    return None


# Files

def _table_of(store, name):
    """A table from the rows QGIS's readers hold."""
    from qgis.core._data import BOOL, BYTES, DATE, DATETIME, DOUBLE, INT, LONG, NULL, TIME

    t = _Table(name)
    kinds = {
        INT: OFTInteger,
        LONG: OFTInteger64,
        DOUBLE: OFTReal,
        BOOL: OFTInteger,
        DATE: OFTDate,
        TIME: OFTTime,
        DATETIME: OFTDateTime,
        BYTES: OFTBinary,
        11: OFTStringList,
    }
    for f in store.fields._f:
        d = FieldDefn(f._name, kinds.get(f._type, OFTString))
        d._width, d._prec, d._sub = max(0, f._len or 0), max(0, f._prec or 0), OFSTBoolean if f._type == BOOL else OFSTNone
        t.defn._f.append(d)
    wkb = int(store.wkb)
    t.defn._g._type = GT_SetModifier(wkb % 1000, wkb // 1000 in (1, 3), wkb // 1000 in (2, 3)) if wkb != 100 else 100
    t.defn._g._srs = _srs_of(store.crs) if wkb != 100 else None

    def value(v):
        if v is None or v == NULL:
            return None
        if type(v).__name__ == 'QDateTime':
            v = v.toPyDateTime()
            return v.year, v.month, v.day, v.hour, v.minute, v.second + v.microsecond // 1000 / 1000, 0
        if hasattr(v, 'toPyDate'):
            v = v.toPyDate()
            return v.year, v.month, v.day, 0, 0, 0.0, 0
        if hasattr(v, 'toPyTime'):
            v = v.toPyTime()
            return 0, 0, 0, v.hour, v.minute, v.second + v.microsecond // 1000 / 1000, 0
        return json.dumps(v) if isinstance(v, dict) else bytes(v) if type(v).__name__ == 'QByteArray' else v

    def load(t):
        for k, r in store.rows.items():
            t._rows[k] = [[_as(d, value(v)) for d, v in zip(t.defn._f, r._a)], r._g if r._g is not None and not r._g.isNull() else None]

    t._load = load
    return t


def _srs_of(crs):
    from .osr import SpatialReference

    if not crs.isValid():
        return None
    s = SpatialReference()
    if not (crs.authid() and s._user(crs.authid())) and s.SetFromUserInput(crs._wkt or crs._proj or crs.toWkt()):
        return None
    return _in_order(s)


class _Out:
    """A table as the writers of `qgis.core` want a layer."""

    def __init__(self, t, texts=()):
        from qgis.core import QgsGeometry
        from qgis.core._data import BOOL, BYTES, DATE, DATETIME, DOUBLE, INT, LONG, NULL, STRING, TIME, QgsField, QgsFields
        from qgis.core._enums import QgsWkbTypes
        from qgis.core._files import _row

        d, kinds = (
            t.defn,
            {OFTInteger: INT, OFTInteger64: LONG, OFTReal: DOUBLE, OFTDate: DATE, OFTTime: TIME, OFTDateTime: DATETIME, OFTBinary: BYTES},
        )
        skip = d._index(t.fid) if t.fid else -1
        kept = [(i, f) for i, f in enumerate(d._f) if i != skip]
        self._fields = QgsFields()
        for _, f in kept:
            kind = BOOL if f._sub == OFSTBoolean and f._type == OFTInteger else STRING if f._type in texts else kinds.get(f._type, STRING)
            self._fields.append(QgsField(f._name, kind, '', f._width, f._prec))
        z, m = GT_HasZ(d._g._type), GT_HasM(d._g._type)
        flat = GT_Flatten(d._g._type)
        self._wkb = QgsWkbTypes.Type(100 if flat == 100 else flat + (1000 if z else 0) + (2000 if m else 0) if flat else 0)
        self._crs = d._g._srs._crs() if d._g._srs is not None else _none()
        self._store = self
        self.rows, self.table = {}, d._name

        def value(f, v):
            if v is None or v is UNSET:
                return NULL
            return (
                _iso(v, f._type)
                if f._type in _TIMES
                else _list_text(v)
                if isinstance(v, list)
                else bool(v)
                if f._sub == OFSTBoolean and f._type == 0
                else v
            )

        for k in t.rows:
            g, values = t.geom(k), t.rows[k][0]
            if g is not None and g.HasCurveGeometry():
                g = g.GetLinearGeometry()
            if g is not None and flat and (g._z != bool(z) or g._m != bool(m)):
                g = g.Clone()
                g._dims(bool(z), bool(m))
            self.rows[k] = _row(
                self._fields,
                k,
                [value(f, values[i] if i < len(values) else None) for i, f in kept],
                QgsGeometry(g._plain()) if g is not None else None,
            )

    def crs(self):
        return self._crs

    def wkbType(self):
        return self._wkb

    def fields(self):
        return self._fields


def _none():
    from qgis.core import QgsCoordinateReferenceSystem

    return QgsCoordinateReferenceSystem()


# GeoPackage

def _read_gpkg(path):
    from qgis.core._files import _db, _q, _tables

    db = _db(path)
    if db is None:
        return None
    out = []
    try:
        for t in _tables(db):
            out.append(_gpkg_table(db, path, t))
            for row in db.execute(f'SELECT COUNT(*) FROM {_q(t[0])}'):
                out[-1].count = row[0]
    finally:
        db.close()
    return out


def _gpkg_table(db, path, listed):
    from qgis.core._files import _db, _q

    name, column, kind, z, m, srs_id, _box = listed
    kinds = {
        'BOOLEAN': (0, 1),
        'TINYINT': (0, 0),
        'SMALLINT': (0, 2),
        'MEDIUMINT': (0, 0),
        'INT': (12, 0),
        'INTEGER': (12, 0),
        'FLOAT': (2, 3),
        'DOUBLE': (2, 0),
        'REAL': (2, 0),
        'BLOB': (8, 0),
        'DATE': (9, 0),
        'DATETIME': (11, 0),
    }
    t = _Table(name, first=1)
    columns = []
    for _n, c, said_as, required, default, key in db.execute(f'PRAGMA table_info({_q(name)})').fetchall():
        if c == column:
            continue
        word = re.match(r'\s*(\w*)\s*(?:\((\d+)\))?', said_as or '')
        if key and not t.fid:
            t.fid = c
            continue
        d = FieldDefn(c)
        d._type, d._sub = kinds.get(word[1].upper(), (4, 0))
        d._width, d._null, d._default = int(word[2] or 0) if d._type == 4 else 0, int(not required), default
        t.defn._f.append(d)
        columns.append(c)
    g = t.defn._g
    if column:
        number = _BY_WORD.get(str(kind).upper(), 0)
        g._name, g._type, g._srs = column, GT_SetModifier(number, z == 1, m == 1), _gpkg_srs(db, srs_id)
    else:
        g._type = 100
    try:
        for c, alias in db.execute('SELECT column_name, name FROM gpkg_data_columns WHERE table_name = ?', (name,)):
            if alias and t.defn._index(c) >= 0:
                t.defn._f[t.defn._index(c)]._alias = alias
    except Exception:
        pass  # the table is optional
    fields = [f._copy() for f in t.defn._f]

    def load(t):
        own = _db(path)
        try:
            for fid, shape, *values in own.execute(f'SELECT {_q(t.fid) if t.fid else "rowid"}, {_q(column) if column else "NULL"}'
                                                   f'{"".join(", " + _q(c) for c in columns)} FROM {_q(name)}'):
                t._rows[fid] = [[_as(d, v) for d, v in zip(fields, values)], shape]
        finally:
            own.close()

    t._load = load
    return t


_BY_WORD = {n.upper(): k for k, n in _vector.NAMES.items()}


def _gpkg_srs(db, srs_id):
    from .osr import SpatialReference

    r = db.execute('SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id = ?', (srs_id,)).fetchone()
    if not r or srs_id in (0, -1):
        return None
    s = SpatialReference()
    ok = r[0].upper() != 'NONE' and s._user(f'{r[0].upper()}:{r[1]}') or not s.ImportFromWkt(r[2])
    return _in_order(s) if ok else None


def _save_gpkg(ds, path, tables, gone):
    from qgis.core._files import _START, _db, _q, write_gpkg

    db = _db(path, write=True)
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'gpkg_contents'").fetchone():
            from qgis.core import QgsCoordinateReferenceSystem

            for one in _START.split(';'):
                if one.strip():
                    db.execute(one)
            db.executemany('INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)', [
                ('Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system'),
                ('Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'),
                ('WGS 84 geodetic', 4326, 'EPSG', 4326, QgsCoordinateReferenceSystem(4326).toWkt(),
                 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid')])
            db.execute('PRAGMA application_id = 1196444487')
            db.execute('PRAGMA user_version = 10300')
        there = {n for n, in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        for name in gone:
            for n in there:
                if n in ('gpkg_geometry_columns', 'gpkg_extensions', 'gpkg_contents', 'gpkg_ogr_contents', 'gpkg_data_columns'):
                    db.execute(f'DELETE FROM {n} WHERE table_name = ?', (name,))
                elif n == name or re.fullmatch(rf'rtree_{re.escape(name)}_[^_]+', n):
                    db.execute(f'DROP TABLE {_q(n)}')
    finally:
        db.close()
    for t in tables:
        name, column = t.defn._name, t.defn._g._name
        db = _db(path, write=True)
        place = db.execute('SELECT rowid FROM gpkg_contents WHERE table_name = ?', (name,)).fetchone()
        db.close()
        write_gpkg(_Out(t), path, name, 1)
        db = _db(path, write=True)
        try:
            if place:
                db.execute('UPDATE gpkg_contents SET rowid = ? WHERE table_name = ?', (place[0], name))
            made = [r[1] for r in db.execute(f'PRAGMA table_info({_q(name)})')]
            if t.fid and t.fid != 'fid' and 'fid' in made:
                db.execute(f'ALTER TABLE {_q(name)} RENAME COLUMN "fid" TO {_q(t.fid)}')
            now = db.execute('SELECT column_name FROM gpkg_geometry_columns WHERE table_name = ?', (name,)).fetchone()
            if now and column and now[0] != column:
                db.execute(f'ALTER TABLE {_q(name)} RENAME COLUMN {_q(now[0])} TO {_q(column)}')
                db.execute('UPDATE gpkg_geometry_columns SET column_name = ? WHERE table_name = ?', (column, name))
            if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'gpkg_ogr_contents'").fetchone():
                db.execute('INSERT OR REPLACE INTO gpkg_ogr_contents (table_name, feature_count) VALUES (?, ?)', (name, len(t.rows)))
            if any(f._alias for f in t.defn._f) and db.execute("SELECT 1 FROM sqlite_master WHERE name = 'gpkg_data_columns'").fetchone():
                db.execute('DELETE FROM gpkg_data_columns WHERE table_name = ?', (name,))
                db.executemany('INSERT INTO gpkg_data_columns (table_name, column_name, name) VALUES (?, ?, ?)', [
                    (name, f._name, f._alias) for f in t.defn._f if f._alias])
        finally:
            db.close()


# Shapefiles

def _read_shp(path):
    from qgis.core._files import read_shp

    stem, ext = os.path.splitext(path)
    if ext.lower() == '.dbf':
        if os.path.exists(stem + '.shp') or os.path.exists(stem + '.SHP'):
            return _read_shp(stem + '.shp' if os.path.exists(stem + '.shp') else stem + '.SHP')
        t = _read_dbf(path)
    else:
        store = read_shp(path)
        if store is None:
            return None
        t = _table_of(store, os.path.basename(stem))
        load = t._load

        def single(t):
            load(t)
            for row in t._rows.values():
                if row[1] is not None:
                    g = _shape(row[1])
                    row[1] = g._kids[0] if g._k in (5, 6) and len(g._kids) == 1 else g
                    for p in row[1]._all():
                        p._srs = t.defn._g._srs
        t._load = single
        g = t.defn._g
        g._type = GT_SetModifier({5: 2, 6: 3}.get(GT_Flatten(g._type), GT_Flatten(g._type)), GT_HasZ(g._type), GT_HasM(g._type))
    return [t]


def _read_dbf(path):
    from qgis.core._files import read_shp

    t = _table_of(read_shp(path), os.path.basename(os.path.splitext(path)[0]))
    t.defn._g._type, t.defn._g._srs = 100, None
    return t


def _save_shp(ds, path, tables, gone):
    from qgis.core._files import write_shp

    folder = os.path.dirname(path) if path.lower().endswith(('.shp', '.dbf')) else path
    for name in gone:
        _remove_shp(os.path.join(folder, name + '.shp'))
    os.makedirs(folder or '.', exist_ok=True)
    for t in tables:
        d = t.defn
        if not d._f:
            d._f.append(FieldDefn('FID', OFTInteger64))
            d._f[0]._width = 11
            for k, r in t.rows.items():
                r[0][:] = [k]
        for i, f in enumerate(d._f):
            if f._type in (OFTString, OFTInteger, OFTInteger64):
                long = max((len(_text(f, r[0][i]).encode()) for r in t.rows.values() if i < len(r[0])), default=0)
                f._width = min(254, max(f._width, long))
        out = _Out(t, (OFTTime, OFTDateTime))
        bare = GT_Flatten(d._g._type) == 100
        if GT_Flatten(d._g._type) not in (1, 2, 3, 4, 5, 6):
            from qgis.core._enums import QgsWkbTypes

            out._wkb = QgsWkbTypes.Type(1 if bare else 2)
        target = os.path.join(folder, d._name + '.shp') if not path.lower().endswith('.shp') else path
        write_shp(out, target)
        if bare:
            for ext in ('.shp', '.shx', '.prj'):
                if os.path.exists(target[:-4] + ext):
                    os.remove(target[:-4] + ext)
        else:
            esri = d._g._srs.ExportToWkt(['FORMAT=WKT1_ESRI']) if d._g._srs is not None else ''
            if esri:
                with open(target[:-4] + '.prj', 'w', encoding='utf-8') as f:
                    f.write(esri)


def _remove_shp(path):
    stem = os.path.splitext(path)[0]
    for ext in ('.shp', '.shx', '.dbf', '.prj', '.cpg', '.qix', '.sbn', '.sbx', '.qmd', '.idm', '.ind'):
        if os.path.exists(stem + ext):
            os.remove(stem + ext)


# GeoJSON

def _read_geojson(text, name):
    try:
        data = json.loads(text)
        features = data['features'] if data.get('type') == 'FeatureCollection' else [data] if data['type'] == 'Feature' else [
            {'type': 'Feature', 'properties': {}, 'geometry': data}]
        t = _Table(data.get('name') or name)
        _geojson_rows(t, data, features)
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        return None
    return [t]


def _json_kind(v):
    if isinstance(v, bool):
        return OFTInteger, OFSTBoolean
    if isinstance(v, int):
        return (OFTInteger if -2 ** 31 <= v < 2 ** 31 else OFTInteger64), OFSTNone
    if isinstance(v, float):
        return OFTReal, OFSTNone
    if isinstance(v, str):
        for t, pattern in ((OFTDate, r'\d{4}[-/]\d\d[-/]\d\d'), (OFTTime, r'\d\d:\d\d:\d\d(\.\d+)?'),
                           (OFTDateTime, r'\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?')):
            if re.fullmatch(pattern, v):
                return t, OFSTNone
        return OFTString, OFSTNone
    if isinstance(v, list) and v:
        kinds = {type(x) for x in v}
        if kinds == {int}:
            return (OFTIntegerList if all(-2 ** 31 <= x < 2 ** 31 for x in v) else OFTInteger64List), OFSTNone
        if kinds <= {int, float}:
            return OFTRealList, OFSTNone
        if kinds == {str}:
            return OFTStringList, OFSTNone
    return OFTString, OFSTJSON


def _joined(a, b):
    """One kind that holds two."""
    if a is None or a == b:
        return b
    pair = {a[0], b[0]}
    if OFSTJSON in (a[1], b[1]):
        return OFTString, OFSTJSON
    if pair <= {OFTInteger, OFTInteger64, OFTReal}:
        return (OFTReal if OFTReal in pair else OFTInteger64 if OFTInteger64 in pair else OFTInteger), OFSTNone
    if pair <= {OFTDate, OFTDateTime}:
        return OFTDateTime, OFSTNone
    if pair <= {OFTString, *_TIMES}:
        return OFTString, OFSTNone
    lists = {OFTIntegerList: OFTInteger, OFTInteger64List: OFTInteger64, OFTRealList: OFTReal}
    if pair <= {*lists, OFTInteger, OFTInteger64, OFTReal}:
        plain = {lists.get(k, k) for k in pair}
        return (OFTRealList if OFTReal in plain else OFTInteger64List if OFTInteger64 in plain else OFTIntegerList), OFSTNone
    return (OFTStringList, OFSTNone) if pair == {OFTString, OFTStringList} else (OFTString, OFSTJSON)


def _spaced(v):
    """JSON text as GDAL's library spaces it."""
    if isinstance(v, dict):
        return '{ ' + ', '.join(f'{json.dumps(k, ensure_ascii=False)}: {_spaced(x)}' for k, x in v.items()) + ' }' if v else '{ }'
    return '[ ' + ', '.join(map(_spaced, v)) + ' ]' if isinstance(v, list) and v else '[ ]' if v == [] else json.dumps(v, ensure_ascii=False)


def _leads(after, a, b):
    """Whether field `a` already has to come before `b`."""
    left, seen = [b], set()
    while left:
        k = left.pop()
        if k == a:
            return True
        if k not in seen:
            seen.add(k)
            left += after.get(k, ())
    return False


def _geojson_rows(t, data, features):
    from .osr import SpatialReference

    kinds, shapes, z, after = {}, set(), False, {}
    for f in features:
        last = None
        for k, v in (f.get('properties') or {}).items():
            after.setdefault(k, set())
            if last is not None and last not in after[k] and not _leads(after, k, last):
                after[k].add(last)
            last = k
            kinds[k] = kinds.get(k) if v is None else _joined(kinds.get(k), _json_kind(v))
        g = f.get('geometry')
        if g:
            shapes.add(_BY_WORD[g['type'].upper()])
            c = g.get('coordinates')
            while c and isinstance(c[0], list):
                c = c[0]
            z = z or bool(c) and len(c) > 2
    names = []
    while len(names) < len(kinds):
        names.append(min(k for k in kinds if k not in names and after[k] <= set(names)))
    for k in names:
        d, kind = FieldDefn(k), kinds[k]
        d._type, d._sub = kind or (OFTString, OFSTNone)
        d._width = int(d._sub == OFSTBoolean)
        t.defn._f.append(d)
    srs = SpatialReference()
    said_as = ((data.get('crs') or {}).get('properties') or {}).get('name')
    if not said_as or 'CRS84' in str(said_as) or srs.SetFromUserInput(str(said_as)):
        srs.ImportFromEPSG(4326)
    g = t.defn._g
    g._srs, g._type = _in_order(srs), GT_SetModifier(shapes.pop() if len(shapes) == 1 else 0, z)
    if features and not any(f.get('geometry') for f in features):
        g._type = 100
    given = [f.get('id') for f in features]
    whole = all(k is None or isinstance(k, int) and not isinstance(k, bool) for k in given)
    for i, (f, k) in enumerate(zip(features, given)):
        if not whole or k is None or k in t._rows:
            k = i
            while k in t._rows:
                k += 1
        elif whole:
            t.given.add(k)
        values = f.get('properties') or {}
        row = []
        for n, d in zip(names, t.defn._f):
            v = values.get(n, UNSET)
            if d._sub == OFSTJSON and v is not None and v is not UNSET and not isinstance(v, str):
                v = _spaced(v)
            elif d._type == OFTString and isinstance(v, (int, float)):
                v = json.dumps(v)
            row.append(_as(d, v))
        shape = f.get('geometry') or None
        if shape:
            from_json(shape)
        t._rows[k] = [row, shape]


def _json_value(d, v):
    if v is None:
        return 'null'
    if d._type in _TIMES:
        return json.dumps(_iso(v, d._type))
    if d._type in _INTS and d._sub == OFSTBoolean:
        return 'true' if v else 'false'
    if d._type == OFTString and d._sub == OFSTJSON:
        try:
            json.loads(v)
            return v
        except ValueError:
            pass
    if isinstance(v, bytes):
        return json.dumps(v.hex().upper())
    if isinstance(v, float) and not math.isfinite(v):
        return 'null'
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def _save_geojson(ds, path, tables, gone):
    t = ds._tables[0] if ds._tables else None
    if t is None:
        text = '{\n"type": "FeatureCollection",\n"features": [\n]\n}\n'
    else:
        from .osr import SpatialReference

        d, srs, o = t.defn, t.defn._g._srs, t.options
        head = ['"type": "FeatureCollection"']
        if o.get('WRITE_NAME', 'YES').upper() != 'NO':
            head.append(f'"name": {json.dumps(d._name, ensure_ascii=False)}')
        move, strict = None, o.get('RFC7946', 'NO').upper() in ('YES', 'TRUE', '1')
        if strict and srs is not None and srs.GetAuthorityCode(None) != '4326':
            from .osr import CoordinateTransformation

            move = CoordinateTransformation(srs, _in_order(SpatialReference('EPSG:4326')))
        code = srs.GetAuthorityCode(None) if srs is not None else None
        if not strict and srs is not None and (code or srs.IsGeographic()):
            name = 'urn:ogc:def:crs:OGC:1.3:CRS84' if code in ('4326', 'CRS84', None) else f'urn:ogc:def:crs:{srs.GetAuthorityName(None)}::{code}'
            head.append(f'"crs": {{ "type": "name", "properties": {{ "name": "{name}" }} }}')
        digits, rows = int(o.get('COORDINATE_PRECISION', 7 if strict else 15)), []
        if 'COORDINATE_PRECISION' in o:
            head.append(f'"xy_coordinate_resolution": {10.0 ** -digits:.15g}')
        named = d._index(o['ID_FIELD']) if 'ID_FIELD' in o else -1
        for k, (values, _g) in sorted(t.rows.items()):
            g = t.geom(k)
            if g is not None and (move is not None or g.HasCurveGeometry()):
                g = g.GetLinearGeometry()
                if move is not None:
                    g = g.Clone()
                    g.Transform(move)
            ident = f'"id":{k},' if k in t.given else ''
            if named >= 0 and named < len(values):
                ident = f'"id":{_json_value(d._f[named], values[named])},'
            shape = (g._json(digits, False) or 'null').replace('{ ', '{').replace(' }', '}').replace('[ ', '[').replace(' ]', ']').replace(
                ', ', ',').replace(': ', ':') if g is not None else 'null'
            props = ','.join(f'{json.dumps(f._name, ensure_ascii=False)}:{_json_value(f, v)}' for i, (f, v) in enumerate(zip(d._f, values))
                             if v is not UNSET and i != named)
            rows.append(f'{{"type":"Feature",{ident}"properties":{{{props}}},"geometry":{shape}}}')
        text = '{\n' + ',\n'.join(head) + ',\n"features": [\n' + ',\n'.join(rows) + '\n]\n}\n'
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


# CSV

def _read_csv(path):
    with open(path, encoding='utf-8-sig', errors='replace', newline='') as f:
        text = f.read()
    stem, line = os.path.splitext(path)[0], text.split('\n', 1)[0]
    sep = '\t' if path.lower().endswith('.tsv') else max(',;\t|', key=lambda c: re.sub(r'"[^"]*"', '', line).count(c)) if line else ','
    rows = [r for r in csv.reader(io.StringIO(text), delimiter=sep) if r]
    t = _Table(os.path.basename(stem), first=1)
    number = re.compile(r'\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$')
    header = bool(rows) and not any(number.match(v) for v in rows[0])
    names = rows.pop(0) if header else [f'field_{i + 1}' for i in range(len(rows[0]) if rows else 0)]
    kinds = []
    if os.path.exists(stem + '.csvt'):
        with open(stem + '.csvt', encoding='utf-8') as f:
            kinds = next(csv.reader(f), [])
    words = {
        'integer': (0, 0),
        'integer(boolean)': (0, 1),
        'integer(int16)': (0, 2),
        'integer64': (12, 0),
        'real': (2, 0),
        'real(float32)': (2, 3),
        'string': (4, 0),
        'date': (9, 0),
        'time': (10, 0),
        'datetime': (11, 0),
        'coordx': (2, 0),
        'coordy': (2, 0),
        'wkt': (4, 0),
    }
    for i, n in enumerate(names):
        d = FieldDefn(n or f'field_{i + 1}')
        said_as = re.match(r'\s*([\w() ]+?)\s*(?:\((\d+)(?:\.(\d+))?\))?\s*$', kinds[i].lower()) if i < len(kinds) else None
        d._type, d._sub = words.get(said_as[1], (4, 0)) if said_as else (4, 0)
        d._width, d._prec = (int(said_as[2] or 0), int(said_as[3] or 0)) if said_as else (0, 0)
        t.defn._f.append(d)
    column = next((i for i, n in enumerate(names) if n.upper() == 'WKT' or n.upper().startswith('_WKT')), None)
    g = t.defn._g
    g._type = 100 if column is None else 0
    if column is not None:
        g._name = 'geom_' + names[column] if names[column].upper() != 'WKT' else ''
        if os.path.exists(stem + '.prj'):
            from .osr import SpatialReference

            with open(stem + '.prj', encoding='utf-8') as f:
                srs = SpatialReference()
                g._srs = _in_order(srs) if not srs.SetFromUserInput(f.read()) else None
    for r in rows:
        shape = _vector.CreateGeometryFromWkt(r[column]) if column is not None and column < len(r) and r[column] else None
        values = [(None if v == '' and d._type != OFTString else _as(d, v)) for d, v in zip(t.defn._f, r + [''] * (len(names) - len(r)))]
        if shape is not None:
            shape.AssignSpatialReference(g._srs)
        t.add(values, shape)
    return [t]


def _save_csv(ds, path, tables, gone):
    folder = path if not re.search(r'\.[ct]sv$', path, re.I) else ''
    if folder:
        os.makedirs(folder, exist_ok=True)
        for name in gone:
            if os.path.exists(os.path.join(folder, name + '.csv')):
                os.remove(os.path.join(folder, name + '.csv'))
    for t in tables:
        target = os.path.join(folder, t.defn._name + '.csv') if folder else path
        o, d = t.options, t.defn
        sep = {'SEMICOLON': ';', 'TAB': '\t', 'SPACE': ' ', 'PIPE': '|'}.get(
            o.get('SEPARATOR', '').upper(), '\t' if target.lower().endswith('.tsv') else ','
        )
        way = o.get('GEOMETRY', '').upper()
        heads = {'AS_XY': ['X', 'Y'], 'AS_YX': ['Y', 'X'], 'AS_XYZ': ['X', 'Y', 'Z'], 'AS_WKT': ['WKT']}.get(way, [])

        def quoted(v):
            return '"' + v.replace('"', '""') + '"' if any(c in v for c in (sep, '"', '\n', '\r')) else v

        def text(f, v):
            if v is None or v is UNSET:
                return ''
            if f._type in _LISTS:
                return quoted(_spaced(v))
            said_as = _text(f, v)
            return (
                f'"{said_as}"'
                if f._type == OFTTime or f._type == OFTString and re.fullmatch(r'\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*', said_as)
                else quoted(said_as)
            )

        lines = [sep.join([*heads, *(quoted(f._name) for f in d._f)])]
        for k, (values, _g) in t.rows.items():
            g, first = t.geom(k), []
            if way == 'AS_WKT':
                first = [f'"{g.ExportToWkt()}"' if g is not None else '']
            elif heads:
                p = g._pts[0] if g is not None and g._k == 1 and g._pts else None
                said_as = dict(zip('XYZ', [*_pair(p[0], p[1]).split(), _alone(p[2])])) if p else {}
                first = [said_as.get(h, '') for h in heads]
            lines.append(sep.join([*first, *(text(f, v) for f, v in zip(d._f, values))]))
        end = '\r\n' if o.get('LINEFORMAT', '').upper() == 'CRLF' else '\n'
        with open(target, 'w', encoding='utf-8-sig' if o.get('WRITE_BOM', 'NO').upper() == 'YES' else 'utf-8', newline='') as f:
            f.write(''.join(line + end for line in lines))
        if o.get('CREATE_CSVT', 'NO').upper() == 'YES':
            kinds = ['CoordX' if h == 'X' else 'CoordY' if h == 'Y' else 'WKT' if h == 'WKT' else 'Real' for h in heads]
            kinds += [
                f.GetTypeName() + ('(Boolean)' if f._sub == 1 else f'({f._width}' + (f'.{f._prec}' if f._prec else '') + ')' if f._width else '')
                for f in d._f
            ]
            with open(os.path.splitext(target)[0] + '.csvt', 'w', encoding='utf-8') as f:
                f.write(','.join(kinds) + '\n')
            if heads and d._g._srs is not None:
                with open(os.path.splitext(target)[0] + '.prj', 'w', encoding='utf-8') as f:
                    f.write(d._g._srs.ExportToWkt() + '\n')


def _save_other(ds, path, tables, gone):
    """The formats the page or QgsVectorFileWriter makes."""
    from qgis.core import QgsVectorFileWriter
    from qgis.core._project import _held

    for t in ds._tables:
        out = _Out(t)
        held = _held(path, list(out.fields()), out.wkbType(), out.crs())
        for k, r in out.rows.items():
            r._f = held._store.fields
            held._store._rows[k] = r
        held._store.changed()
        QgsVectorFileWriter._write(held, path, ds._driver._name, t.defn._name)


_SAVE = {'GPKG': _save_gpkg, 'ESRI Shapefile': _save_shp, 'GeoJSON': _save_geojson, 'CSV': _save_csv}

# Datasets and drivers

_LONG = {
    'ESRI Shapefile': 'ESRI Shapefile',
    'GPKG': 'GeoPackage',
    'GeoJSON': 'GeoJSON',
    'CSV': 'Comma Separated Value (.csv)',
    'Memory': 'Memory',
    'MEM': 'In Memory raster, vector and multidimensional raster',
    'KML': 'Keyhole Markup Language (KML)',
    'GeoJSONSeq': 'GeoJSON Sequence',
    'DXF': 'AutoCAD DXF',
    'GPX': 'GPX',
}
_ENDS = {
    'ESRI Shapefile': 'shp',
    'GPKG': 'gpkg',
    'GeoJSON': 'json geojson',
    'CSV': 'csv tsv psv',
    'KML': 'kml',
    'GeoJSONSeq': 'geojsonl geojsons',
    'DXF': 'dxf',
    'GPX': 'gpx',
}


class Dataset(Known):
    def __init__(self, name, driver, tables=(), update=True, path=None, fresh=True):
        self._name, self._driver, self._path = name, driver, path
        self._tables, self._layers, self._update = list(tables), {}, bool(update)
        self._gone, self._fresh, self._read, self._before, self._notes, self._touched = [], fresh, not fresh, None, {}, fresh and path is not None

    def _quiet(self):
        """Itself, its file starting with its first layer."""
        self._touched = False
        return self

    def _layer(self, t):
        if id(t) not in self._layers:
            self._layers[id(t)] = Layer(t, self)
        return self._layers[id(t)]

    def GetName(self):
        return self._name

    GetDescription = GetName

    def SetDescription(self, name):
        self._name = name

    def GetDriver(self):
        return self._driver

    def GetLayerCount(self):
        return len(self._tables)

    def GetLayer(self, iLayer=0):
        if isinstance(iLayer, str):
            return self.GetLayerByName(iLayer)
        if not isinstance(iLayer, int):
            raise TypeError('Input %s is not of String or Int type' % type(iLayer))
        return self._layer(self._tables[iLayer]) if 0 <= iLayer < len(self._tables) else None

    GetLayerByIndex = GetLayer

    def GetLayerByName(self, layer_name):
        found = next((t for t in self._tables if t.defn._name == layer_name), None) or next(
            (t for t in self._tables if t.defn._name.lower() == str(layer_name).lower()), None)
        return self._layer(found) if found is not None else None

    def __len__(self):
        return len(self._tables)

    def __bool__(self):
        return True

    def __iter__(self):
        for i in range(len(self._tables)):
            yield self.GetLayer(i)

    def __getitem__(self, value):
        if isinstance(value, slice):
            return [self.GetLayer(i) for i in range(*value.indices(len(self)))]
        if isinstance(value, int) and value > len(self) - 1:
            raise IndexError
        return self.GetLayer(value)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.Close()

    def TestCapability(self, cap):
        return self._update and (
            cap in ('CreateLayer', 'DeleteLayer') or cap in ('Transactions', 'EmulatedTransactions') and self._driver._name == 'GPKG'
        )

    def GetSpatialRef(self):
        return self._tables[0].defn._g._srs if self._tables else None

    def GetMetadata(self, domain=''):
        return dict(self._notes)

    GetMetadata_Dict = GetMetadata

    def GetMetadataItem(self, name, domain=''):
        return self._notes.get(name)

    def SetMetadataItem(self, name, value, domain=''):
        self._notes[name] = value
        return 0

    def SetMetadata(self, metadata, domain=''):
        self._notes = dict(metadata) if isinstance(metadata, dict) else dict(m.partition('=')[::2] for m in metadata or ())
        return 0

    def GetFileList(self):
        return [p for p in self._files() if os.path.isfile(p)] or None

    RasterXSize = RasterYSize = 512
    RasterCount = 0

    def GetRasterBand(self, *_):
        return fail(None, 'Illegal band #')

    # Layers

    def CreateLayer(self, name, srs=None, geom_type=0, options=None, geom_field_defn=None):
        if not isinstance(name, str):
            raise TypeError('not a string')
        kind, given = self._driver._name, _options(options)
        if not self._update:
            return fail(None, 'CreateLayer : unsupported operation on a read-only datasource.')
        if isinstance(srs, int):
            srs, geom_type = None, srs
        if isinstance(geom_field_defn, GeomFieldDefn):
            srs, geom_type = geom_field_defn._srs, geom_field_defn._type
        old = self.GetLayerByName(name)
        if kind == 'GPKG' and old is not None:
            if given.get('OVERWRITE', 'NO').upper() not in ('YES', 'TRUE', '1'):
                return fail(None, f'Layer {name} already exists, CreateLayer failed.\nUse the layer creation option OVERWRITE=YES to replace it.')
            self.DeleteLayer(name)
        if kind in ('GeoJSON', 'GeoJSONSeq', 'KML', 'DXF', 'GPX') and self._tables and kind != 'KML':
            return fail(None, f'{kind} driver doesn\'t support creating more than one layer')
        if self._path and kind in ('ESRI Shapefile', 'CSV') and re.search(r'\.(shp|dbf|csv|tsv)$', self._path, re.I):
            if self._tables:
                return fail(None, f'Layer {name} already exists')
            name = os.path.splitext(os.path.basename(self._path))[0]
        elif kind in ('ESRI Shapefile', 'CSV') and old is not None:
            return fail(None, f"Layer '{name}' already exists")
        t = _Table(name, first=1 if kind in ('GPKG', 'CSV') else 0)
        t.options = given
        g = t.defn._g
        g._type, g._srs = int(geom_type), _in_order(srs)
        if kind == 'CSV':
            g._type = g._type if 'GEOMETRY' in given else 100
        if g._type == 100:
            g._srs = None if kind == 'GPKG' else g._srs
        if kind == 'GPKG':
            t.fid = given.get('FID', 'fid')
            g._name = '' if g._type == 100 else given.get('GEOMETRY_NAME', given.get('GEOMETRY_COLUMN', 'geom'))
            t.notes = {k: given[k] for k in ('IDENTIFIER', 'DESCRIPTION') if k in given}
        t.touch()
        self._tables.append(t)
        return self._layer(t)

    def CopyLayer(self, src_layer, new_name, options=None):
        if not self._update:
            return fail(None, 'CopyLayer : unsupported operation on a read-only datasource.')
        new = self.CreateLayer(new_name, src_layer.GetSpatialRef(), src_layer.GetGeomType(), options)
        if new is None:
            return None
        for d in src_layer._d._f:
            new.CreateField(d)
        for f in src_layer:
            to = Feature(new._d)
            f._fill()
            to._v = [_as(d, v) for d, v in zip(new._d._f, f._v)]
            to._g, to._fid = f._geometry(), f._fid
            new.CreateFeature(to)
        return new

    def DeleteLayer(self, value):
        if isinstance(value, str):
            value = next((i for i, t in enumerate(self._tables) if t.defn._name.lower() == value.lower()), -1)
        if not self._update or not 0 <= value < len(self._tables):
            return fail(6, 'Layer index out of range')
        t = self._tables.pop(value)
        self._layers.pop(id(t), None)
        self._gone.append(t.defn._name)
        self._touched = True
        return 0

    # SQL

    def ExecuteSQL(self, statement, spatialFilter=None, dialect='', keep_ref_on_ds=False):
        text = statement.strip().rstrip(';')
        word = (re.match(r'\w+', text) or [''])[0].upper()
        if word in ('SELECT', 'WITH'):
            got = _select(self, text, (dialect or '').upper())
            if got is not None and spatialFilter is not None:
                got.SetSpatialFilter(spatialFilter)
            return got
        if word in ('UPDATE', 'DELETE', 'INSERT'):
            return _change(self, text)
        m = re.match(r'(?:DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?|DELLAYER:)\s*("[^"]+"|\S+)', text, re.I)
        if m:
            self.DeleteLayer(m[1].strip('"\'')) if self.GetLayerByName(m[1].strip('"\'')) is not None else said('no such table')
            return None
        m = re.match(r'REPACK\s+("[^"]+"|.+)', text, re.I)
        if m:
            layer = self.GetLayerByName(m[1].strip().strip('"'))
            if layer is not None and not layer._locked():
                layer._t.pack()
            return None
        return self._alter(text) if word == 'ALTER' else None if word in (
            'CREATE', 'VACUUM', 'PRAGMA', 'RECOMPUTE', 'BEGIN', 'COMMIT', 'ANALYZE', 'REINDEX', 'RESIZE', 'SAVEPOINT', 'RELEASE') and not re.match(
                r'CREATE\s+(TABLE|VIEW)', text, re.I) else _host.absent('osgeo.ogr.DataSource.ExecuteSQL', f'{text[:40]!r} is not understood')

    def _alter(self, text):
        n = r'("[^"]+"|\w+)'
        m = re.match(
            rf'ALTER\s+TABLE\s+{n}\s+(?:(ADD)\s+(?:COLUMN\s+)?{n}\s+(\w+)\s*(?:\((\d+)(?:\s*,\s*(\d+))?\))?'
            rf'|(DROP)\s+(?:COLUMN\s+)?{n}|(RENAME)\s+(?:COLUMN\s+)?{n}'
            rf'\s+TO\s+{n}|RENAME\s+(TO)\s+{n})\s*$',
            text,
            re.I,
        )
        layer = self.GetLayerByName(m[1].strip('"')) if m else None
        if layer is None:
            return fail(None, f'SQL: {text}')
        if m[2]:
            kinds = {
                'INTEGER': 12 if self._driver._name == 'GPKG' else 0,
                'INT': 0,
                'MEDIUMINT': 0,
                'BIGINT': 12,
                'INTEGER64': 12,
                'REAL': 2,
                'DOUBLE': 2,
                'FLOAT': 2,
                'NUMERIC': 2,
                'DATE': 9,
                'DATETIME': 11,
                'TIMESTAMP': 11,
                'TIME': 10,
                'BLOB': 8,
            }
            d = FieldDefn(m[3].strip('"'), kinds.get(m[4].upper(), 4))
            d._width, d._prec = int(m[5] or 0), int(m[6] or 0)
            layer.CreateField(d)
        elif m[7]:
            layer.DeleteField(layer._d._index(m[8].strip('"')))
        elif m[9]:
            layer.AlterFieldDefn(layer._d._index(m[10].strip('"')), FieldDefn(m[11].strip('"')), ALTER_NAME_FLAG)
        else:
            layer.Rename(m[13].strip('"'))
        return None

    def ReleaseResultSet(self, layer):
        pass

    def StartTransaction(self, force=0):
        if self._driver._name != 'GPKG' and not force:
            return fail(4, 'OGR Error: Unsupported operation')
        self._before = [(t, dict(t.rows), t.defn._copy(), t.next, t.dirty) for t in self._tables]
        return 0

    def CommitTransaction(self):
        self._before = None
        return 0

    def RollbackTransaction(self):
        if self._before is None:
            return fail(6, 'No transaction to roll back')
        self._tables = [b[0] for b in self._before]
        for t, rows, defn, following, dirty in self._before:
            t._rows, t.next, t.dirty = rows, following, dirty
            t.defn._f[:], t.defn._name = defn._f, defn._name
            t.version += 1
        self._before = None
        return 0

    # Writing

    def _files(self):
        p = self._path
        if not p:
            return []
        if self._driver._name == 'ESRI Shapefile':
            folder = os.path.dirname(p) if p.lower().endswith(('.shp', '.dbf')) else p
            stems = [os.path.splitext(p)[0]] if p.lower().endswith(('.shp', '.dbf')) else [os.path.join(folder, t.defn._name) for t in self._tables]
            return [s + e for s in stems for e in ('.shp', '.shx', '.dbf', '.prj', '.cpg')]
        return [os.path.join(p, t.defn._name + '.csv') for t in self._tables] if self._driver._name == 'CSV' and os.path.isdir(p) else [p]

    def FlushCache(self):
        if not self._path or not self._update or not (self._touched or self._gone or any(t.dirty for t in self._tables)):
            return 0
        changed = [t for t in self._tables if t.dirty]
        for t in self._tables:
            t.rows
            if t.holes:
                t.pack()
        kept = {t.defn._name for t in self._tables}
        try:
            _SAVE.get(self._driver._name, _save_other)(self, self._path, changed, [n for n in self._gone if n not in kept])
        except OSError as e:
            return fail(3, str(e))
        for t in changed:
            t.dirty = False
        self._touched, self._gone = False, []
        self._unsent = True
        return 0

    SyncToDisk = FlushCache

    def Destroy(self):
        self._end()

    def Release(self):
        self._end()

    def Close(self, *_, **__):
        self._end()
        return 0

    def _end(self):
        """Writes what is left and shows the page the finished files."""
        self.FlushCache()
        if self.__dict__.pop('_unsent', False) and self._driver._name in _SAVE:
            from qgis.core._project import _wrote

            for p in self._files():
                if os.path.isfile(p):
                    _wrote(p)
        self._path = None

    def __del__(self):
        if self.__dict__.get('_path') and not sys.is_finalizing():
            try:
                self._end()
            except Exception:
                _host.report()


DataSource = Dataset


class Driver(Known):
    def __init__(self, name):
        self._name = name
        self.ShortName, self.LongName = name, _LONG.get(name, name)

    def GetName(self):
        return self._name

    GetDescription = GetName

    def CreateDataSource(self, utf8_path, options=None):
        name = os.fspath(utf8_path)
        if self._name in ('Memory', 'MEM'):
            return Dataset(name, self)
        path = file_path(name)
        folder = os.path.dirname(path) or '.'
        if self._name == 'ESRI Shapefile' or self._name == 'CSV' and not re.search(r'\.[ct]sv$', path, re.I):
            ends = path.lower().endswith(('.shp', '.dbf'))
            if not ends and not os.path.isdir(path):
                try:
                    os.mkdir(path)
                except OSError:
                    return fail(None, f'Failed to create directory {name} for shapefile datastore.')
            if ends or not os.listdir(path):
                return Dataset(name, self, path=path, fresh=True)._quiet()
            there = _open_folder(path, self._name)
            return Dataset(name, self, there or (), True, path, False)
        if not os.path.isdir(folder):
            return fail(None, f'Cannot create {name}: no such folder')
        if os.path.exists(path) and os.path.isfile(path):
            os.remove(path)
        ds = Dataset(name, self, path=path)
        if self._name == 'CSV':
            ds._quiet()
        elif self._name == 'GPKG':
            ds.FlushCache()
            ds.__dict__.pop('_unsent', None)
        return ds

    def Create(self, utf8_path, xsize=0, ysize=0, bands=0, eType=0, options=None):
        return self.CreateDataSource(utf8_path, options)

    CreateVector = CreateDataSource

    def CopyDataSource(self, copy_ds, utf8_path, options=None):
        ds = self.CreateDataSource(utf8_path, options)
        for layer in copy_ds if ds is not None else ():
            ds.CopyLayer(layer, layer.GetName(), options)
        return ds

    def CreateCopy(self, utf8_path, src, strict=1, options=None, callback=None, callback_data=None):
        return self.CopyDataSource(src, utf8_path, options)

    def Open(self, utf8_path, update=0):
        return _opened(utf8_path, update, [self._name])

    def DeleteDataSource(self, utf8_path):
        path = file_path(os.fspath(utf8_path))
        if not os.path.exists(path):
            return fail(3, f'{utf8_path}: No such file or directory')
        if os.path.isdir(path):
            for n in os.listdir(path):
                if n.lower().endswith(('.shp', '.dbf') if self._name == 'ESRI Shapefile' else ('.csv',)):
                    _remove_shp(os.path.join(path, n)) if self._name == 'ESRI Shapefile' else os.remove(os.path.join(path, n))
            if not os.listdir(path):
                os.rmdir(path)
        elif self._name == 'ESRI Shapefile':
            _remove_shp(path)
        else:
            for p in (path, path + '-wal', path + '-shm'):
                if os.path.exists(p):
                    os.remove(p)
        return 0

    Delete = DeleteDataSource

    def TestCapability(self, cap):
        return cap in ('CreateDataSource', 'DeleteDataSource')

    def GetMetadata(self, domain=''):
        return {'DCAP_VECTOR': 'YES', 'DCAP_CREATE': 'YES', 'DCAP_OPEN': 'YES', 'DCAP_CREATE_LAYER': 'YES', 'DMD_LONGNAME': self.LongName,
                **({'DMD_EXTENSIONS': _ENDS[self._name], 'DMD_EXTENSION': _ENDS[self._name].split()[0]} if self._name in _ENDS else {})}

    GetMetadata_Dict = GetMetadata

    def GetMetadataItem(self, name, domain=''):
        return self.GetMetadata().get(name)

    def Register(self):
        return 0

    Deregister = Register


def GetDriverByName(name):
    if not isinstance(name, str):
        raise TypeError('not a string')
    known = next((n for n in _LONG if n.lower() == name.lower()), None)
    return Driver(known) if known else None


def GetDriverCount():
    return len(_LONG)


def GetDriver(driver_number):
    if isinstance(driver_number, str):
        return GetDriverByName(driver_number)
    return Driver(list(_LONG)[driver_number]) if 0 <= driver_number < len(_LONG) else None


def _open_folder(path, kind):
    out = []
    for n in sorted(os.listdir(path)):
        ext = os.path.splitext(n)[1].lower()
        if kind == 'ESRI Shapefile' and (
            ext == '.shp' or ext == '.dbf' and not any(os.path.exists(os.path.join(path, n[:-4] + e)) for e in ('.shp', '.SHP'))
        ):
            out += _read_shp(os.path.join(path, n)) or []
        elif kind == 'CSV' and ext == '.csv':
            out += _read_csv(os.path.join(path, n)) or []
    return out


def _unzipped(name):
    """`/vsizip/a.zip/b.shp`: the zip taken apart into a folder."""
    import tempfile
    import zipfile

    rest = name[len('/vsizip/'):]
    m = re.match(r'\{?(.+?\.(?:zip|kmz|qgz))\}?(?:/(.*))?$', rest, re.I)
    path = next((p for p in (m[1], '/' + m[1].lstrip('/')) if os.path.exists(file_path(p))), None) if m else None
    if path is None:
        return None
    folder = tempfile.mkdtemp()
    with zipfile.ZipFile(file_path(path)) as z:
        z.extractall(folder)
    inside = os.path.join(folder, m[2]) if m[2] else folder
    if not m[2]:
        files = [f for f in os.listdir(folder) if f.lower().endswith(('.gpkg', '.geojson', '.json', '.csv', '.kml'))]
        inside = os.path.join(folder, files[0]) if len(files) == 1 else folder
    return inside


def _opened(name, update, only=None):
    from qgis.core._data import _open

    name = os.fspath(name)
    path, tables, kind = file_path(name), None, None
    allowed = lambda k: only is None or k in only  # noqa: E731
    if name.startswith('/vsizip/'):
        path, update = _unzipped(name), 0
        if path is None:
            return fail(None, f'{name}: No such file or directory')
    if re.match(r'\s*\{', name):
        tables, kind = _read_geojson(name, 'OGRGeoJSON'), 'GeoJSON'
        path = None
    elif os.path.isdir(path):
        for kind in ('ESRI Shapefile', 'CSV'):
            tables = _open_folder(path, kind) if allowed(kind) else None
            if tables:
                break
    elif os.path.isfile(path):
        ext, stem = os.path.splitext(path)[1].lower().lstrip('.'), os.path.splitext(os.path.basename(path))[0]
        kind = next((k for k, v in _ENDS.items() if ext in v.split()), None) if ext != 'dbf' else 'ESRI Shapefile'
        if ext in ('shx',):
            kind, path = 'ESRI Shapefile', os.path.splitext(path)[0] + '.shp'
        with open(path, 'rb') as f:
            start = f.read(1024)
        if start[:16] == b'SQLite format 3\0' and ext != 'mbtiles':
            kind = 'GPKG'
        elif kind is None and start.lstrip(b'\xef\xbb\xbf \t\r\n')[:1] == b'{' and b'"type"' in start:
            kind = 'GeoJSON'
        if kind and not allowed(kind):
            return fail(None, f"`{name}' not recognized as being in a supported file format.")
        if kind == 'GPKG':
            tables = _read_gpkg(path)
            tables = tables if tables or update and tables is not None else None
        elif kind == 'ESRI Shapefile':
            tables = _read_shp(path)
        elif kind == 'GeoJSON':
            with open(path, encoding='utf-8-sig', errors='replace') as f:
                tables = _read_geojson(f.read(), stem)
        elif kind == 'CSV':
            tables = _read_csv(path)
        elif kind or ext in (
            'gml',
            'tab',
            'mif',
            'fgb',
            'parquet',
            'gdb',
            'kmz',
            'gpx',
            'sqlite',
            'xlsx',
            'ods',
            'osm',
            'pbf',
            'dgn',
            'svg',
            'topojson',
        ):
            store = _open(path, 'ogr')
            tables = [_table_of(store, stem)] if store is not None else None
            kind, update = kind or ext.upper(), 0
    elif re.match(r'https?:|/vsicurl/', name):
        store = _open(name.removeprefix('/vsicurl/'), 'ogr')
        tables, kind, update = (
            [_table_of(store, os.path.splitext(os.path.basename(name.split('?')[0]))[0])] if store is not None else None,
            'GeoJSON',
            0,
        )
    else:
        return fail(None, f'{name}: No such file or directory') if _vector.using() else None
    if tables is None or not tables and kind != 'GPKG':
        return fail(None, f"`{name}' not recognized as being in a supported file format.")
    return Dataset(name, Driver(kind), tables, update, path, False)


def Open(utf8_path, update=0):
    if not isinstance(utf8_path, (str, os.PathLike)):
        raise TypeError('not a string')
    return _opened(utf8_path, update)


OpenShared = Open


def GetOpenDSCount():
    return 0


def TermProgress_nocb(dfProgress, pszMessage=None, pData=None):
    return 1


TermProgress = TermProgress_nocb
