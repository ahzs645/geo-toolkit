"""Coordinate systems, transformations and measuring on the ellipsoid. The projecting itself is the page's
(`bridge.project`, proj4 in the toolkit); a code that isn't listed here is asked of the page (`bridge.crs`)."""
import json
import re
from math import asin, atan, atan2, atanh, cos, degrees, isfinite, pi, radians, sin, sqrt, tan

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import QObject, pyqtSignal
from ._enums import Qgis, QgsUnitTypes
from ._geometry import QgsGeometry, QgsPointXY, QgsRectangle


class QgsCsException(Exception):
    def what(self):
        return str(self)


_G80, _W84 = '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0', '+datum=WGS84'
_END = '+units=m +no_defs'
_WORLD = (-180, -90, 180, 90)
_CODES = {
    4326: ('WGS 84', f'+proj=longlat {_W84} +no_defs', _WORLD),
    4269: ('NAD83', f'+proj=longlat {_G80} +no_defs', (167.65, 14.92, -47.74, 86.46)),
    4617: ('NAD83(CSRS)', f'+proj=longlat {_G80} +no_defs', (-141.01, 40.04, -47.74, 86.46)),
    4258: ('ETRS89', f'+proj=longlat {_G80} +no_defs', (-16.1, 32.88, 40.18, 84.73)),
    4283: ('GDA94', f'+proj=longlat {_G80} +no_defs', (93.41, -60.55, 173.34, -8.47)),
    7844: ('GDA2020', f'+proj=longlat {_G80} +no_defs', (93.41, -60.55, 173.34, -8.47)),
    4267: ('NAD27', '+proj=longlat +ellps=clrk66 +towgs84=-8,160,176 +no_defs', (167.65, 7.15, -47.74, 83.17)),
    3857: ('WGS 84 / Pseudo-Mercator', '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m '
           '+nadgrids=@null +wktext +no_defs', (-180, -85.06, 180, 85.06)),
    3395: ('WGS 84 / World Mercator', f'+proj=merc +lon_0=0 +k=1 +x_0=0 +y_0=0 {_W84} {_END}', (-180, -80, 180, 84)),
    3005: ('NAD83 / BC Albers', f'+proj=aea +lat_0=45 +lon_0=-126 +lat_1=50 +lat_2=58.5 +x_0=1000000 +y_0=0 {_G80} {_END}',
           (-139.04, 48.25, -114.08, 60.01)),
    3153: ('NAD83(CSRS) / BC Albers', f'+proj=aea +lat_0=45 +lon_0=-126 +lat_1=50 +lat_2=58.5 +x_0=1000000 +y_0=0 {_G80} {_END}',
           (-139.04, 48.25, -114.08, 60.01)),
    3347: ('NAD83 / Statistics Canada Lambert', '+proj=lcc +lat_0=63.390675 +lon_0=-91.8666666666667 +lat_1=49 +lat_2=77 '
           f'+x_0=6200000 +y_0=3000000 {_G80} {_END}', (-141.01, 40.04, -47.74, 86.46)),
    3348: ('NAD83(CSRS) / Statistics Canada Lambert', '+proj=lcc +lat_0=63.390675 +lon_0=-91.8666666666667 +lat_1=49 +lat_2=77 '
           f'+x_0=6200000 +y_0=3000000 {_G80} {_END}', (-141.01, 40.04, -47.74, 86.46)),
    3978: ('NAD83 / Canada Atlas Lambert', f'+proj=lcc +lat_0=49 +lon_0=-95 +lat_1=49 +lat_2=77 +x_0=0 +y_0=0 {_G80} {_END}',
           (-141.01, 40.04, -47.74, 86.46)),
    3979: ('NAD83(CSRS) / Canada Atlas Lambert', f'+proj=lcc +lat_0=49 +lon_0=-95 +lat_1=49 +lat_2=77 +x_0=0 +y_0=0 {_G80} {_END}',
           (-141.01, 40.04, -47.74, 86.46)),
    3400: ('NAD83 / Alberta 10-TM (Forest)', f'+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=500000 +y_0=0 {_G80} {_END}',
           (-120, 48.99, -109.98, 60)),
    3401: ('NAD83 / Alberta 10-TM (Resource)', f'+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=0 +y_0=0 {_G80} {_END}',
           (-120, 48.99, -109.98, 60)),
    5070: ('NAD83 / Conus Albers', f'+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 {_G80} {_END}',
           (-124.79, 24.41, -66.91, 49.38)),
    3035: ('ETRS89-extended / LAEA Europe', f'+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 {_G80} {_END}',
           (-35.58, 24.6, 44.83, 84.73)),
    2154: ('RGF93 v1 / Lambert-93', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 '
           f'{_G80} {_END}', (-9.86, 41.15, 10.38, 51.56)),
    27700: ('OSGB36 / British National Grid', '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 '
            f'+ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 {_END}', (-9.01, 49.75, 2.01, 61.01)),
    2193: ('NZGD2000 / New Zealand Transverse Mercator 2000', '+proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 '
           f'+y_0=10000000 {_G80} {_END}', (166.37, -47.33, 178.63, -34.1)),
    3031: ('WGS 84 / Antarctic Polar Stereographic', f'+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +x_0=0 +y_0=0 {_W84} {_END}',
           (-180, -90, 180, -60)),
    3413: ('WGS 84 / NSIDC Sea Ice Polar Stereographic North',
           f'+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +x_0=0 +y_0=0 {_W84} {_END}', (-180, 60, 180, 90)),
    6933: ('WGS 84 / NSIDC EASE-Grid 2.0 Global', f'+proj=cea +lat_ts=30 +lon_0=0 +x_0=0 +y_0=0 {_W84} {_END}', (-180, -86, 180, 86)),
}
_CSRS = {2955: 11, 2956: 12, 2957: 13, 2958: 17, 2959: 18, 2960: 19, 2961: 20, 2962: 21, 3154: 7, 3155: 8, 3156: 9, 3157: 10,
         3158: 14, 3159: 15, 3160: 16}


