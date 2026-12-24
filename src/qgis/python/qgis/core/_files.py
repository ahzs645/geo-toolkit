"""GeoPackages and shapefiles, read and written without GDAL: a GeoPackage is a SQLite file, which Python opens itself."""
import os
import re
import struct
from datetime import datetime, timezone

from ..PyQt.QtCore import QDate, QDateTime, QTime
from ._crs import QgsCoordinateReferenceSystem
from ._data import (BOOL, BYTES, DATE, DATETIME, DOUBLE, INT, LONG, STRING, TIME, TYPE_NAMES, NULL, QgsFeature, QgsField, QgsFields,
                    _Store)
from ._enums import QgsWkbTypes
from ._geometry import QgsGeometry, _from_wkb, _make, _to_wkb


def _row(fields, fid, values, geometry):
    r = QgsFeature.__new__(QgsFeature)
    r._ok, r._f, r._id, r._a, r._g = True, fields, fid, values, geometry
    return r


def _fits(fields):
    return [f._fit if f._type in (DATE, TIME, DATETIME) else None for f in fields._f]


def _said(v):
    """A value as the files keep it: dates as ISO text."""
    if v is None or v == NULL:
        return None
    if isinstance(v, QDateTime):
        t = v.toPyDateTime()
        return t.strftime('%Y-%m-%dT%H:%M:%S.') + f'{t.microsecond // 1000:03d}Z'
    if isinstance(v, QDate):
        return v.toPyDate().isoformat()
    if isinstance(v, QTime):
        return v.toPyTime().isoformat()
    if isinstance(v, (list, dict)):
        import json

        return json.dumps(v, ensure_ascii=False)
    return bytes(v) if type(v).__name__ == 'QByteArray' else v


# GeoPackage

_TYPES = {'BOOLEAN': BOOL, 'TINYINT': INT, 'SMALLINT': INT, 'MEDIUMINT': INT, 'INT': LONG, 'INTEGER': LONG, 'FLOAT': DOUBLE, 'DOUBLE': DOUBLE,
          'REAL': DOUBLE, 'TEXT': STRING, 'BLOB': BYTES, 'DATE': DATE, 'DATETIME': DATETIME}


def _q(name):
    return '"' + str(name).replace('"', '""') + '"'


def _db(path, write=False):
    import sqlite3

    if not write:
        with open(path, 'rb') as f:
            if f.read(16) != b'SQLite format 3\0':
                return None
    db = sqlite3.connect(path)
    db.isolation_level = None
    return db


def _tables(db):
    """The layers of a GeoPackage: name, geometry column, its type, z, m, srs id, count and box."""
    out = []
    try:
        listed = db.execute("SELECT table_name, data_type, min_x, min_y, max_x, max_y FROM gpkg_contents WHERE data_type IN "
                            "('features', 'attributes', 'aspatial')").fetchall()
        shapes = {r[0]: r[1:] for r in db.execute('SELECT table_name, column_name, geometry_type_name, z, m, srs_id FROM gpkg_geometry_columns')}
    except Exception:
        return out
    for name, _kind, *box in listed:
        out.append((name, *(shapes.get(name) or (None, None, 0, 0, None)), box if None not in box else None))
    return out


def sublayers(path):
    db = _db(path)
    if db is None:
        return []
    try:
        return [dict(name=t[0], uri=f'{path}|layername={t[0]}', layerNumber=i, type=0, featureCount=db.execute(
            f'SELECT COUNT(*) FROM {_q(t[0])}').fetchone()[0], wkbType=_kind_of(t), description='') for i, t in enumerate(_tables(db))]
    finally:
        db.close()


def _kind_of(t):
    if t[1] is None:
        return QgsWkbTypes.Type.NoGeometry
    name = {'GEOMETRY': 'Unknown', 'CURVE': 'Unknown', 'SURFACE': 'Unknown'}.get(t[2].upper())
    if name:
        return QgsWkbTypes.Type.Unknown
    k = int(QgsWkbTypes.parseType(t[2]))
    return QgsWkbTypes.Type(k + (1000 if t[3] == 1 else 0) + (2000 if t[4] == 1 else 0))


