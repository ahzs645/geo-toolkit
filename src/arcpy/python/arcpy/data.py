"""Datasets kept in memory, and the geometry, field and description objects scripts read."""
import datetime
import fnmatch
import functools
import math
import re
import struct

import numpy as np
import pyproj
import shapely
from shapely.geometry import LineString, MultiLineString, MultiPoint, MultiPolygon, Point as SPoint, Polygon as SPolygon
from shapely.ops import substring

from .app import APP
from .sql import where as query, written
from .state import ExecuteError, Unsupported, lack, state


UNITS = {
    "meters": 1, "meter": 1, "m": 1, "metre": 1, "metres": 1, "kilometers": 1000, "kilometer": 1000, "km": 1000, "feet": 0.3048, "foot": 0.3048, "feetint": 0.3048,
    "usfeet": 1200 / 3937, "ussurveyfeet": 1200 / 3937, "ussurveyfoot": 1200 / 3937, "feetus": 1200 / 3937, "footus": 1200 / 3937, "yards": 0.9144, "yard": 0.9144, "yardsint": 0.9144, "yardsus": 3600 / 3937,
    "miles": 1609.344, "mile": 1609.344, "milesint": 1609.344, "statutemiles": 1609.344, "milesus": 6336000 / 3937, "nauticalmiles": 1852, "nauticalmile": 1852, "nauticalmilesint": 1852, "inches": 0.0254, "inchesint": 0.0254, "centimeters": 0.01,
    "decimeters": 0.1, "millimeters": 0.001,
}
AREAS = {
    "squaremeters": 1, "hectares": 1e4, "squarekilometers": 1e6, "acres": 4046.8564224, "acresus": 4046.872609874252, "squarefeet": 0.09290304, "squarefeetint": 0.09290304,
    "squarefeetus": (1200 / 3937) ** 2, "squaremiles": 2589988.110336, "squaremilesint": 2589988.110336, "squaremilesus": (6336000 / 3937) ** 2, "squareyards": 0.83612736, "squareyardsus": (3600 / 3937) ** 2,
    "squarenauticalmiles": 1852 ** 2, "ares": 100, "squarecentimeters": 1e-4, "squaremillimeters": 1e-6, "squaredecimeters": 0.01, "squareinches": 0.0254 ** 2,
}
GEOD = pyproj.Geod(ellps="WGS84")


def unit(text, table):
    key = re.sub(r"international$", "int", re.sub(r"[\s_]", "", str(text)).lower())
    if key not in table:
        raise ExecuteError("Unknown unit: %s" % text)
    return table[key]


def lacking(kind, name):
    """A member a script reads that is not here: named, rather than a bare AttributeError."""
    if not name.startswith("_"):
        lack("%s.%s" % (kind, name))
    raise AttributeError("%s.%s: %s does not have this yet." % (kind, name, APP))


def system_of(name):
    """The coordinate system of a dataset, by its name."""
    from . import Describe, ExecuteError as Failed
    try:
        return Describe(name).spatialReference
    except (Failed, AttributeError):
        return None


#: Numbers Esri once gave to systems that go by their EPSG number now.
MERGED = {102100: 3857, 102113: 3785, 102190: 3005}


class SpatialReference:
    def __init__(self, item=None):
        if not isinstance(item, (SpatialReference, pyproj.CRS, str, int, type(None))):
            item = getattr(item, "spatialReference", None) or str(item)  # what Describe gives, a geometry, or what a tool gave
        if isinstance(item, SpatialReference):
            item = item.crs
        if isinstance(item, str) and re.fullmatch(r"\s*\d+\s*", item):
            item = int(item)
        # ArcGIS Pro writes systems in the newer text form with names of its own for the methods, which PROJ does not know.
        numbered = isinstance(item, str) and re.match(r'\s*(?:PROJ|GEOG|GEOD|VERT)CRS\[.*ID\["(EPSG|ESRI)",\s*"?(\d+)"?\]\]\s*$', item, re.I | re.S)
        if numbered:
            try:
                item = pyproj.CRS.from_authority(*numbered.groups())
            except pyproj.exceptions.CRSError:
                pass
        if isinstance(item, int) and 32768 < item < 200000:  # above EPSG's own numbers: one of Esri's, such as 54032 or 102001
            item = MERGED.get(item) or "ESRI:%d" % item
        try:
            self.crs = item if isinstance(item, pyproj.CRS) or item is None else pyproj.CRS.from_user_input(item)
        except pyproj.exceptions.CRSError:
            # Tools take a layer's name for its coordinate system.
            sr = system_of(item)
            if sr is None:
                raise
            self.crs = sr.crs

    @property
    def factoryCode(self):
        if self.crs and str(self.crs.srs).startswith("ESRI:"):
            return int(self.crs.srs[5:])
        return (self.crs.to_epsg() if self.crs else None) or 0

    @property
    def name(self):
        return self.crs.name.replace(" / ", "_").replace(" ", "_") if self.crs else "Unknown"

    @property
    def type(self):
        return "Unknown" if not self.crs else "Geographic" if self.crs.is_geographic else "Projected"

    @property
    def metersPerUnit(self):
        return self.crs.axis_info[0].unit_conversion_factor if self.crs and not self.crs.is_geographic else 1.0

    @property
    def linearUnitName(self):
        return "Meter" if self.crs and not self.crs.is_geographic and self.metersPerUnit == 1 else (self.crs.axis_info[0].unit_name if self.crs else "")

    PCSCode = factoryCode

    def __getattr__(self, name):
        return lacking("SpatialReference", name)

    def exportToString(self):
        return self.crs.to_wkt() if self.crs else ""