def _utm(name, zone, datum, south=False):
    lon = zone * 6 - 183
    return (f'{name} / UTM zone {zone}{"S" if south else "N"}', f'+proj=utm +zone={zone}{" +south" if south else ""} {datum} {_END}',
            (lon - 3, -80 if south else 0, lon + 3, 0 if south else 84))


def _listed(code):
    if code in _CODES:
        return _CODES[code]
    if code in _CSRS:
        return _utm('NAD83(CSRS)', _CSRS[code], _G80)
    for start, name, first, last, datum, south in ((32600, 'WGS 84', 1, 60, _W84, False), (32700, 'WGS 84', 1, 60, _W84, True),
                                                   (26900, 'NAD83', 1, 23, _G80, False), (25800, 'ETRS89', 28, 38, _G80, False)):
        if first <= code - start <= last:
            return _utm(name, code - start, datum, south)
    for start, name in ((28300, 'GDA94'), (7800, 'GDA2020')):
        if 46 <= code - start <= 59:
            z = _utm(name, code - start, _G80, True)
            return z[0].replace('UTM', 'MGA').rstrip('S'), *z[1:]
    return None


_ELLIPSOIDS = {'EPSG:7030': ('WGS 84', 6378137.0, 298.257223563), 'EPSG:7019': ('GRS 1980', 6378137.0, 298.257222101),
               'EPSG:7001': ('Airy 1830', 6377563.396, 299.3249646), 'EPSG:7004': ('Bessel 1841', 6377397.155, 299.1528128),
               'EPSG:7008': ('Clarke 1866', 6378206.4, 294.978698213898), 'EPSG:7022': ('International 1924', 6378388.0, 297.0),
               'EPSG:7012': ('Clarke 1880 (RGS)', 6378249.145, 293.465), 'EPSG:7024': ('Krassowsky 1940', 6378245.0, 298.3)}
_ELLPS = {'WGS84': 'EPSG:7030', 'GRS80': 'EPSG:7019', 'airy': 'EPSG:7001', 'bessel': 'EPSG:7004', 'clrk66': 'EPSG:7008',
          'intl': 'EPSG:7022', 'clrk80': 'EPSG:7012', 'krass': 'EPSG:7024'}