def _srs(db, srs_id):
    r = db.execute('SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id = ?', (srs_id,)).fetchone()
    if not r or srs_id in (0, -1):
        return QgsCoordinateReferenceSystem()
    crs = QgsCoordinateReferenceSystem(f'{r[0].upper()}:{r[1]}') if r[0].upper() != 'NONE' else QgsCoordinateReferenceSystem()
    return crs if crs.isValid() else QgsCoordinateReferenceSystem.fromWkt(r[2])


def _gpkg_shape(blob):
    if blob is None or blob[:2] != b'GP':
        return None
    flags = blob[3]
    if flags & 0x10:
        return None
    g = _from_wkb(blob[8 + (0, 32, 48, 48, 64)[flags >> 1 & 7]:])
    return QgsGeometry(g) if g is not None else None


def read_gpkg(path, options):
    db = _db(path)
    if db is None:
        return None
    try:
        tables = _tables(db)
        wanted = options.get('layername')
        if wanted is None and options.get('layerid'):
            wanted = tables[int(options['layerid'])][0] if int(options['layerid']) < len(tables) else ''
        t = next((t for t in tables if t[0] == wanted), None) if wanted is not None else tables[0] if tables else None
        if t is None:
            return None
        name, column = t[0], t[1]
        fields, key, columns = QgsFields(), None, []
        for _n, c, kind, _null, _default, pk in db.execute(f'PRAGMA table_info({_q(name)})'):
            if c == column:
                continue
            m = re.match(r'\s*(\w+)\s*(?:\((\d+)\))?', kind or 'TEXT')
            ty = _TYPES.get(m[1].upper(), STRING)
            if pk and key is None:
                key, ty = c, LONG
            columns.append(c)
            fields.append(QgsField(c, ty, TYPE_NAMES.get(ty, 'String'), int(m[2] or 0) if ty == STRING else 0))
        try:
            for c, alias in db.execute('SELECT column_name, name FROM gpkg_data_columns WHERE table_name = ?', (name,)).fetchall():
                if alias and c in columns:
                    fields._f[columns.index(c)].setAlias(alias)
        except Exception:
            pass  # the table is optional
        count = db.execute(f'SELECT COUNT(*) FROM {_q(name)}').fetchone()[0]
        crs = _srs(db, t[5]) if column else QgsCoordinateReferenceSystem()
    finally:
        db.close()

    def load(store):
        own = _db(path)
        try:
            fits, bools = _fits(fields), [f._type == BOOL for f in fields._f]
            picked = ', '.join([_q(key) if key else 'rowid', _q(column) if column else 'NULL', *map(_q, columns)])
            for fid, shape, *values in own.execute(f'SELECT {picked} FROM {_q(name)}'):
                a = [NULL if v is None else fit(v)[1] if fit else bool(v) if b else v for v, fit, b in zip(values, fits, bools)]
                store._rows[fid] = _row(fields, fid, a, _gpkg_shape(shape))
        finally:
            own.close()
        store.next = max(store._rows, default=0) + 1
        store.changed()

    store = _Store(_kind_of(t), crs, fields, load)
    store.known = (count, None)
    store.table = name
    return store


_START = """
CREATE TABLE gpkg_spatial_ref_sys (srs_name TEXT NOT NULL, srs_id INTEGER NOT NULL PRIMARY KEY, organization TEXT NOT NULL,
  organization_coordsys_id INTEGER NOT NULL, definition TEXT NOT NULL, description TEXT);
CREATE TABLE gpkg_contents (table_name TEXT NOT NULL PRIMARY KEY, data_type TEXT NOT NULL, identifier TEXT UNIQUE, description TEXT DEFAULT '',
  last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE,
  srs_id INTEGER, CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id));
CREATE TABLE gpkg_geometry_columns (table_name TEXT NOT NULL, column_name TEXT NOT NULL, geometry_type_name TEXT NOT NULL, srs_id INTEGER NOT NULL,
  z TINYINT NOT NULL, m TINYINT NOT NULL, CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
  CONSTRAINT uk_gc_table_name UNIQUE (table_name), CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
  CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id));
CREATE TABLE gpkg_extensions (table_name TEXT, column_name TEXT, extension_name TEXT NOT NULL, definition TEXT NOT NULL, scope TEXT NOT NULL,
  CONSTRAINT ge_tce UNIQUE (table_name, column_name, extension_name));
"""


