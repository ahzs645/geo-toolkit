"""The toolbox's own algorithms, over this layer's geometry engine, expressions and rasters.

What each takes and gives is in `_algorithms.txt`; here is what it does. A function gets a `_Run`, which reads the parameters and
opens the outputs, and may return more results.
"""
import json
import math
import os
import random
import re

from . import _host
from .core import (NULL, Qgis, QgsApplication, QgsBlockingNetworkRequest, QgsCoordinateReferenceSystem, QgsCoordinateTransform,
                   QgsDistanceArea, QgsExpression, QgsFeature, QgsFeatureRequest, QgsField, QgsFields,
                   QgsGeometry, QgsPoint, QgsPointXY, QgsProcessingAlgorithm, QgsProcessingException, QgsProcessingOutputDefinition,
                   QgsProcessingParameters, QgsProcessingProvider, QgsProject, QgsProperty, QgsRectangle, QgsSpatialIndex, QgsStatisticalSummary,
                   QgsUnitTypes, QgsVectorFileWriter, QgsVectorLayer, QgsWkbTypes)
from .core import _processing as _p
from .core._expression import _total
from .core._geometry import _map
from .core._misc import cells_in, middles_in, zone
from .PyQt.QtCore import QMetaType, QUrl
from .PyQt.QtNetwork import QNetworkRequest

INT, LONG, REAL, TEXT = (QMetaType.Type(n) for n in (2, 4, 6, 10))
# The choice "Field type" of the algorithms that add one
KINDS = (REAL, INT, TEXT, *(QMetaType.Type(n) for n in (14, 15, 16, 1, 12, 11, 9, 9)))
GROUPS = dict(modelertools='Modeler tools', vectorgeometry='Vector geometry', vectoroverlay='Vector overlay', vectorgeneral='Vector general', vectorselection='Vector selection',
              vectortable='Vector table', vectoranalysis='Vector analysis', vectorcreation='Vector creation', rasteranalysis='Raster analysis',
              rastertools='Raster tools', layertools='Layer tools', filetools='File tools', database='Database', vectorcreate='Vector creation',
              rasterterrainanalysis='Raster terrain analysis', rastercreation='Raster creation', rasterprojections='Raster projections',
              rasterextraction='Raster extraction', rasterconversion='Raster conversion', vectorconversion='Vector conversion', rastermiscellaneous='Raster miscellaneous')
Kind = QgsWkbTypes
_todo = {}


def alg(name, title, out='', **outs):
    """Registers a function as an algorithm; `out` is what its layer is called."""

    def keep(fn):
        _todo[name] = (fn, title, {'OUTPUT': out, **outs})
        return fn

    return keep


class _Sink:
    def __init__(self, run, sink, name):
        self.run, self.sink, self.name = run, sink, name
        self.fields = sink._layer.fields()

    def add(self, g, attributes=()):
        f = QgsFeature(self.fields)
        f.setAttributes(list(attributes))
        if g is not None and not g.isNull():
            f.setGeometry(g)
        if not self.sink.addFeature(f):
            raise QgsProcessingException(f'Could not write feature: {self.sink.lastError()}')


class _Run:
    def __init__(self, a, parameters, context, feedback):
        self.a, self.p, self.c, self.f, self.got = a, parameters, context, feedback, {}

    def _d(self, name):
        return self.a.parameterDefinition(name)

    def __getattr__(self, kind):
        # a.asDouble('DISTANCE'), a.asFields('FIELD'), ...
        if not kind.startswith('as'):
            raise AttributeError(kind)
        return lambda name, *more: getattr(QgsProcessingParameters, 'parameterAs' + kind[2:])(self._d(name), self.p, self.c, *more)

    def source(self, name='INPUT', optional=False):
        s = self.a.parameterAsSource(self.p, name, self.c)
        if s is None and not optional:
            raise QgsProcessingException(self.a.invalidSourceError(self.p, name))
        return s

    def raster(self, name='INPUT'):
        r = self.asRasterLayer(name)
        if r is None:
            raise QgsProcessingException(self.a.invalidRasterError(self.p, name))
        return r

    def sink(self, fields, wkb, crs, name='OUTPUT'):
        """The output, or None where it is optional and wasn't asked for."""
        s, where = self.a.parameterAsSink(self.p, name, self.c, _fields(fields), wkb, crs)
        if s is None:
            if self._d(name)._flags & 8 or name != 'OUTPUT':
                return None
            raise QgsProcessingException(self.a.invalidSinkError(self.p, name))
        self.got[name] = where
        return _Sink(self, s, name)

    def rows(self, source, request=None, flags=0):
        """The features, with the progress and the Cancel button minded."""
        n = max(source.featureCount(), 1)
        for i, f in enumerate(source.getFeatures(request, flags)):
            if self.f.isCanceled():
                return
            yield f
            self.f.setProgress(100 * (i + 1) / n)

    def context(self, source=None):
        return self.a.createExpressionContext(self.p, self.c, source)

    def each(self, name, source):
        """A number that may follow the data: a function of the feature."""
        v = self.p.get(name)
        if not isinstance(v, QgsProperty):
            fixed = self.asDouble(name)
            return lambda f: fixed
        x, fallback = self.context(source), self._d(name).defaultValue()

        def value(f):
            x.setFeature(f)
            return v.valueAsDouble(x, float(fallback or 0))[0]

        return value

    def expression(self, name, source):
        """A function that evaluates the expression for a feature."""
        return self.compiled(self.asExpression(name), source)

    def compiled(self, text, source):
        e, x = QgsExpression(text), self.context(source)
        if e.hasParserError():
            raise QgsProcessingException(e.parserErrorString())
        e.setDistanceUnits(self.c.distanceUnit())
        e.setAreaUnits(self.c.areaUnit())
        d = QgsDistanceArea()
        d.setSourceCrs(source.sourceCrs(), self.c.transformContext())
        d.setEllipsoid(self.c.ellipsoid())
        e.setGeomCalculator(d)
        e.prepare(x)

        def value(f, n=None):
            x.setFeature(f)
            if n is not None:
                x.lastScope().setVariable('row_number', n)
            v = e.evaluate(x)
            if e.hasEvalError():
                raise QgsProcessingException(f'Evaluation error in expression "{text}": {e.evalErrorString()}')
            return v

        return value


def _fields(what):
    if isinstance(what, QgsFields):
        return what
    out = QgsFields()
    for f in what:
        out.append(f if isinstance(f, QgsField) else QgsField(f[0], f[1], '', *f[2:]))
    return out


def _more(fields, *extra):
    """These fields and more, renamed where a name is taken."""
    return _p.QgsProcessingUtils.combineFields(fields, _fields(extra))


def _some(run, name, fields):
    """The positions of the fields chosen (all when none is)."""
    got = run.asFields(name)
    got = [n for n in got if n]
    if not got:
        return list(range(len(fields)))
    at = [fields.lookupField(n) for n in got]
    return [i for i in at if i >= 0]


def _picked(attributes, at):
    return [attributes[i] for i in at]


def _multi(g):
    g = QgsGeometry(g)
    g.convertToMultiType()
    return g


def _moved(g, fn):
    """Every position through a function."""
    g = QgsGeometry(g)
    g._g._c = _map(g._g._c, fn)
    return g


def _parts(g):
    return g.asGeometryCollection() if g.isMultipart() else [g]


def _none(g):
    return g is None or g.isNull()


def _bare(g):
    return _none(g) or g.isEmpty()


def _key(v):
    return None if v is None or v == NULL else v


def _in(crs, source):
    """A request for a source's features in another CRS."""
    return QgsFeatureRequest().setDestinationCrs(crs, QgsProject.instance().transformContext())


def _measure(crs, context):
    d = QgsDistanceArea()
    d.setSourceCrs(crs, context.transformContext())
    d.setEllipsoid(context.ellipsoid())
    return d


class _Index:
    """Features with a box tree over them."""

    def __init__(self, features):
        self.rows, self.tree, self.bare = {}, QgsSpatialIndex(), []
        for i, f in enumerate(features):
            g = f.geometry()
            if _bare(g):
                self.bare.append(f)
                continue
            self.rows[i] = f
            self.tree.addFeature(i, g.boundingBox())

    def near(self, box):
        return [self.rows[i] for i in sorted(self.tree.intersects(box))]


# Geometry, one feature at a time


def _shape(run, change, wkb=None, extra=(), values=None, crs=None):
    """The features with their shapes changed: `change(g, f)` gives one shape or a list of them."""
    s = run.source()
    kind = s.wkbType() if wkb is None else wkb(s.wkbType()) if callable(wkb) else wkb
    out = run.sink(_more(s.fields(), *extra) if extra else s.fields(), kind, crs or s.sourceCrs())
    for f in run.rows(s):
        g, a = f.geometry(), f.attributes()
        if _none(g):
            out.add(None, a + [NULL] * len(extra))
            continue
        made = change(g, f)
        for one in made if isinstance(made, list) else [made]:
            out.add(one, a + (list(values(one, f)) if extra else []))


@alg('native:centroids', 'Centroids', 'Centroids')
def _centroids(a):
    whole = not a.asBool('ALL_PARTS')
    _shape(a, lambda g, f: g.centroid() if whole else [p.centroid() for p in _parts(g)], Kind.Point)


@alg('native:pointonsurface', 'Point on surface', 'Point')
def _surface(a):
    whole = not a.asBool('ALL_PARTS')
    _shape(a, lambda g, f: g.pointOnSurface() if whole else [p.pointOnSurface() for p in _parts(g)], Kind.Point)


def _size(g):
    return (NULL, NULL) if _bare(g) else (g.area(), g.length())


def _wide(*names):
    return [(n, REAL, 20, 6) for n in names]


@alg('native:convexhull', 'Convex hull', 'Convex hulls')
def _hull(a):
    def hull(g, f):
        h = g.convexHull()
        return None if h.type() == 0 else h

    _shape(a, hull, Kind.Polygon, _wide('area', 'perimeter'), lambda g, f: _size(g) if g is not None else (NULL, NULL))


@alg('native:boundingboxes', 'Bounding boxes', 'Bounds')
def _boxes(a):
    def values(g, f):
        b = f.geometry().boundingBox()
        return b.width(), b.height(), b.width() * b.height(), 2 * (b.width() + b.height())

    _shape(a, lambda g, f: QgsGeometry.fromRect(g.boundingBox()), Kind.Polygon, _wide('width', 'height', 'area', 'perimeter'), values)


@alg('native:orientedminimumboundingbox', 'Oriented minimum bounding box', 'Bounding boxes')
def _turned_box(a):
    def values(g, f):
        _, area, angle, w, h = f.geometry().orientedMinimumBoundingBox()
        return w, h, angle, area, 2 * (w + h)

    def box(g, f):
        return QgsGeometry.fromRect(g.boundingBox()) if g.type() == 0 and not g.isMultipart() else g.orientedMinimumBoundingBox()[0]

    _shape(a, box, Kind.Polygon, _wide('width', 'height', 'angle', 'area', 'perimeter'), values)


@alg('native:extractvertices', 'Extract vertices', 'Vertices')
def _vertices(a):
    s = a.source()
    poly = s.wkbType() and QgsWkbTypes.geometryType(s.wkbType()) == 2
    extra = [(n, INT, 10, 0) for n in ('vertex_index', 'vertex_part', *(['vertex_part_ring'] if poly else []), 'vertex_part_index')] + [
        (n, REAL, 20, 14) for n in ('distance', 'angle')]
    kind = Kind.Point
    if QgsWkbTypes.hasZ(s.wkbType()):
        kind = QgsWkbTypes.addZ(kind)
    if QgsWkbTypes.hasM(s.wkbType()):
        kind = QgsWkbTypes.addM(kind)
    out = a.sink(_more(s.fields(), *extra), kind, s.sourceCrs())
    for f in a.rows(s):
        g, base = f.geometry(), f.attributes()
        if _none(g):
            out.add(None, base + [NULL] * len(extra))
            continue
        far, last, ring = 0.0, None, None
        for i, p in enumerate(g.vertices()):
            _, v = g.vertexIdFromVertexNr(i)
            here = (v.part, v.ring)
            if here != ring:  # the distance goes on over the parts, but not over the gaps between them
                last, ring = None, here
            if last is not None:
                far += math.hypot(p.x() - last.x(), p.y() - last.y())
            last = p
            out.add(QgsGeometry(QgsPoint(p)), base + [i, v.part, *([v.ring] if poly else []), v.vertex, far,
                                                      math.degrees(g.angleAtVertex(i)) if g.type() else 0.0])


@alg('native:promotetomulti', 'Promote to multipart', 'Multiparts')
def _promote(a):
    _shape(a, lambda g, f: _multi(g), QgsWkbTypes.multiType)


@alg('native:multiparttosingleparts', 'Multipart to singleparts', 'Single parts')
def _single(a):
    _shape(a, lambda g, f: _parts(g), QgsWkbTypes.singleType)


@alg('native:removeduplicatevertices', 'Remove duplicate vertices', 'Cleaned')
def _dedupe(a):
    near, z = a.each('TOLERANCE', a.source()), a.asBool('USE_Z_VALUE')

    def clean(g, f):
        g = QgsGeometry(g)
        g.removeDuplicateNodes(near(f), z)
        return g

    _shape(a, clean)


@alg('native:swapxy', 'Swap X and Y coordinates', 'Swapped')
def _swap(a):
    _shape(a, lambda g, f: _moved(g, lambda p: (p[1], p[0], *p[2:])))


@alg('native:reverselinedirection', 'Reverse line direction', 'Reversed')
def _reverse(a):
    _shape(a, lambda g, f: g._each(lambda pts: list(pts)[::-1]))


@alg('native:dropgeometries', 'Drop geometries', 'Dropped geometries')
def _drop(a):
    s = a.source()
    out = a.sink(s.fields(), Kind.NoGeometry, QgsCoordinateReferenceSystem())
    for f in a.rows(s, None, 2):
        out.add(None, f.attributes())


@alg('native:boundary', 'Boundary', 'Boundary')
def _boundary(a):
    def edge(g, f):
        b = g._boundary()
        return None if _bare(b) else _multi(b) if g.isMultipart() else b

    _shape(a, edge, lambda t: Kind.MultiPoint if QgsWkbTypes.geometryType(t) == 1 else Kind.MultiLineString)


@alg('native:explodelines', 'Explode lines', 'Exploded')
def _explode(a):
    _shape(a, lambda g, f: [QgsGeometry.fromPolyline([QgsPoint(*p), QgsPoint(*q)]) for line in g._lines() for p, q in zip(line, line[1:])], QgsWkbTypes.singleType)