def length_of(text, sr):
    """A distance such as "20 Meters", in the units of the coordinates."""
    if isinstance(text, (int, float)):
        return float(text)
    m = re.fullmatch(r"\s*(-?[\d.]+(?:[eE][+-]?\d+)?)\s*(.*?)\s*", str(text))
    if not m:
        raise ExecuteError("Not a distance: %s" % text)
    n, u = float(m[1]), m[2]
    if not u or u.lower() == "unknown":
        return n
    degrees = bool(sr and sr.type == "Geographic")
    if u.lower() in ("decimaldegrees", "decimal degrees") or degrees:
        if degrees and u.lower().startswith("decimal"):
            return n
        raise ExecuteError("A distance in %s needs %s. Project the layer first." % (u, "projected data" if degrees else "data in degrees"))
    return n * unit(u, UNITS) / (sr.metersPerUnit if sr else 1)


class Point:
    def __init__(self, X=0.0, Y=0.0, Z=None, M=None, ID=0):
        self.X, self.Y, self.Z, self.M, self.ID = float(X), float(Y), Z, M, ID


for _n in ("contains", "crosses", "disjoint", "equals", "overlaps", "touches", "within"):
    setattr(Point, _n, lambda self, second_geometry, _n=_n: getattr(PointGeometry(self), _n)(second_geometry))


class Array(list):
    def __init__(self, items=()):
        # Lists of points inside it are its parts.
        super().__init__([Array(i) if type(i) is list else i for i in items] if isinstance(items, (list, tuple)) else [items])

    def add(self, item):
        self.append(item)

    def removeAll(self):
        self.clear()

    @property
    def count(self):
        return len(self)

    def getObject(self, i):
        return self[i]


class Extent:
    def __init__(self, XMin, YMin, XMax, YMax, ZMin=None, ZMax=None, MMin=None, MMax=None, spatial_reference=None):
        if isinstance(ZMin, SpatialReference):
            ZMin, spatial_reference = None, ZMin
        self.XMin, self.YMin, self.XMax, self.YMax, self.ZMin, self.ZMax, self.MMin, self.MMax, self.spatialReference = XMin, YMin, XMax, YMax, ZMin, ZMax, MMin, MMax, spatial_reference
        self.width, self.height = XMax - XMin, YMax - YMin

    lowerLeft = property(lambda s: Point(s.XMin, s.YMin))
    lowerRight = property(lambda s: Point(s.XMax, s.YMin))
    upperLeft = property(lambda s: Point(s.XMin, s.YMax))
    upperRight = property(lambda s: Point(s.XMax, s.YMax))

    @property
    def polygon(self):
        return wrap(shapely.box(self.XMin, self.YMin, self.XMax, self.YMax), self.spatialReference)

    def projectAs(self, spatial_reference, transformation_name=None):
        """The box round this one in another system. Its sides bend there, so points along them are projected too."""
        if transformation_name:
            raise Unsupported("projectAs with the transformation " + str(transformation_name))
        sr = SpatialReference(spatial_reference)
        side = max(self.width, self.height) / 50
        box = shapely.box(self.XMin, self.YMin, self.XMax, self.YMax)
        return Extent(*map(float, _to(shapely.segmentize(box, side) if side else box, self.spatialReference, sr.crs).bounds), sr)

    def _of(self, other): return other.polygon if isinstance(other, Extent) else other
    def contains(self, other): return self.polygon.contains(self._of(other))
    def within(self, other): return self.polygon.within(self._of(other))
    def disjoint(self, other): return self.polygon.disjoint(self._of(other))
    def overlaps(self, other): return self.polygon.overlaps(self._of(other))
    def touches(self, other): return self.polygon.touches(self._of(other))
    def crosses(self, other): return self.polygon.crosses(self._of(other))
    def equals(self, other): return self.polygon.equals(self._of(other))

    def __str__(self):
        return "%s %s %s %s" % (self.XMin, self.YMin, self.XMax, self.YMax)


