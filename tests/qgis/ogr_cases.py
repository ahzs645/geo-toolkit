"""Cases run in real GDAL and in the browser stand-in: every case is a list of (expression, answer)."""

import json, math, os, shutil, sys, tempfile, warnings

warnings.simplefilter('ignore')
from osgeo import ogr, osr

try:
    from osgeo import gdal

    gdal.PushErrorHandler('CPLQuietErrorHandler')
except Exception:
    pass
CASES = {}


def plain(v):
    if v is None or isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, (bytes, bytearray)):
        return 'hex:' + bytes(v).hex()
    if isinstance(v, ogr.Geometry):
        return 'G ' + v.ExportToIsoWkt()
    if isinstance(v, osr.SpatialReference):
        return 'SRS ' + str(v.GetAuthorityCode(None))
    if isinstance(v, dict):
        return {str(k): plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    return f'<{type(v).__name__}>'


class Notes(list):
    def __call__(self, text, env, base=0):
        try:
            v = plain(eval(text, env))
        except Exception as e:
            v = f'!{type(e).__name__}'
        self.append([text, v])

    def do(self, text, env):
        try:
            exec(text, env)
        except Exception as e:
            self.append([text, f'!{type(e).__name__}: {str(e)[:60]}'])


def case(fn):
    CASES[fn.__name__.lstrip('_')] = fn
    return fn


def expr(name, text, setup=''):
    """A case written as lines: `x = ...` runs, anything else is recorded."""

    def run(tmp):
        n, env = Notes(), {**globals(), 'tmp': tmp}
        for line in text.strip().splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('$ '):
                n.do(line[2:], env)
            else:
                n(line, env)
        return n

    CASES[name] = run


def srs(v, gis=False):
    s = osr.SpatialReference()
    s.ImportFromEPSG(v) if isinstance(v, int) else s.SetFromUserInput(v)
    if gis:
        s.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return s


def wkt(t):
    return ogr.CreateGeometryFromWkt(t)


def dump(layer):
    d = layer.GetLayerDefn()
    return {
        'name': layer.GetName(),
        'type': ogr.GeometryTypeToName(layer.GetGeomType()),
        'n': layer.GetFeatureCount(),
        'srs': plain(layer.GetSpatialRef()) if layer.GetSpatialRef() else None,
        'fields': [
            [d.GetFieldDefn(i).GetName(), d.GetFieldDefn(i).GetTypeName(), d.GetFieldDefn(i).GetWidth(), d.GetFieldDefn(i).GetPrecision(), d.GetFieldDefn(i).GetSubType()]
            for i in range(d.GetFieldCount())
        ],
        'rows': [[f.GetFID(), plain(f.items()), plain(f.GetGeometryRef())] for f in layer],
    }


def sample(path, driver, srid=3005, kind=None, opts=()):
    """A file with the usual sorts of field."""
    ds = ogr.GetDriverByName(driver).CreateDataSource(path)
    lay = ds.CreateLayer('plots', srs(srid, True), kind or ogr.wkbPolygon, list(opts))
    for n, t, w, p in (('name', ogr.OFTString, 20, 0), ('n', ogr.OFTInteger, 0, 0), ('big', ogr.OFTInteger64, 0, 0), ('area', ogr.OFTReal, 12, 3), ('cut', ogr.OFTDate, 0, 0)):
        d = ogr.FieldDefn(n, t)
        if w:
            d.SetWidth(w)
        if p:
            d.SetPrecision(p)
        lay.CreateField(d)
    for i, (name, area) in enumerate((('Alder', 10.5), ('birch', 20.25), ('Cedar', None), ('alder', 7.125))):
        f = ogr.Feature(lay.GetLayerDefn())
        f.SetField('name', name)
        f.SetField('n', i)
        f.SetField('big', 5000000000 + i)
        if area is not None:
            f.SetField('area', area)
        f.SetField('cut', 2020, 1 + i, 2, 0, 0, 0, 0)
        x = i * 100
        f.SetGeometry(wkt(f'POLYGON (({x} 0,{x} 50,{x + 60} 50,{x + 60} 0,{x} 0))'))
        lay.CreateFeature(f)
    return ds


# Geometry
expr(
    'geom_make',
    """
$ g = ogr.Geometry(ogr.wkbPoint)
g.ExportToWkt()
g.IsEmpty()
$ g.AddPoint(1.5, 2)
g.ExportToWkt()
(g.GetX(), g.GetY(), g.GetZ(), g.GetPoint(), g.GetPoint(0), g.GetPoint_2D(), g.GetPoints(), g.GetPointCount())
(g.GetGeometryType(), g.GetGeometryName(), g.GetCoordinateDimension(), g.CoordinateDimension(), g.Is3D(), g.IsMeasured(), g.GetDimension())
$ g = ogr.Geometry(ogr.wkbPoint); g.AddPoint_2D(1.5, 2)
(g.ExportToWkt(), g.GetGeometryType(), g.GetPoint(), g.GetPoints(), g.GetZ())
$ g.SetPoint(0, 5, 6)
g.ExportToWkt()
$ g.FlattenTo2D()
(g.ExportToWkt(), str(g))
$ g.SetPoint_2D(0, 7, 8)
g.ExportToWkt()
g.GetX(3)
g.GetPoint(3)
ogr.Geometry(wkt='POINT (3 4)').ExportToWkt()
ogr.Geometry(ogr.wkbUnknown)
ogr.Geometry()
$ g.Empty()
(g.ExportToWkt(), g.IsEmpty(), g.GetEnvelope())
""",
)
expr(
    'geom_line',
    """
$ g = ogr.Geometry(ogr.wkbLineString); g.AddPoint(0, 0); g.AddPoint(3, 4); g.AddPoint(3, 10, 5)
(g.ExportToWkt(), g.GetPointCount(), g.Length(), g.GetPoints(), g.GetPoints(1), g.GetPoint(2), g.GetGeometryCount(), g.GetGeometryRef(0))
$ g = ogr.Geometry(ogr.wkbLineString); g.AddPoint_2D(0, 0); g.AddPoint_2D(3, 4)
(g.ExportToWkt(), g.GetPoints(), g.GetEnvelope(), g.GetEnvelope3D(), g.IsRing(), g.IsSimple(), g.GetArea(), g.Area())
$ g.SetPoint_2D(4, 9, 9)
(g.ExportToWkt(), g.GetPointCount(), g.GetX(1), g.GetY(-1))
$ g = wkt('LINESTRING (0 0,10 0)'); g.Segmentize(4)
g.ExportToWkt()
wkt('LINESTRING (0 0,10 0)').Value(2.5)
g.GetX('a')
""",
)
expr(
    'geom_poly',
    """
$ r = ogr.Geometry(ogr.wkbLinearRing); [r.AddPoint(x, y) for x, y in ((0, 0), (10, 0), (10, 10), (0, 10), (0, 0))]
(r.ExportToWkt(), r.GetGeometryName(), r.GetGeometryType(), r.IsRing(), r.GetArea(), r.IsClockwise())
$ p = ogr.Geometry(ogr.wkbPolygon)
(p.AddGeometry(r), p.ExportToWkt(), p.GetGeometryCount(), p.GetPointCount(), p.GetArea(), p.Length(), p.GetGeometryType())
$ h = ogr.Geometry(ogr.wkbLinearRing); [h.AddPoint_2D(x, y) for x, y in ((2, 2), (4, 2), (4, 4), (2, 4))]; h.CloseRings()
(p.AddGeometry(h), p.ExportToWkt(), p.GetArea(), p.GetGeometryCount())
(p.GetGeometryRef(1).ExportToWkt(), p.GetGeometryRef(0).GetPointCount(), p.GetGeometryRef(2), p.GetGeometryRef(0).GetPoint(1))
$ p.GetGeometryRef(0).SetPoint_2D(1, 20, 0)
p.ExportToWkt()
(p.RemoveGeometry(1), p.ExportToWkt(), p.RemoveGeometry(9))
$ q = wkt('POLYGON ((0 0,10 0,10 10,0 10))')
(q.ExportToWkt(), q.CloseRings(), q.ExportToWkt())
p.AddGeometry(wkt('POINT (1 1)'))
[x.GetGeometryName() for x in p]
p.GetPoint(0)
p.GetPoints()
p.GetX()
p.AddPoint(1, 2)
""",
)
expr(
    'geom_multi',
    """
$ m = ogr.Geometry(ogr.wkbMultiPolygon)
(m.ExportToWkt(), m.IsEmpty(), m.GetGeometryCount())
(m.AddGeometry(wkt('POLYGON ((0 0,1 0,1 1,0 0))')), m.AddGeometry(wkt('POLYGON ((5 5,6 5,6 6,5 5))')), m.AddGeometry(wkt('LINESTRING (0 0,1 1)')))
(m.ExportToWkt(), m.GetGeometryCount(), m.GetArea(), m.GetGeometryRef(1).GetGeometryRef(0).GetPointCount())
$ m.AddGeometry(wkt('POLYGON Z ((0 0 1,1 0 1,1 1 1,0 0 1))'))
(m.ExportToWkt(), m.GetGeometryType())
$ c = ogr.Geometry(ogr.wkbGeometryCollection); c.AddGeometry(wkt('POINT (1 2)')); c.AddGeometry(wkt('LINESTRING (0 0,1 1)'))
(c.ExportToWkt(), c.GetGeometryName(), len([x for x in c]), c.GetEnvelope(), c.GetDimension(), c.Length())
$ mp = ogr.Geometry(ogr.wkbMultiPoint); mp.AddGeometryDirectly(wkt('POINT (1 2)')); mp.AddGeometry(wkt('POINT (3 4)'))
(mp.ExportToWkt(), mp.ExportToIsoWkt(), mp.GetPointCount(), mp.GetGeometryRef(0).GetX())
$ ml = wkt('MULTILINESTRING ((0 0,1 1),(2 2,3 3,4 4))')
(ml.ExportToWkt(), ml.Length(), ml.GetGeometryRef(1).GetPoints())
$ gone = m.GetGeometryRef(0).Clone(); m = None
gone.ExportToWkt()
""",
)
expr(
    'geom_read',
    """
[wkt(t).ExportToWkt() for t in ('point(1 2)', 'POINT Z (1 2 3)', 'POINT(1 2 3)', 'POINT M (1 2 3)', 'POINT ZM (1 2 3 4)', 'POINT EMPTY', 'POLYGON EMPTY')]
[wkt(t).ExportToIsoWkt() for t in ('POINT Z (1 2 3)', 'POINT(1 2 3)', 'POINT M (1 2 3)', 'POINT ZM (1 2 3 4)', 'LINESTRING Z EMPTY', 'MULTIPOINT ((1 2),(3 4))', 'MULTIPOINT (1 2,3 4)', 'GEOMETRYCOLLECTION (POINT (1 2),POLYGON ((0 0,1 0,1 1,0 0)))')]
[wkt(t).GetGeometryType() for t in ('POINT Z (1 2 3)', 'POINT M (1 2 3)', 'POINT ZM (1 2 3 4)', 'MULTIPOLYGON Z (((0 0 1,1 0 1,1 1 1,0 0 1)))', 'GEOMETRYCOLLECTION EMPTY')]
wkt('junk')
wkt('POINT (1)')
wkt('')
ogr.CreateGeometryFromWkt('POINT (1 2)', srs(3005)).GetSpatialReference()
wkt('POINT (1 2)').GetSpatialReference()
ogr.CreateGeometryFromWkb(wkt('POLYGON ((0 0,1 0,1 1,0 0))').ExportToWkb()).ExportToWkt()
ogr.CreateGeometryFromWkb(wkt('POINT Z (1 2 3)').ExportToIsoWkb()).ExportToWkt()
ogr.CreateGeometryFromWkb(b'')
ogr.CreateGeometryFromWkb(b'\\x01\\x09')
ogr.CreateGeometryFromJson('{"type":"Point","coordinates":[1,2]}').ExportToWkt()
ogr.CreateGeometryFromJson('{"type":"Point","coordinates":[1,2,3]}').ExportToWkt()
ogr.CreateGeometryFromJson('{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,0]]]]}').ExportToWkt()
ogr.CreateGeometryFromJson('{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]}]}').ExportToWkt()
ogr.CreateGeometryFromJson('{"type":"Point","coordinates":[1,2]}').GetSpatialReference()
ogr.CreateGeometryFromJson('junk')
ogr.CreateGeometryFromJson('{"a":1}')
ogr.CreateGeometryFromJson('{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[1,2]}}')
""",
)
expr(
    'geom_wkb',
    """
wkt('POINT (1 2)').ExportToWkb()
wkt('POINT Z (1 2 3)').ExportToWkb()
wkt('POINT Z (1 2 3)').ExportToIsoWkb()
wkt('POINT M (1 2 3)').ExportToWkb()
wkt('POINT (1 2)').ExportToWkb(ogr.wkbXDR)
type(wkt('POINT (1 2)').ExportToWkb()).__name__
wkt('POLYGON ((0 0,1 0,1 1,0 0))').ExportToWkb()
wkt('MULTIPOINT Z (1 2 3)').ExportToWkb()
wkt('GEOMETRYCOLLECTION (POINT (1 2),LINESTRING (0 0,1 1))').ExportToWkb()
(wkt('POINT (1 2)').WkbSize(), wkt('LINESTRING Z (0 0 1,1 1 1)').WkbSize(), wkt('POLYGON ((0 0,1 0,1 1,0 0))').WkbSize())
""",
)
expr(
    'geom_numbers',
    """
[wkt(f'POINT ({v} 0)').ExportToWkt() for v in ('0.1', '1234567.891234567', '0.30000000000000004', '1e20', '1e-7', '-123.456789012345678', '1e15', '1e17', '100', '-0.0', '33.333333333333336')]
[wkt(f'POINT ({v} 0)').ExportToJson() for v in ('0.1', '1234567.891234567', '0.30000000000000004', '1e20', '1e-7', '-123.456789012345678', '1e15', '100', '33.333333333333336')]
""",
)
expr(
    'geom_json',
    """
[wkt(t).ExportToJson() for t in ('POINT (1 2)', 'POINT Z (1 2 3)', 'LINESTRING (0 0,1.5 1)', 'POLYGON ((0 0,1 0,1 1,0 0))', 'MULTIPOLYGON (((0 0,1 0,1 1,0 0)))', 'GEOMETRYCOLLECTION (POINT (1 2),LINESTRING (0 0,1 1))', 'POINT EMPTY', 'POLYGON EMPTY', 'POINT M (1 2 3)')]
wkt('POINT (1.23456789 2)').ExportToJson(['COORDINATE_PRECISION=3'])
$ g = wkt('POINT (50 10)'); g.AssignSpatialReference(srs(4326))
g.ExportToJson()
$ g.AssignSpatialReference(srs(4326, True))
g.ExportToJson()
g.ExportToKML()
wkt('POLYGON ((0 0,1 0,1 1,0 0))').ExportToKML()
""",
)
expr(
    'geom_predicates',
    """
$ a, b, c, d = wkt('POLYGON ((0 0,10 0,10 10,0 10,0 0))'), wkt('POLYGON ((5 5,15 5,15 15,5 15,5 5))'), wkt('POINT (5 5)'), wkt('LINESTRING (-5 5,15 5)')
[(x.Intersects(y), x.Intersect(y), x.Contains(y), x.Within(y), x.Overlaps(y), x.Touches(y), x.Crosses(y), x.Disjoint(y), x.Equals(y), x.Equal(y)) for x in (a, b, c, d) for y in (a, b, c, d)]
[x.Distance(y) for x in (a, b, c, d) for y in (a, b, c, d)]
a.Distance(wkt('POINT (13 14)'))
wkt('POINT Z (0 0 0)').Distance3D(wkt('POINT Z (1 2 2)'))
a.Equals(wkt('POLYGON ((10 0,10 10,0 10,0 0,10 0))'))
a.Intersects(None)
a.Distance(None)
(a.IsValid(), wkt('POLYGON ((0 0,2 2,2 0,0 2,0 0))').IsValid(), wkt('LINESTRING (0 0,2 2,2 0,0 2)').IsSimple())
$ p = a.CreatePreparedGeometry()
(p.Contains(c), p.Intersects(b))
""",
)
expr(
    'geom_overlay',
    """
$ a, b = wkt('POLYGON ((0 0,10 0,10 10,0 10,0 0))'), wkt('POLYGON ((5 5,15 5,15 15,5 15,5 5))')
[(x.GetGeometryName(), round(x.GetArea(), 9), x.GetEnvelope()) for x in (a.Intersection(b), a.Union(b), a.Difference(b), a.SymDifference(b), a.SymmetricDifference(b))]
a.Intersection(wkt('POLYGON ((50 50,51 50,51 51,50 50))'))
a.Intersection(wkt('LINESTRING (-5 5,15 5)'))
a.Intersection(None)
wkt('MULTIPOLYGON (((0 0,10 0,10 10,0 10,0 0)),((5 5,15 5,15 15,5 15,5 5)))').UnionCascaded().GetArea()
wkt('GEOMETRYCOLLECTION (POLYGON ((0 0,10 0,10 10,0 10,0 0)),POLYGON ((5 5,15 5,15 15,5 15,5 5)))').UnaryUnion().GetArea()
a.Union(wkt('POLYGON ((20 0,30 0,30 10,20 0))')).GetGeometryName()
$ a.AssignSpatialReference(srs(3005)); i = a.Intersection(b)
i.GetSpatialReference()
""",
)
expr(
    'geom_shape',
    """
$ a = wkt('POLYGON ((0 0,10 0,10 10,0 10,0 0))')
[round(a.Buffer(*x).GetArea(), 6) for x in ((5,), (5, 2), (-2,), (0,))]
(a.Buffer(5).GetGeometryRef(0).GetPointCount(), a.Buffer(5, 1).GetGeometryRef(0).GetPointCount(), a.Buffer(-20).ExportToWkt())
round(wkt('LINESTRING (0 0,10 0)').Buffer(1, 8).GetArea(), 6)
a.Centroid()
a.PointOnSurface()
wkt('LINESTRING (0 0,10 0,10 10)').Centroid()
wkt('POLYGON EMPTY').Centroid()
a.Boundary()
a.GetBoundary()
wkt('LINESTRING (0 0,10 0)').Boundary()
wkt('MULTIPOINT (0 0,10 0,10 10,5 4)').ConvexHull().GetArea()
wkt('LINESTRING (0 0,1 0.1,2 0,3 5,4 0)').Simplify(0.5)
wkt('LINESTRING (0 0,1 0.1,2 0,3 5,4 0)').SimplifyPreserveTopology(0.5)
wkt('POLYGON ((0 0,2 2,2 0,0 2,0 0))').MakeValid().GetArea()
wkt('POLYGON ((0 0,2 2,2 0,0 2,0 0))').MakeValid().GetGeometryName()
a.MakeValid()
$ s = a.Clone(); s.SwapXY()
s
wkt('GEOMETRYCOLLECTION (LINESTRING (0 0,1 0),LINESTRING (1 0,1 1),LINESTRING (1 1,0 0))').Polygonize().GetGeometryRef(0).GetArea()
wkt('MULTIPOINT (0 0,10 0,10 10,0 10)').DelaunayTriangulation().GetGeometryCount()
(a.GetLinearGeometry().ExportToWkt(), a.HasCurveGeometry())
""",
)
expr(
    'geom_dims',
    """
$ g = wkt('LINESTRING (0 0,1 1)'); g.SetCoordinateDimension(3)
(g.ExportToWkt(), g.GetGeometryType())
$ g.SetCoordinateDimension(2)
g.ExportToWkt()
$ g.Set3D(True); g.SetMeasured(True)
(g.ExportToIsoWkt(), g.GetGeometryType(), g.GetM(0), g.GetPointZM(0))
$ g = ogr.Geometry(ogr.wkbLineString25D); g.AddPoint(1, 2, 3)
(g.ExportToWkt(), g.GetGeometryType(), g.GetCoordinateDimension())
$ g = ogr.Geometry(ogr.wkbPointM); g.AddPointM(1, 2, 3)
(g.ExportToIsoWkt(), g.GetM())
$ g = ogr.Geometry(ogr.wkbPoint); g.AddPointZM(1, 2, 3, 4)
g.ExportToIsoWkt()
""",
)
expr(
    'geom_transform',
    """
$ g = wkt('POINT (54 -123)'); g.AssignSpatialReference(srs(4326))
(g.TransformTo(srs(3005)), [round(v, 3) for v in g.GetPoint()], g.GetSpatialReference())
$ g = wkt('POLYGON ((-123 54,-122 54,-122 55,-123 54))'); ct = osr.CoordinateTransformation(srs(4326, True), srs(3005))
(g.Transform(ct), [round(v, 3) for v in g.GetEnvelope()], g.GetSpatialReference(), g.GetGeometryRef(0).GetSpatialReference())
$ g = wkt('POINT (1 2)')
g.TransformTo(srs(3005))
g.ExportToWkt()
$ g = wkt('POINT Z (54 -123 7)'); g.AssignSpatialReference(srs(4326)); g.TransformTo(srs(4326, True))
g.ExportToWkt()
$ g = wkt('POINT (0 95)')
(g.Transform(osr.CoordinateTransformation(srs(4326, True), srs(3857))), g.ExportToWkt())
g.Transform(None)
$ g.AssignSpatialReference(None)
g.GetSpatialReference()
""",
)
expr(
    'geom_force',
    """
$ p, mp, l = wkt('POLYGON ((0 0,1 0,1 1,0 0))'), wkt('MULTIPOLYGON (((0 0,1 0,1 1,0 0)))'), wkt('LINESTRING (0 0,1 1)')
[ogr.ForceToMultiPolygon(p.Clone()).ExportToWkt(), ogr.ForceToPolygon(mp.Clone()).ExportToWkt(), ogr.ForceToMultiLineString(l.Clone()).ExportToWkt(), ogr.ForceToMultiPoint(wkt('POINT (1 2)')).ExportToWkt()]
[ogr.ForceToMultiPolygon(l.Clone()).ExportToWkt(), ogr.ForceToMultiLineString(p.Clone()).ExportToWkt(), ogr.ForceToLineString(wkt('MULTILINESTRING ((0 0,1 1),(1 1,2 2))')).ExportToWkt()]
[ogr.ForceTo(p.Clone(), ogr.wkbMultiPolygon).ExportToWkt(), ogr.ForceTo(p.Clone(), ogr.wkbPolygon25D).ExportToWkt(), ogr.ForceTo(mp.Clone(), ogr.wkbPolygon).ExportToWkt(), ogr.ForceTo(p.Clone(), ogr.wkbLineString).ExportToWkt()]
ogr.BuildPolygonFromEdges(wkt('MULTILINESTRING ((0 0,1 0),(1 0,1 1),(1 1,0 0))'))
""",
)
expr(
    'geom_python',
    """
$ import copy, pickle
$ g = wkt('POLYGON ((0 0,1 0,1 1,0 0))')
(str(g), g == wkt('POLYGON ((0 0,1 0,1 1,0 0))'), bool(g), len([1 for x in g]))
pickle.loads(pickle.dumps(g)).ExportToWkt()
copy.deepcopy(g).ExportToWkt()
$ g.Destroy()
hasattr(g, 'GetZ')
wkt('POLYGON ((0 0,10 0,10 10,0 10,0 0),(1 1,1 2,2 2,2 1,1 1))').GetEnvelope()
f"{wkt('POINT (1 2)')}"
""",
)
expr(
    'constants',
    """
[getattr(ogr, 'wkb' + n) for n in 'Unknown Point LineString Polygon MultiPoint MultiLineString MultiPolygon GeometryCollection CircularString CompoundCurve CurvePolygon MultiCurve MultiSurface Curve Surface PolyhedralSurface TIN Triangle None LinearRing Point25D LineString25D Polygon25D MultiPoint25D MultiLineString25D MultiPolygon25D GeometryCollection25D PointM LineStringM PolygonM MultiPolygonM PointZM PolygonZM MultiPolygonZM CircularStringZ CurvePolygonZ MultiSurfaceZ TriangleZ TINZ XDR NDR 25Bit 25DBit'.split()]
[getattr(ogr, n) for n in dir(ogr) if n.startswith(('OFT', 'OFST', 'OGRERR', 'OLC', 'ODsC', 'ODrC', 'OJ', 'GT_x', 'F_VAL', 'ALTER', 'NullFID', 'TZFLAG', 'OLMD', 'OFD'))]
[n for n in dir(ogr) if n.startswith(('OFT', 'OFST', 'OGRERR', 'OLC', 'ODsC', 'ODrC', 'OJ', 'wkb', 'F_VAL', 'ALTER', 'NullFID', 'TZFLAG', 'OLMD', 'OFD'))]
[ogr.GeometryTypeToName(t) for t in (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 16, 17, 100, 101, ogr.wkbPoint25D, ogr.wkbMultiPolygon25D, 1003, 2001, 3006, 999)]
[ogr.GetFieldTypeName(t) for t in range(16)]
[ogr.GetFieldSubTypeName(t) for t in range(7)]
[(ogr.GT_Flatten(t), ogr.GT_HasZ(t), ogr.GT_HasM(t), ogr.GT_SetZ(t), ogr.GT_SetM(t), ogr.GT_GetCollection(t), ogr.GT_GetSingle(t), ogr.GT_IsCurve(t), ogr.GT_IsSurface(t), ogr.GT_IsNonLinear(t), ogr.GT_GetLinear(t), ogr.GT_GetCurve(t)) for t in (0, 1, 2, 3, 6, 7, 10, 100, ogr.wkbPolygon25D, 2002, 3003, 1006)]
[ogr.GT_IsSubClassOf(a, b) for a, b in ((1, 0), (6, 7), (3, 1), (3, 10))]
ogr.GT_SetModifier(3, True, True)
""",
)

# Defns and features
expr(
    'field_defn',
    """
$ d = ogr.FieldDefn('a', ogr.OFTReal)
(d.GetName(), d.GetNameRef(), d.name, d.GetType(), d.type, d.GetTypeName(), d.GetFieldTypeName(ogr.OFTReal), d.GetWidth(), d.width, d.GetPrecision(), d.IsNullable(), d.GetDefault(), d.GetSubType())
$ d.SetName('b'); d.SetWidth(8); d.SetPrecision(3); d.SetType(ogr.OFTString)
(d.GetName(), d.GetWidth(), d.GetPrecision(), d.GetType())
$ d.width = 5; d.name = 'c'; d.type = ogr.OFTInteger; d.precision = 0; d.SetSubType(ogr.OFSTBoolean); d.SetDefault('3'); d.SetNullable(0); d.SetAlternativeName('Alt')
(d.GetName(), d.GetWidth(), d.GetType(), d.GetSubType(), d.GetDefault(), d.IsNullable(), d.GetAlternativeName())
ogr.FieldDefn().GetName()
ogr.FieldDefn('x').GetTypeName()
$ f = ogr.FeatureDefn('lay'); f.AddFieldDefn(d); f.AddFieldDefn(ogr.FieldDefn('Name', ogr.OFTString)); f.SetGeomType(ogr.wkbPoint)
(f.GetName(), f.GetFieldCount(), f.GetFieldIndex('NAME'), f.GetFieldIndex('nope'), f.GetFieldDefn(1).GetName(), f.GetGeomType(), f.GetGeomFieldCount())
f.GetFieldDefn(9)
f.GetFieldDefn(-1)
f.GetGeomFieldDefn(0).GetType()
""",
)
DEFN = """
$ d = ogr.FeatureDefn('x')
$ [d.AddFieldDefn(ogr.FieldDefn(n, t)) for n, t in (('s', 4), ('i', 0), ('r', 2), ('b', 12), ('d', 9), ('t', 10), ('dt', 11), ('sl', 5), ('il', 1), ('rl', 3), ('bin', 8))]
$ f = ogr.Feature(d)
"""
expr(
    'feature_values',
    DEFN
    + """
(f.GetFID(), f.GetFieldCount(), f.items(), f.GetField('s'), f.IsFieldSet('s'), f.IsFieldNull('s'), f.IsFieldSetAndNotNull('s'), f.GetGeometryRef())
$ f.SetField('s', 'hello'); f.SetField('i', 5); f.SetField('r', 2.5); f.SetField('b', 2 ** 40); f.SetField('d', 2020, 1, 2, 0, 0, 0, 0); f.SetField('t', 0, 0, 0, 3, 4, 5, 0); f.SetField('dt', 2020, 1, 2, 3, 4, 5.5, 100)
f.items()
$ f['sl'] = ['a', 'b']; f['il'] = [1, 2]; f['rl'] = [1.5, 2]
[f.GetField(i) for i in range(10)]
[f.GetFieldAsString(i) for i in range(10)]
(f['s'], f.i, f[2], f.s)
f['nope']
f.nope
f.GetField('nope')
f.GetField(99)
f.GetFieldIndex('nope')
f.SetField('nope', 1)
f.SetField(99, 1)
f.GetFieldAsInteger('r')
f.GetFieldAsDouble('i')
f.GetFieldAsDouble('s')
f.GetFieldAsInteger('s')
f.GetFieldAsInteger64('b')
(f.GetFieldAsDateTime('dt'), f.GetFieldAsDateTime('d'))
f.GetFieldAsISO8601DateTime('dt')
(f.GetFieldAsStringList('sl'), f.GetFieldAsIntegerList('il'), f.GetFieldAsDoubleList('rl'))
""",
)
expr(
    'feature_convert',
    DEFN
    + """
$ f.SetField('s', 12); f.SetField('i', '42'); f.SetField('r', '3.25'); f.SetField('b', '77')
f.items()
$ f.SetField('s', 1.5); f.SetField('i', 7.9); f.SetField('r', 3)
[f.GetField(k) for k in 'sir']
$ f.SetField('i', 'abc'); f.SetField('r', 'abc'); f.SetField('d', '2021-03-04'); f.SetField('dt', '2021/03/04 05:06:07')
[f.GetField(k) for k in ('i', 'r', 'd', 'dt')]
$ f.SetField('s', None); f.SetField('i', None)
(f.GetField('s'), f.IsFieldSet('s'), f.IsFieldNull('s'), f.items()['i'])
$ f.UnsetField('r'); f.SetFieldNull('b')
(f.IsFieldSet('r'), f.IsFieldNull('r'), f.IsFieldNull('b'), f.IsFieldSet('b'))
$ f['s'] = 'new'; f.i = 9
(f['s'], f.GetField('i'))
$ import datetime; f.SetField('dt', datetime.datetime(2020, 5, 6, 7, 8, 9))
f.GetField('dt')
$ f.SetField('i', True)
f.GetField('i')
$ f.SetField('s', True)
f.GetField('s')
$ f['nope'] = 1
""",
)
expr(
    'feature_geometry',
    DEFN
    + """
$ g = wkt('POINT (1 2)')
(f.SetGeometry(g), f.GetGeometryRef().ExportToWkt(), f.geometry().ExportToWkt())
$ g.SetPoint_2D(0, 9, 9)
f.GetGeometryRef().ExportToWkt()
$ f.GetGeometryRef().SetPoint_2D(0, 5, 5)
f.GetGeometryRef().ExportToWkt()
$ c = f.Clone(); c.SetField('s', 'other'); c.SetFID(7)
(f.GetField('s'), c.GetField('s'), c.GetFID(), f.GetFID(), c.GetGeometryRef().ExportToWkt(), c.Equal(f), f.Equal(f.Clone()))
(f.SetGeometry(None), f.GetGeometryRef())
$ h = ogr.Feature(d); h.SetFrom(c)
(h.GetField('s'), h.GetFID())
c.keys()
(c.GetFieldDefnRef(1).GetName(), c.GetFieldDefnRef('s').GetName(), c.GetDefnRef().GetName(), c.GetFieldType('r'), c.GetFieldType(0))
$ f.SetGeometryDirectly(wkt('POINT (3 3)'))
f.GetGeometryRef().ExportToWkt()
f.GetGeomFieldRef(0).ExportToWkt()
f.GetGeomFieldCount()
f.SetStyleString('PEN(c:#FF0000)')
f.GetStyleString()
""",
)
expr(
    'feature_json',
    DEFN
    + """
$ f.SetField('s', 'hé"y'); f.SetField('i', 5); f.SetField('r', 2.5); f.SetField('d', 2020, 1, 2, 0, 0, 0, 0); f.SetField('dt', 2020, 1, 2, 3, 4, 5, 100); f.SetFID(3); f.SetGeometry(wkt('POINT (1 2)'))
f.ExportToJson(as_object=True)
sorted(__import__('json').loads(f.ExportToJson()))
f.DumpReadableAsString()
""",
)

# Layers
expr(
    'memory_layer',
    """
$ ds = ogr.GetDriverByName('Memory').CreateDataSource('out')
(ds.GetName(), ds.GetLayerCount(), ds.GetLayer(), ds.GetLayerByName('x'))
$ lay = ds.CreateLayer('pts', srs(4326), ogr.wkbPoint)
(lay.GetName(), lay.GetGeomType(), lay.GetFeatureCount(), len(lay), lay.GetSpatialRef(), lay.GetSpatialRef().GetDataAxisToSRSAxisMapping(), lay.GetExtent())
(lay.CreateField(ogr.FieldDefn('name', ogr.OFTString)), lay.CreateField(ogr.FieldDefn('v', ogr.OFTReal)))
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetField('name', 'a'); f.SetField('v', 1); f.SetGeometry(wkt('POINT (1 2)'))
(lay.CreateFeature(f), f.GetFID())
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetField('name', 'b'); f.SetGeometry(wkt('POINT (3 5)'))
(lay.CreateFeature(f), f.GetFID())
$ f = ogr.Feature(lay.GetLayerDefn())
(lay.CreateFeature(f), f.GetFID())
[(x.GetFID(), x['name'], x['v'], plain(x.GetGeometryRef())) for x in lay]
(lay.GetExtent(), lay.GetExtent(1), lay.GetFeatureCount(), ds.GetLayerCount(), [l.GetName() for l in ds])
ds[0].GetName()
ds['pts'].GetName()
len(ds)
lay.GetFeature(1)['name']
lay.GetFeature(99)
lay[1]['name']
lay[99]
$ f = lay.GetFeature(0); f['name'] = 'changed'
lay.GetFeature(0)['name']
(lay.SetFeature(f), lay.GetFeature(0)['name'])
(lay.DeleteFeature(1), lay.GetFeatureCount(), lay.DeleteFeature(1), [x.GetFID() for x in lay])
$ f.SetFID(50)
lay.SetFeature(f)
lay.CreateFeature(f)
[x.GetFID() for x in lay]
""",
)
expr(
    'layer_cursor',
    """
$ ds = sample('mem', 'Memory'); lay = ds.GetLayer()
lay.GetNextFeature()['name']
lay.GetNextFeature()['name']
$ lay.ResetReading()
lay.GetNextFeature()['name']
$ lay.SetNextByIndex(2)
lay.GetNextFeature()['name']
$ x = lay.GetNextFeature()
lay.GetNextFeature()
lay.GetNextFeature()
[f['name'] for f in lay]
[f['name'] for f in lay]
$ f = lay.GetFeature(0); g = f.GetGeometryRef()
g.GetSpatialReference()
(lay.TestCapability(ogr.OLCRandomWrite), lay.TestCapability(ogr.OLCCreateField), lay.TestCapability(ogr.OLCDeleteFeature))
lay.GetFIDColumn()
lay.GetGeometryColumn()
""",
)
expr(
    'layer_filter',
    """
$ ds = sample('mem', 'Memory'); lay = ds.GetLayer(0)
$ def names(q): r = lay.SetAttributeFilter(q); return r, lay.GetFeatureCount(), [f['name'] for f in lay]
names("name = 'Alder'")
names("name = 'ALDER' OR n = 2")
names('"n" > 1 AND "area" IS NOT NULL')
names("name LIKE 'a%'")
names("name ILIKE 'A%'")
names("name IN ('birch', 'Cedar')")
names('area IS NULL')
names('n BETWEEN 1 AND 2')
names('FID = 2')
names('n <> 2 AND NOT (n = 1)')
names('nope = 2')
names('n = = 2')
names('OGR_GEOM_AREA > 1')
names("cut > '2020/02/15'")
names('area * 2 > 30')
names(None)
names('')
$ lay.SetSpatialFilterRect(90, 0, 120, 10)
[f['name'] for f in lay]
(lay.GetFeatureCount(), lay.GetExtent(), lay.GetSpatialFilter())
$ lay.SetAttributeFilter('n > 1')
lay.GetFeatureCount()
$ lay.SetAttributeFilter(None); lay.SetSpatialFilter(None)
lay.GetFeatureCount()
$ lay.SetSpatialFilter(wkt('POLYGON ((-10 60,70 60,70 40,-10 60))'))
[f['name'] for f in lay]
$ lay.SetSpatialFilter(wkt('LINESTRING (65 0,65 100)'))
lay.GetFeatureCount()
""",
)
expr(
    'layer_fields',
    """
$ ds = sample('mem', 'Memory'); lay = ds.GetLayer(0)
[d.GetName() for d in lay.schema]
(lay.FindFieldIndex('N', 1), lay.FindFieldIndex('N', 0), lay.GetLayerDefn().GetFieldIndex('Area'))
lay.DeleteField(1)
[d.GetName() for d in lay.schema]
lay.GetFeature(0).items()
$ d = ogr.FieldDefn('renamed', ogr.OFTString)
lay.AlterFieldDefn(0, d, ogr.ALTER_NAME_FLAG)
lay.GetFeature(0).items()
lay.CreateField(ogr.FieldDefn('more', ogr.OFTInteger))
lay.GetFeature(0).items()
lay.ReorderFields([1, 0, 2, 3, 4])
[d.GetName() for d in lay.schema]
lay.DeleteField(77)
""",
)
expr(
    'sql',
    """
$ ds = sample('mem', 'Memory')
$ def q(t, *a): r = ds.ExecuteSQL(t, *a); return r if r is None else (r.GetName(), r.GetFeatureCount(), [(f.GetFID(), f.items(), f.GetGeometryRef() is not None) for f in r])
q('SELECT * FROM plots WHERE n = 1')
q('SELECT name, area FROM plots WHERE area > 8 ORDER BY area DESC')
q('SELECT COUNT(*) FROM plots')
q('SELECT COUNT(*) AS c, SUM(area) AS s, MAX(n) AS m FROM plots')
q('SELECT DISTINCT n FROM plots WHERE n < 2')
q("SELECT name AS label FROM plots LIMIT 1")
q('SELECT * FROM nope')
$ r = ds.ExecuteSQL('SELECT * FROM plots'); f = r.GetNextFeature(); g = f.GetGeometryRef().ExportToWkt()
(g, r.GetGeomType(), r.GetExtent())
ds.ReleaseResultSet(r)
""",
)
FILE = """
$ p = tmp + '/{file}'
$ ds = sample(p, '{driver}'{more})
$ ds = None
os.path.exists(p)
$ ds = ogr.Open(p)
(ds.GetLayerCount(), ds.GetDriver().GetName(), os.path.basename(ds.GetName()))
dump(ds.GetLayer(0))
(ds.GetLayer().GetExtent(), ds.GetLayer().GetFIDColumn(), ds.GetLayer().GetGeometryColumn())
$ ds = None
"""
for file, driver, more in (
    ('plots.shp', 'ESRI Shapefile', ''),
    ('plots.gpkg', 'GPKG', ''),
    ('plots.geojson', 'GeoJSON', ''),
    ('plots.csv', 'CSV', ''),
    ('plots_xy.csv', 'CSV', ", opts=['GEOMETRY=AS_WKT']"),
):
    expr('file_' + file.replace('.', '_'), FILE.format(file=file, driver=driver, more=more))
expr(
    'file_geojson_4326',
    """
$ p = tmp + '/ll.geojson'; ds = ogr.GetDriverByName('GeoJSON').CreateDataSource(p); lay = ds.CreateLayer('ll', srs(4326), ogr.wkbPoint); lay.CreateField(ogr.FieldDefn('a', ogr.OFTInteger))
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetGeometry(wkt('POINT (10 50)')); f.SetField('a', 1); lay.CreateFeature(f); ds = None
__import__('json').load(open(p))['features']
$ ds = ogr.Open(p); lay = ds[0]; f = lay.GetNextFeature()
(f.GetGeometryRef(), lay.GetSpatialRef(), lay.GetSpatialRef().GetDataAxisToSRSAxisMapping(), f.geometry().GetSpatialReference().GetAxisMappingStrategy())
$ g = f.GetGeometryRef(); g.TransformTo(srs(3857))
[round(v, 2) for v in g.GetPoint()]
""",
)
expr(
    'file_shp_types',
    """
$ drv = ogr.GetDriverByName('ESRI Shapefile'); ds = drv.CreateDataSource(tmp); lay = ds.CreateLayer('lines', srs(3005), ogr.wkbLineString)
(lay.CreateField(ogr.FieldDefn('a_very_long_name', ogr.OFTString)), lay.CreateField(ogr.FieldDefn('a_very_long_other', ogr.OFTReal)), lay.CreateField(ogr.FieldDefn('i', ogr.OFTInteger)))
[(d.GetName(), d.GetWidth(), d.GetPrecision(), d.GetTypeName()) for d in lay.schema]
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetGeometry(wkt('MULTILINESTRING ((0 0,1 1),(2 2,3 3))')); f.SetField(0, 'x'); f.SetField(1, 1 / 3)
(lay.CreateFeature(f), f.GetFID())
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetGeometry(wkt('LINESTRING (0 0,1 1)')); f.SetField(2, 123456789)
lay.CreateFeature(f)
$ f = ogr.Feature(lay.GetLayerDefn()); f.SetGeometry(wkt('POINT (0 0)'))
lay.CreateFeature(f)
$ f = ogr.Feature(lay.GetLayerDefn())
lay.CreateFeature(f)
$ lay = None; ds = None
sorted(x for x in os.listdir(tmp))
$ ds = ogr.Open(tmp)
(ds.GetLayerCount(), [l.GetName() for l in ds], ds.GetDriver().GetName())
dump(ds.GetLayerByName('lines'))
$ ds = None
(drv.DeleteDataSource(tmp + '/lines.shp'), os.listdir(tmp))
""",
)
expr(
    'file_shp_3d',
    """
$ p = tmp + '/z.shp'; ds = ogr.GetDriverByName('ESRI Shapefile').CreateDataSource(p); lay = ds.CreateLayer('z', None, ogr.wkbPoint25D)
$ f = ogr.Feature(lay.GetLayerDefn()); g = ogr.Geometry(ogr.wkbPoint); g.AddPoint(1, 2, 3); f.SetGeometry(g); lay.CreateFeature(f); ds.Destroy(); ds = ogr.Open(p)
dump(ds.GetLayer())
""",
)
expr(
    'file_gpkg_layers',
    """
$ p = tmp + '/two.gpkg'; drv = ogr.GetDriverByName('GPKG'); ds = drv.CreateDataSource(p)
$ a = ds.CreateLayer('a', srs(3005), ogr.wkbPoint); a.CreateField(ogr.FieldDefn('v', ogr.OFTInteger)); b = ds.CreateLayer('b', srs(4326), ogr.wkbNone); b.CreateField(ogr.FieldDefn('t', ogr.OFTString))
$ f = ogr.Feature(a.GetLayerDefn()); f.SetField('v', 1); f.SetGeometry(wkt('POINT (1 2)')); a.CreateFeature(f); f2 = ogr.Feature(b.GetLayerDefn()); f2.SetField('t', 'x'); f2.SetFID(10); b.CreateFeature(f2)
(f.GetFID(), f2.GetFID(), ds.GetLayerCount())
$ a = b = None; ds = None; ds = ogr.Open(p, 1)
[(l.GetName(), l.GetGeomType(), len(l), l.GetSpatialRef()) for l in ds]
$ lay = ds.GetLayerByName('a'); f = lay.GetNextFeature(); f.SetField('v', 5); lay.SetFeature(f); lay.CreateField(ogr.FieldDefn('extra', ogr.OFTReal))
$ g = ogr.Feature(lay.GetLayerDefn()); g.SetField('extra', 2.5); lay.CreateFeature(g); lay = None; ds = None
$ ds = ogr.Open(p)
dump(ds.GetLayerByName('a'))
dump(ds.GetLayer('b'))
$ ds = ogr.Open(p, 1)
(ds.DeleteLayer(1), ds.GetLayerCount(), ds.DeleteLayer(7))
$ ds.CreateLayer('c', geom_type=ogr.wkbMultiPolygon); ds = None
$ ds = ogr.Open(p)
[l.GetName() for l in ds]
$ ds = ogr.Open(p); lay = ds.GetLayer('a'); f = lay.GetNextFeature()
lay.SetFeature(f)
lay.CreateFeature(f)
lay.CreateField(ogr.FieldDefn('zz'))
ds.CreateLayer('no')
drv.CreateDataSource(p)
(drv.DeleteDataSource(p), os.path.exists(p))
drv.DeleteDataSource(p)
""",
)
expr(
    'file_edit_shp',
    """
$ p = tmp + '/e.shp'; ds = sample(p, 'ESRI Shapefile'); ds.Destroy(); ds = ogr.Open(p, update=1); lay = ds.GetLayer()
(lay.DeleteFeature(1), [f.GetFID() for f in lay], lay.DeleteFeature(77), lay.GetFeature(1))
$ f = lay.GetFeature(2); f.SetField('name', 'edited'); g = f.GetGeometryRef(); g2 = g.Buffer(0); f.SetGeometry(g2); lay.SetFeature(f)
$ f = lay.GetFeature(3); f.SetFID(40)
lay.SetFeature(f)
$ ds.ExecuteSQL('REPACK e'); ds = None; ds = ogr.Open(p)
[(f.GetFID(), f['name']) for f in ds.GetLayer()]
""",
)
expr(
    'file_flush',
    """
$ p = tmp + '/f.geojson'; ds = sample(p, 'GeoJSON'); lay = ds.GetLayer(); lay.SyncToDisk(); ds.FlushCache(); ds.SyncToDisk()
$ ds.Destroy(); ds = ogr.Open(p)
ds.GetLayer().GetFeatureCount()
""",
)
expr(
    'drivers',
    """
[ogr.GetDriverByName(n) and ogr.GetDriverByName(n).GetName() for n in ('ESRI Shapefile', 'esri shapefile', 'GPKG', 'GeoJSON', 'CSV', 'Memory', 'MEM', 'nope', '')]
(ogr.GetDriverByName('GPKG').GetDescription(), ogr.GetDriverByName('GPKG').LongName, ogr.GetDriverByName('GPKG').ShortName)
ogr.Open(tmp + '/missing.shp')
ogr.Open(tmp + '/missing.gpkg', 1)
ogr.GetDriverByName('GPKG').Open(tmp + '/missing.gpkg')
ogr.GetDriverByName('ESRI Shapefile').DeleteDataSource(tmp + '/missing.shp')
$ open(tmp + '/x.txt', 'w').write('hello')
ogr.Open(tmp + '/x.txt')
$ s = sample(tmp + '/s.shp', 'ESRI Shapefile'); s = None
ogr.GetDriverByName('GPKG').Open(tmp + '/s.shp')
$ ds = ogr.GetDriverByName('ESRI Shapefile').Open(tmp + '/s.shp', 0)
ds.GetLayer().GetName()
$ ds = ogr.Open(tmp + '/s.shp'); d2 = ogr.GetDriverByName('Memory').CopyDataSource(ds, 'm')
(d2.GetLayer().GetName(), d2.GetLayer().GetFeatureCount())
$ l3 = d2.CopyLayer(ds.GetLayer(), 'copy')
(l3.GetName(), len(l3), d2.GetLayerCount())
""",
)
expr(
    'exceptions',
    """
$ ogr.UseExceptions()
ogr.GetUseExceptions()
wkt('junk')
ogr.Open(tmp + '/missing.shp')
ogr.GetDriverByName('nope')
ogr.CreateGeometryFromJson('junk')
$ ds = sample('mem', 'Memory'); lay = ds.GetLayer()
lay.SetAttributeFilter('nope = 1')
lay.GetFeature(99)
lay.DeleteFeature(99)
ds.GetLayerByName('x')
ds.GetLayer(9)
wkt('POINT (1 2)').AddGeometry(wkt('POINT (1 2)'))
srs(3005).ImportFromEPSG(999999)
$ ogr.DontUseExceptions()
ogr.GetUseExceptions()
""",
)
GJ = {
    'type': 'FeatureCollection',
    'features': [
        {
            'type': 'Feature',
            'id': 5,
            'properties': {'a': 1, 'b': 'x', 'c': 1.5, 'd': True, 'e': '2020-01-02', 'f': [1, 2], 'g': {'k': 1}, 'h': None, 'dt': '2020-01-02T03:04:05Z', 'big': 5000000000},
            'geometry': {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]},
        },
        {'type': 'Feature', 'id': 9, 'properties': {'a': 2.5, 'b': 3, 'extra': 'e'}, 'geometry': {'type': 'MultiPolygon', 'coordinates': [[[[0, 0], [1, 0], [1, 1], [0, 0]]]]}},
        {'type': 'Feature', 'properties': {}, 'geometry': None},
    ],
}
expr(
    'read_geojson',
    """
$ import json; json.dump(GJ, open(tmp + '/g.geojson', 'w')); ds = ogr.Open(tmp + '/g.geojson')
dump(ds.GetLayer())
$ json.dump({**GJ, 'name': 'named', 'crs': {'type': 'name', 'properties': {'name': 'urn:ogc:def:crs:EPSG::3005'}}}, open(tmp + '/h.geojson', 'w')); ds = ogr.Open(tmp + '/h.geojson')
(ds.GetLayer().GetName(), ds.GetLayer().GetSpatialRef())
$ ds = ogr.Open(json.dumps(GJ))
ds.GetLayer().GetFeatureCount()
$ json.dump({'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {'a': 1}, 'geometry': {'type': 'Point', 'coordinates': [1, 2]}}, {'type': 'Feature', 'properties': {'a': 1}, 'geometry': {'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]}}]}, open(tmp + '/m.geojson', 'w'))
$ ds = ogr.Open(tmp + '/m.geojson')
dump(ds.GetLayer())
""",
)
expr(
    'read_csv',
    """
$ _ = open(tmp + '/c.csv', 'w').write('id,name,v\\n1,"a, b",2.5\\n2,,\\n')
$ ds = ogr.Open(tmp + '/c.csv')
dump(ds.GetLayer())
$ _ = open(tmp + '/w.csv', 'w').write('WKT,name\\n"POINT (1 2)",a\\n')
$ ds = ogr.Open(tmp + '/w.csv')
dump(ds.GetLayer())
""",
)