@alg('native:subdivide', 'Subdivide', 'Subdivided')
def _subdivide(a):
    n = a.each('MAX_NODES', a.source())
    _shape(a, lambda g, f: _multi(g.subdivide(int(n(f)))), QgsWkbTypes.multiType)


@alg('native:deleteholes', 'Delete holes', 'Cleaned')
def _holes(a):
    n = a.each('MIN_AREA', a.source())
    _shape(a, lambda g, f: g.removeInteriorRings(n(f) if n(f) > 0 else -1))


@alg('native:densifygeometries', 'Densify by count', 'Densified')
def _densify(a):
    n = a.each('VERTICES', a.source())
    _shape(a, lambda g, f: g.densifyByCount(int(n(f))) if g.type() else g)


@alg('native:densifygeometriesgivenaninterval', 'Densify by interval', 'Densified')
def _densify_by(a):
    n = a.each('INTERVAL', a.source())
    _shape(a, lambda g, f: g.densifyByDistance(n(f)) if g.type() else g)


def _cells(points, size):
    """The first point in each cell of a grid (0.8 of the tolerance, as QGIS has it), and the two points at each end."""
    x0, y0, size = min(p[0] for p in points), min(p[1] for p in points), size * 0.8
    cell = lambda p: (math.floor((p[0] - x0) / size + 0.5), math.floor((p[1] - y0) / size + 0.5))  # noqa: E731
    if len(points) < 5:
        return list(points)
    out = list(points[:2])
    for p in points[2:-2]:
        if cell(p) != cell(out[-1]):
            out.append(p)
    return out + list(points[-2:])


def _by_area(points, limit):
    """Drops the vertex whose triangle is smallest, until none is under the limit."""
    pts = list(points)

    def area(i):
        (ax, ay), (bx, by), (cx, cy) = pts[i - 1][:2], pts[i][:2], pts[i + 1][:2]
        return abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2

    while len(pts) > 2:
        least, i = min((area(i), i) for i in range(1, len(pts) - 1))
        if least >= limit:
            break
        del pts[i]
    return pts


@alg('native:simplifygeometries', 'Simplify', 'Simplified')
def _simplify(a):
    how, n = a.asEnum('METHOD'), a.each('TOLERANCE', a.source())

    def simple(g, f):
        by = n(f)
        if not g.type() or by <= 0:
            return g
        if how == 0:
            return g.simplify(by)
        smaller = g._each(lambda pts: _cells(pts, by) if how == 1 else _by_area(pts, by * by))
        return g if any(len(r) < 4 for r in (smaller._lines() if g.type() == 2 else ())) else smaller

    _shape(a, simple)


@alg('native:smoothgeometry', 'Smooth', 'Smoothed')
def _smooth(a):
    s = a.source()
    n, by, angle = (a.each(k, s) for k in ('ITERATIONS', 'OFFSET', 'MAX_ANGLE'))
    _shape(a, lambda g, f: g.smooth(int(n(f)), by(f), -1, angle(f)) if g.type() else g)


@alg('native:extendlines', 'Extend lines', 'Extended')
def _extend(a):
    s = a.source()
    before, after = a.each('START_DISTANCE', s), a.each('END_DISTANCE', s)
    _shape(a, lambda g, f: g.extendLine(before(f), after(f)))


@alg('native:translategeometry', 'Translate', 'Translated')
def _translate(a):
    s = a.source()
    by = [a.each('DELTA_' + k, s) for k in 'XYZM']

    def move(g, f):
        g = QgsGeometry(g)
        g.translate(*(d(f) for d in by))
        return g

    _shape(a, move)


@alg('native:rotatefeatures', 'Rotate', 'Rotated')
def _rotate(a):
    s = a.source()
    angle, about = a.each('ANGLE', s), a.p.get('ANCHOR') not in (None, '', NULL)
    centre = a.asPoint('ANCHOR', s.sourceCrs()) if about else None

    def turn(g, f):
        g = QgsGeometry(g)
        g.rotate(angle(f), centre or g.centroid().asPoint())
        return g

    _shape(a, turn)


@alg('native:arraytranslatedfeatures', 'Array of translated features', 'Translated')
def _array(a):
    s = a.source()
    n, by = a.each('COUNT', s), [a.each('DELTA_' + k, s) for k in 'XYZM']
    out = a.sink(_more(s.fields(), ('instance', INT)), s.wkbType(), s.sourceCrs())
    for f in a.rows(s):
        out.add(f.geometry(), f.attributes() + [0])
        if f.hasGeometry():
            for i in range(1, int(n(f)) + 1):
                g = QgsGeometry(f.geometry())
                g.translate(*(d(f) * i for d in by))
                out.add(g, f.attributes() + [i])


@alg('native:fixgeometries', 'Fix geometries', 'Fixed geometries')
def _fix(a):
    def fix(g, f):
        made = g.makeValid()
        if made.type() != g.type() or made.wkbType() % 1000 == 7:  # a mix: the pieces of the kind that was there
            made = QgsGeometry.collectGeometry([p for p in made.asGeometryCollection() if p.type() == g.type()])
        return _multi(made)

    _shape(a, fix, QgsWkbTypes.multiType)


@alg('native:geometrybyexpression', 'Geometry by expression', 'Modified geometry')
def _by_expression(a):
    s = a.source()
    kind = QgsWkbTypes.Type((3, 2, 1)[a.asEnum('OUTPUT_GEOMETRY')])
    kind = QgsWkbTypes.addZ(kind) if a.asBool('WITH_Z') else kind
    kind = QgsWkbTypes.addM(kind) if a.asBool('WITH_M') else kind
    x, out = a.expression('EXPRESSION', s), a.sink(s.fields(), kind, s.sourceCrs())
    for f in a.rows(s):
        g = x(f)
        if g is not None and g != NULL and not isinstance(g, QgsGeometry):
            raise QgsProcessingException(f'{a.asExpression("EXPRESSION")} is not a geometry')
        out.add(g if isinstance(g, QgsGeometry) else None, f.attributes())


@alg('native:buffer', 'Buffer', 'Buffered')
def _buffer(a):
    s = a.source()
    far, n, mitre = a.each('DISTANCE', s), a.asInt('SEGMENTS'), a.asDouble('MITER_LIMIT')
    cap, join = Qgis.EndCapStyle(a.asEnum('END_CAP_STYLE') + 1), Qgis.JoinStyle(a.asEnum('JOIN_STYLE') + 1)
    whole, apart = a.asBool('DISSOLVE'), a.asBool('SEPARATE_DISJOINT')
    out = a.sink(s.fields(), Kind.MultiPolygon, s.sourceCrs())
    all_of, first = [], None
    for f in a.rows(s):
        first = first if first is not None else f.attributes()
        g = f.geometry()
        if _bare(g):
            if not whole:
                out.add(None, f.attributes())
            continue
        made = g.buffer(far(f), n, cap, join, mitre)
        if whole:
            all_of.append(made)
        else:
            out.add(None if made.isEmpty() else _multi(made), f.attributes())
    if whole and first is not None:
        g = QgsGeometry.unaryUnion([g for g in all_of if not g.isEmpty()])
        for one in _parts(g) if apart else [_multi(g)]:
            out.add(None if _bare(one) else one, first)


@alg('native:singlesidedbuffer', 'Single sided buffer', 'Buffered')
def _one_side(a):
    s = a.source()
    far, n, mitre = a.each('DISTANCE', s), a.asInt('SEGMENTS'), a.asDouble('MITER_LIMIT')
    side, join = Qgis.BufferSide(a.asEnum('SIDE')), Qgis.JoinStyle(a.asEnum('JOIN_STYLE') + 1)
    _shape(a, lambda g, f: g.singleSidedBuffer(far(f), n, side, join, mitre), Kind.Polygon)


@alg('native:offsetline', 'Offset lines', 'Offset')
def _offset(a):
    s = a.source()
    far, n, join, mitre = a.each('DISTANCE', s), a.asInt('SEGMENTS'), Qgis.JoinStyle(a.asEnum('JOIN_STYLE') + 1), a.asDouble('MITER_LIMIT')
    _shape(a, lambda g, f: g.offsetCurve(far(f), n, join, mitre))


@alg('native:mergelines', 'Merge lines', 'Merged')
def _merge_lines(a):
    _shape(a, lambda g, f: g.mergeLines() if g.isMultipart() else g, Kind.MultiLineString)


@alg('native:interpolatepoint', 'Interpolate point on line', 'Interpolated points')
def _interpolate(a):
    far = a.each('DISTANCE', a.source())
    _shape(a, lambda g, f: g.interpolate(far(f)), Kind.Point)


def _along(line, start, end):
    """The part of one line between two distances."""
    out, gone = [], 0.0
    for p, q in zip(line, line[1:]):
        d = math.hypot(q[0] - p[0], q[1] - p[1])
        at = lambda t: tuple(u + (v - u) * t for u, v in zip(p, q))  # noqa: E731, B023
        if d and gone + d >= start and gone <= end:
            if not out:
                out.append(at(max(0.0, (start - gone) / d)))
            here = at(min(1.0, (end - gone) / d))
            if here != out[-1]:
                out.append(here)
        gone += d
    return out


@alg('native:linesubstring', 'Line substring', 'Substring')
def _substring(a):
    s = a.source()
    start, end = a.each('START_DISTANCE', s), a.each('END_DISTANCE', s)

    def cut(g, f):
        if g.isMultipart():
            pts = [p for line in g._lines() for p in line]
        else:
            pts = g._lines()[0]
        got = _along(pts, max(start(f), 0), end(f))
        return QgsGeometry.fromPolyline([QgsPoint(*p) for p in got]) if len(got) > 1 else None

    _shape(a, cut)


@alg('native:polygonstolines', 'Polygons to lines', 'Lines')
def _to_lines(a):
    _shape(a, lambda g, f: _multi(g._boundary()), Kind.MultiLineString)


@alg('qgis:linestopolygons', 'Lines to polygons', 'Polygons')
def _to_polygons(a):
    def close(g, f):
        rings = []
        for line in g._lines():
            line = list(line)
            if line[0][:2] != line[-1][:2]:
                line.append(line[0])
            if len(line) > 3:
                rings.append([[QgsPointXY(p[0], p[1]) for p in line]])
        return QgsGeometry.fromMultiPolygonXY(rings) if rings else QgsGeometry.fromWkt('MultiPolygon EMPTY')

    _shape(a, close, Kind.MultiPolygon)


# Coordinate systems


@alg('native:reprojectlayer', 'Reproject layer', 'Reprojected')
def _reproject(a):
    s, crs = a.source(), a.asCrs('TARGET_CRS')
    ct = QgsCoordinateTransform(s.sourceCrs(), crs, a.c.transformContext())

    def move(g, f):
        g = QgsGeometry(g)
        g.transform(ct)
        return g

    _shape(a, move, crs=crs)


@alg('native:assignprojection', 'Assign projection', 'Assigned CRS')
def _assign(a):
    _shape(a, lambda g, f: g, crs=a.asCrs('CRS'))


# Overlay


def _together(run, source, crs):
    """The overlay's shapes with their index, in the input's CRS."""
    return _Index(source.getFeatures(_in(crs, source)))


def _same_kind(g, kind):
    """What is left of a cut that has the wanted kind of shape: points where areas only touch are dropped."""
    if _bare(g):
        return None
    if g.wkbType() % 1000 == 7:
        some = [p for p in g.asGeometryCollection() if p.type() == kind]
        g = QgsGeometry.collectGeometry(some) if some else None
    return g if g is not None and g.type() == kind and not g.isEmpty() else None


def _cut(run, source, over, keep):
    """`keep` True: what lies inside the overlay; False: what lies outside."""
    kind = QgsWkbTypes.geometryType(source.wkbType())
    out = run.sink(source.fields(), source.wkbType() if kind == 0 else QgsWkbTypes.multiType(source.wkbType()), source.sourceCrs())
    for f in run.rows(source):
        g = f.geometry()
        if _bare(g):
            if not keep:
                out.add(None, f.attributes())
            continue
        near = [o.geometry() for o in over.near(g.boundingBox()) if o.geometry().intersects(g)]
        if near:
            mask = QgsGeometry.unaryUnion(near) if len(near) > 1 else near[0]
            g = _same_kind(g.intersection(mask) if keep else g.difference(mask), kind)
        elif keep:
            continue
        if g is not None:
            out.add(g if kind == 0 and not g.isMultipart() else _multi(g), f.attributes())
        elif not keep and kind == 0:
            out.add(None, f.attributes())


@alg('native:clip', 'Clip', 'Clipped')
def _clip(a):
    s = a.source()
    _cut(a, s, _together(a, a.source('OVERLAY'), s.sourceCrs()), True)


@alg('native:difference', 'Difference', 'Difference')
def _difference(a):
    s = a.source()
    _cut(a, s, _together(a, a.source('OVERLAY'), s.sourceCrs()), False)


def _prefixed(run, first, second, name):
    prefix = run.p.get(name)
    return _p.QgsProcessingUtils.combineFields(first, second, prefix if isinstance(prefix, str) and prefix != 'NULL' else '')


def _shared(out, left, right, kind, use, use2):
    """Every pair's common ground."""
    for f in left:
        g = f.geometry()
        if _bare(g):
            continue
        for o in right.near(g.boundingBox()):
            if o.geometry().intersects(g):
                both = _same_kind(g.intersection(o.geometry()), kind)
                if both is not None:
                    out.add(_multi(both), _picked(f.attributes(), use) + _picked(o.attributes(), use2))


def _alone(out, features, over, kind, before, after):
    """What each feature has to itself."""
    for f in features:
        g = f.geometry()
        if not _bare(g):
            near = [o.geometry() for o in over.near(g.boundingBox()) if o.geometry().intersects(g)]
            if near:
                g = _same_kind(g.difference(QgsGeometry.unaryUnion(near)), kind)
                if g is None:
                    continue
            g = _multi(g)
        out.add(g, [NULL] * before + f.attributes() + [NULL] * after)


@alg('native:intersection', 'Intersection', 'Intersection')
def _intersection(a):
    s, o = a.source(), a.source('OVERLAY')
    use, use2 = _some(a, 'INPUT_FIELDS', s.fields()), _some(a, 'OVERLAY_FIELDS', o.fields())
    pick = _p.QgsProcessingUtils.indicesToFields
    kind = QgsWkbTypes.geometryType(s.wkbType())
    out = a.sink(_prefixed(a, pick(use, s.fields()), pick(use2, o.fields()), 'OVERLAY_FIELDS_PREFIX'), QgsWkbTypes.multiType(s.wkbType()), s.sourceCrs())
    _shared(out, a.rows(s), _together(a, o, s.sourceCrs()), kind, use, use2)