KIND = {"Point": "Point", "MultiPoint": "Multipoint", "LineString": "Polyline", "MultiLineString": "Polyline", "LinearRing": "Polyline", "Polygon": "Polygon", "MultiPolygon": "Polygon"}
DIMENSION = {"Point": 0, "Multipoint": 0, "Polyline": 1, "Polygon": 2}


def only(shape, dimension):
    """The parts of a result with this dimension: an overlay of polygons also gives shared edges and corners."""
    if shape is None or shape.is_empty:
        return None
    parts = shapely.get_parts(shapely.get_parts(shape))
    parts = parts[~shapely.is_empty(parts) & (shapely.get_dimensions(parts) == dimension)]
    if dimension == 2:
        parts = parts[shapely.area(parts) > 0]
    if not len(parts):
        return None
    if len(parts) == 1:
        return parts[0]
    if dimension == 1:
        return shapely.line_merge(shapely.multilinestrings(parts), directed=True)
    return (shapely.multipoints if dimension == 0 else shapely.multipolygons)(parts)


def single(shape):
    """A line or polygon kept as a multipart shape of one part, as files often have it, as that part."""
    return shape.geoms[0] if shape is not None and shape.geom_type in ("MultiLineString", "MultiPolygon") and len(shape.geoms) == 1 else shape


def along(shape, start, end):
    """The piece of a line between two distances. They run on from one part to the next."""
    if start > end:
        return along(shape, end, start).reverse()
    pieces, at = [], 0
    if shapely.has_m(shape):
        shape = shapely.transform(shape, lambda c: c, include_z=shape.has_z)  # a piece has no measures
    for part in shapely.get_parts(shape):
        a, b = max(start - at, 0), min(end - at, part.length)
        if a < b:
            pieces.append(substring(part, a, b))
        at += part.length
    return MultiLineString(pieces) if len(pieces) > 1 else pieces[0] if pieces else LineString()


def raised(shape, old):
    """A shape with the heights of another: at each corner that of the nearest place on it."""
    lines = shapely.get_parts(outline(old))

    def high(c):
        at = shapely.points(c)
        near = lines[np.argmin([shapely.distance(line, at) for line in lines], axis=0)]
        on = near if shapely.get_dimensions(old) == 0 else shapely.line_interpolate_point(near, shapely.line_locate_point(near, at))
        return np.column_stack([c, shapely.get_z(on)])
    return shapely.transform(shapely.force_3d(shape), lambda c: high(c[:, :2]), include_z=True)


def measured(shape, m):
    """A line with a measure at each corner, `m`, beside its height if it has that."""
    c = np.column_stack([shapely.get_coordinates(shape, include_z=shape.has_z), m]).astype("<f8")
    return shapely.from_wkb(struct.pack("<BII", 1, 3002 if shape.has_z else 2002, len(c)) + c.tobytes())


def wrap(shape, sr):
    if shape is None or shape.is_empty:
        return None
    return {"Point": PointGeometry, "Multipoint": Multipoint, "Polyline": Polyline, "Polygon": Polygon}[KIND[shape.geom_type]](shape, sr)


def raw(geometry):
    return geometry.shape if isinstance(geometry, Geometry) else SPoint(geometry.X, geometry.Y) if isinstance(geometry, Point) else SPoint(geometry) if isinstance(geometry, tuple) else geometry


def _whole(relation):
    name = str(relation or "BOUNDARY").upper()
    if name not in ("BOUNDARY", "CLEMENTINI", "PROPER"):
        raise Unsupported("the relation " + name)
    return name == "PROPER"


def outline(shape):
    """The lines of a shape: a polygon's rings, or the line itself."""
    return shape.boundary if shapely.get_dimensions(shape) == 2 else shape


def centre(shape):
    """ArcGIS's centroid: the centre of gravity when it lies on the feature, else its label point."""
    c = shape.centroid
    if shapely.get_dimensions(shape) == 0 or shape.intersects(c):
        return c
    return label(shape)


def label(shape):
    if shapely.get_dimensions(shape) == 1:
        return max(shapely.get_parts(shape), key=lambda g: g.length).interpolate(0.5, normalized=True)
    return shape.representative_point()