class QgsCoordinateReferenceSystem(Checked):
    def __init__(self, definition=None, kind=None):
        self._auth = self._name = self._proj = self._wkt = ''
        self._box = _WORLD
        self._epoch = float('nan')
        if isinstance(definition, QgsCoordinateReferenceSystem):
            self.__dict__.update(definition.__dict__)
        elif isinstance(definition, int):
            self.createFromId(definition, kind or 1)
        elif definition:
            self.createFromString(definition)

    @staticmethod
    def fromEpsgId(code):
        return QgsCoordinateReferenceSystem(f'EPSG:{int(code)}')

    @staticmethod
    def fromOgcWmsCrs(text):
        crs = QgsCoordinateReferenceSystem()
        crs.createFromOgcWmsCrs(text)
        return crs

    @staticmethod
    def fromUserInput(text):
        return QgsCoordinateReferenceSystem(text)

    fromProj = fromProj4 = fromWkt = fromUserInput

    def createFromString(self, text):
        text = str(text).strip()
        found = re.fullmatch(r'(?i)(?:urn:ogc:def:crs:|https?://www\.opengis\.net/def/crs/)?(EPSG|ESRI|OGC|USER|postgis|internal|IGNF)'
                             r'[:/]+(?:[\d.]*[:/]+)?(\w+)', text)
        self.__init__()
        if found:
            who, code = found[1].upper(), found[2]
            if who == 'POSTGIS':
                who = 'EPSG'
            if who == 'INTERNAL':
                who, code = 'EPSG', {'3452': '4326'}.get(code, code)
            if who == 'OGC' and code.upper() in ('CRS84', '84'):
                self._auth, self._name, self._proj = 'OGC:CRS84', 'WGS 84 (CRS84)', _CODES[4326][1]
                return True
            known = _listed(int(code)) if who == 'EPSG' and code.isdigit() else None
            if known:
                self._name, self._proj, self._box = known
                self._auth = f'EPSG:{code}'
            elif _host.bridge is not None and getattr(_host.bridge, 'crs', None):
                more = _host.bridge.crs(f'{who}:{code}')
                if more:
                    more = json.loads(more)
                    self._auth, self._name, self._proj = f'{who}:{code}', more.get('name', f'{who}:{code}'), more['definition']
                    self._box = tuple(more.get('bounds') or _WORLD)
        elif '+proj' in text.split('[')[0] or '+init' in text.split('[')[0]:
            init = re.search(r'\+init=epsg:(\d+)', text, re.I)
            if init:
                return self.createFromString('EPSG:' + init[1])
            self._proj, self._name = re.sub(r'\s+', ' ', text.removeprefix('PROJ:').removeprefix('PROJ4:')), ''
            self._match()
        elif re.match(r'(WKT:)?\s*(PROJ|GEOG|GEOD|BOUND|COMPD|COMPOUND)\w*\s*[\[(]', text, re.I):
            self._wkt = text.removeprefix('WKT:')
            code = re.search(r'(?:AUTHORITY|ID)\s*\[\s*"(EPSG|ESRI)"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$', self._wkt, re.I)
            if code and self.createFromString(f'{code[1]}:{code[2]}') and self._proj:
                return True
            self._wkt = text.removeprefix('WKT:')
            self._name = re.search(r'"([^"]*)"', self._wkt)[1]
            self._proj = self._wkt
            self._match()
        return self.isValid()

    createFromUserInput = createFromProj = createFromProj4 = createFromWkt = createFromOgcWmsCrs = createFromString

    def _match(self):
        """The listed code whose definition or name is the same."""
        clean = lambda t: sorted(re.sub(r'\+(no_defs|wktext|type=crs|towgs84=0(,0)*|datum=NAD83)', '', t.replace(  # noqa: E731
            '+datum=NAD83', '+ellps=GRS80')).split())
        name = re.sub(r'\W+', '_', self._name.lower())
        for code in [*_CODES, *(26900 + i for i in range(1, 24)), *(32600 + i for i in range(1, 61)), *(32700 + i for i in range(1, 61))]:
            k = _listed(code)
            esri = re.sub(r'\W+', '_', k[0].lower()).replace('_utm_zone', '_utm_zone')
            if clean(k[1]) == clean(self._proj) or name and name in (esri, {'NAD83 / BC Albers': 'nad_1983_bc_environment_albers',
                                                                           'WGS 84': 'gcs_wgs_1984', 'NAD83': 'gcs_north_american_1983',
                                                                           'WGS 84 / Pseudo-Mercator':
                                                                               'wgs_1984_web_mercator_auxiliary_sphere'}.get(
                    k[0], esri.replace('nad83_utm', 'nad_1983_utm').replace('wgs_84_utm', 'wgs_1984_utm'))):
                self._name, self._proj, self._box = k
                self._auth = f'EPSG:{code}'
                return

    def createFromId(self, code, kind=1):
        return self.createFromString(f'EPSG:{code}' if int(kind) != 0 else f'internal:{code}')

    createFromSrid = createFromSrsId = createFromId

    def isValid(self):
        return bool(self._proj)

    def authid(self):
        return self._auth

    def postgisSrid(self):
        return int(self._auth.split(':')[1]) if self._auth.startswith('EPSG:') else 0

    def srsid(self):
        return {4326: 3452, 3857: 3857}.get(self.postgisSrid(), self.postgisSrid())

    def description(self):
        return self._name

    def userFriendlyIdentifier(self, kind=1):
        if not self.isValid():
            return 'Unknown CRS'
        return self._auth if kind == 0 and self._auth else f'{self._auth} - {self._name}' if self._auth else self._name or 'Custom CRS'

    def _par(self, key, default=None):
        found = re.search(rf'\+{key}=(\S+)', self._proj)
        return found[1] if found else default

    def projectionAcronym(self):
        return self._par('proj', '')

    def ellipsoidAcronym(self):
        if self._proj and self._proj[0] != '+':
            return 'EPSG:7019' if re.search(r'GRS.?1980|GRS80', self._proj) else 'EPSG:7030'
        if self._par('a'):
            return 'EPSG:7030' if self.postgisSrid() == 3857 else f'PARAMETER:{self._par("a")}:{self._par("b", self._par("a"))}'
        name = self._par('ellps') or {'NAD83': 'GRS80', 'NAD27': 'clrk66', 'OSGB36': 'airy'}.get(self._par('datum', 'WGS84'), 'WGS84')
        return _ELLPS.get(name, 'EPSG:7030') if self.isValid() else ''

    def isGeographic(self):
        return self.projectionAcronym() in ('longlat', 'latlong') or bool(re.match(r'\s*GEOG', self._proj, re.I))

    def mapUnits(self):
        if not self.isValid():
            return Qgis.DistanceUnit.Unknown
        if self.isGeographic():
            return Qgis.DistanceUnit.Degrees
        if self._proj[0] != '+':
            unit = re.findall(r'UNIT\w*\s*\[\s*"([^"]+)"\s*,\s*([\d.eE+-]+)', self._proj)
            scale = float(unit[-1][1]) if unit else 1
        else:
            scale = float(self._par('to_meter', 0)) or {'m': 1, 'km': 1000, 'ft': 0.3048, 'us-ft': 1200 / 3937}.get(
                self._par('units', 'm'), 1)
        for value, unit in ((1, 'Meters'), (1000, 'Kilometers'), (0.3048, 'Feet'), (1200 / 3937, 'FeetUSSurvey')):
            if abs(scale - value) < 1e-9 * value:
                return Qgis.DistanceUnit[unit]
        return Qgis.DistanceUnit.Unknown

    def bounds(self):
        return QgsRectangle(*self._box, normalize=False)

    def hasAxisInverted(self):
        from osgeo.osr import _LON_FIRST, _NORTH

        if not self._auth.startswith('EPSG:'):
            return False
        code = self.postgisSrid()
        return code not in _LON_FIRST if self.isGeographic() else code in _NORTH

    def toProj(self):
        return self._proj if self._proj[:1] == '+' else ''

    toProj4 = toProj

    def toWkt(self, *_, **__):
        return self._wkt or _wkt(self)

    def toGeographicCrs(self):
        return QgsCoordinateReferenceSystem(4326 if '+datum=WGS84' in self._proj or self.postgisSrid() == 3857 else 4269)

    def celestialBodyName(self):
        return 'Earth'

    def isDynamic(self):
        return False

    def coordinateEpoch(self):
        return self._epoch

    def setCoordinateEpoch(self, v):
        self._epoch = v

    def validate(self):
        return self.isValid()

    def readXml(self, node):
        found = node.firstChildElement('spatialrefsys').firstChildElement('authid').text()
        return self.createFromString(found) if found else False

    def writeXml(self, node, doc):
        el, auth = doc.createElement('spatialrefsys'), doc.createElement('authid')
        auth.appendChild(doc.createTextNode(self._auth))
        el.appendChild(auth)
        node.appendChild(el)
        return True

    def __eq__(self, o):
        if not isinstance(o, QgsCoordinateReferenceSystem):
            return NotImplemented
        return self._auth == o._auth if self._auth and o._auth else self._proj == o._proj

    def __hash__(self):
        return hash(self._auth or self._proj)

    def __repr__(self):
        return f'<QgsCoordinateReferenceSystem: {self._auth or self._proj or "invalid"}>'