# Spatial references
for n, v in (
    ('4326', 4326),
    ('3005', 3005),
    ('26910', 26910),
    ('32733', 32733),
    ('3857', 3857),
    ('3035', 3035),
    ('2193', 2193),
    ('27700', 27700),
    ('2955', 2955),
    ('4617', 4617),
    ('proj_ll', '+proj=longlat +datum=WGS84 +no_defs'),
    ('proj_utm', '+proj=utm +zone=10 +datum=NAD83 +units=m +no_defs'),
    ('wgs84', 'WGS84'),
    ('crs84', 'OGC:CRS84'),
    ('proj_lcc', '+proj=lcc +lat_1=49 +lat_2=77 +lat_0=0 +lon_0=-95 +x_0=0 +y_0=0 +ellps=GRS80 +units=m'),
):
    expr(
        'srs_' + n,
        f"""
$ s = srs({v!r})
s.ExportToWkt()
s.ExportToPrettyWkt()
s.ExportToPrettyWkt(1)
s.ExportToProj4()
(s.GetName(), s.GetAuthorityCode(None), s.GetAuthorityName(None), s.GetAuthorityCode('PROJCS'), s.GetAuthorityCode('GEOGCS'), s.GetAuthorityCode('DATUM'))
(s.IsProjected(), s.IsGeographic(), s.IsLocal(), s.IsCompound(), s.IsVertical(), s.IsGeocentric())
(s.GetLinearUnits(), s.GetLinearUnitsName(), s.GetAngularUnits(), s.GetAngularUnitsName(), s.GetUTMZone())
[s.GetAttrValue(*a) for a in (('PROJCS',), ('GEOGCS',), ('GEOGCS', 1), ('AUTHORITY', 0), ('AUTHORITY', 1), ('GEOGCS|AUTHORITY', 1), ('PROJECTION',), ('UNIT',), ('UNIT', 1), ('DATUM',), ('SPHEROID',), ('SPHEROID', 1), ('nope',))]
(s.GetSemiMajor(), round(s.GetSemiMinor(), 6), s.GetInvFlattening(), s.GetProjParm('central_meridian'), s.GetProjParm('false_easting'), s.GetProjParm('nope', 7))
(s.EPSGTreatsAsLatLong(), s.EPSGTreatsAsNorthingEasting(), s.GetAxisMappingStrategy(), s.GetDataAxisToSRSAxisMapping(), s.GetAxisName(None, 0), s.GetAxisOrientation(None, 0))
(s.IsSame(srs(4326)), s.IsSame(srs({v!r})), s.IsSameGeogCS(srs(4326)), s.Validate(), s.Clone().ExportToWkt() == s.ExportToWkt())
(s.AutoIdentifyEPSG(), s.GetAuthorityCode(None))
$ s.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
(s.GetDataAxisToSRSAxisMapping(), s.IsSame(srs({v!r})), s.IsSame(srs({v!r}), ['IGNORE_DATA_AXIS_TO_SRS_AXIS_MAPPING=YES']), s.Clone().GetAxisMappingStrategy())
s.CloneGeogCS().ExportToWkt()
(s.MorphToESRI(), s.ExportToWkt())
""",
    )