def _both(a, common):
    s, o = a.source(), a.source('OVERLAY')
    kind, crs, n, m = QgsWkbTypes.geometryType(s.wkbType()), s.sourceCrs(), len(s.fields()), len(o.fields())
    out = a.sink(_prefixed(a, s.fields(), o.fields(), 'OVERLAY_FIELDS_PREFIX'), QgsWkbTypes.multiType(s.wkbType()), crs)
    left, right = list(s.getFeatures()), list(o.getFeatures(_in(crs, o)))
    here, there = _Index(left), _Index(right)
    if common:
        _shared(out, left, there, kind, range(n), range(m))
    _alone(out, left, there, kind, 0, m)
    _alone(out, right, here, kind, n, 0)


@alg('native:symmetricaldifference', 'Symmetrical difference', 'Symmetrical difference')
def _neither(a):
    _both(a, False)


@alg('native:union', 'Union', 'Union')
def _union(a):
    if a.source('OVERLAY', True) is not None:
        return _both(a, True)
    # One layer: where its shapes overlap, each piece once for every feature that covers it
    s = a.source()
    kind = QgsWkbTypes.geometryType(s.wkbType())
    out = a.sink(s.fields(), QgsWkbTypes.multiType(s.wkbType()), s.sourceCrs())
    rows = []  # (shape, the features that cover it)
    tree = {}
    for f in a.rows(s):
        g = f.geometry()
        if _bare(g):
            out.add(None, f.attributes())
            continue
        rest = QgsGeometry(g)
        for i in range(len(rows)):
            shape, who = rows[i]
            if shape is None or not tree[i].intersects(rest.boundingBox() if not _bare(rest) else QgsRectangle()):
                continue
            both = _same_kind(rest.intersection(shape), kind) if not _bare(rest) else None
            if both is None:
                continue
            left = _same_kind(shape.difference(both), kind)
            rows[i] = (left if left is None else _multi(left), who)
            rows.append((_multi(both), who + [f.attributes()]))
            tree[len(rows) - 1] = both.boundingBox()
            rest = _same_kind(rest.difference(both), kind)
            if rest is None:
                break
            rest = _multi(rest)
        if rest is not None:
            rows.append((rest, [f.attributes()]))
            tree[len(rows) - 1] = rest.boundingBox()
    for shape, who in rows:
        if shape is not None:
            for attributes in who:
                out.add(shape, attributes)


@alg('native:splitwithlines', 'Split with lines', 'Split')
def _split(a):
    s, lines = a.source(), a.source('LINES')
    same = a.p.get('INPUT') == a.p.get('LINES')
    kind = QgsWkbTypes.geometryType(s.wkbType())
    out = a.sink(s.fields(), QgsWkbTypes.multiType(s.wkbType()), s.sourceCrs())
    index = _Index(lines.getFeatures(_in(s.sourceCrs(), lines)))
    for f in a.rows(s):
        g = f.geometry()
        if _bare(g):
            out.add(g, f.attributes())
            continue
        cuts = [o.geometry() for o in index.near(g.boundingBox()) if not (same and o.id() == f.id()) and o.geometry().intersects(g)]
        for part in _parts(g):
            here = [c for c in cuts if c.intersects(part)]
            for piece in _pieces(part, here, kind) if here else [part]:
                out.add(piece, f.attributes())


def _pieces(g, cuts, kind):
    if kind == 2:
        edges = QgsGeometry.unaryUnion([g._boundary(), *(c._boundary() if c.type() == 2 else c for c in cuts)])
        return [p for p in _polygons(edges) if g.contains(p.pointOnSurface())] or [g]
    line = g._lines()[0]
    marks = set()
    for c in cuts:
        for p in _points_of(g.intersection(c)):
            marks.add(round(g.lineLocatePoint(QgsGeometry.fromPointXY(p)), 9))
    # A line that crosses itself is only cut by others, and at each passage
    far = g.length()
    marks = [m for m in sorted(marks) if 1e-9 < m < far - 1e-9]
    ends = [0.0, *marks, far]
    made = [_along(line, x, y) for x, y in zip(ends, ends[1:])]
    return [QgsGeometry.fromPolyline([QgsPoint(*p) for p in m]) for m in made if len(m) > 1]


def _polygons(edges):
    return [p for p in QgsGeometry.polygonize([edges]).asGeometryCollection() if p.type() == 2]


def _points_of(g):
    """The points where two lines meet: the ends where they run together."""
    out = []
    for p in g.asGeometryCollection() if g.isMultipart() else [g]:
        if p.isNull() or p.isEmpty():
            continue
        if p.type() == 0:
            out.append(p.asPoint())
        elif p.type() == 1:
            line = p.asPolyline()
            out += [line[0], line[-1]]
    return out


@alg('native:lineintersections', 'Line intersections', 'Intersections')
def _crossings(a):
    s, o = a.source(), a.source('INTERSECT')
    use, use2 = _some(a, 'INPUT_FIELDS', s.fields()), _some(a, 'INTERSECT_FIELDS', o.fields())
    pick = _p.QgsProcessingUtils.indicesToFields
    same = a.p.get('INPUT') == a.p.get('INTERSECT')
    out = a.sink(_prefixed(a, pick(use, s.fields()), pick(use2, o.fields()), 'INTERSECT_FIELDS_PREFIX'), Kind.Point, s.sourceCrs())
    index = _Index(o.getFeatures(_in(s.sourceCrs(), o)))
    for f in a.rows(s):
        g = f.geometry()
        for other in index.near(g.boundingBox()) if not _bare(g) else ():
            if same and other.id() == f.id():
                continue
            if g.intersects(other.geometry()):
                for p in _points_of(g.intersection(other.geometry())):
                    out.add(QgsGeometry.fromPointXY(p), _picked(f.attributes(), use) + _picked(other.attributes(), use2))


# Putting features together


def _grouped(run, join, whole_kind, name='FIELD'):
    s = run.source()
    at = [i for i in (s.fields().lookupField(n) for n in run.asFields(name)) if i >= 0]
    out = run.sink(s.fields(), whole_kind(s.wkbType()), s.sourceCrs())
    groups = {}
    for f in run.rows(s):
        first, shapes = groups.setdefault(tuple(_key(f.attributes()[i]) for i in at), (f.attributes(), []))
        if not _bare(f.geometry()):
            shapes.append(f.geometry())
    for first, shapes in groups.values():
        for g in join(shapes) if shapes else [None]:
            out.add(g, first)


@alg('native:collect', 'Collect geometries', 'Collected')
def _collect(a):
    _grouped(a, lambda gs: [_multi(QgsGeometry.collectGeometry(gs))], QgsWkbTypes.multiType)


@alg('native:dissolve', 'Dissolve', 'Dissolved')
def _dissolve(a):
    apart = a.asBool('SEPARATE_DISJOINT')

    def join(gs):
        g = _multi(QgsGeometry.unaryUnion(gs))
        return [_multi(p) for p in _parts(g)] if apart else [g]

    _grouped(a, join, QgsWkbTypes.multiType)


@alg('native:aggregate', 'Aggregate', 'Aggregated')
def _aggregate(a):
    s = a.source()
    group = a.asExpression('GROUP_BY').strip()
    wanted = a.p.get('AGGREGATES') or []
    out = a.sink([(w['name'], QMetaType.Type(int(w['type'])), int(w.get('length') or 0), int(w.get('precision') or 0)) for w in wanted],
                 QgsWkbTypes.multiType(s.wkbType()), s.sourceCrs())
    key = a.compiled(group, s) if group and group.upper() != 'NULL' else lambda f: None
    groups = {}
    for f in a.rows(s):
        k = key(f)
        groups.setdefault(tuple(map(_key, k)) if isinstance(k, (list, tuple)) else _key(k), []).append(f)
    values = [a.compiled(w['input'], s) for w in wanted]
    numeric = [_numeric(w['input'], s.fields()) for w in wanted]
    for rows in groups.values():
        shapes = [f.geometry() for f in rows if not _bare(f.geometry())]
        got = []
        for w, value, number in zip(wanted, values, numeric):
            how = w['aggregate']
            if how in ('concatenate', 'concatenate_unique') and number:
                raise QgsProcessingException(f'Evaluation error in expression "{how}({w["input"]}, {group}, TRUE, \'{w.get("delimiter", ",")}\')": Could not '
                                             f'calculate aggregate for: {w["input"].strip(chr(34))} (Cannot calculate {how} on numeric fields)')
            vs = [value(f) for f in rows]
            if how in ('first_value', 'last_value'):
                got.append(vs[0 if how == 'first_value' else -1])
                continue
            got.append(_total(how, vs, w.get('delimiter', ',')))
        out.add(_multi(QgsGeometry.unaryUnion(shapes)) if shapes else None, got)


def _numeric(text, fields):
    i = fields.lookupField(text.strip().strip('"'))
    return i >= 0 and fields.at(i).isNumeric()


@alg('native:mergevectorlayers', 'Merge vector layers', 'Merged')
def _merge(a):
    layers = [x for x in a.asLayerList('LAYERS') if isinstance(x, QgsVectorLayer)]
    if not layers:
        raise QgsProcessingException('No layers were given to merge')
    crs = a.asCrs('CRS')
    crs = crs if crs.isValid() else next((x.crs() for x in layers if x.isSpatial()), QgsCoordinateReferenceSystem())
    kinds = [x.wkbType() for x in layers if x.isSpatial()]
    if len({QgsWkbTypes.geometryType(k) for k in kinds}) > 1:
        raise QgsProcessingException(f'All layers must have same geometry type! Encountered a {QgsWkbTypes.geometryDisplayString(QgsWkbTypes.geometryType(kinds[1]))} '
                                     f'layer when expecting a {QgsWkbTypes.geometryDisplayString(QgsWkbTypes.geometryType(kinds[0]))} layer.')
    kind = kinds[0] if kinds else Kind.NoGeometry
    if any(QgsWkbTypes.isMultiType(k) for k in kinds):
        kind = QgsWkbTypes.multiType(kind)
    for on, add in ((QgsWkbTypes.hasZ, QgsWkbTypes.addZ), (QgsWkbTypes.hasM, QgsWkbTypes.addM)):
        if any(on(k) for k in kinds):
            kind = add(kind)
    fields, at = QgsFields(), {}
    for x in layers:
        for f in x.fields():
            k = f.name().lower()
            if k not in at:
                at[k] = len(fields)
                fields.append(QgsField(f))
            elif fields.at(at[k]).type() != f.type():
                old = fields.at(at[k])
                numbers = {int(old.type()), int(f.type())} <= {2, 4, 6}
                fields[at[k]] = QgsField(old.name(), QMetaType.Type(max(int(old.type()), int(f.type())) if numbers else 10))
                a.f.pushWarning(f'{f.name()} field in layer {x.name()} has a different data type than the other layers')
    sources = a.asBool('ADD_SOURCE_FIELDS')
    if sources:
        for n in ('layer', 'path'):
            if n not in at:
                at[n] = len(fields)
                fields.append(QgsField(n, TEXT))
    out = a.sink(fields, kind, crs)
    for x in layers:
        ct = QgsCoordinateTransform(x.crs(), crs, a.c.transformContext())
        names = [at[f.name().lower()] for f in x.fields()]
        for f in x.getFeatures():
            row = [NULL] * len(fields)
            for i, v in zip(names, f.attributes()):
                row[i] = v if v == NULL or v is None else fields.at(i).convertCompatible(v)
            if sources:
                for n, v in (('layer', x.name()), ('path', x.source())):
                    if n not in {q.name().lower() for q in x.fields()}:
                        row[at[n]] = v
            g = QgsGeometry(f.geometry())
            if not _none(g):
                g.transform(ct)
                g = _multi(g) if QgsWkbTypes.isMultiType(kind) else g
            out.add(g, row)


# Picking features


def _sorted_out(run, fits, name='OUTPUT', other='FAIL_OUTPUT', flags=2):
    s = run.source()
    yes, no = run.sink(s.fields(), s.wkbType(), s.sourceCrs(), name), run.sink(s.fields(), s.wkbType(), s.sourceCrs(), other) if run._d(other) else None
    for f in run.rows(s, None, flags):
        to = yes if fits(f) else no
        if to is not None:
            to.add(f.geometry(), f.attributes())


@alg('native:extractbyexpression', 'Extract by expression', 'Matching features', FAIL_OUTPUT='Non-matching')
def _extract(a):
    x = a.expression('EXPRESSION', a.source())
    _sorted_out(a, lambda f: _true(x(f)))


def _true(v):
    return v is not None and v != NULL and bool(v) and v not in ('0', 'false')


@alg('native:extractbyattribute', 'Extract by attribute', 'Extracted (attribute)', FAIL_OUTPUT='Extracted (non-matching)')
def _by_attribute(a):
    s = a.source()
    name, how, v = a.asString('FIELD'), a.asEnum('OPERATOR'), a.asString('VALUE')
    i = s.fields().lookupField(name)
    if i < 0:
        raise QgsProcessingException(f'Field \'{name}\' was not found in INPUT source')
    kind = s.fields().at(i)
    if how in (6, 7, 10) and kind.type() != TEXT:
        raise QgsProcessingException(f'Operator \'{("begins with", "contains", "", "", "does not contain")[how - 6]}\' can be used only with string fields.')
    col = QgsExpression.quotedColumnRef(name)
    esc = v.replace("'", "''")
    value = QgsExpression.quotedValue(v) if not kind.isNumeric() else v
    text = f'{col} {("=", "<>", ">", ">=", "<", "<=")[how]} {value}' if how < 6 else {
        6: f"{col} LIKE '{esc}%'", 7: f"{col} LIKE '%{esc}%'", 8: f'{col} IS NULL', 9: f'{col} IS NOT NULL', 10: f"{col} NOT LIKE '%{esc}%'"}[how]
    x = a.compiled(text, s)
    _sorted_out(a, lambda f: _true(x(f)))


@alg('native:extractbyextent', 'Extract/clip by extent', 'Extracted')
def _by_extent(a):
    s = a.source()
    box, cut = a.asExtent('EXTENT', s.sourceCrs()), a.asBool('CLIP')
    kind = QgsWkbTypes.geometryType(s.wkbType())
    out = a.sink(s.fields(), QgsWkbTypes.multiType(s.wkbType()) if cut and kind else s.wkbType(), s.sourceCrs())
    frame = QgsGeometry.fromRect(box)
    for f in a.rows(s):
        g = f.geometry()
        if _bare(g) or not g.boundingBox().intersects(box) or not g.intersects(frame):
            continue
        if cut:
            g = _same_kind(g.intersection(frame), kind)
            if g is None:
                continue
            g = _multi(g) if kind else g
        out.add(g, f.attributes())