_WKT_METHODS = {'aea': 'Albers_Conic_Equal_Area', 'lcc': 'Lambert_Conformal_Conic_2SP', 'tmerc': 'Transverse_Mercator',
                'utm': 'Transverse_Mercator', 'merc': 'Mercator_1SP', 'laea': 'Lambert_Azimuthal_Equal_Area',
                'stere': 'Polar_Stereographic', 'cea': 'Cylindrical_Equal_Area'}


def _wkt(crs):
    """The definition as a WKT 1 text (GDAL's form)."""
    if not crs.isValid():
        return ''
    name, a, f = _ELLIPSOIDS.get(crs.ellipsoidAcronym(), _ELLIPSOIDS['EPSG:7030'])
    base = {'EPSG:7030': ('WGS 84', 'WGS_1984', 4326), 'EPSG:7019': ('NAD83', 'North_American_Datum_1983', 4269)}.get(
        crs.ellipsoidAcronym(), (name, name.replace(' ', '_'), 0))
    ident = lambda c: f',AUTHORITY["EPSG","{c}"]' if c else ''  # noqa: E731
    geo = (f'GEOGCS["{base[0]}",DATUM["{base[1]}",SPHEROID["{name}",{a:.10g},{f:.12g}]],PRIMEM["Greenwich",0],'
           f'UNIT["degree",0.0174532925199433]{ident(crs.postgisSrid() if crs.isGeographic() else base[2])}]')
    if crs.isGeographic():
        return geo
    kind, get = crs.projectionAcronym(), lambda k, d=0: float(crs._par(k, d))
    if kind == 'utm':
        zone = int(get('zone'))
        values = dict(latitude_of_origin=0, central_meridian=zone * 6 - 183, scale_factor=0.9996, false_easting=500000,
                      false_northing=10000000 if '+south' in crs._proj else 0)
    else:
        values = dict(latitude_of_origin=get('lat_0'), central_meridian=get('lon_0'))
        if kind in ('aea', 'lcc'):
            values.update(standard_parallel_1=get('lat_1'), standard_parallel_2=get('lat_2'))
        elif kind in ('tmerc', 'merc'):
            values['scale_factor'] = get('k', get('k_0', 1))
        values.update(false_easting=get('x_0'), false_northing=get('y_0'))
    more = ''.join(f',PARAMETER["{k}",{v:.15g}]' for k, v in values.items())
    ext = f',EXTENSION["PROJ4","{crs._proj}"]' if crs.postgisSrid() == 3857 else ''
    return (f'PROJCS["{crs.description() or "unnamed"}",{geo},PROJECTION["{_WKT_METHODS.get(kind, kind)}"]{more},UNIT["metre",1]'
            f'{ext}{ident(crs.postgisSrid())}]')