def write_gpkg(layer, path, name, mode=0):
    """`mode` as in QgsVectorFileWriter: 0 a new file, 1 replaces that layer, 2 and 3 add rows to it."""
    if mode == 0 and os.path.exists(path):
        os.remove(path)
    db = _db(path, write=True)
    try:
        db.execute('BEGIN')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'gpkg_contents'").fetchone():
            for one in _START.split(';'):
                if one.strip():
                    db.execute(one)
            world = QgsCoordinateReferenceSystem(4326).toWkt()
            db.executemany('INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)', [
                ('Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system'),
                ('Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'),
                ('WGS 84 geodetic', 4326, 'EPSG', 4326, world, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid')])
        _write_table(db, layer, name, mode)
        db.execute('COMMIT')
        db.execute('PRAGMA application_id = 1196444487')
        db.execute('PRAGMA user_version = 10300')
    except Exception:
        if db.in_transaction:
            db.execute('ROLLBACK')
        raise
    finally:
        db.close()


def _write_table(db, layer, name, mode):
    crs, wkb = layer.crs(), int(layer.wkbType())
    spatial = wkb != 100
    srs = -1
    if spatial and crs.isValid():
        org, _, code = (crs.authid() or 'QGIS:100000').partition(':')
        srs = int(code) if code.isdigit() else 100000
        if not db.execute('SELECT 1 FROM gpkg_spatial_ref_sys WHERE srs_id = ?', (srs,)).fetchone():
            db.execute('INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)', (crs.description() or org, srs, org, srs, crs.toWkt(), None))
    rows = list(layer._store.rows.values())
    fields = list(layer.fields())
    there = db.execute('SELECT rowid FROM gpkg_contents WHERE table_name = ?', (name,)).fetchone()
    old = {r[1]: r for r in db.execute(f'PRAGMA table_info({_q(name)})')} if there else {}
    was = db.execute('SELECT column_name FROM gpkg_geometry_columns WHERE table_name = ?', (name,)).fetchone()
    fid = next((n for n, r in old.items() if r[5]), 'fid')
    # A whole-number "fid" column is the row number itself, as GDAL keeps it, when its values can be.
    key = next((i for i, f in enumerate(fields) if f.name().lower() == fid.lower()), None)
    if key is not None and fields[key].type() not in (INT, LONG):
        fields[key] = QgsField(fields[key])
        fields[key].setName(f'{fid}_1')
        key = None
    column = was[0] if was else 'geom'
    while any(f.name().lower() == column for f in fields):
        column += '_'
    place = None
    if there and mode in (0, 1):
        for t in ('gpkg_geometry_columns', 'gpkg_extensions', 'gpkg_contents'):
            db.execute(f'DELETE FROM {t} WHERE table_name = ?', (name,))
        for n, in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?", (f'rtree_{name}_%',)).fetchall():
            if n.count('_') == name.count('_') + 2:
                db.execute(f'DROP TABLE {_q(n)}')
        db.execute(f'DROP TABLE {_q(name)}')
        there, place = None, there[0]
    others = [(i, f) for i, f in enumerate(fields) if i != key]
    if not there:
        words = {BOOL: 'BOOLEAN', INT: 'MEDIUMINT', LONG: 'INTEGER', DOUBLE: 'REAL', DATE: 'DATE', DATETIME: 'DATETIME', BYTES: 'BLOB'}
        kind = QgsWkbTypes.displayString(QgsWkbTypes.flatType(wkb)).upper()
        parts = [f'{_q(fid)} INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL', *([f'{_q(column)} {"GEOMETRY" if wkb == 0 else kind}'] if spatial else []), *(
            f'{_q(f.name())} ' + (words.get(f.type()) or (f'TEXT({f.length()})' if f.type() == STRING and f.length() > 0 else 'TEXT')) for _, f in others)]
        db.execute(f'CREATE TABLE {_q(name)} ({", ".join(parts)})')
        db.execute('INSERT INTO gpkg_contents (table_name, data_type, identifier, srs_id) VALUES (?, ?, ?, ?)',
                   (name, 'features' if spatial else 'attributes', name, srs if spatial else None))
        if place is not None:
            db.execute('UPDATE gpkg_contents SET rowid = ? WHERE table_name = ?', (place, name))
        if spatial:
            db.execute('INSERT INTO gpkg_geometry_columns VALUES (?, ?, ?, ?, ?, ?)', (name, column, 'GEOMETRY' if wkb == 0 else kind, srs, int(
                QgsWkbTypes.hasZ(wkb)), int(QgsWkbTypes.hasM(wkb))))
    else:
        have = {r[1].lower() for r in db.execute(f'PRAGMA table_info({_q(name)})')}
        if spatial:
            column = db.execute('SELECT column_name FROM gpkg_geometry_columns WHERE table_name = ?', (name,)).fetchone()[0]
        if mode == 3:
            for _, f in others:
                if f.name().lower() not in have:
                    db.execute(f'ALTER TABLE {_q(name)} ADD COLUMN {_q(f.name())} {"REAL" if f.type() == DOUBLE else "INTEGER" if f.type() in (INT, LONG) else "TEXT"}')
        else:
            others = [(i, f) for i, f in others if f.name().lower() in have]
    ids = [r._a[key] for r in rows] if key is not None else []
    if ids and (len(set(map(str, ids))) < len(ids) or any(v is None or v == NULL for v in ids) or there):
        ids = []
    if not ids and getattr(layer._store, 'table', None) == name:
        ids = [r._id for r in rows]
    box, made = [], []
    for n, r in enumerate(rows):
        shape = None
        if spatial and r._g is not None and not r._g.isNull():
            b = r._g.boundingBox()
            empty = r._g.isEmpty()
            head = struct.pack('<2sBBi', b'GP', 0, 1 | (0x10 if empty else 0x02), srs)
            if not empty:
                e = (b.xMinimum(), b.xMaximum(), b.yMinimum(), b.yMaximum())
                head += struct.pack('<4d', *e)
                box.append(e)
            shape = head + _to_wkb(r._g._g)
        values = [int(v) if isinstance(v := _said(r._a[i]), bool) else v for i, _ in others]
        made.append((ids[n] if ids else None, *([shape] if spatial else []), *values))
    names = ', '.join([_q(fid), *([_q(column)] if spatial else []), *(_q(f.name()) for _, f in others)])
    if made:
        db.executemany(f'INSERT INTO {_q(name)} ({names}) VALUES ({", ".join("?" * len(made[0]))})', made)
    if box:
        old = db.execute('SELECT min_x, max_x, min_y, max_y FROM gpkg_contents WHERE table_name = ?', (name,)).fetchone()
        if None not in old:
            box.append(old)
        db.execute('UPDATE gpkg_contents SET min_x = ?, max_x = ?, min_y = ?, max_y = ? WHERE table_name = ?', (
            min(b[0] for b in box), max(b[1] for b in box), min(b[2] for b in box), max(b[3] for b in box), name))
    if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'gpkg_ogr_contents'").fetchone():
        db.execute(f'INSERT OR REPLACE INTO gpkg_ogr_contents (table_name, feature_count) SELECT ?, count(*) FROM {_q(name)}', (name,))


# Shapefiles

_SHAPES = {1: 1, 3: 5, 5: 6, 8: 4}


def _beside(path, ext):
    stem = os.path.splitext(path)[0]
    return next((p for p in (stem + ext, stem + ext.upper()) if os.path.exists(p)), None)


def _twice(ring):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))


def _holds(ring, p):
    inside = False
    for a, b in zip(ring, ring[1:]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]:
            inside = not inside
    return inside


def _nested(rings):
    """Outer rings run clockwise; each hole goes to the smallest outer ring around it."""
    outer = [[r] for r in rings if _twice(r) <= 0]
    for h in rings:
        if _twice(h) > 0:
            around = [p for p in outer if _holds(p[0], h[0]) or any(_holds(p[0], q) for q in h[1:3])]
            if around:
                min(around, key=lambda p: abs(_twice(p[0]))).append(h)
            else:
                outer.append([h])
    return outer


def _shape(data, at, end):
    kind, = struct.unpack_from('<i', data, at)
    flat, z, m = kind % 10, kind // 10 == 1, kind // 10 == 2
    if not kind or flat not in _SHAPES:
        return None
    if flat == 1:
        n = 3 if z else 2 + m
        return _make(1, struct.unpack_from(f'<{n}d', data, at + 4), z, m)
    parts, at2 = None, at + 36
    if flat == 8:
        count, = struct.unpack_from('<i', data, at2)
        at2 += 4
    else:
        np, count = struct.unpack_from('<2i', data, at2)
        parts = [*struct.unpack_from(f'<{np}i', data, at2 + 8), count]
        at2 += 8 + 4 * np
    flat_xy = struct.unpack_from(f'<{2 * count}d', data, at2)
    at2 += 16 * count
    points = list(zip(flat_xy[::2], flat_xy[1::2]))
    if z or m:
        points = [(*p, v) for p, v in zip(points, struct.unpack_from(f'<{count}d', data, at2 + 16))]
    if flat == 8:
        return _make(4, points, z, m)
    runs = [points[a:b] for a, b in zip(parts, parts[1:])]
    return _make(5, runs, z, m) if flat == 3 else _make(6, _nested(runs), z, m)


def _dbf(path, encoding):
    with open(path, 'rb') as f:
        data = f.read()
    count, start, width = struct.unpack_from('<IHH', data, 4)
    columns, at, off = [], 32, 1
    while at < start - 1 and data[at] != 13:
        name = data[at:at + 11].split(b'\0')[0].decode(encoding, 'replace')
        kind, size, prec = chr(data[at + 11]), data[at + 16], data[at + 17]
        if kind == 'C':
            size, prec = size + 256 * prec, 0
        columns.append((name, kind, off, size, prec))
        off += size
        at += 32
    return data, count, start, width, columns


def read_shp(path, _options=None):
    shp, dbf, prj, cpg = path, _beside(path, '.dbf'), _beside(path, '.prj'), _beside(path, '.cpg')
    encoding = 'latin-1'
    if cpg:
        import codecs

        with open(cpg, encoding='ascii', errors='replace') as f:
            said = f.read().strip()
        for guess in (said, 'cp' + said, {'88591': 'latin-1', 'ANSI 1252': 'cp1252'}.get(said, 'utf-8')):
            try:
                encoding = codecs.lookup(guess).name
                break
            except LookupError:
                pass
    crs = QgsCoordinateReferenceSystem()
    if prj:
        with open(prj, encoding='utf-8', errors='replace') as f:
            crs = QgsCoordinateReferenceSystem.fromWkt(f.read())
    alone = path.lower().endswith('.dbf')  # a table with no shapes beside it
    if alone:
        head, wkb = b'\0' * 100, QgsWkbTypes.NoGeometry
    else:
        with open(shp, 'rb') as f:
            head = f.read(100)
        if len(head) < 100 or head[:4] != b'\0\0\x27\x0a':
            return None
        kind, = struct.unpack_from('<i', head, 32)
        if kind % 10 not in _SHAPES:
            return None
        wkb = QgsWkbTypes.Type(_SHAPES[kind % 10] + {0: 0, 1: 1000, 2: 2000}[kind // 10])
    fields, table = QgsFields(), _dbf(dbf, encoding) if dbf else None
    for name, k, _off, size, prec in table[4] if table else []:
        t = {'D': DATE, 'L': BOOL, 'C': STRING}.get(k) or (DOUBLE if prec or k == 'F' or size >= 19 else LONG if size >= 10 else INT)
        fields.append(QgsField(name, t, TYPE_NAMES.get(t, 'String'), size if t != DATE else 10, prec))

    def value(raw, t):
        text = raw.decode(encoding, 'replace').strip('\0 ')
        if t == STRING:
            return text or NULL
        if not text or text[0] == '*':
            return NULL
        if t == BOOL:
            return text in 'YyTt' if text != '?' else NULL
        if t == DATE:
            return f'{text[:4]}-{text[4:6]}-{text[6:]}' if text != '00000000' else NULL
        try:
            return float(text) if t == DOUBLE else int(text)
        except ValueError:
            return NULL

    def load(store):
        data = b'\0' * (100 + 8 * table[1])
        if not alone:
            with open(shp, 'rb') as f:
                data = f.read()
        fits, at, n = _fits(fields), 100, 0
        while at + 8 <= len(data):
            size = struct.unpack_from('>i', data, at + 4)[0] * 2
            a = []
            if table and n < table[1]:
                rec = table[2] + n * table[3]
                gone = table[0][rec:rec + 1] == b'*'
                a = [value(table[0][rec + off:rec + off + w], f._type) for (_n, _k, off, w, _p), f in zip(table[4], fields._f)]
                a = [fit(v)[1] if fit and v != NULL else v for v, fit in zip(a, fits)]
            else:
                gone, a = False, [NULL] * len(fields._f)
            if not gone:
                g = None if alone else _shape(data, at + 8, at + 8 + size)
                store._rows[n] = _row(fields, n, a, QgsGeometry(g) if g is not None else None)
            at += 8 + size
            n += 1
        store.next = n
        store.changed()

    store = _Store(wkb, crs, fields, load)
    if table and b'*' not in table[0][table[2]::table[3] or 1]:
        store.known = (table[1], struct.unpack_from('<4d', head, 36) if table[1] else None)
    return store


def _dbf_names(fields):
    """At most 10 letters each, told apart by a number: `long_name_`, `long_nam_1`."""
    out = []
    for f in fields:
        name, n = f.name().encode('utf-8')[:10].decode('utf-8', 'ignore'), 1
        while name.lower() in (o.lower() for o in out):
            name, n = f'{f.name()[:8 if n < 10 else 7]}_{n}', n + 1
        out.append(name)
    return out


def write_shp(layer, path, point=0):
    """`point` is the place a decimal point takes, which QGIS leaves out of a field's length and GDAL counts."""
    stem = os.path.splitext(path)[0]
    kind = int(QgsWkbTypes.flatType(QgsWkbTypes.multiType(layer.wkbType()))) if int(layer.wkbType()) not in (1, 1001, 2001, 3001) else 1
    code = {1: 1, 4: 8, 5: 3, 6: 5}.get(kind)
    if kind == int(QgsWkbTypes.Unknown):
        first = next((r._g for r in layer._store.rows.values() if r._g is not None and not r._g.isEmpty()), None)
        code = {0: 1 if first and not first.isMultipart() else 8, 1: 3, 2: 5}.get(int(first.type())) if first else 0
        kind = {1: 1, 8: 4, 3: 5, 5: 6, 0: 0}.get(code)
    if kind == int(QgsWkbTypes.NoGeometry):
        code = 0  # the table alone, as GDAL has it
    if code is None:
        raise OSError('A shapefile holds points, lines or polygons only')
    z, m = QgsWkbTypes.hasZ(layer.wkbType()), QgsWkbTypes.hasM(layer.wkbType())
    code += 10 if z else 20 if m else 0
    rows, body, index, at, whole = list(layer._store.rows.values()), [], [], 50, None
    extra = []
    for n, r in enumerate(rows):
        g = r._g
        if g is None or g.isEmpty():
            rec = struct.pack('<i', 0)
        else:
            shapes = list(g.parts())
            if kind == 1:
                p = shapes[0]._p
                pts = [p]
                rec = struct.pack('<i2d', code, *p[:2]) + (struct.pack('<2d', p[2], p[3] if m else 0.0) if z else struct.pack('<d', p[2]) if m else b'')
            else:
                runs = [s._c for s in shapes] if kind == 5 else [s._p for s in shapes] if kind == 4 else None
                if kind == 6:
                    runs = [ring if (_twice(ring) > 0) == (i > 0) else ring[::-1] for s in shapes for i, ring in enumerate(s._c)]
                pts = runs if kind == 4 else [p for run in runs for p in run]
                xs, ys = [p[0] for p in pts], [p[1] for p in pts]
                rec = struct.pack('<i4d', code, min(xs), min(ys), max(xs), max(ys))
                if kind == 4:
                    rec += struct.pack('<i', len(pts))
                else:
                    starts, s = [], 0
                    for run in runs:
                        starts.append(s)
                        s += len(run)
                    rec += struct.pack(f'<2i{len(runs)}i', len(runs), len(pts), *starts)
                rec += struct.pack(f'<{2 * len(pts)}d', *(v for p in pts for v in p[:2]))
                for on, i in ((z, 2), (m, 3 if z else 2)):
                    if on:
                        v = [p[i] for p in pts]
                        rec += struct.pack(f'<{len(v) + 2}d', min(v), max(v), *v)
            b = [min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)]
            whole = b if whole is None else [min(whole[0], b[0]), min(whole[1], b[1]), max(whole[2], b[2]), max(whole[3], b[3])]
            if z or m:
                extra += [p[2] for p in pts]
        body.append(struct.pack('>2i', n + 1, len(rec) // 2) + rec)
        index.append(struct.pack('>2i', at, len(rec) // 2))
        at += len(rec) // 2 + 4
    ends = [min(extra), max(extra)] if extra else [0.0, 0.0]
    ends = [*ends, 0.0, 0.0] if z else [0.0, 0.0, *ends]
    for ext, blocks in (('.shp', body), ('.shx', index)) if kind != int(QgsWkbTypes.NoGeometry) else ():
        size = 50 + sum(map(len, blocks)) // 2
        with open(stem + ext, 'wb') as f:
            f.write(struct.pack('>7i', 9994, 0, 0, 0, 0, 0, size) + struct.pack('<2i8d', 1000, code, *(whole or [0.0] * 4), *ends) + b''.join(blocks))
    fields = list(layer.fields())
    names = _dbf_names(fields)
    if not fields:
        fields, names = [QgsField('FID', INT)], ['FID']
    columns = []
    for i, f in enumerate(fields):
        t = f.type()
        w = f.length()
        if t == BOOL:
            columns.append(('L', 1, 0))
        elif t in (INT, LONG):
            columns.append(('N', min(w or 20, 10 if t == INT else 20), 0))
        elif t == DOUBLE:
            p = f.precision()
            columns.append(('N', 24, 15) if not w else ('N', min(w + point * (p > 0), 255), min(p, w)))
        elif t == DATE:
            columns.append(('D', 8, 0))
        else:
            columns.append(('C', 24 if t == DATETIME else min(w, 254) or 254, 0))
    today = datetime.now(timezone.utc)
    head = struct.pack('<4BIHH20x', 3, today.year - 1900, today.month, today.day, len(rows), 33 + 32 * len(fields), 1 + sum(c[1] for c in columns))
    with open(stem + '.dbf', 'wb') as f:
        f.write(head)
        for name, (k, w, p) in zip(names, columns):
            f.write(struct.pack('<11sc4xBB14x', name.encode('utf-8')[:10], k.encode(), w, p))
        f.write(b'\r')
        for i, r in enumerate(rows):
            rec = [b' ']
            for (k, w, p), v in zip(columns, r._a if names != ['FID'] or r._a else [i]):
                v = _said(v)
                if v is None:
                    rec.append((b'?' if k == 'L' else b'0' if k == 'D' else b'*' if k == 'N' else b' ') * w)
                elif k == 'N':
                    text = f'{v:.{p}f}' if p else str(int(v))
                    if len(text) > w and p:
                        text = f'{v:.{max(0, p - len(text) + w)}f}'
                        text = text if len(text) <= w else f'{v:.{w - 7}g}'
                    rec.append(text.rjust(w).encode()[:w] if len(text) <= w else b'*' * w)
                elif k == 'L':
                    rec.append(b'T' if v else b'F')
                elif k == 'D':
                    rec.append(str(v)[:10].replace('-', '').encode())
                else:
                    raw = str(v).encode('utf-8')[:w].decode('utf-8', 'ignore').encode('utf-8')
                    rec.append(raw.ljust(w))
            f.write(b''.join(rec))
        f.write(b'\x1a')
    with open(stem + '.cpg', 'w') as f:
        f.write('UTF-8')
    if layer.crs().isValid() and kind != int(QgsWkbTypes.NoGeometry):
        with open(stem + '.prj', 'w', encoding='utf-8') as f:
            f.write(layer.crs().toWkt())