# The order of the choice "Where the features"
_PLACED = ('intersects', 'contains', 'disjoint', 'equals', 'touches', 'overlaps', 'within', 'crosses')
_JOINED = ('intersects', 'contains', 'equals', 'touches', 'overlaps', 'within', 'crosses')


def _is(how, g, o):
    return getattr(g, {'equals': 'isGeosEqual'}.get(how, how))(o)


def _located(a, source):
    hows = [_PLACED[i] for i in a.asEnums('PREDICATE')]
    o = a.source('INTERSECT')
    index = _Index(o.getFeatures(_in(source.sourceCrs(), o)))

    def fits(f):
        g = f.geometry()
        if _bare(g):
            return 'disjoint' in hows
        near = [n.geometry() for n in index.near(g.boundingBox())]
        return any(not any(g.intersects(n) for n in near) if how == 'disjoint' else any(_is(how, g, n) for n in near) for how in hows)

    return fits


@alg('native:extractbylocation', 'Extract by location', 'Extracted (location)')
def _by_location(a):
    fits = _located(a, a.source())
    _sorted_out(a, fits, flags=0)


@alg('native:selectbylocation', 'Select by location')
def _select_there(a):
    lay, s = a.asVectorLayer('INPUT'), a.source()
    fits = _located(a, s)
    lay.selectByIds([f.id() for f in a.rows(s) if fits(f)], Qgis.SelectBehavior(a.asEnum('METHOD')))


@alg('qgis:selectbyexpression', 'Select by expression')
def _select(a):
    lay = a.asVectorLayer('INPUT')
    text = a.asExpression('EXPRESSION')
    e = QgsExpression(text)
    if e.hasParserError():
        raise QgsProcessingException(e.parserErrorString())
    lay.selectByExpression(text, Qgis.SelectBehavior(a.asEnum('METHOD')))
    a.got['OUTPUT'] = a.p['INPUT']


@alg('native:removenullgeometries', 'Remove null geometries', 'Non null geometries', NULL_OUTPUT='Null geometries')
def _no_null(a):
    s, empty = a.source(), a.asBool('REMOVE_EMPTY')
    yes, no = a.sink(s.fields(), s.wkbType(), s.sourceCrs()), a.sink(s.fields(), Kind.NoGeometry, QgsCoordinateReferenceSystem(), 'NULL_OUTPUT')
    for f in a.rows(s, None, 2):
        g = f.geometry()
        if _none(g) or empty and g.isEmpty():
            if no is not None:
                no.add(None, f.attributes())
        else:
            yes.add(g, f.attributes())


@alg('native:deleteduplicategeometries', 'Delete duplicate geometries', 'Cleaned')
def _no_twins(a):
    s = a.source()
    out, tree, kept, count = a.sink(s.fields(), s.wkbType(), s.sourceCrs()), QgsSpatialIndex(), {}, 0
    for i, f in enumerate(a.rows(s, None, 2)):
        g = f.geometry()
        if not _bare(g):
            if any(kept[k].isGeosEqual(g) for k in tree.intersects(g.boundingBox())):
                count += 1
                continue
            kept[i] = g
            tree.addFeature(i, g.boundingBox())
        out.add(g, f.attributes())
    a.got.update(RETAINED_COUNT=i + 1 - count if s.featureCount() else 0, DUPLICATE_COUNT=count)


@alg('native:randomextract', 'Random extract', 'Extracted (random)')
def _at_random(a):
    s = a.source()
    rows, n = list(s.getFeatures(None, 2)), a.asInt('NUMBER')
    n = n if a.asEnum('METHOD') == 0 else math.ceil(len(rows) * n / 100)
    if n > len(rows):
        raise QgsProcessingException('Selected number is greater than feature count. Choose a lower value and try again.')
    out = a.sink(s.fields(), s.wkbType(), s.sourceCrs())
    for i in sorted(random.sample(range(len(rows)), n)):
        out.add(rows[i].geometry(), rows[i].attributes())


@alg('native:saveselectedfeatures', 'Extract selected features', 'Selected features')
def _save_selected(a):
    lay = a.asVectorLayer('INPUT')
    out = a.sink(lay.fields(), lay.wkbType(), lay.crs())
    for f in lay.getSelectedFeatures():
        out.add(f.geometry(), f.attributes())


@alg('native:orderbyexpression', 'Order by expression', 'Ordered')
def _order(a):
    s = a.source()
    q = QgsFeatureRequest()
    q.addOrderBy(a.asExpression('EXPRESSION'), a.asBool('ASCENDING'), a.asBool('NULLS_FIRST'))
    out = a.sink(s.fields(), s.wkbType(), s.sourceCrs())
    for f in a.rows(s, q, 2):
        out.add(f.geometry(), f.attributes())


# Fields


@alg('native:fieldcalculator', 'Field calculator', 'Calculated')
def _calculate(a):
    s = a.source()
    name, fields = a.asString('FIELD_NAME'), QgsFields(s.fields())
    at = fields.lookupField(name)
    field = QgsField(name, KINDS[a.asEnum('FIELD_TYPE')], '', a.asInt('FIELD_LENGTH'), a.asInt('FIELD_PRECISION'))
    if at < 0:
        fields.append(field)
        at = len(fields) - 1
    x, out, n = a.expression('FORMULA', s), a.sink(fields, s.wkbType(), s.sourceCrs()), 0
    for f in a.rows(s, None, 2):
        n += 1
        row = f.attributes()
        v = x(f, n)
        row[at:at + 1] = [v]
        out.add(f.geometry(), row)


@alg('native:refactorfields', 'Refactor fields', 'Refactored')
def _refactor(a):
    s, want = a.source(), a.p.get('FIELDS_MAPPING') or []
    fields = _fields([(w['name'], QMetaType.Type(int(w.get('type') or 10)), int(w.get('length') or 0), int(w.get('precision') or 0)) for w in want])
    make, out = [a.compiled(w['expression'], s) if w.get('expression') else lambda f, n: NULL for w in want], a.sink(fields, s.wkbType(), s.sourceCrs())
    for n, f in enumerate(a.rows(s, None, 2), 1):
        got = [m(f, n) for m in make]
        out.add(f.geometry(), [v if v is None or v == NULL else fields.at(i).convertCompatible(v) for i, v in enumerate(got)])


@alg('native:addfieldtoattributestable', 'Add field to attributes table', 'Added')
def _add_field(a):
    s = a.source()
    field = QgsField(a.asString('FIELD_NAME'), KINDS[a.asEnum('FIELD_TYPE')], '', a.asInt('FIELD_LENGTH'), a.asInt('FIELD_PRECISION'), a.asString('FIELD_COMMENT'))
    field.setAlias(a.asString('FIELD_ALIAS'))
    out = a.sink(_more(s.fields(), field), s.wkbType(), s.sourceCrs())
    for f in a.rows(s, None, 2):
        out.add(f.geometry(), f.attributes() + [NULL])


def _keep(a, use):
    s = a.source()
    at = use(s.fields())
    out = a.sink(_p.QgsProcessingUtils.indicesToFields(at, s.fields()), s.wkbType(), s.sourceCrs())
    for f in a.rows(s, None, 2):
        out.add(f.geometry(), _picked(f.attributes(), at))


@alg('native:deletecolumn', 'Drop field(s)', 'Remaining fields')
def _drop_fields(a):
    gone = {n.lower() for n in a.asFields('COLUMN')}
    _keep(a, lambda fs: [i for i, f in enumerate(fs) if f.name().lower() not in gone])


@alg('native:retainfields', 'Retain fields', 'Retained fields')
def _keep_fields(a):
    wanted = {n.lower() for n in a.asFields('FIELDS')}
    _keep(a, lambda fs: [i for i, f in enumerate(fs) if f.name().lower() in wanted])


@alg('native:renametablefield', 'Rename field', 'Renamed')
def _rename(a):
    s, old, new = a.source(), a.asString('FIELD'), a.asString('NEW_NAME')
    fields = QgsFields(s.fields())
    i = fields.lookupField(old)
    if i < 0:
        raise QgsProcessingException(f'Invalid field name {old}')
    if fields.lookupField(new) >= 0:
        raise QgsProcessingException(f'A field already exists with the name {new}')
    f = QgsField(fields.at(i))
    f.setName(new)
    fields[i] = f
    out = a.sink(fields, s.wkbType(), s.sourceCrs())
    for f in a.rows(s, None, 2):
        out.add(f.geometry(), f.attributes())


@alg('native:addautoincrementalfield', 'Add autoincremental field', 'Incremented')
def _count_up(a):
    s, name = a.source(), a.asString('FIELD_NAME')
    if s.fields().lookupField(name) >= 0:
        raise QgsProcessingException('There were errors executing the algorithm.')
    start, wrap, by = a.asInt('START'), a.asInt('MODULUS'), a.asExpression('SORT_EXPRESSION')
    group = [s.fields().lookupField(n) for n in a.asFields('GROUP_FIELDS') if n]
    q = QgsFeatureRequest()
    if by:
        q.addOrderBy(by, a.asBool('SORT_ASCENDING'), a.asBool('SORT_NULLS_FIRST'))
    out, at = a.sink(_more(s.fields(), (name, LONG)), s.wkbType(), s.sourceCrs()), {}
    for f in a.rows(s, q, 2):
        k = tuple(_key(f.attributes()[i]) for i in group)
        n = at.get(k, start)
        at[k] = n + 1 if not wrap or n + 1 < wrap else start
        out.add(f.geometry(), f.attributes() + [n])


@alg('native:addxyfields', 'Add X/Y fields to layer', 'Added fields')
def _add_xy(a):
    s, prefix = a.source(), a.asString('PREFIX')
    ct = QgsCoordinateTransform(s.sourceCrs(), a.asCrs('CRS'), a.c.transformContext())
    out = a.sink(_more(s.fields(), (prefix + 'x', REAL, 20, 10), (prefix + 'y', REAL, 20, 10)), s.wkbType(), s.sourceCrs())
    for f in a.rows(s, None, 2):
        got = [NULL, NULL]
        if not _bare(f.geometry()):
            p = ct.transform(f.geometry().asPoint())
            got = [p.x(), p.y()]
        out.add(f.geometry(), f.attributes() + got)


@alg('native:exportaddgeometrycolumns', 'Add geometry attributes', 'Added geometry info')
def _add_shape(a):
    s, how = a.source(), a.asEnum('METHOD')
    kind, many = QgsWkbTypes.geometryType(s.wkbType()), QgsWkbTypes.isMultiType(s.wkbType())
    z, m = QgsWkbTypes.hasZ(s.wkbType()), QgsWkbTypes.hasM(s.wkbType())
    names = {0: ['numparts'] if many else ['xcoord', 'ycoord', *(['zcoord'] if z else []), *(['mvalue'] if m else [])],
             1: ['length', *([] if many else ['straightdis', 'sinuosity'])], 2: ['area', 'perimeter']}[int(kind)]
    out = a.sink(_more(s.fields(), *((n, INT if n == 'numparts' else REAL) for n in names)), s.wkbType(), s.sourceCrs())
    project = a.c.project() or QgsProject.instance()
    ct = QgsCoordinateTransform(s.sourceCrs(), project.crs(), a.c.transformContext()) if how == 1 else None
    d = QgsDistanceArea()
    if how == 2:
        d = _measure(s.sourceCrs(), a.c)
    for f in a.rows(s, None, 2):
        g, got = f.geometry(), [NULL] * len(names)
        if not _bare(g):
            if ct:
                g = QgsGeometry(g)
                g.transform(ct)
            if kind == 2:
                got = [d.measureArea(g), d.measurePerimeter(g)]
            elif kind == 1:
                got[0] = d.measureLength(g)
                if not many:
                    line = g.asPolyline()
                    got[1] = d.measureLine(line[0], line[-1])
                    got[2] = got[0] / got[1] if got[1] else NULL
            elif many:
                got = [len(_parts(g))]
            else:
                p = next(iter(g.vertices()))
                got = [p.x(), p.y(), *([p.z()] if z else []), *([p.m()] if m else [])]
        out.add(f.geometry(), f.attributes() + got)


# Joins


@alg('native:joinattributestable', 'Join attributes by field value', 'Joined layer', NON_MATCHING='Unjoinable features from first layer')
def _join_table(a):
    s, o = a.source(), a.source('INPUT_2')
    i, j = s.fields().lookupField(a.asString('FIELD')), o.fields().lookupField(a.asString('FIELD_2'))
    if i < 0 or j < 0:
        raise QgsProcessingException(f'Invalid field name {a.asString("FIELD" if i < 0 else "FIELD_2")}')
    use, first = _some(a, 'FIELDS_TO_COPY', o.fields()), a.asEnum('METHOD') == 1
    at = {}
    for f in o.getFeatures(None, 2):
        v = f.attributes()
        if _key(v[j]) is not None:
            at.setdefault(str(v[j]), []).append(_picked(v, use))

    _joined(a, s, o, use, lambda f: [] if _key(f.attributes()[i]) is None else (at.get(str(f.attributes()[i]), [])[:1] if first else
                                                                                at.get(str(f.attributes()[i]), [])[::-1]), True)


def _joined(a, s, o, use, matches, count_both, extra=()):
    drop = a.asBool('DISCARD_NONMATCHING')
    pick = _p.QgsProcessingUtils.indicesToFields(use, o.fields()) if o is not None else QgsFields()
    fields = _p.QgsProcessingUtils.combineFields(s.fields(), pick, a.asString('PREFIX'))
    fields = _more(fields, *extra) if extra else fields
    out, no = a.sink(fields, s.wkbType(), s.sourceCrs()), a.sink(s.fields(), s.wkbType(), s.sourceCrs(), 'NON_MATCHING')
    n = missed = 0
    for f in a.rows(s, None, 2):
        got = matches(f)
        for row in got:
            out.add(f.geometry(), f.attributes() + row)
        if got:
            n += 1
            continue
        missed += 1
        if not drop:
            out.add(f.geometry(), f.attributes() + [NULL] * (len(fields) - len(s.fields())))
        if no is not None:
            no.add(f.geometry(), f.attributes())
    a.got['JOINED_COUNT'] = n
    if count_both:
        a.got['UNJOINABLE_COUNT'] = missed