for _k, _v in dict(NoAuth=0, InternalCrsId=0, PostgisCrsId=1, EpsgCrsId=2).items():
    setattr(QgsCoordinateReferenceSystem, _k, _v)
scoped(QgsCoordinateReferenceSystem, 'CrsType', InternalCrsId=0, PostgisCrsId=1, EpsgCrsId=2)
scoped(QgsCoordinateReferenceSystem, 'IdentifierType', ShortString=0, MediumString=1, FullString=2)
scoped(QgsCoordinateReferenceSystem, 'WktVariant', WKT1_GDAL=0, WKT1_ESRI=1, WKT2_2015=2, WKT2_2018=3, WKT2_2019=3, WKT_PREFERRED=3,
       WKT_PREFERRED_GDAL=3)
scoped(QgsCoordinateReferenceSystem, 'Format', FormatWkt=0, FormatProj=1)


class QgsCoordinateTransformContext(Checked):
    def __init__(self, *_):
        pass

    def hasTransform(self, *_):
        return False

    def calculateCoordinateOperation(self, *_):
        return ''

    def allowFallbackTransform(self, *_):
        return False

    def coordinateOperations(self):
        return {}

    def addCoordinateOperation(self, *_):
        return False

    def clear(self):
        pass


class QgsCoordinateTransform(Checked):
    ForwardTransform, ReverseTransform = Qgis.TransformDirection
    TransformDirection = Qgis.TransformDirection

    def __init__(self, source=None, dest=None, *_):
        if isinstance(source, QgsCoordinateTransform):
            self.__dict__.update(source.__dict__)
            return
        self._a, self._b = QgsCoordinateReferenceSystem(source), QgsCoordinateReferenceSystem(dest)
        self._ctx = next((c for c in _ if isinstance(c, QgsCoordinateTransformContext)), QgsCoordinateTransformContext())

    def sourceCrs(self):
        return self._a

    def destinationCrs(self):
        return self._b

    def setSourceCrs(self, crs):
        self._a = QgsCoordinateReferenceSystem(crs)

    def setDestinationCrs(self, crs):
        self._b = QgsCoordinateReferenceSystem(crs)

    def context(self):
        return self._ctx

    def setContext(self, c):
        self._ctx = c

    def isValid(self):
        return self._a.isValid() and self._b.isValid()

    def isShortCircuited(self):
        return not self.isValid() or self._a == self._b

    def setBallparkTransformsAreAppropriate(self, *_):
        pass

    setAllowFallbackTransforms = setBallparkTransformsAreAppropriate

    @staticmethod
    def isTransformationPossible(a, b):
        return a.isValid() and b.isValid()

    def _many(self, points, direction=0):
        """Points (x, y) moved together."""
        if self.isShortCircuited() or not points:
            return points
        a, b = (self._b, self._a) if int(direction) else (self._a, self._b)
        flat = [v for p in points for v in p[:2]]
        if _host.bridge is None or not getattr(_host.bridge, 'project', None):
            _host.absent('QgsCoordinateTransform', 'no projection engine is connected')
        out = _host.bridge.project(a._proj, b._proj, _array(flat))
        out = out.to_py().tolist() if hasattr(out, 'to_py') else list(out)
        if not all(map(isfinite, out)):
            i = next(i for i, v in enumerate(out) if not isfinite(v)) // 2
            raise QgsCsException(f'{"inverse" if int(direction) else "forward"} transform of ({points[i][0]:f}, {points[i][1]:f}) '
                                 f'from {a.authid() or "the source"} to {b.authid() or "the destination"} failed')
        return list(zip(out[::2], out[1::2]))

    def transform(self, *a):
        a = list(a)
        direction = a.pop() if a and isinstance(a[-1], Qgis.TransformDirection) else 0
        if isinstance(a[0], QgsRectangle):
            return self.transformBoundingBox(a[0], direction)
        p = (float(a[0]), float(a[1])) if len(a) > 1 else (a[0].x(), a[0].y())
        return QgsPointXY(*self._many([p], direction)[0])

    def transformBoundingBox(self, r, direction=0, handle180Crossover=False):
        if self.isShortCircuited() or r.isNull() or r.isEmpty() and not r.width() and not r.height() and not r.isFinite():
            return QgsRectangle(r)
        n = 20
        x0, y0, w, h = r.xMinimum(), r.yMinimum(), r.width(), r.height()
        out = self._many([(x0 + w * i / n, y0 + h * j / n) for i in range(n + 1) for j in range(n + 1)], direction)
        xs, ys = [p[0] for p in out], [p[1] for p in out]
        return QgsRectangle(min(xs), min(ys), max(xs), max(ys))

    def transformPolygon(self, *_):
        _host.absent('QgsCoordinateTransform.transformPolygon')

    def scaleFactor(self, extent):
        d = QgsDistanceArea()
        c = extent.center()
        a, b = self.transform(c), self.transform(QgsPointXY(c.x() + extent.width() / 1000, c.y()))
        return a.distance(b) / (extent.width() / 1000) if d else 1.0

    def instantiatedCoordinateOperationDetails(self):
        """Only what is known here: the definitions of both systems. There is no choice of operations, so no name or accuracy."""
        d = QgsDatumTransform.TransformDetails()
        d.proj, d.isAvailable = f'{self._a._proj} -> {self._b._proj}', True
        return d

    def coordinateOperation(self):
        return ''

    def __eq__(self, o):
        return isinstance(o, QgsCoordinateTransform) and self._a == o._a and self._b == o._b

    __hash__ = object.__hash__