expr(
    'srs_text',
    """
$ w = srs(3005).ExportToWkt(); s = osr.SpatialReference()
(s.ImportFromWkt(w), s.GetAuthorityCode(None), s.ExportToWkt() == w)
$ e = srs(3005); e.MorphToESRI(); s = osr.SpatialReference(e.ExportToWkt())
(s.GetName(), s.GetAuthorityCode(None), s.GetAttrValue('PROJECTION'), s.IsProjected(), s.ExportToProj4(), s.IsSame(srs(3005)))
$ s = osr.SpatialReference(); s.ImportFromProj4('+proj=longlat +datum=WGS84 +no_defs')
(s.GetAuthorityCode(None), s.IsSame(srs(4326)), s.IsGeographic(), s.ExportToWkt() == srs(4326).ExportToWkt())
(s.ImportFromEPSG(999999), s.ImportFromWkt('junk'), s.SetFromUserInput('junk'), s.ImportFromProj4('junk'))
$ s = osr.SpatialReference()
(s.ExportToWkt(), s.GetName(), s.IsProjected(), s.IsGeographic(), s.GetAuthorityCode(None), s.ExportToProj4(), str(s), s.Validate())
(s.SetWellKnownGeogCS('WGS84'), s.GetAuthorityCode(None), s.SetWellKnownGeogCS('foo'), s.SetWellKnownGeogCS('NAD83'), s.GetName(), s.SetWellKnownGeogCS('EPSG:4326'))
(s.SetUTM(33, True), s.GetUTMZone(), s.ExportToProj4(), s.IsProjected(), s.GetName())
(s.SetProjCS('mine'), s.SetTM(0, -115, 0.9992, 500000, 0), s.ExportToWkt(), s.ExportToProj4())
$ t = srs('+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=500000 +y_0=0 +datum=NAD83 +units=us-ft')
(t.GetLinearUnits(), t.GetLinearUnitsName(), t.ExportToProj4())
osr.SpatialReference('GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]').ExportToWkt()
s.IsSame(None)
s == s
(osr.GetUserInputAsWKT('EPSG:4326') == srs(4326).ExportToWkt(), osr.GetWellKnownGeogCSAsWKT('WGS84')[:20])
$ u = srs(3035); u.SetAxisMappingStrategy(osr.OAMS_CUSTOM); u.SetDataAxisToSRSAxisMapping([2, 1])
(u.GetDataAxisToSRSAxisMapping(), u.GetAxisMappingStrategy())
""",
)
expr(
    'ct',
    """
$ CT = osr.CoordinateTransformation; A, T, B, N = srs(4326), srs(4326, True), srs(3005), srs(3035); r = lambda t: [round(v, 3) for v in t]
[r(CT(*c).TransformPoint(*p)) for c, p in (((A, B), (54, -123)), ((T, B), (-123, 54)), ((A, B), (54, -123, 5)), ((A, N), (52, 10)), ((A, srs(3035, True)), (52, 10)), ((A, T), (1, 2)), ((A, A), (1, 2)))]
[[round(v, 7) for v in CT(*c).TransformPoint(*p)] for c, p in (((B, A), (1200000, 1000000)), ((B, T), (1200000, 1000000)), ((N, A), (3210000, 4321000)))]
r(CT(T, B).TransformPoint([-123, 54, 7]))
len(CT(T, B).TransformPoint(-123, 54, 0, 2020))
[r(p) for p in CT(T, B).TransformPoints([(-123, 54), (-124, 55, 3)])]
CT(T, B).TransformPoints([])
r(CT(srs('+proj=longlat +datum=WGS84 +no_defs'), B).TransformPoint(-123, 54))
CT(T, srs(3857)).TransformPoint(0, 95)
r(CT(T, B).TransformBounds(-124, 53, -123, 54, 21))
[round(v, 7) for v in CT(A, B).GetInverse().TransformPoint(1e6, 1e6)]
CT(T, B).TransformPoint((1, 2))
CT(T, B).TransformPoint('a', 1)
r(osr.CreateCoordinateTransformation(T, B).TransformPoint(-123, 54))
r(CT(T, srs(26910)).TransformPoint(-123, 54))
r(CT(T, srs(2193)).TransformPoint(173, -41))
""",
)