@alg('native:joinattributesbylocation', 'Join attributes by location', 'Joined layer', NON_MATCHING='Unjoinable features from first layer')
def _join_there(a):
    s, o = a.source(), a.source('JOIN')
    hows, use, how = [_JOINED[i] for i in a.asEnums('PREDICATE')], _some(a, 'JOIN_FIELDS', o.fields()), a.asEnum('METHOD')
    index, count = _Index(o.getFeatures(_in(s.sourceCrs(), o))), [0]

    def matches(f):
        g = f.geometry()
        if _bare(g):
            return []
        got = [n for n in index.near(g.boundingBox()) if any(_is(k, g, n.geometry()) for k in hows)]
        if how == 1:
            got = got[:1]
        elif how == 2 and len(got) > 1:
            def shared(n):
                both = g.intersection(n.geometry())
                return both.area() or both.length()

            got = [max(got, key=shared)]
        count[0] += len(got)
        return [_picked(n.attributes(), use) for n in got]

    _joined(a, s, o, use, matches, False)
    if how == 0 and o.featureCount() < s.featureCount():
        a.got['JOINED_COUNT'] = count[0]  # QGIS counts the pairs when it goes through the other layer


_SUMS = (('count', LONG), ('unique', LONG), ('min', REAL), ('max', REAL), ('range', REAL), ('sum', REAL), ('mean', REAL), ('median', REAL), ('stddev', REAL),
         ('minority', REAL), ('majority', REAL), ('q1', REAL), ('q3', REAL), ('iqr', REAL), ('empty', LONG), ('filled', LONG), ('min_length', INT),
         ('max_length', INT), ('mean_length', REAL))


def _figures(values, wanted, kind):
    """The figures of a column, by the names of `_SUMS`."""
    here = [v for v in values if _key(v) is not None]
    if kind == 'number':
        st = QgsStatisticalSummary()
        st.calculate([float(v) for v in here])
        get = dict(count=st.count, unique=st.variety, min=st.min, max=st.max, range=st.range, sum=st.sum, mean=st.mean, median=st.median, stddev=st.stDev,
                   minority=st.minority, majority=st.majority, q1=st.firstQuartile, q3=st.thirdQuartile, iqr=st.interQuartileRange)
        return [NULL if not here and k not in ('count', 'unique') else get[k]() for k in wanted]
    texts = [str(v) for v in here]
    votes = {t: texts.count(t) for t in set(texts)}
    longest = [len(t) for t in texts]
    get = dict(count=len(here), unique=len(votes), empty=len(values) - len(here), filled=len(here), min=min(texts, default=NULL), max=max(texts, default=NULL),
               minority=min(votes, key=lambda t: (votes[t], t), default=NULL), majority=max(sorted(votes), key=lambda t: votes[t], default=NULL),
               min_length=min(longest, default=NULL), max_length=max(longest, default=NULL), mean_length=sum(longest) / len(longest) if longest else NULL)
    return [get[k] for k in wanted]


@alg('native:joinbylocationsummary', 'Join attributes by location (summary)', 'Joined layer')
def _join_figures(a):
    s, o = a.source(), a.source('JOIN')
    hows, use = [_JOINED[i] for i in a.asEnums('PREDICATE')], _some(a, 'JOIN_FIELDS', o.fields())
    chosen = [_SUMS[i][0] for i in a.asEnums('SUMMARIES')] or [n for n, _ in _SUMS]
    numbers = ('count', 'unique', 'min', 'max', 'range', 'sum', 'mean', 'median', 'stddev', 'minority', 'majority', 'q1', 'q3', 'iqr')
    texts = ('count', 'unique', 'empty', 'filled', 'min', 'max', 'min_length', 'max_length', 'mean_length')
    times = ('count', 'unique', 'empty', 'filled', 'min', 'max')
    kinds, extra = dict(_SUMS), []
    plan = []
    for i in use:
        f = o.fields().at(i)
        kind, names = ('number', numbers) if f.isNumeric() else ('time', times) if int(f.type()) in (14, 15, 16) else ('text', texts)
        names = [n for n in names if n in chosen]
        plan.append((i, kind, names))
        for n in names:
            t = kinds[n]
            whole = t in (INT, LONG)
            if kind != 'number' and n in ('min', 'max', 'minority', 'majority'):
                extra.append((f'{f.name()}_{n}', f.type(), f.length(), f.precision()))
            else:
                extra.append((f'{f.name()}_{n}', t) if whole else (f'{f.name()}_{n}', t, 20, 6))
    out = a.sink(_more(s.fields(), *extra), s.wkbType(), s.sourceCrs())
    index, drop = _Index(o.getFeatures(_in(s.sourceCrs(), o))), a.asBool('DISCARD_NONMATCHING')
    for f in a.rows(s, None, 2):
        g = f.geometry()
        got = [] if _bare(g) else [n for n in index.near(g.boundingBox()) if any(_is(k, g, n.geometry()) for k in hows)]
        if not got and drop:
            continue
        row = []
        for i, kind, names in plan:
            row += _figures([n.attributes()[i] for n in got], names, kind)
        out.add(g, f.attributes() + row)


def _nearest(index, g, count, limit):
    """The `count` nearest features (more where some are as near as the last)."""
    if _bare(g) or not index.rows:
        return []
    box, n, far = g.boundingBox(), len(index.rows), None
    k = min(max(count * 4, 16), n)
    while True:
        some = index.tree.nearestNeighbor(g, k) if k < n else list(index.rows)
        got = sorted(((g.distance(index.rows[i].geometry()), i) for i in some), key=lambda t: t[0])
        # The tree goes by boxes, so a nearer shape can hide behind a farther box
        if k >= n:
            break
        far = max(_gap(box, index.rows[i].geometry().boundingBox()) for i in some)
        if len(got) >= count and got[count - 1][0] <= far:
            break
        k = min(k * 4, n)
    got = [t for t in got if limit is None or t[0] <= limit]
    if len(got) > count:
        last = got[count - 1][0]
        got = [t for t in got if t[0] <= last]
    return [(d, index.rows[i]) for d, i in got]


def _gap(a, b):
    return math.hypot(max(a.xMinimum() - b.xMaximum(), b.xMinimum() - a.xMaximum(), 0), max(a.yMinimum() - b.yMaximum(), b.yMinimum() - a.yMaximum(), 0))


@alg('native:joinbynearest', 'Join attributes by nearest', 'Joined layer', NON_MATCHING='Unjoinable features from first layer')
def _join_near(a):
    s, o = a.source(), a.source('INPUT_2')
    use, n = _some(a, 'FIELDS_TO_COPY', o.fields()), a.asInt('NEIGHBORS')
    limit = a.p.get('MAX_DISTANCE')
    limit = a.asDouble('MAX_DISTANCE') if _key(limit) not in (None, '') else None
    same = a.p.get('INPUT') == a.p.get('INPUT_2')
    index = _Index(o.getFeatures(_in(s.sourceCrs(), o)))

    def matches(f):
        g, out = f.geometry(), []
        found = [t for t in _nearest(index, g, n + same, limit) if not (same and t[1].id() == f.id())]
        for i, (d, near) in enumerate(found, 1):
            line = g.shortestLine(near.geometry()).asPolyline()
            out.append(_picked(near.attributes(), use) + [i, d, line[0].x(), line[0].y(), line[-1].x(), line[-1].y()])
        return out

    _joined(a, s, o, use, matches, True, [('n', INT), *((k, REAL) for k in ('distance', 'feature_x', 'feature_y', 'nearest_x', 'nearest_y'))])


@alg('native:countpointsinpolygon', 'Count points in polygon', 'Count')
def _count_points(a):
    s, o, name = a.source('POLYGONS'), a.source('POINTS'), a.asString('FIELD')
    weight, group = (o.fields().lookupField(a.asString(k)) if a.asString(k) else -1 for k in ('WEIGHT', 'CLASSFIELD'))
    fields = QgsFields(s.fields())
    at = fields.lookupField(name)
    if at < 0:
        fields.append(QgsField(name, REAL))
        at = len(fields) - 1
    out, index = a.sink(fields, s.wkbType(), s.sourceCrs()), _Index(o.getFeatures(_in(s.sourceCrs(), o)))
    for f in a.rows(s):
        g = f.geometry()
        inside = [] if _bare(g) else [n for n in index.near(g.boundingBox()) if g.contains(n.geometry())]
        if weight >= 0:
            total = sum(float(n.attributes()[weight]) for n in inside if _key(n.attributes()[weight]) is not None)
        else:
            total = len({_key(n.attributes()[group]) for n in inside}) if group >= 0 else len(inside)
        row = f.attributes() + [NULL] * (len(fields) - len(f.attributes()))
        row[at] = float(total)
        out.add(g, row)


@alg('native:hublines', 'Join by lines (hub lines)', 'Hub lines')
def _hubs(a):
    hubs, spokes = a.source('HUBS'), a.source('SPOKES')
    use, use2 = _some(a, 'HUB_FIELDS', hubs.fields()), _some(a, 'SPOKE_FIELDS', spokes.fields())
    i, j = hubs.fields().lookupField(a.asString('HUB_FIELD')), spokes.fields().lookupField(a.asString('SPOKE_FIELD'))
    pick = _p.QgsProcessingUtils.indicesToFields
    if a.asBool('GEODESIC'):
        _host.absent('Hub lines along geodesics')
    out, at = a.sink(_p.QgsProcessingUtils.combineFields(pick(use, hubs.fields()), pick(use2, spokes.fields())), Kind.LineString, hubs.sourceCrs()), {}
    for f in spokes.getFeatures(_in(hubs.sourceCrs(), spokes)):
        if not _bare(f.geometry()):
            at.setdefault(str(_key(f.attributes()[j])), []).append(f)
    centre = lambda g: g.asPoint() if g.type() == 0 and not g.isMultipart() else g.pointOnSurface().asPoint()  # noqa: E731
    for h in a.rows(hubs):
        for f in at.get(str(_key(h.attributes()[i])), ()) if not _bare(h.geometry()) else ():
            out.add(QgsGeometry.fromPolylineXY([centre(h.geometry()), centre(f.geometry())]), _picked(h.attributes(), use) + _picked(f.attributes(), use2))


def _hub_distance(a, lines):
    points, hubs = a.source(), a.source('HUBS')
    crs, i = points.sourceCrs(), hubs.fields().lookupField(a.asString('FIELD'))
    unit = {0: 1.0, 1: 3.280839895013123, 2: 0.0006213711922373339, 3: 0.001, 4: None}[a.asEnum('UNIT')]
    centres = [(f.geometry().boundingBox().center(), f.attributes()[i], f.geometry().boundingBox()) for f in hubs.getFeatures(_in(crs, hubs)) if not _bare(f.geometry())]
    out = a.sink(_more(points.fields(), ('HubName', TEXT), ('HubDist', REAL)), Kind.LineString if lines else Kind.Point, crs)
    d = _measure(crs, a.c)
    for f in a.rows(points):
        if _bare(f.geometry()):
            continue
        here = f.geometry().boundingBox().center()
        there, name, _ = min(centres, key=lambda c, box=f.geometry().boundingBox(): _gap(box, c[2]))
        far = d.measureLine(here, there)
        far = far if unit is None else far * QgsUnitTypes.fromUnitToUnitFactor(d.lengthUnits(), Qgis.DistanceUnit.Meters) * unit
        out.add(QgsGeometry.fromPolylineXY([here, there]) if lines else QgsGeometry.fromPointXY(here), f.attributes() + [str(name), far])


@alg('qgis:distancetonearesthubpoints', 'Distance to nearest hub (points)', 'Hub distance')
def _hub_points(a):
    _hub_distance(a, False)


@alg('qgis:distancetonearesthublinetohub', 'Distance to nearest hub (line to hub)', 'Hub distance')
def _hub_lines(a):
    _hub_distance(a, True)


# Making features


def _extent_fields(box):
    w, h, c = box.width(), box.height(), box.center()
    return [box.xMinimum(), box.yMinimum(), box.xMaximum(), box.yMaximum(), c.x(), c.y(), w * h, 2 * (w + h), h, w]


@alg('native:polygonfromlayerextent', 'Extract layer extent', 'Extent')
def _extent_of(a):
    lay = a.asLayer('INPUT')
    if lay is None:
        raise QgsProcessingException('Invalid input layer')
    box, n = lay.extent(), a.asDouble('ROUND_TO')
    if n > 0:
        box = QgsRectangle(math.floor(box.xMinimum() / n) * n, math.floor(box.yMinimum() / n) * n, math.ceil(box.xMaximum() / n) * n, math.ceil(box.yMaximum() / n) * n)
    out = a.sink([(k, REAL) for k in ('MINX', 'MINY', 'MAXX', 'MAXY', 'CNTX', 'CNTY', 'AREA', 'PERIM', 'HEIGHT', 'WIDTH')], Kind.Polygon, lay.crs())
    out.add(QgsGeometry.fromRect(box), _extent_fields(box))


@alg('native:extenttolayer', 'Create layer from extent', 'Extent')
def _extent_layer(a):
    crs = a.asExtentCrs('INPUT')
    a.sink([('id', INT)], Kind.Polygon, crs).add(a.asExtentGeometry('INPUT', crs), [1])