def _array(values):
    if _host.bridge is None or getattr(_host.bridge, 'plain', False):
        return values
    from array import array

    from pyodide.ffi import to_js

    return to_js(array('d', values))


# Measuring on the ellipsoid


def _inverse(a, f, lon1, lat1, lon2, lat2):
    """Length in metres and bearings (radians) of the shortest line between two positions in degrees (Vincenty 1975)."""
    if lon1 == lon2 and lat1 == lat2:
        return 0.0, 0.0, 0.0
    b = a * (1 - f)
    dl = radians((lon2 - lon1 + 540) % 360 - 180)
    u1, u2 = atan((1 - f) * tan(radians(lat1))), atan((1 - f) * tan(radians(lat2)))
    s1, c1, s2, c2 = sin(u1), cos(u1), sin(u2), cos(u2)
    lam = dl
    for _ in range(200):
        sl, cl = sin(lam), cos(lam)
        ss = sqrt((c2 * sl) ** 2 + (c1 * s2 - s1 * c2 * cl) ** 2)
        if ss == 0:
            return 0.0, 0.0, 0.0
        cs = s1 * s2 + c1 * c2 * cl
        sigma = atan2(ss, cs)
        sa = c1 * c2 * sl / ss
        c2a = 1 - sa * sa
        cm = cs - 2 * s1 * s2 / c2a if c2a > 1e-15 else 0.0
        c = f / 16 * c2a * (4 + f * (4 - 3 * c2a))
        last, lam = lam, dl + (1 - c) * f * sa * (sigma + c * ss * (cm + c * cs * (2 * cm * cm - 1)))
        if abs(lam - last) < 1e-13:
            break
    u = c2a * (a * a - b * b) / (b * b)
    k = (sqrt(1 + u) - 1) / (sqrt(1 + u) + 1)
    big, small = (1 + k * k / 4) / (1 - k), k * (1 - 3 * k * k / 8)
    ds = small * ss * (cm + small / 4 * (cs * (2 * cm * cm - 1) - small / 6 * cm * (4 * ss * ss - 3) * (4 * cm * cm - 3)))
    return b * big * (sigma - ds), atan2(c2 * sl, c1 * s2 - s1 * c2 * cl), atan2(c1 * sl, c1 * s2 * cl - s1 * c2)