# Options, other files, overlays
def make(path, driver, kind, geoms, fields=(('a', 4), ('n', 0)), srid=3005, opts=(), name='l', ds=None):
    ds = ds or ogr.GetDriverByName(driver).CreateDataSource(path)
    lay = ds.CreateLayer(name, srs(srid, True) if srid else None, kind, list(opts))
    for n, t in fields:
        lay.CreateField(ogr.FieldDefn(n, t))
    for i, g in enumerate(geoms):
        f = ogr.Feature(lay.GetLayerDefn())
        for n, t in fields:
            f[n] = f'{name}{i}' if t == 4 else i + 0.5 if t == 2 else i
        f.SetGeometry(wkt(g) if g else None)
        lay.CreateFeature(f)
    return ds


def text(path):
    return open(path, encoding='utf-8').read()


def boxes(*at):
    return [f'POLYGON (({x} {y},{x + s} {y},{x + s} {y + s},{x} {y + s},{x} {y}))' for x, y, s in at]


ALLF = (('s', 4), ('i', 0), ('r', 2), ('b', 12), ('d', 9), ('t', 10), ('dt', 11), ('sl', 5), ('il', 1), ('rl', 3))


def every(path, driver, opts=()):
    """Every kind of field, set, null and unset."""
    ds = ogr.GetDriverByName(driver).CreateDataSource(path)
    lay = ds.CreateLayer('all', srs(3005, True), ogr.wkbPoint, list(opts))
    got = []
    for n, t in ALLF:
        got.append(lay.CreateField(ogr.FieldDefn(n, t)))
    b = ogr.FieldDefn('yes', 0)
    b.SetSubType(ogr.OFSTBoolean)
    got.append(lay.CreateField(b))
    f = ogr.Feature(lay.GetLayerDefn())
    for n, v in (
        ('s', 'h\u00e9, "x"'),
        ('i', -7),
        ('r', 0.1),
        ('b', 2**40),
        ('d', '2020-01-02'),
        ('t', '03:04:05'),
        ('dt', '2020-01-02T03:04:05.5Z'),
        ('sl', ['a', 'b,c']),
        ('il', [1, 2]),
        ('rl', [0.5, 2.0]),
        ('yes', 1),
    ):
        if f.GetFieldIndex(n) >= 0:
            f[n] = v
    f.SetGeometry(wkt('POINT (1234567.125 0.1)'))
    lay.CreateFeature(f)
    f = ogr.Feature(lay.GetLayerDefn())
    for i in range(f.GetFieldCount()):
        f.SetFieldNull(i)
    lay.CreateFeature(f)
    lay.CreateFeature(ogr.Feature(lay.GetLayerDefn()))
    return got