@alg('native:creategrid', 'Create grid', 'Grid')
def _grid(a):
    kind, crs = a.asEnum('TYPE'), a.asCrs('CRS')
    box = a.asExtent('EXTENT', crs)
    h, v, oh, ov = (a.asDouble(k) for k in ('HSPACING', 'VSPACING', 'HOVERLAY', 'VOVERLAY'))
    if h <= 0 or v <= 0:
        raise QgsProcessingException(f'Invalid grid spacing: {h}/{v}')
    if h <= oh or v <= ov:
        raise QgsProcessingException('Invalid overlay')
    if box.width() < h or box.height() < v:
        raise QgsProcessingException('Spacing is too large for the covered area')
    named = kind in (0, 2, 4)
    out = a.sink([('id', LONG), *((k, REAL) for k in ('left', 'top', 'right', 'bottom')), *([('row_index', LONG), ('col_index', LONG)] if named else [])],
                 (Kind.Point, Kind.LineString, Kind.Polygon, Kind.Polygon, Kind.Polygon)[kind], crs)
    x0, x1, y0, y1 = box.xMinimum(), box.xMaximum(), box.yMinimum(), box.yMaximum()
    n = 0

    def shape(points, frame, *at):
        nonlocal n
        n += 1
        g = QgsGeometry.fromPointXY(QgsPointXY(*points[0])) if len(points) == 1 else QgsGeometry.fromPolylineXY([QgsPointXY(*p) for p in points]) if len(
            points) == 2 else QgsGeometry.fromPolygonXY([[QgsPointXY(*p) for p in points + points[:1]]])
        out.add(g, [n, *frame, *at])

    up = lambda size, step: math.ceil(size / step)  # noqa: E731
    if kind == 0:
        cols, rows = up(box.width(), h - oh), up(box.height(), v - ov)
        for c in range(cols):
            for r in range(rows):
                x, y = x0 + c * (h - oh), y1 - r * (v - ov)
                shape([(x, y)], (x, y, x + h, y + v), r, c)
    elif kind == 1:
        y, i = y1, 0
        while y >= y0:
            shape([(x0, y), (x1, y)], (x0, y, x1, y))
            i += 1
            y = y1 - (i // 2 * (v + (v - ov)) + (i % 2) * v if ov else i * v)
        x, i = x0, 0
        while x <= x1:
            shape([(x, y1), (x, y0)], (x, y1, x, y0))
            i += 1
            x = x0 + (i // 2 * (h + (h - oh)) + (i % 2) * h if oh else i * h)
    elif kind == 2:
        for c in range(up(box.width(), h - oh)):
            for r in range(up(box.height(), v - ov)):
                x, y = x0 + c * (h - oh), y1 - r * (v - ov)
                shape([(x, y), (x + h, y), (x + h, y - v), (x, y - v)], (x, y, x + h, y - v), r, c)
    elif kind == 3:
        half = h / 2 - oh
        for c in range(up(box.width(), half)):
            for r in range(up(box.height(), v - 2 * ov if ov else v)):
                x, y = x0 + c * half, y1 - r * (v - 2 * ov if ov else v) - (c % 2) * (v / 2 - ov if ov else v / 2)
                shape([(x, y - v / 2), (x + h / 2, y), (x + h, y - v / 2), (x + h / 2, y - v)], (x, y, x + h, y - v))
    else:
        side = v / math.sqrt(3)
        wide, reach = 2 * side, 1.5 * side - oh
        for c in range(up(box.width(), reach)):
            for r in range(up(box.height(), v - ov)):
                x, y = x0 + c * reach, y1 - r * (v - ov) - (c % 2) * (v - ov) / 2
                shape([(x, y - v / 2), (x + side / 2, y), (x + side * 1.5, y), (x + wide, y - v / 2), (x + side * 1.5, y - v), (x + side / 2, y - v)],
                      (x, y, x + wide, y - v), r, c)


@alg('native:pointsalonglines', 'Points along geometry', 'Interpolated points')
def _points_along(a):
    s = a.source()
    step, start, end = (a.each(k, s) for k in ('DISTANCE', 'START_OFFSET', 'END_OFFSET'))
    out = a.sink(_more(s.fields(), ('distance', REAL), ('angle', REAL)), Kind.Point, s.sourceCrs())
    for f in a.rows(s):
        g = f.geometry()
        if _bare(g):
            out.add(None, f.attributes() + [NULL, NULL])
            continue
        if step(f) <= 0:
            raise QgsProcessingException('The distance between points has to be more than 0')
        by, at, total = step(f), start(f), g.length() - end(f)
        first = at
        k = 0
        while at <= total:
            out.add(g.interpolate(at), f.attributes() + [at, math.degrees(g.interpolateAngle(at))])
            k += 1
            at = first + k * by


@alg('native:createpointslayerfromtable', 'Create points layer from table', 'Points from table')
def _points_from(a):
    s = a.source()
    at = [s.fields().lookupField(a.asString(k)) if a.asString(k) else -1 for k in ('XFIELD', 'YFIELD', 'ZFIELD', 'MFIELD')]
    kind = QgsWkbTypes.addZ(Kind.Point) if at[2] >= 0 else Kind.Point
    kind = QgsWkbTypes.addM(kind) if at[3] >= 0 else kind
    out = a.sink(s.fields(), kind, a.asCrs('TARGET_CRS'))

    def number(row, i):
        try:
            return float(str(row[i]).strip())
        except ValueError:
            return None

    for f in a.rows(s, None, 2):
        row = f.attributes()
        x, y = number(row, at[0]), number(row, at[1])
        g = None
        if x is not None and y is not None:
            p = QgsPoint(x, y)
            if at[2] >= 0:
                p.addZValue(number(row, at[2]) or 0.0)
            if at[3] >= 0:
                p.addMValue(number(row, at[3]) or 0.0)
            g = QgsGeometry(p)
        out.add(g if g is not None else f.geometry(), row)


@alg('native:pointstopath', 'Points to path', 'Paths')
def _path(a):
    s = a.source()
    order, group = a.asExpression('ORDER_EXPRESSION') or _column(a, 'ORDER_FIELD'), a.asExpression('GROUP_EXPRESSION') or _column(a, 'GROUP_FIELD')

    def field(text, name, fallback):
        i = s.fields().lookupField(text.strip().strip('"')) if text else -1
        f = s.fields().at(i) if i >= 0 else None
        return (name or f.name(), f.type(), f.length(), f.precision()) if f else (name or fallback, TEXT)

    fields = [field(group, '', 'group')] if group else []
    fields += [field(order, 'begin', ''), field(order, 'end', '')] if order else [('begin', INT), ('end', INT)]
    out = a.sink(fields, Kind.LineString, s.sourceCrs())
    by, key = a.compiled(order, s) if order else None, a.compiled(group, s) if group else lambda f: None
    paths = {}
    for i, f in enumerate(a.rows(s)):
        if not _bare(f.geometry()):
            for p in f.geometry().vertices():
                paths.setdefault(_key(key(f)), []).append((_key(by(f)) if by else i, QgsPointXY(p.x(), p.y())))
    natural = lambda v: [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', str(v))]  # noqa: E731
    sort = (lambda t: (t[0] is not None, natural(t[0]))) if a.asBool('NATURAL_SORT') else lambda t: (t[0] is not None, t[0] if t[0] is not None else 0)
    n = 0
    for k, points in paths.items():
        points.sort(key=sort)
        line = [p for _, p in points]
        if a.asBool('CLOSE_PATH') and len(line) > 1 and line[0] != line[-1]:
            line.append(line[0])
        if len(line) > 1:
            n += 1
            ends = [NULL if v is None else v for v in (points[0][0], points[-1][0])]
            out.add(QgsGeometry.fromPolylineXY(line), ([NULL if k is None else k] if group else []) + ends)
    a.got['NUM_PATHS'] = n


def _column(a, name):
    v = a.asString(name) if a.p.get(name) else ''
    return QgsExpression.quotedColumnRef(v) if v else ''


@alg('native:meancoordinates', 'Mean coordinate(s)', 'Mean coordinates')
def _mean(a):
    s = a.source()
    w, u = (s.fields().lookupField(a.asString(k)) if a.asString(k) else -1 for k in ('WEIGHT', 'UID'))
    out = a.sink([('MEAN_X', REAL, 24, 15), ('MEAN_Y', REAL, 24, 15), *([s.fields().at(u)] if u >= 0 else [])], Kind.Point, s.sourceCrs())
    sums = {}
    for f in a.rows(s):
        if _bare(f.geometry()):
            continue
        by = float(f.attributes()[w]) if w >= 0 and _key(f.attributes()[w]) is not None else 0.0 if w >= 0 else 1.0
        if by < 0:
            raise QgsProcessingException('Negative weight value found. Please fix your data and try again.')
        t = sums.setdefault(_key(f.attributes()[u]) if u >= 0 else None, [0.0, 0.0, 0.0])
        for p in f.geometry().vertices():
            t[0] += p.x() * by
            t[1] += p.y() * by
            t[2] += by
    for k, (x, y, n) in sums.items():
        if n:
            out.add(QgsGeometry.fromPointXY(QgsPointXY(x / n, y / n)), [x / n, y / n, *([k] if u >= 0 else [])])


@alg('native:voronoipolygons', 'Voronoi polygons', 'Voronoi polygons')
def _voronoi(a):
    s, copy = a.source(), a.asBool('COPY_ATTRIBUTES')
    out = a.sink(s.fields() if copy else [('id', INT)], Kind.Polygon, s.sourceCrs())
    points = [(QgsPointXY(p.x(), p.y()), f) for f in s.getFeatures() if not _bare(f.geometry()) for p in f.geometry().vertices()]
    if len(points) < 3:
        raise QgsProcessingException('Input file should contain at least 3 points. Choose another file and try again.')
    box, by = QgsRectangle(s.sourceExtent()), a.asDouble('BUFFER') / 100
    # The frame is one unit wider than the points, and then by the share asked for
    w, h = box.width() * by, box.height() * by
    box = QgsRectangle(box.xMinimum() - w, box.yMinimum() - h, box.xMaximum() + w, box.yMaximum() + h)
    frame = QgsGeometry.fromRect(box)
    cells = QgsGeometry.collectGeometry([QgsGeometry.fromPointXY(p) for p, _ in points]).voronoiDiagram(frame, a.asDouble('TOLERANCE'))
    index = QgsSpatialIndex()
    for i, (p, _) in enumerate(points):
        index.addFeature(i, QgsRectangle(p.x(), p.y(), p.x(), p.y()))
    for n, cell in enumerate(cells.asGeometryCollection()):
        inside = [i for i in sorted(index.intersects(cell.boundingBox())) if cell.contains(QgsGeometry.fromPointXY(points[i][0]))]
        if inside:
            out.add(cell.intersection(frame), points[inside[0]][1].attributes() if copy else [n])


@alg('native:delaunaytriangulation', 'Delaunay triangulation', 'Delaunay triangulation')
def _delaunay(a):
    s = a.source()
    out = a.sink([(k, LONG) for k in ('POINTA', 'POINTB', 'POINTC')], Kind.Polygon, s.sourceCrs())
    at, points = {}, []
    for f in s.getFeatures():
        if not _bare(f.geometry()):
            for p in f.geometry().vertices():
                points.append(QgsGeometry.fromPointXY(QgsPointXY(p.x(), p.y())))
                at[p.x(), p.y()] = f.id()
    if len(points) < 3:
        raise QgsProcessingException('Input file should contain at least 3 points. Choose another file and try again.')
    for t in QgsGeometry.collectGeometry(points).delaunayTriangulation(a.asDouble('TOLERANCE')).asGeometryCollection():
        out.add(t, [at.get((p.x(), p.y()), NULL) for p in list(t.vertices())[:3]])


@alg('native:concavehull', 'Concave hull', 'Concave hull')
def _concave(a):
    s = a.source()
    out = a.sink([], Kind.Polygon, s.sourceCrs())
    points = [QgsGeometry.fromPointXY(QgsPointXY(p.x(), p.y())) for f in s.getFeatures() if not _bare(f.geometry()) for p in f.geometry().vertices()]
    g = QgsGeometry.collectGeometry(points).concaveHull(a.asDouble('ALPHA'), a.asBool('HOLES'))
    for one in _parts(g) if a.asBool('NO_MULTIGEOMETRY') else [g]:
        out.add(one)


@alg('native:randompointsinextent', 'Random points in extent', 'Random points')
def _random_points(a):
    crs = a.asCrs('TARGET_CRS')
    box, n, apart, tries = a.asExtent('EXTENT', crs), a.asInt('POINTS_NUMBER'), a.asDouble('MIN_DISTANCE'), max(a.asInt('MAX_ATTEMPTS'), 1)
    out, near, made = a.sink([('id', LONG)], Kind.Point, crs), {}, 0
    cell = lambda p: (math.floor(p[0] / apart), math.floor(p[1] / apart))  # noqa: E731
    for _ in range(n * tries):
        if made >= n or a.f.isCanceled():
            break
        p = random.uniform(box.xMinimum(), box.xMaximum()), random.uniform(box.yMinimum(), box.yMaximum())
        if apart > 0:
            x, y = cell(p)
            if any(math.dist(p, q) < apart for i in (-1, 0, 1) for j in (-1, 0, 1) for q in near.get((x + i, y + j), ())):
                continue
            near.setdefault((x, y), []).append(p)
        out.add(QgsGeometry.fromPointXY(QgsPointXY(*p)), [made])
        made += 1
    if made < n:
        a.f.pushInfo('Could not generate requested number of random points. Maximum number of attempts exceeded.')


@alg('native:snapgeometries', 'Snap geometries to layer', 'Snapped geometry')
def _snap(a):
    """Vertices to the reference's vertices or edges; then the reference's vertices into the edges that pass them."""
    how = a.asEnum('BEHAVIOR')
    if how == 7:
        _host.absent('Snapping to anchor nodes')
    s, near, o = a.source(), a.asDouble('TOLERANCE'), a.source('REFERENCE_LAYER')
    lines = [(g.type(), pts) for g in (f.geometry() for f in o.getFeatures(_in(s.sourceCrs(), o))) if not _bare(g) for pts in (g._lines() or [list(g._g._positions())])]
    nodes = list(dict.fromkeys(p[:2] for _, pts in lines for p in pts))
    ends = list(dict.fromkeys(p[:2] for kind, pts in lines if kind == 1 for p in (pts[0], pts[-1])))
    edges = [(p[:2], q[:2]) for kind, pts in lines if kind for p, q in zip(pts, pts[1:])]
    vertices, sides = QgsSpatialIndex(), QgsSpatialIndex()
    for i, p in enumerate(nodes):
        vertices.addFeature(i, QgsRectangle(*p, *p))
    for i, (p, q) in enumerate(edges):
        sides.addFeature(i, QgsRectangle(*p, *q))

    def foot(p, edge):
        (ax, ay), (bx, by) = edge
        dx, dy = bx - ax, by - ay
        t = min(1, max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy))) if dx or dy else 0
        return (ax + t * dx, ay + t * dy), t

    def one(p):
        box = QgsRectangle(p[0] - near, p[1] - near, p[0] + near, p[1] + near)
        at = p[:2]
        some = ends if how == 6 else [nodes[i] for i in vertices.intersects(box)]
        node = min(((math.dist(at, q), q) for q in some), default=(math.inf, None))
        if how in (0, 2, 4, 6) and node[0] <= near:
            return (*node[1], *p[2:])
        if how == 6:
            return p
        side = min(((math.dist(at, q), q) for q in (foot(at, edges[i])[0] for i in sorted(sides.intersects(box)))), key=lambda t: t[0], default=(math.inf, None))
        best = min(node, side, key=lambda t: t[0])
        return (*best[1], *p[2:]) if best[0] <= near else p

    def more(p, q):
        """The reference's vertices beside an edge, in order."""
        box = QgsRectangle(min(p[0], q[0]) - near, min(p[1], q[1]) - near, max(p[0], q[0]) + near, max(p[1], q[1]) + near)
        out = []
        for i in vertices.intersects(box):
            here, t = foot(nodes[i], (p[:2], q[:2]))
            if 0 < t < 1 and math.dist(here, nodes[i]) <= near:
                out.append((t, (*nodes[i], *(u + (v - u) * t for u, v in zip(p[2:], q[2:])))))
        return [v for _, v in sorted(out)]

    def line(pts):
        moved = [one(p) for p in pts] if how < 4 else [one(pts[0]), *pts[1:-1], one(pts[-1])]
        if how < 2:
            moved = [v for p, q in zip(moved, moved[1:]) for v in (p, *more(p, q))] + moved[-1:]
        return [p for i, p in enumerate(moved) if not i or p != moved[i - 1]] or pts

    def move(g, f):
        if not g.type():
            return _moved(g, one)
        made = g._each(line)
        return made if g.type() == 1 or all(len(r) > 3 for r in made._lines()) else g

    _shape(a, move)


# Figures


@alg('native:checkvalidity', 'Check validity', '', VALID_OUTPUT='Valid output', INVALID_OUTPUT='Invalid output', ERROR_OUTPUT='Error output')
def _check(a):
    s = a.source('INPUT_LAYER')
    good, bad = a.sink(s.fields(), s.wkbType(), s.sourceCrs(), 'VALID_OUTPUT'), a.sink(_more(s.fields(), ('_errors', TEXT, 255, 0)), s.wkbType(), s.sourceCrs(),
                                                                                    'INVALID_OUTPUT')
    wrong, n, m, e = a.sink([('message', TEXT, 255, 0)], Kind.Point, s.sourceCrs(), 'ERROR_OUTPUT'), 0, 0, 0
    for f in a.rows(s, None, 2):
        g = f.geometry()
        found = [] if _bare(g) or g.isGeosValid() else g.validateGeometry(Qgis.GeometryValidationEngine.Geos)
        if not found:
            n += 1
            if good is not None:
                good.add(g, f.attributes())
            continue
        m += 1
        e += len(found)
        if bad is not None:
            bad.add(g, f.attributes() + ['\n'.join(x.what() for x in found)])
        for x in found if wrong is not None else ():
            wrong.add(QgsGeometry.fromPointXY(x.where()) if x.hasWhere() else None, [x.what()])
    a.got.update(VALID_COUNT=n, INVALID_COUNT=m, ERROR_COUNT=e)


def _page(a, name, lines):
    where = a.asFileOutput(name) if a.p.get(name) else ''
    if where:
        with open(where, 'w', encoding='utf-8') as to:
            to.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' + ''.join(f'<p>{x}</p>' for x in lines) + '</body></html>')
        a.got[name] = where


@alg('native:basicstatisticsforfields', 'Basic statistics for fields', 'Statistics')
def _statistics(a):
    s, name = a.source('INPUT_LAYER'), a.asString('FIELD_NAME')
    i = s.fields().lookupField(name)
    if i < 0:
        raise QgsProcessingException(f'Invalid field for statistics: “{name}” does not exist')
    values = [f.attributes()[i] for f in a.rows(s, None, 2)]
    here = [v for v in values if _key(v) is not None]
    if s.fields().at(i).isNumeric():
        names = ('count', 'unique', 'min', 'max', 'range', 'sum', 'mean', 'median', 'stddev', 'minority', 'majority', 'q1', 'q3', 'iqr')
        got = dict(zip(names, _figures(values, names, 'number')))
        got['cv'] = got['stddev'] / got['mean'] if here and got['mean'] and got['stddev'] != NULL else 0.0
        order = [('count', INT), ('unique', INT), ('empty', INT), ('filled', INT), *((k, REAL) for k in (
            'min', 'max', 'range', 'sum', 'mean', 'median', 'stddev', 'cv', 'minority', 'majority', 'q1', 'q3', 'iqr'))]
        said = dict(CV='cv', SUM='sum', MEAN='mean', STD_DEV='stddev', RANGE='range', MEDIAN='median', FIRSTQUARTILE='q1', THIRDQUARTILE='q3', IQR='iqr')
    else:
        names = ('min', 'max', 'min_length', 'max_length', 'mean_length', 'minority', 'majority', 'unique')
        got = dict(zip(names, _figures(values, names, 'text')))
        order = [('count', INT), ('unique', INT), ('empty', INT), ('filled', INT), ('min', TEXT), ('max', TEXT), *((k, REAL) for k in (
            'min_length', 'max_length', 'mean_length')), ('minority', TEXT), ('majority', TEXT)]
        said = dict(MIN_LENGTH='min_length', MAX_LENGTH='max_length', MEAN_LENGTH='mean_length')
    got.update(count=len(here), filled=len(here), empty=len(values) - len(here))
    said.update(COUNT='count', UNIQUE='unique', EMPTY='empty', FILLED='filled', MIN='min', MAX='max', MINORITY='minority', MAJORITY='majority')
    a.got.update({k: got[v] for k, v in said.items()})
    out = a.sink(order, Kind.NoGeometry, QgsCoordinateReferenceSystem())
    if out is not None:
        out.add(None, [float(got[k]) if t == REAL and got[k] != NULL else got[k] for k, t in order])
    _page(a, 'OUTPUT_HTML_FILE', [f'Analyzed field: {name}', *(f'{k}: {v}' for k, v in got.items())])


@alg('qgis:statisticsbycategories', 'Statistics by categories', 'Statistics by category')
def _by_category(a):
    s = a.source()
    name = a.asString('VALUES_FIELD_NAME') if a.p.get('VALUES_FIELD_NAME') else ''
    i, at = s.fields().lookupField(name) if name else -1, [s.fields().lookupField(n) for n in a.asFields('CATEGORIES_FIELD_NAME')]
    kind = None if i < 0 else 'number' if s.fields().at(i).isNumeric() else 'text'
    names = {None: ['count'], 'number': [n for n, _ in _SUMS[:14]], 'text': ['count', 'unique', 'empty', 'filled', 'min', 'max', 'min_length', 'max_length', 'mean_length']}[kind]
    types = {'count': INT, 'unique': INT, 'empty': INT, 'filled': INT, 'min_length': INT, 'max_length': INT}
    pick = _p.QgsProcessingUtils.indicesToFields(at, s.fields())
    out = a.sink([*pick, *((n, types.get(n, TEXT if kind == 'text' and n in ('min', 'max') else REAL)) for n in names)], Kind.NoGeometry, QgsCoordinateReferenceSystem())
    groups = {}
    for f in a.rows(s, None, 2):
        v = f.attributes()
        if kind == 'number' and _key(v[i]) is None:
            continue
        groups.setdefault(tuple(_key(v[k]) for k in at), []).append(v[i] if i >= 0 else 1)
    for k, values in groups.items():
        out.add(None, [NULL if v is None else v for v in k] + ([len(values)] if kind is None else _figures(values, names, kind)))


@alg('qgis:listuniquevalues', 'List unique values', 'Unique values')
def _unique(a):
    s = a.source()
    at = [s.fields().lookupField(n) for n in a.asFields('FIELDS')]
    out = a.sink(_p.QgsProcessingUtils.indicesToFields(at, s.fields()), Kind.NoGeometry, QgsCoordinateReferenceSystem())
    rows = dict.fromkeys(tuple(_key(f.attributes()[i]) for i in at) for f in a.rows(s, None, 2))
    for r in rows if out is not None else ():
        out.add(None, [NULL if v is None else v for v in r])
    a.got.update(TOTAL_VALUES=len(rows), UNIQUE_VALUES=';'.join(','.join('NULL' if v is None else str(v) for v in r) for r in rows))
    _page(a, 'OUTPUT_HTML_FILE', [f'Total unique values: {len(rows)}', *(','.join('NULL' if v is None else str(v) for v in r) for r in rows)])


@alg('native:nearestneighbouranalysis', 'Nearest neighbour analysis')
def _neighbours(a):
    s = a.source()
    d, area = _measure(s.sourceCrs(), a.c), s.sourceExtent()
    index = _Index(s.getFeatures())
    n, total = len(index.rows), 0.0
    for i, f in index.rows.items():
        there = min((g.geometry() for j, g in index.rows.items() if j != i), key=lambda g, f=f: f.geometry().distance(g)) if n < 50 else _nearest(
            index, f.geometry(), 2, None)[1][1].geometry()
        total += d.measureLine(f.geometry().asPoint(), there.asPoint())
    size = d.measureArea(QgsGeometry.fromRect(area))
    seen, wanted = total / n, 0.5 / math.sqrt(n / size)
    a.got.update(OBSERVED_MD=seen, EXPECTED_MD=wanted, NN_INDEX=seen / wanted, POINT_COUNT=n, Z_SCORE=(seen - wanted) / (0.26136 / math.sqrt(n * n / size)))
    _page(a, 'OUTPUT_HTML_FILE', [f'{k}: {v}' for k, v in a.got.items()])


# Rasters


ZONES = ('count', 'sum', 'mean', 'median', 'stdev', 'min', 'max', 'range', 'minority', 'majority', 'variety', 'variance')


def zone_figures(cells):
    """The figures of a zone's cells, by the names of `ZONES`; None without any."""
    if not cells:
        return None
    values = sorted(v for v, _ in cells)
    count, total, n = sum(w for _, w in cells), sum(v * w for v, w in cells), len(values)
    mean = total / count
    votes = {}
    for v in values:
        votes[v] = votes.get(v, 0) + 1
    spread = sum((v - mean) ** 2 for v in values) / n
    return dict(count=count, sum=total, mean=mean, median=values[n // 2] if n % 2 else (values[n // 2 - 1] + values[n // 2]) / 2, stdev=math.sqrt(spread), min=values[0],
                max=values[-1], range=values[-1] - values[0], minority=min(votes, key=lambda v: (votes[v], v)), majority=max(votes, key=lambda v: (votes[v], -v)),
                variety=len(votes), variance=spread)


@alg('native:zonalstatisticsfb', 'Zonal statistics', 'Zonal Statistics')
def _zonal(a):
    s, r = a.source(), a.raster('INPUT_RASTER')
    band, prefix, names = a.asInt('RASTER_BAND'), a.asString('COLUMN_PREFIX'), [ZONES[i] for i in sorted(a.asEnums('STATISTICS'))]
    out = a.sink(_more(s.fields(), *((prefix + n, REAL) for n in names)), s.wkbType(), s.sourceCrs())
    ct = QgsCoordinateTransform(s.sourceCrs(), r.crs(), a.c.transformContext())
    for f in a.rows(s):
        g = QgsGeometry(f.geometry())
        got = None
        if not _bare(g):
            g.transform(ct)
            got = zone_figures(zone(g, r.dataProvider(), band))
        out.add(f.geometry(), f.attributes() + ([float(got[n]) for n in names] if got else [NULL] * len(names)))


@alg('native:zonalhistogram', 'Zonal histogram', 'Output zones')
def _histogram(a):
    s, r = a.source('INPUT_VECTOR'), a.raster('INPUT_RASTER')
    band, prefix, p = a.asInt('RASTER_BAND'), a.asString('COLUMN_PREFIX'), r.dataProvider()
    ct, rows, found = QgsCoordinateTransform(s.sourceCrs(), r.crs(), a.c.transformContext()), [], set()
    for f in a.rows(s):
        g, counts = QgsGeometry(f.geometry()), {}
        if not _bare(g):
            g.transform(ct)
            for v in middles_in(g, p, band):
                counts[v] = counts.get(v, 0) + 1
        found |= {v for v in counts if v is not None}
        rows.append((f, counts))
    values = sorted(found)
    show = lambda v: str(int(v)) if v == int(v) else repr(v)  # noqa: E731
    out = a.sink(_more(s.fields(), (prefix + 'NODATA', LONG, -1, 0), *((prefix + show(v), LONG, -1, 0) for v in values)), s.wkbType(), s.sourceCrs())
    for f, counts in rows:
        out.add(f.geometry(), f.attributes() + [counts.get(None, 0), *(counts.get(v, 0) for v in values)])


@alg('native:rastersampling', 'Sample raster values', 'Sampled')
def _sample(a):
    s, r = a.source(), a.raster('RASTERCOPY')
    p, n = r.dataProvider(), r.bandCount()
    out = a.sink(_more(s.fields(), *((f'{a.asString("COLUMN_PREFIX")}{b}', REAL) for b in range(1, n + 1))), s.wkbType(), s.sourceCrs())
    ct = QgsCoordinateTransform(s.sourceCrs(), r.crs(), a.c.transformContext())
    for f in a.rows(s):
        g, got = f.geometry(), [NULL] * n
        if not _bare(g) and (not g.isMultipart() or len(_parts(g)) == 1):
            at = ct.transform(_parts(g)[0].asPoint())
            for b in range(n):
                v, ok = p.sample(at, b + 1)
                got[b] = v if ok else NULL
        out.add(g, f.attributes() + got)


@alg('native:setzfromraster', 'Drape (set Z value from raster)', 'Draped')
def _set_z(a):
    s, r = a.source(), a.raster('RASTER')
    p, band = r.dataProvider(), a.asInt('BAND')
    empty, scale, offset = (a.each(k, s) for k in ('NODATA', 'SCALE', 'OFFSET'))
    ct = QgsCoordinateTransform(s.sourceCrs(), r.crs(), a.c.transformContext())

    def lay(g, f):
        def one(q):
            v, ok = p.sample(ct.transform(QgsPointXY(q[0], q[1])), band)
            return (q[0], q[1], v * scale(f) + offset(f) if ok else empty(f))

        g = QgsGeometry(g)
        g.get().addZValue(0)
        return _moved(g, one)

    _shape(a, lay, QgsWkbTypes.addZ)


@alg('native:rasterlayerstatistics', 'Raster layer statistics')
def _raster_figures(a):
    r, band = a.raster(), a.asInt('BAND')
    st = r.dataProvider().bandStatistics(band)
    a.got.update(MIN=st.minimumValue, MAX=st.maximumValue, RANGE=st.range, SUM=st.sum, MEAN=st.mean, STD_DEV=st.stdDev, SUM_OF_SQUARES=st.sumOfSquares, COUNT=st.elementCount)
    _page(a, 'OUTPUT_HTML_FILE', [f'{k}: {v}' for k, v in a.got.items()])


def _whole(p, band):
    return cells_in(p, band, p.extent())


@alg('native:rasterlayeruniquevaluesreport', 'Raster layer unique values report', '', OUTPUT_TABLE='Unique values table')
def _raster_unique(a):
    r, band = a.raster(), a.asInt('BAND')
    p, counts, gaps = r.dataProvider(), {}, 0
    for _, _, v in _whole(p, band):
        if v is None:
            gaps += 1
        else:
            counts[v] = counts.get(v, 0) + 1
    e, unit = r.extent(), QgsUnitTypes.toAbbreviatedString(QgsUnitTypes.distanceToAreaUnit(r.crs().mapUnits()))
    size = e.width() / p.xSize() * e.height() / p.ySize()
    a.got.update(EXTENT=e.toString(), CRS_AUTHID=r.crs().authid(), WIDTH_IN_PIXELS=p.xSize(), HEIGHT_IN_PIXELS=p.ySize(), TOTAL_PIXEL_COUNT=p.xSize() * p.ySize(),
                 NODATA_PIXEL_COUNT=gaps)
    out = a.sink([('value', REAL, 20, 8), ('count', LONG, 20, 0), (unit.replace('²', '2'), REAL, 20, 8)], Kind.NoGeometry, QgsCoordinateReferenceSystem(), 'OUTPUT_TABLE')
    for v in sorted(counts) if out is not None else ():
        out.add(None, [float(v), counts[v], counts[v] * size])
    _page(a, 'OUTPUT_HTML_FILE', [f'{v}: {counts[v]}' for v in sorted(counts)])


def _from_cells(a, kind, shape):
    r = a.raster('INPUT_RASTER')
    p, e = r.dataProvider(), r.extent()
    dx, dy = e.width() / p.xSize(), e.height() / p.ySize()
    out = a.sink([(a.asString('FIELD_NAME'), REAL, 20, 8)], kind, r.crs())
    for c, y, v in _whole(p, a.asInt('RASTER_BAND')):
        if v is not None:
            out.add(shape(e.xMinimum() + c * dx, e.yMaximum() - y * dy, dx, dy), [float(v)])


@alg('native:pixelstopoints', 'Raster pixels to points', 'Vector points')
def _to_points(a):
    _from_cells(a, Kind.Point, lambda x, y, w, h: QgsGeometry.fromPointXY(QgsPointXY(x + w / 2, y - h / 2)))


@alg('native:pixelstopolygons', 'Raster pixels to polygons', 'Vector polygons')
def _to_squares(a):
    _from_cells(a, Kind.Polygon, lambda x, y, w, h: QgsGeometry.fromRect(QgsRectangle(x, y - h, x + w, y)))


# Files and layers


@alg('native:savefeatures', 'Save vector features to file')
def _save(a):
    s = a.source()
    path, mode = a.asFileOutput('OUTPUT'), a.asEnum('ACTION_ON_EXISTING_FILE')
    o = QgsVectorFileWriter.SaveVectorOptions()
    o.driverName = QgsVectorFileWriter.driverForExtension(os.path.splitext(path)[1])
    o.layerName = a.asString('LAYER_NAME') or os.path.splitext(os.path.basename(path))[0]
    if os.path.exists(path):
        o.actionOnExistingFile = QgsVectorFileWriter.ActionOnExistingFile(mode)
    w = QgsVectorFileWriter.create(path, s.fields(), s.wkbType(), s.sourceCrs(), a.c.transformContext(), o)
    if w.hasError():
        raise QgsProcessingException(f'Could not create file: {w.errorMessage()}')
    for f in a.rows(s, None, 2):
        w.addFeature(f)
    del w
    a.got.update(OUTPUT=path + (f'|layername={o.layerName}' if o.driverName == 'GPKG' else ''), FILE_PATH=path, LAYER_NAME=o.layerName)


@alg('native:package', 'Package layers')
def _pack(a):
    path, first, made = a.asFileOutput('OUTPUT'), a.asBool('OVERWRITE'), []
    if first and os.path.exists(path):
        os.remove(path)
    for lay in a.asLayerList('LAYERS'):
        if not isinstance(lay, QgsVectorLayer):
            a.f.reportError(f'{lay.name()}: only vector layers can be packaged')
            continue
        o = QgsVectorFileWriter.SaveVectorOptions()
        o.driverName, o.layerName, o.onlySelectedFeatures = 'GPKG', lay.name(), a.asBool('SELECTED_FEATURES_ONLY')
        if os.path.exists(path):
            o.actionOnExistingFile = QgsVectorFileWriter.CreateOrOverwriteLayer
        code, why, *_ = QgsVectorFileWriter.writeAsVectorFormatV3(lay, path, a.c.transformContext(), o)
        if code != QgsVectorFileWriter.NoError:
            raise QgsProcessingException(f'Packaging layer failed: {why}')
        made.append(f'{path}|layername={lay.name()}')
    a.got.update(OUTPUT=path, OUTPUT_LAYERS=made)


@alg('native:loadlayer', 'Load layer into project')
def _load(a):
    lay, name = a.asLayer('INPUT'), a.asString('NAME')
    if lay is None:
        raise QgsProcessingException('Invalid input layer')
    if not name:
        raise QgsProcessingException('Invalid (empty) layer name')
    lay.setName(name)
    a.c.addLayerToLoadOnCompletion(lay.id(), _p.QgsProcessingContext.LayerDetails(name, a.c.project(), 'OUTPUT'))
    a.got['OUTPUT'] = lay.id()


@alg('native:createspatialindex', 'Create spatial index')
def _spatial_index(a):
    a.got['OUTPUT'] = a.asVectorLayer('INPUT').id()  # every layer is indexed when it is asked for a place


@alg('native:filedownloader', 'Download file via HTTP(S)')
def _download(a):
    url, path = a.asString('URL'), a.asFileOutput('OUTPUT')
    if not url:
        raise QgsProcessingException('No URL specified')
    ask = QgsBlockingNetworkRequest()
    q = QNetworkRequest(QUrl(url))
    code = ask.post(q, a.asString('DATA').encode()) if a.asEnum('METHOD') == 1 else ask.get(q)
    if code != QgsBlockingNetworkRequest.NoError:
        raise QgsProcessingException(ask.errorMessage())
    with open(path, 'wb') as to:
        to.write(bytes(ask.reply().content()))
    a.got['OUTPUT'] = path


# The provider


def _specification():
    out = {}
    with open(os.path.join(os.path.dirname(__file__), '_algorithms.txt'), encoding='utf-8') as file:
        for line in file:
            name, group, params, outs = line.rstrip('\n').split('\t')
            out[name] = group, params.split('|'), [o.split(':') for o in outs.split('|') if o]
    return out


_CLASSES = dict(source='FeatureSource', sink='FeatureSink', vector='VectorLayer', layer='MapLayer', raster='RasterLayer', multilayer='MultipleLayers', distance='Distance',
                area='Area', number='Number', boolean='Boolean', enum='Enum', string='String', expression='Expression', field='Field', crs='Crs', extent='Extent', point='Point',
                band='Band', file='File', fileDestination='FileDestination', folderDestination='FolderDestination', aggregates='Aggregate', fields_mapping='FieldMapping',
                coordinateoperation='CoordinateOperation', matrix='Matrix', rasterDestination='RasterDestination', vectorDestination='VectorDestination')
_LABELS = {'INPUT': 'Input layer', 'OVERLAY': 'Overlay layer', 'TARGET_CRS': 'Target CRS', 'CRS': 'CRS', 'INPUT_2': 'Input layer 2', 'FIELD_2': 'Table field 2',
           'MITER_LIMIT': 'Miter limit', 'OUTPUT_HTML_FILE': 'Report', 'JOIN': 'By comparing to', 'INTERSECT': 'By comparing to the features from'}
_CELLS = 'Byte|Int16|UInt16|UInt32|Int32|Float32|Float64|CInt16|CInt32|CFloat32|CFloat64|Int8'
_CHOICES = {'END_CAP_STYLE': 'Round|Flat|Square', 'JOIN_STYLE': 'Round|Miter|Bevel', 'SIDE': 'Left|Right', 'OUTPUT_GEOMETRY': 'Polygon|Line|Point',
            'FIELD_TYPE': 'Decimal (double)|Integer (32 bit)|Text (string)|Date|Time|Date & Time|Boolean|Binary Object (BLOB)|String List|Integer List|Decimal (double) List',
            'OPERATOR': '=|≠|>|≥|<|≤|begins with|contains|is null|is not null|does not contain', 'UNIT': 'Meters|Feet|Miles|Kilometers|Layer units',
            'TYPE': 'Point|Line|Rectangle (Polygon)|Diamond (Polygon)|Hexagon (Polygon)', 'STATISTICS': 'Count|Sum|Mean|Median|St dev|Minimum|Maximum|Range|Minority|Majority|Variety|Variance',
            'SUMMARIES': '|'.join(n for n, _ in _SUMS), 'ACTION_ON_EXISTING_FILE': 'Create or overwrite file|Create or overwrite layer|Append features to existing layer|'
            'Append features to existing layer, and create new fields if needed',
            'RANGE_BOUNDARIES': 'min < value <= max|min <= value < max|min <= value <= max|min < value < max', 'RESOLUTION': 'Average|Highest|Lowest',
            'EXTENT_OPT': 'Ignore|Fail|Union|Intersect', 'RESAMPLING': 'Nearest Neighbour|Bilinear (2x2 Kernel)|Cubic (4x4 Kernel)|Cubic B-Spline (4x4 Kernel)|'
            'Lanczos (6x6 Kernel)|Average|Mode|Maximum|Minimum|Median|First Quartile (Q1)|Third Quartile (Q3)', 'RTYPE': _CELLS, 'DATA_TYPE': _CELLS,
            'OUTPUT_TYPE': 'Byte|Integer16|Unsigned Integer16|Integer32|Unsigned Integer32|Float32|Float64', 'UNITS': 'Pixels|Georeferenced units',
            'BEHAVIOR': 'Prefer aligning nodes, insert extra vertices where required|Prefer closest point, insert extra vertices where required|Prefer aligning nodes, '
            'don\'t insert new vertices|Prefer closest point, don\'t insert new vertices|Move end points only, prefer aligning nodes|Move end points only, prefer closest '
            'point|Snap end points to end points only|Snap to anchor nodes (single layer only)'}
_METHODS = {'fixgeometries': 'Linework|Structure', 'exportaddgeometrycolumns': 'Layer CRS|Project CRS|Ellipsoidal',
            'simplifygeometries': 'Distance (Douglas-Peucker)|Snap to grid|Area (Visvalingam)', 'joinattributestable': 'One-to-many|One-to-one (first match)',
            'joinattributesbylocation': 'One-to-many|One-to-one (first match)|One-to-one (largest overlap)', 'randomextract': 'Number of features|Percentage of features',
            'selectbylocation': 'New selection|Add to selection|Select within selection|Remove from selection',
            'selectbyexpression': 'New selection|Add to selection|Remove from selection|Select within selection', 'filedownloader': 'GET|POST',
            'checkvalidity': 'As the settings say|QGIS|GEOS'}


def _parameter(alg_name, text, labels):
    head, _, default = text.partition('=')
    name, kind, flags, parent = (head.split(':') + ['', ''])[:4]
    cls = getattr(_p, 'QgsProcessingParameter' + _CLASSES[kind])
    kw = {}
    if kind == 'enum':
        texts = _METHODS.get(alg_name, '') if name == 'METHOD' else ''
        texts = texts or _CHOICES.get(name, '')
        if name == 'PREDICATE':
            names = _PLACED if alg_name in ('extractbylocation', 'selectbylocation') else _JOINED
            texts = '|'.join({'equals': 'equal', 'touches': 'touch', 'crosses': 'cross', 'within': 'are within'}.get(n, n.rstrip('s')) for n in names)
        if name == 'DATA_TYPE' and alg_name in ('warpreproject', 'cliprasterbymasklayer', 'cliprasterbyextent', 'translate'):
            texts = 'Use Input Layer Data Type|' + texts
        elif name == 'DATA_TYPE' and alg_name == 'reclassifybytable':
            texts = texts.replace('UInt32|Int32', 'Int32|UInt32')
        elif name == 'UNITS' and alg_name == 'proximity':
            texts = 'Georeferenced coordinates|Pixel coordinates'
        kw = dict(options=texts.split('|'), allowMultiple='*' in flags)
    elif kind == 'field':
        kw = dict(allowMultiple='*' in flags, parentLayerParameterName=parent)
    elif kind in ('expression', 'band', 'fields_mapping', 'aggregates'):
        kw = dict(parentLayerParameterName=parent)
    elif kind in ('distance', 'area'):
        kw = dict(parentParameterName=parent)
    elif kind == 'number':
        kw = dict(type=0 if 'i' in flags else 1)
    elif kind == 'multilayer':
        kw = dict(layerType=3 if parent == 'raster' else -1)
    elif kind == 'matrix':
        kw = dict(headers=parent.split(','))
    if kind not in ('fields_mapping', 'aggregates'):
        kw['defaultValue'] = json.loads(default) if default else None
    d = cls(name, labels.get(name) or _LABELS.get(name) or name.replace('_', ' ').capitalize(), **kw, optional='?' in flags)
    if '+' in flags:
        d.setFlags(d.flags() | 2)
    if '!' in flags:  # kept for older scripts, and not shown
        d.setFlags(d.flags() | 4)
    if '-' in flags:  # an output that isn't made unless it is asked for
        d.setCreateByDefault(False)
    return d


class NativeAlgorithm(QgsProcessingAlgorithm):
    def __init__(self, name):
        super().__init__()
        self._name = name

    def createInstance(self):
        return NativeAlgorithm(self._name)

    def name(self):
        return self._name.partition(':')[2]

    def displayName(self):
        return _todo[self._name][1]

    def groupId(self):
        return _spec()[self._name][0]

    def group(self):
        return GROUPS.get(self.groupId(), self.groupId())

    def initAlgorithm(self, configuration=None):
        _, params, outs = _spec()[self._name]
        for text in params:
            self.addParameter(_parameter(self.name(), text, _todo[self._name][2]))
        for name, kind in outs:
            if self.outputDefinition(name) is None:
                o = QgsProcessingOutputDefinition(name, name.replace('_', ' ').capitalize())
                o._type = kind
                self.addOutput(o)

    def processAlgorithm(self, parameters, context, feedback):
        run = _Run(self, parameters, context, feedback)
        _todo[self._name][0](run)
        return run.got


_known = None


def _spec():
    global _known
    if _known is None:
        _known = _specification()
    return _known


class _Provider(QgsProcessingProvider):
    def __init__(self, prefix, title):
        super().__init__()
        self._prefix, self._title = prefix, title

    def id(self):
        return self._prefix

    def name(self):
        return self._title

    def icon(self):
        return QgsApplication.getThemeIcon('/processingAlgorithm.svg')

    def loadAlgorithms(self):
        for name in _todo:
            if name.startswith(self._prefix + ':') and name in _spec():
                self.addAlgorithm(NativeAlgorithm(name))


class QgsNativeAlgorithms(_Provider):
    def __init__(self, parent=None):
        super().__init__('native', 'QGIS (native c++)')


def add_to(registry):
    """The toolbox's own providers, once."""
    from . import _native_rasters  # noqa: F401  (adds its algorithms)

    if registry.providerById('native') is None:
        registry.addProvider(QgsNativeAlgorithms())
    if registry.providerById('qgis') is None:
        registry.addProvider(_Provider('qgis', 'QGIS'))
    if registry.providerById('gdal') is None:
        registry.addProvider(_Provider('gdal', 'GDAL'))