def _direct(a, f, lon1, lat1, distance, bearing):
    b = a * (1 - f)
    u1 = atan((1 - f) * tan(radians(lat1)))
    s1, c1, ca, sa1 = sin(u1), cos(u1), cos(bearing), sin(bearing)
    sigma1, sa = atan2(tan(u1), ca), c1 * sa1
    c2a = 1 - sa * sa
    u = c2a * (a * a - b * b) / (b * b)
    k = (sqrt(1 + u) - 1) / (sqrt(1 + u) + 1)
    big, small = (1 + k * k / 4) / (1 - k), k * (1 - 3 * k * k / 8)
    sigma = start = distance / (b * big)
    for _ in range(200):
        cm, ss, cs = cos(2 * sigma1 + sigma), sin(sigma), cos(sigma)
        last = sigma
        sigma = start + small * ss * (cm + small / 4 * (cs * (2 * cm * cm - 1) - small / 6 * cm * (4 * ss * ss - 3) * (
            4 * cm * cm - 3)))
        if abs(sigma - last) < 1e-14:
            break
    cm, ss, cs = cos(2 * sigma1 + sigma), sin(sigma), cos(sigma)
    lat = atan2(s1 * cs + c1 * ss * ca, (1 - f) * sqrt(sa * sa + (s1 * ss - c1 * cs * ca) ** 2))
    lam = atan2(ss * sa1, c1 * cs - s1 * ss * ca)
    c = f / 16 * c2a * (4 + f * (4 - 3 * c2a))
    lon = lam - (1 - c) * f * sa * (sigma + c * ss * (cm + c * cs * (2 * cm * cm - 1)))
    return (lon1 + degrees(lon) + 540) % 360 - 180, degrees(lat)


def _geodesic_area(a, f, ring):
    """Signed area of a ring in degrees. Each edge's strip down to the equator is measured on the sphere of the same
    area, with great circles for edges."""
    e2 = f * (2 - f)
    e = sqrt(e2)
    q = lambda s: (1 - e2) * (s / (1 - e2 * s * s) + atanh(e * s) / e) if e else 2 * s  # noqa: E731
    qp = q(1.0)
    r2 = a * a * qp / 2
    t = [tan(asin(max(-1.0, min(1.0, q(sin(radians(p[1]))) / qp))) / 2) for p in ring]
    total = 0.0
    for i in range(len(ring) - 1):
        dl = radians((ring[i + 1][0] - ring[i][0] + 540) % 360 - 180)
        total += 2 * atan2(tan(dl / 2) * (t[i] + t[i + 1]), 1 + t[i] * t[i + 1])
    return total * r2


class QgsEllipsoidUtils:
    class EllipsoidParameters:
        valid = False

    class EllipsoidDefinition:
        pass

    @staticmethod
    def ellipsoidParameters(name):
        p = QgsEllipsoidUtils.EllipsoidParameters()
        name = {'WGS84': 'EPSG:7030', 'GRS80': 'EPSG:7019'}.get(name, name)
        p.useCustomParameters = False
        if name in _ELLIPSOIDS:
            _, p.semiMajor, p.inverseFlattening = _ELLIPSOIDS[name]
            p.valid = True
        elif name.startswith('PARAMETER:'):
            _, a, b = name.split(':')
            p.semiMajor, b = float(a), float(b)
            p.inverseFlattening = p.semiMajor / (p.semiMajor - b) if p.semiMajor != b else 0.0
            p.valid = p.useCustomParameters = True
        if p.valid:
            p.semiMinor = p.semiMajor * (1 - (1 / p.inverseFlattening if p.inverseFlattening else 0))
            p.crs = QgsCoordinateReferenceSystem(4326)
        return p

    @staticmethod
    def acronyms():
        return ['NONE', *_ELLIPSOIDS]

    @staticmethod
    def definitions():
        out = []
        for key, (name, *_) in _ELLIPSOIDS.items():
            d = QgsEllipsoidUtils.EllipsoidDefinition()
            d.acronym, d.description, d.parameters = key, f'{name} ({key})', QgsEllipsoidUtils.ellipsoidParameters(key)
            out.append(d)
        return out