for file, driver in (('a.shp', 'ESRI Shapefile'), ('a.gpkg', 'GPKG'), ('a.geojson', 'GeoJSON'), ('a.csv', 'CSV')):
    expr(
        'every_' + file[2:],
        f"""
$ p = tmp + '/{file}'
every(p, '{driver}')
$ ds = ogr.Open(p)
dump(ds.GetLayer())
"""
        + ('text(p)' if driver in ('GeoJSON', 'CSV') else ''),
    )
expr(
    'write_geojson',
    """
$ p = tmp + '/a.geojson'; ds = make(p, 'GeoJSON', 1, ['POINT (1 2)', None, 'POINT (0.1 1234567.123456789)']); ds = None
text(p)
$ ds = make(p, 'GeoJSON', 3, ['POLYGON ((-123 54,-122 54,-122 55,-123 54))'], srid=4326); ds = None
text(p)
$ ds = make(p, 'GeoJSON', 1, ['POINT (1 2)'], srid=None); ds = None
text(p)
$ ds = make(p, 'GeoJSON', 1, ['POINT (1.23456789 2)'], opts=['COORDINATE_PRECISION=3']); ds = None
text(p)
$ ds = make(p, 'GeoJSON', 7, ['GEOMETRYCOLLECTION (POINT (1 2),LINESTRING (0 0,1 1))', 'MULTIPOINT (1 2,3 4)', 'POINT Z (1 2 3)']); ds = None
text(p)
$ ds = make(p, 'GeoJSON', 1, []); ds = None
text(p)
$ ds = ogr.Open(p)
plain(ds and ds.GetLayer().GetGeomType())
""",
)
expr(
    'write_csv',
    """
$ p = tmp + '/a.csv'; ds = make(p, 'CSV', 1, ['POINT (1 2)', None, 'POINT (0.25 7)'], opts=['GEOMETRY=AS_XY']); ds = None
text(p)
$ ds = make(p, 'CSV', 1, ['POINT (1 2)', 'POINT Z (1 2 3)'], opts=['GEOMETRY=AS_XYZ']); ds = None
text(p)
$ p = tmp + '/b.csv'; ds = make(p, 'CSV', 3, boxes((0, 0, 5)), opts=['GEOMETRY=AS_WKT', 'SEPARATOR=SEMICOLON', 'CREATE_CSVT=YES']); ds = None
text(p)
text(p + 't')
sorted(os.listdir(tmp))
$ ds = ogr.Open(p)
dump(ds.GetLayer())
""",
)
expr(
    'shp_kinds',
    """
$ SHP = 'ESRI Shapefile'; ds = make(tmp + '/u.shp', SHP, 0, ['POINT (1 2)', 'POINT (3 4)'], ()); ds = None; ds = ogr.Open(tmp + '/u.shp')
dump(ds.GetLayer())
$ ds = make(tmp + '/m.shp', SHP, 6, ['MULTIPOLYGON (((0 0,0 1,1 1,0 0)),((5 5,5 6,6 6,5 5)))'] + boxes((0, 0, 10))); ds = None; ds = ogr.Open(tmp + '/m.shp')
dump(ds.GetLayer())
$ ds = make(tmp + '/p.shp', SHP, 4, ['MULTIPOINT (1 2,3 4)']); ds = None; ds = ogr.Open(tmp + '/p.shp')
dump(ds.GetLayer())
$ ds = make(tmp + '/h.shp', SHP, 3, ['POLYGON ((0 0,10 0,10 10,0 10,0 0),(1 1,1 2,2 2,2 1,1 1))']); ds = None; ds = ogr.Open(tmp + '/h.shp')
dump(ds.GetLayer())
$ ds = make(tmp + '/n.shp', SHP, 100, [None, None]); ds = None
sorted(x for x in os.listdir(tmp) if x[0] == 'n' and not x.endswith('.cpg'))
$ ds = ogr.Open(tmp + '/n.dbf')
dump(ds.GetLayer())
$ ds = ogr.GetDriverByName(SHP).CreateDataSource(tmp + '/w.shp'); lay = ds.CreateLayer('w', None, 1); d = ogr.FieldDefn('s', 4); d.SetWidth(3); lay.CreateField(d); d = ogr.FieldDefn('r', 2); d.SetWidth(6); d.SetPrecision(2); lay.CreateField(d)
$ f = ogr.Feature(lay.GetLayerDefn()); f['s'] = 'abcdef'; f['r'] = 1.23456; f.SetGeometry(wkt('POINT (1 1)')); lay.CreateFeature(f); ds = lay = None; ds = ogr.Open(tmp + '/w.shp')
dump(ds.GetLayer())
""",
)
expr(
    'gpkg_sql',
    """
$ p = tmp + '/a.gpkg'; ds = make(p, 'GPKG', 3, boxes((0, 0, 10), (20, 0, 10), (100, 0, 5)), (('name', 4), ('v', 2))); lay = ds.GetLayer()
$ def q(t, *a): r = ds.ExecuteSQL(t, *a); return r if r is None else (r.GetName(), r.GetFeatureCount(), [(f.GetFID(), f.items(), f.GetGeometryRef() is not None) for f in r])
q('SELECT * FROM l WHERE v > 1')
q('SELECT name FROM l')
q('SELECT fid, name FROM l ORDER BY v DESC')
q('SELECT geom FROM l LIMIT 1')
q('SELECT COUNT(*), MAX(v) AS top FROM l')
q("SELECT name, ST_Area(geom) AS area FROM l WHERE ST_Area(geom) > 50")
q("SELECT * FROM l WHERE name = 'L1'")
q('SELECT nope FROM l')
q("UPDATE l SET v = 9 WHERE name = 'l0'")
q("DELETE FROM l WHERE name = 'l1'")
q("INSERT INTO l (name, v) VALUES ('new', 1.5)")
[(f.GetFID(), f.items()) for f in lay]
q('SELECT UPPER(name) AS n, v * 2 AS w FROM l', None, 'SQLITE')
q('ALTER TABLE l ADD COLUMN more INTEGER')
[d.GetName() for d in ds.GetLayer().schema]
""",
)
expr(
    'ogr_sql',
    """
$ ds = make('m', 'Memory', 3, boxes((0, 0, 10), (20, 0, 10), (100, 0, 5)), (('name', 4), ('v', 2)))
$ def q(t, *a): r = ds.ExecuteSQL(t, *a); return r if r is None else (r.GetName(), r.GetFeatureCount(), [(f.GetFID(), f.items(), f.GetGeometryRef() is not None) for f in r])
q('SELECT MIN(v), MAX(v), AVG(v), SUM(v) FROM l')
q('SELECT FID, name FROM l')
q("SELECT * FROM l WHERE name = 'L1'")
q('SELECT name, OGR_GEOM_AREA FROM l WHERE OGR_GEOM_AREA > 50')
q("SELECT * FROM 'l' WHERE FID = 2")
q('SELECT name FROM l ORDER BY v DESC')
q('SELECT DISTINCT name FROM l ORDER BY name DESC')
q('SELECT CONCAT(name, "name") AS twice FROM l')
q("UPDATE l SET v = 1")
""",
)
expr(
    'gpkg_options',
    """
$ p = tmp + '/a.gpkg'; ds = make(p, 'GPKG', 1, ['POINT (1 2)'], opts=['FID=id', 'GEOMETRY_NAME=shape']); lay = ds.GetLayer()
(lay.GetFIDColumn(), lay.GetGeometryColumn(), lay.CreateField(ogr.FieldDefn('a', 4)))
plain(ds.CreateLayer('l'))
$ lay = None; again = make(None, None, 2, ['LINESTRING (0 0,1 1)'], opts=['OVERWRITE=YES'], ds=ds); again = None; ds = None; ds = ogr.Open(p)
[dump(l) for l in ds]
$ ds = ogr.Open(p, 1); lay = ds.GetLayer(); f = ogr.Feature(lay.GetLayerDefn()); f.SetFID(1)
lay.CreateFeature(f)
$ f.SetFID(30)
(lay.CreateFeature(f), f.GetFID())
$ f.SetFID(-1)
(lay.CreateFeature(f), f.GetFID(), lay.DeleteFeature(500))
$ f.SetFID(500)
lay.SetFeature(f)
$ ds = lay = None; ds = ogr.Open(p)
[f.GetFID() for f in ds.GetLayer()]
""",
)
OVER = """
$ ds = make('m', 'Memory', 3, boxes((0, 0, 10), (20, 0, 10), (100, 0, 10)), (('a', 4), ('n', 4)), None, name='A'); make(None, None, 3, boxes((5, 5, 10), (10, 0, 10), (25, 2, 4)), (('a', 4), ('z', 4)), None, name='B', ds=ds); A, B = ds.GetLayer('A'), ds.GetLayer('B')
$ R = ds.CreateLayer('R'); S = ds.CreateLayer('S', None, ogr.wkbPolygon)
(A.{0}(B, R), [d.GetName() for d in R.schema])
[(f.items(), f.GetGeometryRef().GetGeometryName(), round(f.GetGeometryRef().GetArea(), 6), f.GetGeometryRef().GetEnvelope()) for f in R]
(A.{0}(B, S, ['INPUT_PREFIX=i_', 'METHOD_PREFIX=m_']), [d.GetName() for d in S.schema], S.GetFeatureCount())
"""
for op in 'Intersection Union SymDifference Identity Update Clip Erase'.split():
    expr('overlay_' + op.lower(), OVER.format(op))