class Geometry:
    def __init__(self, shape=None, sr=None, has_z=False, has_m=False, *_):
        if has_z or has_m:
            raise Unsupported("geometry with heights (z) or measures (m)")
        self.shape, self.sr = single(shape), sr if isinstance(sr, SpatialReference) or sr is None else SpatialReference(sr)

    spatialReference = property(lambda s: s.sr or SpatialReference())
    type = property(lambda s: KIND[s.shape.geom_type].lower())
    area = property(lambda s: s.shape.area)
    length = property(lambda s: s.shape.length)
    WKT = property(lambda s: s.shape.wkt)
    WKB = property(lambda s: s.shape.wkb)
    isMultipart = property(lambda s: s.partCount > 1)
    partCount = property(lambda s: len(shapely.get_parts(s.shape)))
    centroid = property(lambda s: Point(*centre(s.shape).coords[0][:2]))
    trueCentroid = property(lambda s: Point(*s.shape.centroid.coords[0][:2]))
    labelPoint = property(lambda s: Point(*label(s.shape).coords[0][:2]))
    hasCurves = isMultipatch = property(lambda s: False)
    extent = property(lambda s: Extent(*s.shape.bounds, s.sr))
    firstPoint = property(lambda s: s._points()[0])
    lastPoint = property(lambda s: s._points()[-1])
    hasZ = property(lambda s: bool(s.shape.has_z))
    hasM = property(lambda s: bool(shapely.has_m(s.shape)))
    __geo_interface__ = property(lambda s: s.shape.__geo_interface__)

    def __getattr__(self, name):
        return lacking(type(self).__name__, name)

    @property
    def pointCount(self):
        return int(shapely.get_num_coordinates(self.shape))

    def _points(self):
        return [p for part in self._rings() for p in part if p is not None]

    def _rings(self):
        for part in shapely.get_parts(self.shape):
            if part.geom_type == "Polygon":
                out = Array([Point(*c) for c in (part.exterior.coords[::-1] if part.exterior.is_ccw else part.exterior.coords)])
                for hole in part.interiors:
                    out.append(None)
                    out.extend(Point(*c) for c in (hole.coords if hole.is_ccw else hole.coords[::-1]))
                yield out
            else:
                yield Array([Point(*c[:3 if part.has_z else 2], **({"M": c[-1]} if part.has_m else {})) for c in shapely.get_coordinates(part, include_z=part.has_z, include_m=part.has_m).tolist()])

    def getPart(self, i=None):
        parts = Array(list(self._rings()))
        return parts if i is None else parts[i]

    def __iter__(self):
        return iter(self.getPart())

    def __getitem__(self, i):
        return self.getPart(i)

    def _same(self, other):
        return raw(other.projectAs(self.sr) if isinstance(other, Geometry) and self.sr and other.sr and other.sr.crs != self.sr.crs else other)

    def _made(self, shape, dimension=None):
        got = only(shape, shapely.get_dimensions(self.shape) if dimension is None else dimension)
        return wrap(got, self.sr) if got is not None else type(self)(type(self.shape)(), self.sr)

    def buffer(self, distance): return self._made(self.shape.buffer(distance, 64), 2)
    def union(self, other): return self._made(self.shape.union(self._same(other)))
    def difference(self, other): return self._made(self.shape.difference(self._same(other)))
    def symmetricDifference(self, other): return self._made(self.shape.symmetric_difference(self._same(other)))
    def intersect(self, other, dimension=4): return self._made(self.shape.intersection(self._same(other)), dimension // 2)
    def move(self, dx=0, dy=0): return wrap(shapely.transform(self.shape, lambda c: c + [dx, dy, 0][:c.shape[1]], include_z=self.shape.has_z), self.sr)

    def densify(self, type, distance, deviation=None):
        if str(type).upper() != "DISTANCE":
            raise Unsupported("densify by " + str(type))
        return wrap(shapely.segmentize(self.shape, distance), self.sr)

    def clip(self, extent): return self._made(self.shape.intersection(shapely.box(extent.XMin, extent.YMin, extent.XMax, extent.YMax)))
    def boundary(self): return wrap(self.shape.boundary, self.sr)
    def convexHull(self): return wrap(self.shape.convex_hull, self.sr)
    def generalize(self, by): return self._made(self.shape.simplify(by))
    def equals(self, other): return bool(self.shape.equals(self._same(other)))
    def contains(self, other, relation=None): return bool((self.shape.contains_properly if _whole(relation) else self.shape.contains)(self._same(other)))
    def within(self, other, relation=None): return bool(self._same(other).contains_properly(self.shape) if _whole(relation) else self.shape.within(self._same(other)))
    def crosses(self, other): return bool(self.shape.crosses(self._same(other)))
    def overlaps(self, other): return bool(self.shape.overlaps(self._same(other)))
    def touches(self, other): return bool(self.shape.touches(self._same(other)))
    def disjoint(self, other): return bool(self.shape.disjoint(self._same(other)))
    def distanceTo(self, other): return float(self.shape.distance(self._same(other)))

    def positionAlongLine(self, value, use_percentage=False, geodesic=False):
        if geodesic:
            raise Unsupported("positionAlongLine along the ellipsoid")
        return PointGeometry(self.shape.interpolate(value, normalized=use_percentage), self.sr)

    def segmentAlongLine(self, start, end, use_percentage=False):
        whole = self.shape.length if use_percentage else 1
        return Polyline(along(self.shape, start * whole, end * whole), self.sr)

    def measureOnLine(self, point, use_percentage=False):
        return self.shape.project(raw(point), normalized=use_percentage)

    def queryPointAndDistance(self, point, use_percentage=False):
        p, d = raw(point), self.shape.project(raw(point))
        on = self.shape.interpolate(d)
        # Right of the line, looking along it.
        a, b = (self.shape.interpolate(max(0, min(self.shape.length, d + by))) for by in (-1e-3, 1e-3))
        right = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0
        return PointGeometry(on, self.sr), d / self.shape.length if use_percentage else d, on.distance(p), right

    def snapToLine(self, point):
        return PointGeometry(self.shape.interpolate(self.shape.project(raw(point))), self.sr)

    def angleAndDistanceTo(self, other, method="GEODESIC"):
        if str(method).upper() == "PLANAR":
            a, b = self.shape, self._same(other)
            return math.degrees(math.atan2(b.x - a.x, b.y - a.y)), a.distance(b)
        if str(method).upper() != "GEODESIC":
            raise Unsupported("angleAndDistanceTo with " + str(method))
        a, b = [_to(g, self.sr, pyproj.CRS(4326)) for g in (self.shape, self._same(other))]
        angle, _, distance = GEOD.inv(a.x, a.y, b.x, b.y)
        return angle, distance

    def pointFromAngleAndDistance(self, angle, distance, method="GEODESIC"):
        """The angle is in degrees from north, the distance in the units of the coordinates, or in metres for longitude and latitude."""
        p, turn, far = self.shape, float(angle), float(distance)
        if str(method).upper() == "PLANAR":
            if self.sr and self.sr.type == "Geographic":
                raise ExecuteError("A planar measure needs projected data. Project the layer first.")
            return wrap(SPoint(p.x + far * math.sin(math.radians(turn)), p.y + far * math.cos(math.radians(turn))), self.sr)
        if str(method).upper() != "GEODESIC":
            raise Unsupported("pointFromAngleAndDistance with " + str(method))
        a = _to(p, self.sr, pyproj.CRS(4326))
        x, y, _ = GEOD.fwd(a.x, a.y, turn, far * (self.sr.metersPerUnit if self.sr else 1))
        return wrap(_to(SPoint(x, y), SpatialReference(4326), self.sr.crs if self.sr and self.sr.crs else pyproj.CRS(4326)), self.sr)

    def projectAs(self, sr, transformation_name=None):
        if transformation_name:
            raise Unsupported("projectAs with the transformation " + str(transformation_name))
        sr = SpatialReference(sr)
        return wrap(_to(self.shape, self.sr, sr.crs), sr)

    def getArea(self, method="GEODESIC", units="SQUAREMETERS"):
        if _planar(method, self.sr):
            return self.shape.area * (self.sr.metersPerUnit if self.sr else 1) ** 2 / unit(units, AREAS)
        return abs(GEOD.geometry_area_perimeter(shapely.orient_polygons(self._ground()))[0]) / unit(units, AREAS)

    def _ground(self):
        """In longitude and latitude, with vertices added so long edges keep their course."""
        shape = self.shape
        if DIMENSION[KIND[shape.geom_type]]:
            shape = shapely.segmentize(shape, 0.01 if self.sr and self.sr.type == "Geographic" else 1000 / (self.sr.metersPerUnit if self.sr else 1))
        return _to(shape, self.sr, pyproj.CRS(4326))

    def getLength(self, method="GEODESIC", units="METERS"):
        if _planar(method, self.sr):
            return self.shape.length * (self.sr.metersPerUnit if self.sr else 1) / unit(units, UNITS)
        ll = self._ground()
        return (abs(GEOD.geometry_area_perimeter(ll)[1]) if DIMENSION[KIND[ll.geom_type]] == 2 else GEOD.geometry_length(ll)) / unit(units, UNITS)


def _planar(method, sr):
    """Whether to measure on the flat. A measure along the ellipsoid follows the edges as they are drawn."""
    name = str(method).upper()
    if name not in ("PLANAR", "GEODESIC", "PRESERVE_SHAPE"):
        raise Unsupported("measuring with " + name)
    if name == "PLANAR" and sr and sr.type == "Geographic":
        raise ExecuteError("A planar measure needs projected data. Project the layer first.")
    return name == "PLANAR"


def _to(shape, sr, crs):
    """A shape, or an array of them, in another coordinate system."""
    if not sr or not sr.crs:
        raise ExecuteError("The data has no coordinate system.")
    if sr.crs == crs:
        return shape
    way, high = _way(sr.crs, crs), shapely.has_z(shape)
    if np.any(shapely.has_m(shape)):
        if not isinstance(shape, shapely.Geometry):
            return np.array([None if g is None else _to(g, sr, crs) for g in shape], object)
        parts = [measured(_to(shapely.force_2d(g), sr, crs), shapely.get_coordinates(g, include_m=True)[:, -1]) for g in shapely.get_parts(shape)] if shape.geom_type.endswith("LineString") else ()
        return parts[0] if shape.geom_type == "LineString" else shapely.multilinestrings(parts) if parts else _to(shapely.force_2d(shape), sr, crs)
    if np.any(high) and not np.all(high):
        return np.array([None if g is None else _to(g, sr, crs) for g in shape], object)
    return shapely.transform(shape, lambda c: np.column_stack(way(*c.T)), include_z=bool(np.any(high)))


@functools.lru_cache(64)
def _way(a, b):
    return pyproj.Transformer.from_crs(a, b, always_xy=True).transform


class PointGeometry(Geometry):
    def __init__(self, point=None, sr=None, *more):
        super().__init__(raw(point), sr, *more)

    def getPart(self, i=None):  # the one Point itself
        return self.firstPoint

    def __iter__(self):
        return iter([self.firstPoint])


class Multipoint(Geometry):
    def __init__(self, points=None, sr=None, *more):
        super().__init__(MultiPoint([(p.X, p.Y) for p in points]) if isinstance(points, list) else points, sr, *more)

    def getPart(self, i=None):  # Points, with no array round each
        return Array(self._points()) if i is None else self._points()[i]


def _paths(value):
    """The parts of a shape, each a list of corners: Points, or lists of numbers."""
    corner = lambda p: isinstance(p, Point) or isinstance(p, (list, tuple)) and len(p) > 1 and isinstance(p[0], (int, float))
    parts = value if value and isinstance(value[0], (list, tuple)) and not corner(value[0]) else [value]
    return [[None if p is None else (p.X, p.Y) if isinstance(p, Point) else tuple(p[:2]) for p in part] for part in parts]


class Polyline(Geometry):
    def __init__(self, value=None, sr=None, *more):
        if isinstance(value, list):
            value = MultiLineString(_paths(value)) if len(_paths(value)) > 1 else LineString(_paths(value)[0])
        super().__init__(value, sr, *more)


class Polygon(Geometry):
    def __init__(self, value=None, sr=None, *more):
        if isinstance(value, list):
            shapes = []
            for path in _paths(value):
                rings = [[]]
                for p in path:
                    rings.append([]) if p is None else rings[-1].append(p)
                rings = [SPolygon(r) for r in rings if len(r) > 2]
                shapes.append(shapely.make_valid(rings[0]) if len(rings) == 1 else shapely.make_valid(rings[0]).difference(shapely.union_all(rings[1:])))
            value = only(shapely.union_all(shapes), 2) or SPolygon()
        super().__init__(value, sr, *more)


TYPES = {"TEXT": "String", "STRING": "String", "SHORT": "SmallInteger", "SMALLINTEGER": "SmallInteger", "LONG": "Integer", "INTEGER": "Integer", "BIGINTEGER": "BigInteger",
         "FLOAT": "Single", "SINGLE": "Single", "DOUBLE": "Double", "DATE": "Date", "TIMESTAMP": "Date", "GUID": "Guid", "GLOBALID": "GlobalID", "BLOB": "Blob"}


class Field:
    def __init__(self, name="", type="String", length=None, alias=None, editable=True, isNullable=True, required=False, precision=0, scale=0, domain=""):
        self.name, self.baseName, self.type, self.aliasName = name, name, TYPES.get(str(type).upper(), type), alias or name
        self.length = length or {"String": 255, "SmallInteger": 2, "Integer": 4, "Double": 8, "Single": 4, "Date": 8}.get(self.type, 0)
        self.editable, self.isNullable, self.required, self.precision, self.scale, self.domain = editable, isNullable, required, precision, scale, domain

    def copy(self, name=None):
        f = Field(name or self.name, self.type, self.length, self.aliasName, True, True, False, self.precision, self.scale, self.domain)
        return f

    def check(self, value):
        """What the field would keep of a value."""
        if value is None:
            return None
        if self.type in ("SmallInteger", "Integer", "BigInteger"):
            v = float(value) if not isinstance(value, int) else value
            if v != v:
                return None
            v = int(math.floor(v + 0.5)) if isinstance(v, float) else int(v)
            if self.type == "SmallInteger" and not -32768 <= v <= 32767:
                raise ExecuteError("%s does not fit the Short field %s" % (v, self.name))
            return v
        if self.type in ("Double", "Single"):
            v = float(value)
            return None if v != v else v
        if self.type == "String":
            v = str(value)
            if len(v) > self.length:
                raise ExecuteError("The value does not fit the field %s (%s characters)." % (self.name, self.length))
            return v
        if self.type == "Date":
            return moment(value)
        return value


def moment(value):
    """A date and time, also from text as ISO 8601 writes it. Anything else is not guessed at."""
    if isinstance(value, datetime.date):
        value = value if isinstance(value, datetime.datetime) else datetime.datetime(value.year, value.month, value.day)
        return value.replace(tzinfo=None)
    if re.match(r"\s*0000[-/]?00[-/]?00", str(value)):  # what a dBASE table holds for a date left empty
        return None
    try:
        return written(value)
    except ValueError:
        raise ExecuteError("Not a date: %s" % value) from None


def short(names):
    """The ten characters a shapefile or dBASE table keeps of a name, told apart by _1, _2."""
    out, used = {}, set()
    for n in names:
        cut = re.sub(r"\W", "_", n, flags=re.A)
        s, k = cut[:10], 0
        while s.upper() in used:
            k += 1
            s = cut[: 9 - len(str(k))] + "_%d" % k
        used.add(s.upper())
        out[n] = s
    return out


class Dataset:
    """A feature class or table. A row is a dict of field values, with its geometry under SHAPE."""
    view = ""  # what a layer changes about it (see views.py)
    high = None  # whether its shapes have heights, where that was said; else its shapes tell

    def __init__(self, path, shape=None, sr=None, fields=()):
        self.path, self.shape, self.sr, self.fields, self.rows, self.next = path, shape, sr, list(fields), {}, 1
        self.alias = None  # what a layer of it is called, in place of its name
        self.edits = 0  # counts changes in place, so a run can tell that it altered one of its inputs
        self.fixed = False  # its coordinate system was asked for, so arcpy.env.outputCoordinateSystem leaves it
        # A shapefile and a dBASE table keep ten characters of a name, 254 of a text, and no nulls.
        self.flat, self.shortened = path.lower().endswith((".shp", ".dbf")), {}
        if self.flat:
            names = short([f.name for f in self.fields])
            self.shortened = {long.upper(): s for long, s in names.items() if long != s}
            for f in self.fields:
                f.name = f.baseName = names[f.name]
                f.length = min(f.length, 254)

    name = property(lambda s: re.split(r"[\\/]", s.path)[-1])

    @property
    def hasZ(self):
        return self.high if self.high is not None else any(r["SHAPE"] is not None and r["SHAPE"].has_z for r in self.rows.values())

    @property
    def hasM(self):
        return any(r["SHAPE"] is not None and r["SHAPE"].has_m for r in self.rows.values())

    def level(self, shape, old=None):
        """A shape as this feature class keeps it: without heights, or with one for every corner. A shape that lost them to a tool gets those of the old one, else 0."""
        if shape is None or self.high is None or shape.has_z == self.high:
            return shape
        return shapely.force_2d(shape) if not self.high else raised(shape, old) if old is not None and old.has_z and not old.is_empty else shapely.force_3d(shape)

    def add(self, values, shape=None):
        oid = self.next
        self.next += 1
        row = {f.name: None for f in self.fields}
        for k, v in values.items():
            f = self.field(k)
            row[f.name] = f.check(v[:f.length] if self.flat and isinstance(v, str) else v)
        if self.flat:
            row.update({f.name: " " if f.type == "String" else 0 for f in self.fields if row[f.name] is None and f.type in ("String", "SmallInteger", "Integer", "BigInteger", "Single", "Double")})
        row["SHAPE"] = self.level(shape)
        self.rows[oid] = row
        return oid

    def put(self, oid, name, value):
        f = self.field(name)
        self.rows[oid][f.name] = f.check(value)

    def copied(self):
        """The name each field gets in a copy. A geodatabase allows no dots in it."""
        return {f.name: f.name.replace(".", "_") for f in self.fields}

    def field(self, name):
        found = self.found(self.shortened.get(name.upper(), name))
        if found:
            return found
        raise ExecuteError("Field %s is not in %s." % (name, self.name))

    def found(self, name):
        """A field by its name. A joined layer's fields have their table's name before them, ROADS.WIDTH, and either side may leave it out."""
        want = str(name).upper()
        near = []
        for f in self.fields:
            has = f.name.upper()
            if has == want:
                return f
            if has.endswith("." + want) or want.endswith("." + has):
                near.append(f)
        return near[0] if len(near) == 1 else None

    def has(self, name):
        return any(f.name.upper() == name.upper() for f in self.fields)

    def all_fields(self):
        """With the ones the geodatabase keeps by itself. A shapefile keeps only a number and the shape."""
        out = [Field("FID" if self.flat else "OBJECTID", "OID", 4, editable=False, isNullable=False, required=True)]
        if self.shape:
            out.append(Field("Shape", "Geometry", required=True))
        out += self.fields
        if self.flat:
            return out
        if self.shape in ("Polyline", "Polygon"):
            out.append(Field("Shape_Length", "Double", editable=False, required=True))
        if self.shape == "Polygon":
            out.append(Field("Shape_Area", "Double", editable=False, required=True))
        return out

    def get(self, oid, name, sr=None):
        row, key = self.rows[oid], str(name).upper()
        key = key if key.startswith("SHAPE.") else key.split(".")[-1]
        shape = row["SHAPE"]
        if sr and sr.crs and shape is not None and self.sr and self.sr.crs != sr.crs:
            shape = _to(shape, self.sr, sr.crs)
        if key in ("OBJECTID", "FID", "OID@"):
            return oid
        f = self.found(name)
        if f:
            return row[f.name]
        if key in ("SHAPE", "SHAPE@"):
            return wrap(shape, sr or self.sr) if key == "SHAPE@" else shape and tuple(centre(shape).coords[0][:2])
        if key in ("SHAPE_LENGTH", "SHAPE.LEN", "SHAPE.LENGTH", "SHAPE.STLENGTH()", "SHAPE@LENGTH"):
            return shape.length if shape else 0.0
        if key in ("SHAPE_AREA", "SHAPE.AREA", "SHAPE.STAREA()", "SHAPE@AREA"):
            return shape.area if shape else 0.0
        if shape is not None and key in ("SHAPE@XY", "SHAPE@TRUECENTROID", "SHAPE@X", "SHAPE@Y"):
            x, y = (shape.centroid if key == "SHAPE@TRUECENTROID" else centre(shape)).coords[0][:2]
            return x if key == "SHAPE@X" else y if key == "SHAPE@Y" else (x, y)
        if key == "SHAPE@WKT":
            return shape and shape.wkt
        if key == "SHAPE@WKB":
            return shape and shape.wkb
        if key == "SHAPE@Z" and shape is not None and shape.has_z:
            return float(shapely.get_coordinates(shape, include_z=True)[:, 2].mean())
        if key in ("SHAPE@Z", "SHAPE@M") or key.startswith("SHAPE@") and shape is None:
            return None  # the shape has none
        if key.startswith("SHAPE@"):
            raise Unsupported("the cursor field " + str(name))
        raise ExecuteError("Field %s is not in %s." % (name, self.name))


class Layer:
    """A view on a dataset: a query and a selection."""
    listed = False  # True for the project's own layers, which the map lists under their dataset's name

    def __init__(self, name, data, clause="", base=None, table=False):
        self.name, self.data, self.clause, self.base, self.table, self.selected = name, data, clause or "", base, table, None

    longName = property(lambda s: s.name)
    dataSource = property(lambda s: s.data.path)
    isFeatureLayer = property(lambda s: bool(s.data.shape) and not s.table)
    isRasterLayer = property(lambda s: getattr(s.data, "raster", False))
    isGroupLayer = isBroken = False

    @property
    def definitionQuery(self):
        return self.clause

    @definitionQuery.setter
    def definitionQuery(self, clause):
        self.clause = clause or ""

    def supports(self, name):
        return str(name).upper() in ("NAME", "LONGNAME", "DATASOURCE", "DEFINITIONQUERY")

    def __getattr__(self, name):
        return lacking("Layer", name)

    def within_query(self, extra=""):
        a, b = query(self.clause), query(extra)
        d = self.data
        return [oid for oid in d.rows if (self.base is None or oid in self.base) and a(lambda n: d.get(oid, n)) and b(lambda n: d.get(oid, n))]

    def ids(self, extra=""):
        found = self.within_query(extra)
        return found if self.selected is None else [oid for oid in found if oid in self.selected]

    def getSelectionSet(self):
        return None if self.selected is None else set(self.selected)

    def setSelectionSet(self, oids, method="NEW"):
        if str(method).upper() != "NEW":
            raise Unsupported("setSelectionSet with " + str(method))
        self.selected = None if oids is None else set(oids) & set(self.within_query())

    def __str__(self):
        return self.name


def matches(name, pattern):
    return not pattern or fnmatch.fnmatch(name.upper(), pattern.upper())