class QgsDistanceArea(Checked):
    def __init__(self, other=None):
        self._crs, self._ell, self._p, self._to = QgsCoordinateReferenceSystem(), 'NONE', None, None
        if other is not None:
            self.__dict__.update(other.__dict__)

    def _ready(self):
        self._to = None
        if self._p and self._crs.isValid() and not self._crs.isGeographic():
            geo = '+proj=longlat ' + ' '.join(re.findall(r'\+(?:datum|ellps|towgs84)=\S+', self._crs._proj) or [_W84]) + ' +no_defs'
            self._to = QgsCoordinateTransform(self._crs, QgsCoordinateReferenceSystem(
                'EPSG:4326' if self._crs.postgisSrid() == 3857 or self._crs._proj[0] != '+' else geo))

    def setSourceCrs(self, crs, *_):
        self._crs = QgsCoordinateReferenceSystem(crs)
        self._ready()

    def sourceCrs(self):
        return self._crs

    def setEllipsoid(self, *a):
        name = a[0] if len(a) == 1 else f'PARAMETER:{a[0]}:{a[1]}'
        p = QgsEllipsoidUtils.ellipsoidParameters(name)
        self._ell, self._p = (name, p) if p.valid else ('NONE', None)
        self._ready()
        return p.valid or name == 'NONE'

    def ellipsoid(self):
        return self._ell

    def ellipsoidCrs(self):
        return QgsCoordinateReferenceSystem(4326) if self._p else QgsCoordinateReferenceSystem()

    def willUseEllipsoid(self):
        return self._p is not None

    def ellipsoidSemiMajor(self):
        return self._p.semiMajor if self._p else -1.0

    def ellipsoidSemiMinor(self):
        return self._p.semiMinor if self._p else -1.0

    def ellipsoidInverseFlattening(self):
        return self._p.inverseFlattening if self._p else -1.0

    def lengthUnits(self):
        return Qgis.DistanceUnit.Meters if self._p else self._crs.mapUnits()

    def areaUnits(self):
        return Qgis.AreaUnit.SquareMeters if self._p else QgsUnitTypes.distanceToAreaUnit(self._crs.mapUnits())

    def _af(self):
        return self._p.semiMajor, 1 / self._p.inverseFlattening if self._p.inverseFlattening else 0.0

    def _geo(self, pts):
        return self._to._many(pts) if self._to else pts

    def _line(self, pts):
        total = 0.0
        if self._p:
            pts = self._geo([p[:2] for p in pts])
            for a, b in zip(pts, pts[1:]):
                total += _inverse(*self._af(), *a, *b)[0]
        else:
            for a, b in zip(pts, pts[1:]):
                total += sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)
        return total

    def _area(self, ring):
        if self._p:
            return abs(_geodesic_area(*self._af(), self._geo([p[:2] for p in ring])))
        from ._geometry import _signed_area

        return abs(_signed_area(ring))

    def measureLine(self, *a):
        return self._line([(p.x(), p.y()) for p in (a if len(a) == 2 else a[0])])

    def measureLength(self, g):
        g = g if isinstance(g, QgsGeometry) else QgsGeometry(g)
        return sum(self._line(p) for p in g._lines()) if g.type() == 1 else 0.0

    def measurePerimeter(self, g):
        return sum(self._line(p) for p in g._lines()) if g.type() == 2 else 0.0

    def measureArea(self, g):
        if g.type() != 2:
            return 0.0
        return sum(max(self._area(part[0]) - sum(map(self._area, part[1:])), 0.0) for part in g._rings() if part)

    def measurePolygon(self, points):
        ring = [(p.x(), p.y()) for p in points]
        return self._area(ring + ring[:1]) if ring else 0.0

    def bearing(self, a, b):
        if self._p:
            p, q = self._geo([(a.x(), a.y()), (b.x(), b.y())])
            return _inverse(*self._af(), *p, *q)[1]
        return atan2(b.x() - a.x(), b.y() - a.y())

    def measureLineProjected(self, p, distance=1, azimuth=pi / 2):
        if self._p and self._crs.isGeographic():
            q = self.computeSpheroidProject(p, distance, azimuth)
        else:
            q = p.project(distance, degrees(azimuth))
        return self.measureLine(p, q), q

    def computeSpheroidProject(self, p, distance=1, azimuth=pi / 2):
        return QgsPointXY(*_direct(*self._af(), p.x(), p.y(), distance, azimuth))

    def convertLengthMeasurement(self, length, unit):
        return length * QgsUnitTypes.fromUnitToUnitFactor(self.lengthUnits(), unit)

    def convertAreaMeasurement(self, area, unit):
        return area * QgsUnitTypes.fromUnitToUnitFactor(self.areaUnits(), unit)

    @staticmethod
    def formatDistance(value, digits, unit, keepBaseUnit=False):
        return QgsUnitTypes.formatDistance(value, digits, unit, keepBaseUnit)

    @staticmethod
    def formatArea(value, digits, unit, keepBaseUnit=False):
        return QgsUnitTypes.formatArea(value, digits, unit, keepBaseUnit)


class QgsCoordinateReferenceSystemRegistry(QObject):
    userCrsAdded = pyqtSignal(str)
    crsDefinitionsChanged = pyqtSignal()

    def crsDbRecords(self):
        return []

    def addUserCrs(self, *_):
        _host.absent('QgsCoordinateReferenceSystemRegistry.addUserCrs')


class QgsProjUtils:
    @staticmethod
    def projVersionMajor():
        return 9


class QgsDatumTransform:
    class TransformDetails:
        def __init__(self):
            self.proj = self.name = self.authority = self.code = self.scope = self.remarks = self.areaOfUse = ''
            self.accuracy, self.isAvailable, self.bounds, self.grids, self.operationDetails = -1.0, False, QgsRectangle(), [], []