expr(
    'layer_copy',
    """
$ ds = sample('m', 'Memory'); lay = ds.GetLayer(); lay.SetAttributeFilter('n > 1'); out = ogr.GetDriverByName('GPKG').CreateDataSource(tmp + '/c.gpkg'); new = out.CopyLayer(lay, 'kept')
dump(new)
$ out = new = None; ds = ogr.Open(tmp + '/c.gpkg')
dump(ds.GetLayer())
""",
)
expr(
    'real_editing',
    """
$ p = tmp + '/r.shp'; ds = make(p, 'ESRI Shapefile', 1, [f'POINT ({i} 0)' for i in range(5)]); ds = None; ds = ogr.Open(p, 1); lay = ds.GetLayer()
(lay.DeleteFeature(1), lay.GetFeatureCount(), lay.GetFeature(1), lay.GetFeature(2)['n'])
([f.GetFID() for f in lay], lay.GetFeatureCount())
$ [lay.DeleteFeature(f.GetFID()) for f in lay if f['n'] in (2, 3)]
(lay.GetFeatureCount(), lay.ResetReading(), lay.GetFeatureCount())
$ lay.CreateField(ogr.FieldDefn('len', ogr.OFTReal)); [(f.SetField('len', f.GetGeometryRef().GetX() * 2), lay.SetFeature(f)) for f in lay]
$ ds = lay = None; ds = ogr.Open(p)
dump(ds.GetLayer())
""",
)
expr(
    'field_dates',
    DEFN
    + """
[(f.SetField('dt', t), f.GetField('dt'), f.IsFieldSet('dt'))[1:] for t in ('2020-01-02', '2020/01/02 03:04', '2020-01-02T03:04:05', '2020-01-02 03:04:05.123', '2020-01-02T03:04:05Z', '2020-01-02T03:04:05+05:30', '2020-01-02T03:04:05-08')]
[(f.UnsetField('d'), f.SetField('d', t), f.GetField('d'), f.IsFieldSet('d'))[2:] for t in ('2020-01-02', '2020/12/31', '2020-1-2', 'junk', '20200102', '2020-01-02T03:04:05')]
[(f.UnsetField('t'), f.SetField('t', t), f.GetField('t'))[2] for t in ('03:04:05', '03:04:05.250')]
$ f.SetField('s', '2020-01-02')
f.GetFieldAsDateTime('dt')
""",
)
expr(
    'field_numbers',
    DEFN
    + """
[(f.SetField('i', v), f.GetField('i'))[1] for v in (2 ** 40, -2 ** 40, 3.99, -3.99, ' 12abc', '', '1e3')]
[(f.SetField('b', v), f.GetField('b'))[1] for v in (2 ** 70 // 2 ** 8, 3.99, '9999999999', 'x')]
[(f.SetField('r', v), f.GetField('r'), f.GetFieldAsString('r'))[1:] for v in (0.1, 1 / 3, 1e20, 1e-7, 100, '1.5e3', ' 2,5', '')]
[(f.SetField('s', v), f.GetField('s'))[1] for v in (0.1, 1 / 3, 1e20, 100.0, 2 ** 40, False)]
""",
)
expr(
    'curves',
    """
$ c = wkt('CIRCULARSTRING (0 0,1 1,2 0)')
(c.GetGeometryType(), c.GetPointCount(), c.HasCurveGeometry(), round(c.GetLinearGeometry().Length(), 3), c.GetLinearGeometry().GetGeometryName())
$ p = wkt('CURVEPOLYGON (CIRCULARSTRING (0 0,2 2,4 0,2 -2,0 0))')
(p.ExportToWkt(), p.GetGeometryName(), round(p.GetLinearGeometry().GetArea(), 1), p.GetEnvelope() is not None)
wkt('COMPOUNDCURVE ((0 0,1 0),CIRCULARSTRING (1 0,2 1,3 0))').ExportToWkt()
ogr.CreateGeometryFromWkb(p.ExportToIsoWkb()).ExportToWkt()
""",
)
expr(
    'geom_envelope_order',
    """
ogr.CreateGeometryFromEnvelope(0, 1, 2, 3)
wkt('POLYGON ((0 0,10 0,10 10,0 10,0 0))').Normalize()
wkt('GEOMETRYCOLLECTION EMPTY').GetEnvelope()
wkt('MULTIPOLYGON EMPTY').ExportToJson()
wkt('MULTIPOLYGON (((0 0,1 0,1 1,0 0)))').ExportToGML()
wkt('LINESTRING (0 0,1 1)').ExportToGML()
wkt('GEOMETRYCOLLECTION (POINT (1 2))').ExportToKML()
""",
)
expr(
    'srs_files',
    """
$ esri = lambda v: srs(v).ExportToWkt(['FORMAT=WKT1_ESRI'])
[esri(v) for v in (4326, 3005, 26910, 32733, 3857, 27700, 2193, 3035, 3978, 3401, 3347, 5070, 2154, 25832, 31370, 28992, 3031, 3413, 6933, 4269)]
[osr.SpatialReference(esri(v)).ExportToProj4() for v in (3005, 26910, 3857, 2193, 3978, 3347, 5070, 2154, 25832, 3031, 3413, 6933)]
[osr.SpatialReference(esri(v)).IsSame(srs(v, True)) for v in (3005, 26910, 2154, 3978)]
[osr.SpatialReference(esri(v)).GetName() for v in (4326, 3005, 26910, 32733, 3857)]
""",
)
expr(
    'srs_codes',
    """
[srs(v).ExportToProj4() for v in (3978, 3401, 3347, 5070, 2154, 25832, 3031, 3413, 6933, 3400, 3979, 26911, 32610, 4258, 4167, 7844, 28355, 7855, 2955, 3154, 3005)]
[srs(v).ExportToWkt() for v in (3978, 3347, 5070, 2154, 3031, 3413, 6933, 3979, 2154, 3157)]
[(srs(v).EPSGTreatsAsNorthingEasting(), srs(v).EPSGTreatsAsLatLong()) for v in (3005, 3035, 2193, 4326, 3857, 31467, 3006, 32661)]
""",
)
expr(
    'srs_wkt2',
    """
$ w = 'GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],CS[ellipsoidal,2],AXIS["geodetic latitude (Lat)",north,ORDER[1],ANGLEUNIT["degree",0.0174532925199433]],AXIS["geodetic longitude (Lon)",east,ORDER[2],ANGLEUNIT["degree",0.0174532925199433]],ID["EPSG",4326]]'; s = osr.SpatialReference()
(s.ImportFromWkt(w), s.GetAuthorityCode(None), s.IsGeographic(), s.GetName(), s.ExportToProj4(), s.IsSame(srs(4326)))
$ u = 'PROJCRS["mine",BASEGEOGCRS["NAD83",DATUM["North American Datum 1983",ELLIPSOID["GRS 1980",6378137,298.257222101,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]]],CONVERSION["x",METHOD["Transverse Mercator",ID["EPSG",9807]],PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Longitude of natural origin",-115,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Scale factor at natural origin",0.9992,SCALEUNIT["unity",1]],PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["metre",1]]]'; s = osr.SpatialReference()
(s.ImportFromWkt(u), s.GetName(), s.IsProjected(), s.ExportToProj4(), s.GetAttrValue('PROJECTION'), s.GetLinearUnits())
""",
)
expr(
    'srs_inputs',
    """
[(s.GetName(), s.GetAuthorityCode(None), s.IsProjected(), s.GetDataAxisToSRSAxisMapping()) for s in map(srs, ('epsg:3005', 'EPSG:4326', 'urn:ogc:def:crs:EPSG::3005', 'urn:ogc:def:crs:OGC:1.3:CRS84', 'http://www.opengis.net/def/crs/EPSG/0/3005', 'NAD83', 'WGS84', '+init=epsg:3005', 'ESRI:102001', 'WGS 84 / UTM zone 10N'))]
[[m.GetAuthorityCode(None), c] for m, c in srs('+proj=longlat +datum=WGS84 +no_defs').FindMatches()][:1]
$ s = srs(3005); s.SetLinearUnits('foot', 0.3048)
(s.GetLinearUnits(), s.GetAuthorityCode(None))
$ s = srs('+proj=longlat +ellps=bessel +towgs84=1,2,3')
(s.GetTOWGS84(), s.ExportToProj4())
osr.SpatialReference(4326)
srs(3005).ImportFromEPSG('4326')
""",
)
expr(
    'vsimem',
    """
$ ds = make('/vsimem/zz_a.gpkg', 'GPKG', 1, ['POINT (1 2)']); ds = None; ds = ogr.Open('/vsimem/zz_a.gpkg')
dump(ds.GetLayer())
$ ds = None
ogr.GetDriverByName('GPKG').DeleteDataSource('/vsimem/zz_a.gpkg')
ogr.Open('/vsimem/zz_a.gpkg')
$ ds = make(tmp + '/z.geojson', 'GeoJSON', 1, ['POINT (1 2)']); ds = None; import zipfile; z = zipfile.ZipFile(tmp + '/z.zip', 'w'); z.write(tmp + '/z.geojson', 'z.geojson'); z.close(); ds = ogr.Open('/vsizip/' + tmp + '/z.zip/z.geojson')
dump(ds.GetLayer())
""",
)


def main(folder, pick=''):
    out = {}
    for name, fn in CASES.items():
        if pick and pick not in name:
            continue
        tmp = tempfile.mkdtemp(dir=folder)
        try:
            out[name] = [[t.replace(tmp, 'TMP'), json.loads(json.dumps(v).replace(tmp, 'TMP'))] for t, v in fn(tmp)]
        except BaseException as e:
            out[name] = [['case', f'!!{type(e).__name__}: {e}']]
        ogr.DontUseExceptions()
        osr.DontUseExceptions()
        shutil.rmtree(tmp, ignore_errors=True)
    return out


if __name__ == '__main__':
    json.dump(main(sys.argv[1], sys.argv[3] if len(sys.argv) > 3 else ''), open(sys.argv[2], 'w'), indent=0)
