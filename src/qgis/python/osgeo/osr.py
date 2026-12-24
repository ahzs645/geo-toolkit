"""Coordinate systems and transformations with GDAL's calls and GDAL 3's axis order. A definition is held as a WKT 1 tree;
the projecting is the page's, as for QgsCoordinateTransform."""
import copy
import math
import re

from qgis import _host

from . import _vector, fill
from ._vector import Known, _options, fail

__getattr__ = fill('osr', globals())
UseExceptions, DontUseExceptions, GetUseExceptions = _vector.UseExceptions, _vector.DontUseExceptions, _vector.using
OAMS_TRADITIONAL_GIS_ORDER, OAMS_AUTHORITY_COMPLIANT, OAMS_CUSTOM = 0, 1, 2
OAO_Other, OAO_North, OAO_South, OAO_East, OAO_West, OAO_Up, OAO_Down = range(7)
OGRERR_NONE, OGRERR_NOT_ENOUGH_DATA, OGRERR_NOT_ENOUGH_MEMORY, OGRERR_UNSUPPORTED_GEOMETRY_TYPE, OGRERR_UNSUPPORTED_OPERATION = range(5)
OGRERR_CORRUPT_DATA, OGRERR_FAILURE, OGRERR_UNSUPPORTED_SRS, OGRERR_INVALID_HANDLE = 5, 6, 7, 8
SRS_DN_NAD27, SRS_DN_NAD83, SRS_DN_WGS72, SRS_DN_WGS84 = 'North_American_Datum_1927', 'North_American_Datum_1983', 'WGS_1972', 'WGS_1984'
SRS_UL_METER, SRS_UL_FOOT, SRS_UL_US_FOOT, SRS_UA_DEGREE, SRS_UA_RADIAN = 'Meter', 'Foot (International)', 'Foot_US', 'degree', 'radian'
SRS_PM_GREENWICH, SRS_WGS84_SEMIMAJOR, SRS_WGS84_INVFLATTENING = 'Greenwich', 6378137.0, 298.257223563
SRS_PP_CENTRAL_MERIDIAN, SRS_PP_LATITUDE_OF_ORIGIN, SRS_PP_SCALE_FACTOR = 'central_meridian', 'latitude_of_origin', 'scale_factor'
SRS_PP_FALSE_EASTING, SRS_PP_FALSE_NORTHING = 'false_easting', 'false_northing'
SRS_PP_STANDARD_PARALLEL_1, SRS_PP_STANDARD_PARALLEL_2 = 'standard_parallel_1', 'standard_parallel_2'
SRS_PP_LATITUDE_OF_CENTER, SRS_PP_LONGITUDE_OF_CENTER = 'latitude_of_center', 'longitude_of_center'

# What a code's name says about its base: datum, its code, spheroid, the code of the geographic system, ESRI's names for both
_SPHEROIDS = {'WGS84': ('WGS 84', 6378137, 298.257223563, 7030), 'GRS80': ('GRS 1980', 6378137, 298.257222101, 7019),
              'airy': ('Airy 1830', 6377563.396, 299.3249646, 7001), 'bessel': ('Bessel 1841', 6377397.155, 299.1528128, 7004),
              'clrk66': ('Clarke 1866', 6378206.4, 294.978698213898, 7008), 'intl': ('International 1924', 6378388, 297, 7022),
              'krass': ('Krassowsky 1940', 6378245, 298.3, 7024), 'clrk80': ('Clarke 1880 (RGS)', 6378249.145, 293.465, 7012),
              'clrk80ign': ('Clarke 1880 (IGN)', 6378249.2, 293.466021293627, 7011), 'WGS72': ('WGS 72', 6378135, 298.26, 7043),
              'aust_SA': ('Australian National Spheroid', 6378160, 298.25, 7003), 'IAG75': ('IAG 1975', 6378140, 298.257, 7049),
              'CGCS': ('CGCS2000', 6378137, 298.257222101, 1024), 'GRS67': ('GRS 1967', 6378160, 298.247167427, 7036),
              'evrst30': ('Everest 1830 (1937 Adjustment)', 6377276.345, 300.8017, 7015), 'sphere': ('Normal Sphere (r=6370997)', 6370997, 0, 0)}
_DATUMS = {
    'WGS 84': ('WGS_1984', 6326, 'WGS84', 4326, 'WGS_1984', 'WGS_1984'),
    'NAD83': ('North_American_Datum_1983', 6269, 'GRS80', 4269, 'North_American_1983', 'NAD_1983'),
    'NAD27': ('North_American_Datum_1927', 6267, 'clrk66', 4267, 'North_American_1927', 'NAD_1927'),
    'NAD83(CSRS)': ('NAD83_Canadian_Spatial_Reference_System', 6140, 'GRS80', 4617, 'North_American_1983_CSRS', 'NAD_1983_CSRS'),
    'ETRS89': ('European_Terrestrial_Reference_System_1989', 6258, 'GRS80', 4258, 'ETRS_1989', 'ETRS_1989'),
    'GDA94': ('Geocentric_Datum_of_Australia_1994', 6283, 'GRS80', 4283, 'GDA_1994', 'GDA_1994'),
    'GDA2020': ('Geocentric_Datum_of_Australia_2020', 1168, 'GRS80', 7844, 'GDA2020', 'GDA2020'),
    'NZGD2000': ('New_Zealand_Geodetic_Datum_2000', 6167, 'GRS80', 4167, 'NZGD_2000', 'NZGD_2000'),
    'OSGB36': ('Ordnance_Survey_of_Great_Britain_1936', 6277, 'airy', 4277, 'OSGB_1936', 'OSGB_1936'),
    'RGF93 v1': ('Reseau_Geodesique_Francais_1993_v1', 6171, 'GRS80', 4171, 'RGF_1993', 'RGF_1993'),
    'WGS 72': ('World_Geodetic_System_1972', 6322, 'WGS72', 4322, 'WGS_1972', 'WGS_1972'),
    'DHDN': ('Deutsches_Hauptdreiecksnetz', 6314, 'bessel', 4314, 'Deutsches_Hauptdreiecksnetz', 'DHDN'),
    'ED50': ('European_Datum_1950', 6230, 'intl', 4230, 'European_1950', 'ED_1950'),
    'Pulkovo 1942': ('Pulkovo_1942', 6284, 'krass', 4284, 'Pulkovo_1942', 'Pulkovo_1942'),
    'JGD2000': ('Japanese_Geodetic_Datum_2000', 6612, 'GRS80', 4612, 'JGD_2000', 'JGD_2000'),
    'China Geodetic Coordinate System 2000': ('China_2000', 1043, 'CGCS', 4490, 'China_Geodetic_Coordinate_System_2000', 'CGCS2000'),
    'Xian 1980': ('Xian_1980', 6610, 'IAG75', 4610, 'Xian_1980', 'Xian_1980'),
    'SWEREF99': ('SWEREF_99', 6619, 'GRS80', 4619, 'SWEREF99', 'SWEREF99'),
    'SIRGAS 2000': ('Sistema_de_Referencia_Geocentrico_para_las_AmericaS_2000', 6674, 'GRS80', 4674, 'SIRGAS_2000', 'SIRGAS_2000'),
    'Hartebeesthoek94': ('Hartebeesthoek94', 6148, 'WGS84', 4148, 'Hartebeesthoek_1994', 'Hartebeesthoek94'),
    'Amersfoort': ('Amersfoort', 6289, 'bessel', 4289, 'Amersfoort', 'Amersfoort'),
    'BD72': ('Reseau_National_Belge_1972', 6313, 'intl', 4313, 'Belge_1972', 'Belge_1972'),
    'LUREF': ('Luxembourg_Reference_Frame', 6181, 'intl', 4181, 'Luxembourg_1930', 'Luxembourg_1930'),
}
_DATUMS.update({'ETRS89-extended': _DATUMS['ETRS89'], 'RGF93': _DATUMS['RGF93 v1'], 'CGCS2000': _DATUMS['China Geodetic Coordinate System 2000'],
                'WGS 84 (CRS84)': _DATUMS['WGS 84']})
_MOVED = {'North_American_Datum_1927': '+ellps=clrk66 +towgs84=-8,160,176',
          'Ordnance_Survey_of_Great_Britain_1936': '+ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489'}
_ESRI = {'NAD83 / BC Albers': 'NAD_1983_BC_Environment_Albers', 'NAD83(CSRS) / BC Albers': 'NAD_1983_CSRS_BC_Environment_Albers',
         'OSGB36 / British National Grid': 'British_National_Grid', 'ETRS89-extended / LAEA Europe': 'ETRS_1989_LAEA',
         'NZGD2000 / New Zealand Transverse Mercator 2000': 'NZGD_2000_New_Zealand_Transverse_Mercator',
         'WGS 84 / Pseudo-Mercator': 'WGS_1984_Web_Mercator_Auxiliary_Sphere', 'NAD83 / Conus Albers': 'NAD_1983_Contiguous_USA_Albers',
         'WGS 84 / World Mercator': 'WGS_1984_World_Mercator', 'NAD83 / Alberta 10-TM (Forest)': 'NAD_1983_10TM_AEP_Forest',
         'NAD83 / Alberta 10-TM (Resource)': 'NAD_1983_10TM_AEP_Resource', 'NAD83 / Statistics Canada Lambert': 'NAD_1983_Statistics_Canada_Lambert',
         'NAD83 / Canada Atlas Lambert': 'NAD_1983_Canada_Atlas_Lambert'}

# proj's name, WKT's, ESRI's, then the parameters: WKT's name, proj's, the value when it isn't said
_FE, _FN = ('false_easting', 'x_0', 0), ('false_northing', 'y_0', 0)
_LAT, _LON, _K = ('latitude_of_origin', 'lat_0', 0), ('central_meridian', 'lon_0', 0), ('scale_factor', 'k', 1)
_CLAT, _CLON = ('latitude_of_center', 'lat_0', 0), ('longitude_of_center', 'lon_0', 0)
_S1, _S2 = ('standard_parallel_1', 'lat_1', 0), ('standard_parallel_2', 'lat_2', 0)
_METHODS = [
    ('tmerc', 'Transverse_Mercator', 'Transverse_Mercator', [_LAT, _LON, _K, _FE, _FN]),
    ('aea', 'Albers_Conic_Equal_Area', 'Albers', [_CLAT, _CLON, _S1, _S2, _FE, _FN]),
    ('lcc', 'Lambert_Conformal_Conic_2SP', 'Lambert_Conformal_Conic', [_LAT, _LON, _S1, _S2, _FE, _FN]),
    ('lcc', 'Lambert_Conformal_Conic_1SP', 'Lambert_Conformal_Conic', [('latitude_of_origin', 'lat_1', 0), _LON, _K, _FE, _FN]),
    ('laea', 'Lambert_Azimuthal_Equal_Area', 'Lambert_Azimuthal_Equal_Area', [_CLAT, _CLON, _FE, _FN]),
    ('merc', 'Mercator_1SP', 'Mercator', [_LON, _K, _FE, _FN]),
    ('merc', 'Mercator_2SP', 'Mercator', [('standard_parallel_1', 'lat_ts', 0), _LON, _FE, _FN]),
    ('stere', 'Polar_Stereographic', 'Stereographic', [('latitude_of_origin', 'lat_ts', 90), _LON, _FE, _FN]),
    ('stere', 'Stereographic', 'Stereographic', [_LAT, _LON, _K, _FE, _FN]),
    ('sterea', 'Oblique_Stereographic', 'Double_Stereographic', [_LAT, _LON, _K, _FE, _FN]),
    ('cea', 'Cylindrical_Equal_Area', 'Cylindrical_Equal_Area', [('standard_parallel_1', 'lat_ts', 0), _LON, _FE, _FN]),
    ('eqc', 'Equirectangular', 'Equidistant_Cylindrical', [_LAT, _LON, ('standard_parallel_1', 'lat_ts', 0), _FE, _FN]),
    ('aeqd', 'Azimuthal_Equidistant', 'Azimuthal_Equidistant', [_CLAT, _CLON, _FE, _FN]),
    ('eqdc', 'Equidistant_Conic', 'Equidistant_Conic', [_CLAT, _CLON, _S1, _S2, _FE, _FN]),
    (
        'omerc',
        'Hotine_Oblique_Mercator_Azimuth_Center',
        'Hotine_Oblique_Mercator_Azimuth_Center',
        [
            ('latitude_of_center', 'lat_0', 0),
            ('longitude_of_center', 'lonc', 0),
            ('azimuth', 'alpha', 0),
            ('rectified_grid_angle', 'gamma', 0),
            _K,
            _FE,
            _FN,
        ],
    ),
    (
        'omerc',
        'Hotine_Oblique_Mercator',
        'Hotine_Oblique_Mercator_Azimuth_Natural_Origin',
        [
            ('latitude_of_center', 'lat_0', 0),
            ('longitude_of_center', 'lonc', 0),
            ('azimuth', 'alpha', 0),
            ('rectified_grid_angle', 'gamma', 0),
            _K,
            _FE,
            _FN,
        ],
    ),
    ('somerc', 'Swiss_Oblique_Mercator', 'Hotine_Oblique_Mercator_Azimuth_Center', [_LAT, _LON, _K, _FE, _FN]),
    ('poly', 'Polyconic', 'Polyconic', [_LAT, _LON, _FE, _FN]),
    ('cass', 'Cassini_Soldner', 'Cassini', [_LAT, _LON, _FE, _FN]),
    ('gnom', 'Gnomonic', 'Gnomonic', [_LAT, _LON, _FE, _FN]),
    ('ortho', 'Orthographic', 'Orthographic', [_LAT, _LON, _FE, _FN]),
    ('nzmg', 'New_Zealand_Map_Grid', 'New_Zealand_Map_Grid', [_LAT, _LON, _FE, _FN]),
    ('moll', 'Mollweide', 'Mollweide', [_LON, _FE, _FN]),
    ('robin', 'Robinson', 'Robinson', [_CLON, _FE, _FN]),
    ('sinu', 'Sinusoidal', 'Sinusoidal', [_CLON, _FE, _FN]),
    ('mill', 'Miller_Cylindrical', 'Miller_Cylindrical', [_CLAT, _CLON, _FE, _FN]),
    ('vandg', 'VanDerGrinten', 'Van_der_Grinten_I', [_LON, _FE, _FN]),
    ('eck4', 'Eckert_IV', 'Eckert_IV', [_LON, _FE, _FN]),
    ('eck6', 'Eckert_VI', 'Eckert_VI', [_LON, _FE, _FN]),
    ('gall', 'Gall_Stereographic', 'Gall_Stereographic', [_LON, _FE, _FN]),
]
_WKT2 = {
    'transverse mercator': 'Transverse_Mercator',
    'albers equal area': 'Albers_Conic_Equal_Area',
    'lambert conic conformal (2sp)': 'Lambert_Conformal_Conic_2SP',
    'lambert conic conformal (1sp)': 'Lambert_Conformal_Conic_1SP',
    'lambert azimuthal equal area': 'Lambert_Azimuthal_Equal_Area',
    'mercator (variant a)': 'Mercator_1SP',
    'mercator (variant b)': 'Mercator_2SP',
    'popular visualisation pseudo mercator': 'Mercator_1SP',
    'polar stereographic (variant b)': 'Polar_Stereographic',
    'polar stereographic (variant a)': 'Stereographic',
    'oblique stereographic': 'Oblique_Stereographic',
    'lambert cylindrical equal area': 'Cylindrical_Equal_Area',
    'equidistant cylindrical': 'Equirectangular',
    'hotine oblique mercator (variant b)': 'Hotine_Oblique_Mercator_Azimuth_Center',
    'hotine oblique mercator (variant a)': 'Hotine_Oblique_Mercator',
}
_UNITS = {'m': ('metre', 1.0, 9001), 'us-ft': ('US survey foot', 1200 / 3937, 9003), 'ft': ('foot', 0.3048, 9002), 'km': ('kilometre', 1000.0, 9036)}
_DEGREE = math.pi / 180
_GOOGLE = '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs'

# Projected EPSG codes whose first axis is northing, and geographic ones whose first is longitude
_NORTH = {
    n
    for r in (
        '2036 2044-2045 2081-2083 2085-2086 2091-2093 2096-2098 2105-2132 2166-2180 2193 2199-2200 2206-2212 2319-2549 2551-2735 2738-2758 '
        '2935-2941 2953 3006-3030 3034-3035 3038-3051 3058-3059 3068 3114-3118 3120 3126-3140 3146-3147 3150-3152 3300-3301 3328-3335 3346 '
        '3350-3352 3366 3386-3390 3396-3399 3407 3414 3416 3764 3788-3793 3795-3796 3833-3854 3873-3885 4026 4037-4038 4417 4434 4491-4554 '
        '4568-4589 4652-4656 4766-4800 4812 4822 4839-4880 5048 5105-5130 5167-5188 5253-5259 5269-5275 5343-5349 5367 5479-5482 5518-5520 '
        '5562-5588 5632-5639 5651-5653 6244-6275 6362 6372-6387 6669-6687 6707-6709 6870-6876 6962 7799-7801 7825-7831 8433-8441 9039-9040 '
        '9221-9222 9249-9250 9252 9254 9271-9285 9377 9498 9821 9831-9841 9851-9865 9895 10286 10288 10290 10306 10329 10833-10837 '
        '10979-10980 11012-11019 11114-11118 11142 11144 11146 11148 20004-20032 20064-20092 20904-20932 21004-21032 21207-21264 '
        '21307-21483 21891-22031 22034 22104-22197 22240 23301-23333 25884 27205-27232 27391-27398 28402-28492 29701-29702 30161-30179 '
        '30800 31251-31297 31462-31469 31700 32661 32761'
    ).split()
    for a, _, b in [r.partition('-')]
    for n in range(int(a), int(b or a) + 1)
}
_LON_FIRST = {7035, 7037, 7039, 7041, 7084, 7086, 7088, 7133, 8902, 9779, 9784, 10307, 10312, 10673}


class _Raw(str):
    """A word or number in WKT that isn't quoted."""


def _node(word, *more):
    return [word, *more]


def _n(v, esri=False):
    t = f'{v:.15g}'
    return _Raw(t + '.0' if esri and re.fullmatch(r'-?\d+', t) else t)


def _ident(code, who='EPSG'):
    return _node('AUTHORITY', who, str(code))


def _parse(text):
    toks = re.findall(r'"(?:[^"]|"")*"|[\[\](),]|[^\s\[\](),"]+', text)
    at = 0

    def node():
        nonlocal at
        out = [toks[at].upper()]
        at += 1
        if toks[at] not in '[(':
            raise ValueError("missing [")
        while toks[at] not in '])':
            at += 1
            t = toks[at]
            if t in '])':
                break
            if t[0] == '"':
                out.append(t[1:-1].replace('""', '"'))
                at += 1
            elif toks[at + 1] in '[(':
                out.append(node())
            else:
                out.append(_Raw(t))
                at += 1
        at += 1
        return out

    try:
        return node()
    except IndexError:
        raise ValueError('missing ]') from None


def _write(t, pretty=False, depth=0):
    parts = []
    for v in t[1:]:
        if isinstance(v, list):
            parts.append(('\n' + '    ' * (depth + 1) if pretty else '') + _write(v, pretty, depth + 1))
        else:
            parts.append(v if isinstance(v, _Raw) else '"' + v.replace('"', '""') + '"')
    return f'{t[0]}[{",".join(parts)}]'


def _kids(t, word):
    return [k for k in t[1:] if isinstance(k, list) and k[0] == word]


def _find(t, word):
    """GDAL looks at a node's own parts before it looks inside them."""
    if t is None:
        return None
    if t[0] == word:
        return t
    own = _kids(t, word)
    return own[0] if own else next((f for k in t[1:] if isinstance(k, list) and (f := _find(k, word)) is not None), None)


def _without(t, words):
    return [t[0], *(_without(k, words) if isinstance(k, list) else k for k in t[1:] if not (isinstance(k, list) and k[0] in words))]


def _pars(text):
    return {k: v for k, _, v in (p.lstrip('+').partition('=') for p in text.split() if p.startswith('+'))}


def _base(p, name, code=None):
    """The GEOGCS of a proj definition. `name` is a listed one's, or None for "unknown"."""
    known = _DATUMS.get(name)
    if known is None and name is None:
        said = {'WGS84': 'WGS 84', 'NAD83': 'NAD83', 'NAD27': 'NAD27', 'OSGB36': 'OSGB36', 'potsdam': 'DHDN'}.get(
            p.get('datum', '' if 'ellps' in p or 'a' in p or 'R' in p else 'WGS84')
        )
        known = _DATUMS.get(said)
    shift = p.get('towgs84')
    shifts = [float(v) for v in shift.split(',')] if shift and name is None else []
    move = [_node('TOWGS84', *(_n(v) for v in shifts + [0.0] * (7 - len(shifts))))] if shifts else []
    if known:
        datum, key = [known[0]], known[2]
        tail = [_ident(known[1])]
    else:
        key = p.get('ellps') or ('WGS84' if 'a' not in p and 'R' not in p else None)
        tail = []
        datum = [
            re.sub(r'\W+', '_', name).strip('_') if name else f'Unknown based on {_SPHEROIDS[key][0]} ellipsoid' if key in _SPHEROIDS else 'unknown'
        ]
    if key in _SPHEROIDS:
        s = _SPHEROIDS[key]
        ball = _node('SPHEROID', s[0], _n(s[1]), _n(s[2]), *([_ident(s[3])] if s[3] else []))
    else:
        a = float(p.get('a') or p.get('R') or 6378137)
        rf = float(p['rf']) if 'rf' in p else a / (a - b) if (b := float(p.get('b', a))) != a else 0
        ball = _node('SPHEROID', 'unknown', _n(a), _n(rf))
    pm = p.get('pm', '0')
    pm = (
        ('Paris', 2.33722917, 8903)
        if pm == 'paris'
        else ('Greenwich', 0, 8901)
        if float(pm if re.fullmatch(r'[-\d.]+', pm) else 0) == 0
        else ('unknown', float(pm), 0)
    )
    code = known[3] if known and name else code
    return _node('GEOGCS', name.replace('-extended', '') if name else 'unknown', _node('DATUM', *datum, ball, *move, *tail),
                 _node('PRIMEM', pm[0], _n(pm[1]), *([_ident(pm[2])] if pm[2] else [])), _node('UNIT', 'degree', _n(_DEGREE), _ident(9122)),
                 *([_ident(code)] if code else []))


_LATLON = [_node('AXIS', 'Latitude', _Raw('NORTH')), _node('AXIS', 'Longitude', _Raw('EAST'))]


def _axes(t, first):
    """Puts a tree's axes in: `first` is 'lat', 'lon', 'north', 'east' or a pole's."""
    t = [k for k in t if not (isinstance(k, list) and k[0] == 'AXIS')]
    if first in ('lat', 'lon'):
        axes = _LATLON if first == 'lat' else _LATLON[::-1]
    else:
        way = {'to north': ('NORTH', 'NORTH'), 'to south': ('SOUTH', 'SOUTH')}.get(first, ('EAST', 'NORTH'))
        axes = [_node('AXIS', 'Easting', _Raw(way[0])), _node('AXIS', 'Northing', _Raw(way[1]))]
        axes = axes[::-1] if first == 'north' else axes
    at = next((i for i, k in enumerate(t) if isinstance(k, list) and k[0] in ('EXTENSION', 'AUTHORITY') and i > 1), len(t))
    return [*t[:at], *copy.deepcopy(axes), *t[at:]]


def _build(proj, name=None, auth=None):
    """The WKT 1 tree of a proj definition, or None. `auth` is (who, code)."""
    p = _pars(proj)
    kind, base = p.get('proj'), name.split(' / ')[0] if name else None
    code = int(auth[1]) if auth and auth[0] == 'EPSG' and str(auth[1]).isdigit() else None
    tail = [_ident(auth[1], auth[0])] if auth else []
    if kind in ('longlat', 'latlong'):
        t = _base(p, base)
        t = [k for k in t if not (isinstance(k, list) and k[0] == 'AUTHORITY')] + tail
        t[1] = name or 'unknown'
        return _axes(t, 'lat' if code and code not in _LON_FIRST else 'lon')
    unit = _UNITS.get(p.get('units', 'm')) or ('unknown', 1.0, 0)
    if 'to_meter' in p:
        size = float(p['to_meter'])
        unit = next((u for u in _UNITS.values() if abs(u[1] - size) < 1e-9), ('unknown', size, 0))
    if kind == 'utm':
        zone = int(float(p.get('zone', 0)))
        if not 1 <= zone <= 60:
            return None
        p = {**p, 'lat_0': 0, 'lon_0': zone * 6 - 183, 'k': 0.9996, 'x_0': 500000, 'y_0': 10000000 if 'south' in p else 0}
        kind = 'tmerc'
    google = kind == 'merc' and p.get('a') and p.get('a') == p.get('b')
    if google:
        geo = _base({'datum': 'WGS84'}, 'WGS 84')
        name = name or 'WGS 84 / Pseudo-Mercator'
    else:
        geo = _base(p, base)
    if 'k_0' in p:
        p['k'] = p['k_0']
    wanted = {
        'lcc': 'Lambert_Conformal_Conic_2SP' if 'lat_2' in p and p['lat_2'] != p.get('lat_1') else 'Lambert_Conformal_Conic_1SP',
        'merc': 'Mercator_2SP' if float(p.get('lat_ts', 0)) and not google else 'Mercator_1SP',
        'stere': 'Polar_Stereographic' if abs(float(p.get('lat_0', 0))) == 90 and ('lat_ts' in p or float(p.get('k', 1)) == 1) else 'Stereographic',
        'omerc': 'Hotine_Oblique_Mercator' if 'no_uoff' in p or 'no_off' in p else 'Hotine_Oblique_Mercator_Azimuth_Center',
    }.get(kind)
    m = next((m for m in _METHODS if m[0] == kind and wanted in (None, m[1])), None)
    if m is None:
        if not kind or not re.fullmatch(r'\w+', kind):
            return None
        values, method = [], 'custom_proj4'
    else:
        method = m[1]
        if method == 'Polar_Stereographic':
            p.setdefault('lat_ts', p.get('lat_0', 90))
        if method == 'Lambert_Conformal_Conic_1SP':
            p.setdefault('lat_1', p.get('lat_0', 0))
        values = [_node('PARAMETER', w, _n(float(p.get(k, d)) / (unit[1] if k in ('x_0', 'y_0') else 1))) for w, k, d in m[3]]
    first = 'east'
    if code in _NORTH:
        first = 'north'
    elif code and method == 'Polar_Stereographic':
        first = 'to north' if float(p['lat_ts']) < 0 else 'to south'
    text = _GOOGLE if google else re.sub(r'\s+', ' ', proj) if method == 'custom_proj4' else ''
    return _axes(
        _node(
            'PROJCS',
            name or 'unknown',
            geo,
            _node('PROJECTION', method),
            *values,
            _node('UNIT', unit[0], _n(unit[1]), *([_ident(unit[2])] if unit[2] else [])),
            *([_node('EXTENSION', 'PROJ4', text)] if text else []),
            *tail,
        ),
        first,
    )


def _numbers(t):
    return {k[1].lower(): float(k[2]) for k in _kids(t, 'PARAMETER')}


def _unit(t, what='UNIT'):
    u = _kids(t, what)
    return float(u[0][2]) if u else 1.0


def _is_esri(t):
    d = _find(t, 'DATUM')
    return d is not None and d[1].startswith('D_')


def _spheroid_key(t):
    """proj's word for the tree's spheroid, or its sizes."""
    s = _find(t, 'SPHEROID')
    a, rf = float(s[2]), float(s[3])
    for key, (_name, sa, srf, _code) in _SPHEROIDS.items():
        if abs(sa - a) < 1e-3 and abs(srf - rf) < 1e-6 and key != 'CGCS':
            return f'+ellps={key}'
    return f'+a={a:.15g} ' + (f'+rf={rf:.15g}' if rf else f'+b={a:.15g}')


def _to_proj(t, engine=False):
    """The proj definition of a tree, or ''. `engine`: with the shift to WGS 84 the page needs, which PROJ 9 no longer writes."""
    ext = _kids(t, 'EXTENSION')
    if ext and ext[0][1].upper() == 'PROJ4':
        return ext[0][2]
    if t[0] == 'COMPD_CS':
        return _to_proj(_kids(t, 'PROJCS')[0] if _kids(t, 'PROJCS') else _kids(t, 'GEOGCS')[0], engine)
    geo = t if t[0] == 'GEOGCS' else _find(t, 'GEOGCS')
    if geo is None:
        return ''
    datum, code = _find(geo, 'DATUM'), _kids(t, 'AUTHORITY')
    shift = _kids(datum, 'TOWGS84')
    where = {'WGS_1984': '+datum=WGS84', 'North_American_Datum_1983': '+datum=NAD83', 'North_American_Datum_1927': '+datum=NAD27'}.get(datum[1])
    if engine and datum[1] in _MOVED and not shift:
        where = _MOVED[datum[1]]
    elif shift:
        where = _spheroid_key(geo) + ' +towgs84=' + ','.join(shift[0][1:])
    elif where is None:
        zero = engine or code and code[0][1] == 'EPSG' and 'ETRS89-extended' not in t[1] and datum[1] in (
            _DATUMS['ETRS89'][0], _DATUMS['NZGD2000'][0], _DATUMS['RGF93'][0])
        where = _spheroid_key(geo) + (' +towgs84=0,0,0,0,0,0,0' if zero else '')
    pm = _kids(geo, 'PRIMEM')
    if pm and float(pm[0][2]):
        where += f' +pm={float(pm[0][2]):.15g}'
    if t[0] == 'GEOGCS':
        return f'+proj=longlat {where} +no_defs'
    method = _kids(t, 'PROJECTION')
    m = next((m for m in _METHODS if method and m[1].lower() == method[0][1].lower()), None)
    if m is None:
        return ''
    n, unit = _numbers(t), _unit(t)
    units = next((f'+units={k}' for k, u in _UNITS.items() if abs(u[1] - unit) < 1e-9), f'+to_meter={unit:.15g}')
    if m[1] == 'Transverse_Mercator' and unit == 1:
        zone, north = (n.get('central_meridian', 0) + 183) / 6, n.get('false_northing', 0)
        if (
            (n.get('latitude_of_origin', 0), n.get('scale_factor', 1), n.get('false_easting', 0)) == (0, 0.9996, 500000)
            and north in (0, 10000000)
            and (zone == int(zone) and 1 <= zone <= 60)
        ):
            return f'+proj=utm +zone={int(zone)}{" +south" if north else ""} {where} +units=m +no_defs'
    values = {k: n.get(w, d) for w, k, d in m[3]}
    for k in ('x_0', 'y_0'):
        values[k] = round(values.get(k, 0) * unit, 8)
    if m[1] == 'Polar_Stereographic':
        values['lat_0'] = 90.0 if values['lat_ts'] >= 0 else -90.0
    if m[1] == 'Lambert_Conformal_Conic_1SP':
        values['lat_0'] = values['lat_1']
    order = ['lat_0', 'lat_ts', 'lonc', 'alpha', 'gamma', 'lon_0', 'lat_1', 'lat_2', 'k', 'x_0', 'y_0']
    if m[0] == 'lcc' and 'lat_2' not in values:
        order = ['lat_1', 'lat_0', 'lon_0', 'k', 'x_0', 'y_0']
    more = ' +no_uoff' if m[1] == 'Hotine_Oblique_Mercator' else ''
    return f'+proj={m[0]}{more} ' + ' '.join(f'+{k}={values[k]:.15g}' for k in order if k in values) + f' {where} {units} +no_defs'


def _shorten(v):
    return re.sub(r'\W+', '_', v).strip('_')


def _esri(t):
    """A tree in ESRI's words: no codes, no axes, its own names."""
    t = _without(copy.deepcopy(t), ('AUTHORITY', 'AXIS', 'EXTENSION', 'TOWGS84'))
    if _is_esri(t):
        return t
    geo = t if t[0] == 'GEOGCS' else _find(t, 'GEOGCS')
    names = _DATUMS.get(geo[1]) if '(CRS' not in geo[1] else None
    datum = _find(geo, 'DATUM')
    same = names or next((d for d in _DATUMS.values() if d[0] == datum[1]), None)
    base = geo[1]
    geo[1] = 'GCS_' + (names[4] if names else _shorten(geo[1]))
    datum[1] = 'D_' + (same[4] if same else _shorten(datum[1]))
    ball = _find(datum, 'SPHEROID')
    ball[1] = {'WGS 84': 'WGS_1984', 'Clarke 1866': 'Clarke_1866'}.get(ball[1], _shorten(ball[1]))
    _kids(geo, 'UNIT')[0][1] = 'Degree'
    if t[0] == 'PROJCS':
        method = _kids(t, 'PROJECTION')[0]
        n = _numbers(t)
        m = next((m for m in _METHODS if m[1] == method[1]), None)
        method[1] = m[2] if m else method[1]
        values = {'False_Easting': n.get('false_easting', 0), 'False_Northing': n.get('false_northing', 0),
                  'Central_Meridian': n.get('central_meridian', n.get('longitude_of_center', 0))}
        if t[1] == 'WGS 84 / Pseudo-Mercator':
            method[1] = 'Mercator_Auxiliary_Sphere'
            values.update(Standard_Parallel_1=0, Auxiliary_Sphere_Type=0)
        elif m and m[1] == 'Polar_Stereographic':
            south = n['latitude_of_origin'] < 0
            method[1] = 'Stereographic_South_Pole' if south else 'Stereographic_North_Pole'
            values['Standard_Parallel_1'] = n['latitude_of_origin']
        elif m and m[1] == 'Mercator_1SP':
            values['Standard_Parallel_1'] = 0
        else:
            for k in ('Standard_Parallel_1', 'Standard_Parallel_2', 'Scale_Factor', 'Azimuth'):
                if k.lower() in n:
                    values[k] = n[k.lower()]
            if 'latitude_of_origin' in n or 'latitude_of_center' in n:
                values['Latitude_Of_Origin'] = n.get('latitude_of_origin', n.get('latitude_of_center'))
                if m and m[1] == 'Lambert_Conformal_Conic_1SP':
                    values['Standard_Parallel_1'] = values['Latitude_Of_Origin']
        unit = _kids(t, 'UNIT')[0]
        unit[1] = {'metre': 'Meter', 'US survey foot': 'Foot_US', 'foot': 'Foot'}.get(unit[1], unit[1])
        rest = t[1].split(' / ', 1)[1] if ' / ' in t[1] and names else None
        name = _ESRI.get(t[1]) or (f'{names[5]}_{_shorten(rest)}'.replace('UTM_zone', 'UTM_Zone') if rest and base in _DATUMS else _shorten(t[1]))
        t = _node('PROJCS', name, geo, method, *(_node('PARAMETER', k, _n(v, True)) for k, v in values.items()), unit)

    def points(node):
        for i, v in enumerate(node[1:], 1):
            if isinstance(v, list):
                points(v)
            elif isinstance(v, _Raw) and re.fullmatch(r'[-\d.eE+]+', v):
                node[i] = _n(float(v), True)
    points(t)
    return t


def _from_esri(t):
    """ESRI's names turned into GDAL's."""
    geo = t if t[0] == 'GEOGCS' else _find(t, 'GEOGCS')
    datum, ball = _find(geo, 'DATUM'), _find(geo, 'SPHEROID')
    known = next(((k, d) for k, d in _DATUMS.items() if 'D_' + d[4] == datum[1]), None)
    if geo[1].startswith('GCS_'):
        geo[1] = next((k for k, d in _DATUMS.items() if 'GCS_' + d[4] == geo[1]), geo[1][4:])
    if known:
        datum[1] = known[1][0]
    else:
        datum[1] = datum[1][2:]
    key = next((s for s in _SPHEROIDS.values() if _shorten(s[0]) == ball[1] or s[0] == 'WGS 84' and ball[1] == 'WGS_1984'), None)
    if key:
        ball[1] = key[0]
    if t[0] == 'PROJCS':
        method, n = _kids(t, 'PROJECTION')[0], _numbers(t)
        word = method[1]
        if word == 'Lambert_Conformal_Conic':
            method[1] = 'Lambert_Conformal_Conic_2SP' if 'standard_parallel_2' in n else 'Lambert_Conformal_Conic_1SP'
        elif word == 'Mercator_Auxiliary_Sphere':
            method[1] = 'Mercator_1SP'
            t.append(_node('EXTENSION', 'PROJ4', _GOOGLE))
        elif word in ('Stereographic_North_Pole', 'Stereographic_South_Pole'):
            method[1] = 'Polar_Stereographic'
            n['latitude_of_origin'] = n.get('standard_parallel_1', 90)
        elif word == 'Gauss_Kruger':
            method[1] = 'Transverse_Mercator'
        elif word == 'Mercator':
            method[1] = 'Mercator_2SP' if n.get('standard_parallel_1') else 'Mercator_1SP'
        else:
            method[1] = next((m[1] for m in _METHODS if m[2] == word), word)
        m = next((m for m in _METHODS if m[1] == method[1]), None)
        n.setdefault('longitude_of_center', n.get('central_meridian', 0))
        n.setdefault('latitude_of_center', n.get('latitude_of_origin', 0))
        if m:
            rest = [k for k in t if not (isinstance(k, list) and k[0] == 'PARAMETER')]
            at = rest.index(method) + 1
            t[:] = [*rest[:at], *(_node('PARAMETER', w, _n(n.get(w, d))) for w, _k, d in m[3]), *rest[at:]]
        unit = _kids(t, 'UNIT')
        if unit:
            unit[0][1] = {'Meter': 'metre', 'Foot_US': 'US survey foot', 'Foot': 'foot'}.get(unit[0][1], unit[0][1])
        t[1] = _said_by_esri(t[1])
    return t


def _said_by_esri(name):
    found = next((k for k, v in _ESRI.items() if v == name), None)
    if found:
        return found
    for k, d in _DATUMS.items():
        zone = re.fullmatch(re.escape(d[5]) + r'_UTM_Zone_(\d+[NS])', name)
        if zone:
            return f'{k} / UTM zone {zone[1]}'
    return name


def _from_wkt2(t):
    """A WKT 2 tree as WKT 1. A code at its end is enough; without one, the parts are put into their old places."""
    def ident(node):
        found = _kids(node, 'ID')
        return [_ident(str(found[0][2]), found[0][1])] if found else []

    if t[0] == 'BOUNDCRS':
        inner = _kids(_kids(t, 'SOURCECRS')[0], _find(t, 'SOURCECRS')[1][0])[0]
        return _from_wkt2(inner)
    if t[0] == 'COMPOUNDCRS':
        return _from_wkt2(next(k for k in t[2:] if isinstance(k, list) and k[0] in ('PROJCRS', 'GEOGCRS', 'PROJECTEDCRS', 'GEODCRS')))
    code = _kids(t, 'ID')
    if code:
        s = SpatialReference()
        if s._user(f'{code[0][1]}:{code[0][2]}'):
            return s._t
    projected = t[0] in ('PROJCRS', 'PROJECTEDCRS')
    geo = next(k for k in t[2:] if isinstance(k, list) and k[0] in ('BASEGEOGCRS', 'BASEGEODCRS')) if projected else t
    datum = next((k for w in ('DATUM', 'GEODETICDATUM', 'TRF', 'ENSEMBLE') for k in _kids(geo, w)), None)
    ball = _find(datum, 'ELLIPSOID')
    known = next((d for d in _DATUMS.values() if re.sub(r'\W|ensemble', '_', d[0].lower()).strip('_') == re.sub(r'\W+', '_', datum[1].lower().replace(
        ' ensemble', '').replace('world geodetic system 1984', 'wgs_1984').replace('north american datum', 'north_american_datum')).strip('_')), None)
    pm = _kids(geo, 'PRIMEM')
    base = _node('GEOGCS', geo[1], _node('DATUM', known[0] if known else _shorten(datum[1]), _node('SPHEROID', ball[1], ball[2], ball[3]),
                                         *([_ident(known[1])] if known else [])),
                 _node('PRIMEM', *(pm[0][1:3] if pm else ('Greenwich', _Raw('0')))), _node('UNIT', 'degree', _n(_DEGREE), _ident(9122)), *ident(geo))
    ways = [k for k in _kids(t, 'AXIS')]
    first = str(ways[0][2]).lower() if ways else 'east'
    if not projected:
        return _axes([*base], 'lat' if first == 'north' else 'lon')
    conv = _kids(t, 'CONVERSION')[0]
    method = _kids(conv, 'METHOD')[0]
    word = _WKT2.get(method[1].lower(), _shorten(method[1]))
    m = next((m for m in _METHODS if m[1] == word), None)
    if m is None:
        raise ValueError(method[1])
    n = {k[1].lower(): float(k[2]) for k in _kids(conv, 'PARAMETER')}
    pick = lambda *words: next((v for k, v in n.items() if any(re.search(w, k) for w in words)), None)  # noqa: E731
    given = {'x_0': pick('easting'), 'y_0': pick('northing'), 'k': pick('scale factor'), 'lat_1': pick('1st standard'), 'lat_2': pick('2nd standard'),
             'lat_ts': pick('standard parallel'), 'lon_0': pick('longitude'), 'lonc': pick('longitude'), 'lat_0': pick('^latitude'),
             'alpha': pick('azimuth'), 'gamma': pick('angle from')}
    if word == 'Lambert_Conformal_Conic_1SP':
        given['lat_1'] = given['lat_0']
    unit = _find(t, 'LENGTHUNIT') if _kids(t, 'LENGTHUNIT') else next((u[0] for k in ways for u in [_kids(k, 'LENGTHUNIT')] if u), None)
    values = [_node('PARAMETER', w, _n(d if given.get(k) is None else given[k])) for w, k, d in m[3]]
    more = [_node('EXTENSION', 'PROJ4', _GOOGLE)] if 'pseudo' in method[1].lower() else []
    return _axes(
        _node(
            'PROJCS', t[1], base, _node('PROJECTION', word), *values, _node('UNIT', *(unit[1:3] if unit else ('metre', _Raw('1')))), *more, *ident(t)
        ),
        'north' if first == 'north' else 'east',
    )


class AreaOfUse(Known):
    def __init__(self, box, name=''):
        self.west_lon_degree, self.south_lat_degree, self.east_lon_degree, self.north_lat_degree = box
        self.name = name


class SpatialReference(Known):
    def __init__(self, name='', *_a, wkt=''):
        self._t, self._strategy, self._mapping, self._box, self._raw = None, OAMS_AUTHORITY_COMPLIANT, [1, 2, 3], None, None
        text = name if name else wkt
        if isinstance(text, SpatialReference):
            raise TypeError('SpatialReference takes a text')
        if text:
            self.SetFromUserInput(text)

    # Reading

    def _set(self, t, box=None, raw=None):
        self._t, self._box, self._raw = t, box, raw
        if self._strategy != OAMS_CUSTOM:
            self._map()
        return 0

    def _map(self):
        swap = self._strategy == OAMS_TRADITIONAL_GIS_ORDER and self._north_first()
        self._mapping = [2, 1] if swap else [1, 2] if self._t is not None else [1, 2, 3]

    def _north_first(self):
        axes = _kids(self._t, 'AXIS') if self._t is not None else []
        return len(axes) > 1 and (axes[0][1].lower().startswith(('lat', 'geodetic lat')) or axes[0][2] == 'NORTH' and axes[1][2] == 'EAST')

    def _swapped(self):
        """Whether the data's first number is the latitude or northing."""
        return self._north_first() != (self._mapping[0] == 2)

    def _user(self, text):
        """A code the lists or the page know. False if neither does."""
        from qgis.core._crs import QgsCoordinateReferenceSystem

        crs = QgsCoordinateReferenceSystem(text)
        if not crs.isValid():
            return False
        who, _, code = crs.authid().partition(':')
        try:
            t = _build(crs._proj, crs.description(), (who, code)) if crs._proj[0] == '+' else self._read(crs._proj)
        except (ValueError, StopIteration, IndexError):
            t = None
        if t is None:
            return False
        if crs._proj[0] != '+' and not _kids(t, 'AUTHORITY'):
            t.append(_ident(code, who))
            t = (
                _axes(t, ('lat' if int(code) not in _LON_FIRST else 'lon') if t[0] == 'GEOGCS' else 'north' if int(code) in _NORTH else 'east')
                if who == 'EPSG'
                else t
            )
        if who == 'OGC':
            _find(t, 'DATUM')[:] = _without(_find(t, 'DATUM') or [], ('AUTHORITY',))
            _find(t, 'PRIMEM')[3:] = []
        self._set(t, crs._box, crs._proj)
        return True

    def ImportFromEPSG(self, nCode):
        if isinstance(nCode, bool) or not isinstance(nCode, int):
            raise TypeError("argument 2 of type 'int'")
        if not self._user(f'EPSG:{nCode}'):
            self._t = None
            return fail(6, f'PROJ: proj_create_from_database: crs not found: EPSG:{nCode}')
        return 0

    ImportFromEPSGA = ImportFromEPSG

    def _read(self, text):
        t = _parse(text)
        if len(t) < 3:
            raise ValueError('OGR Error: Corrupt data')
        if t[0] in ('PROJCRS', 'GEOGCRS', 'PROJECTEDCRS', 'GEODCRS', 'GEOGRAPHICCRS', 'BOUNDCRS', 'COMPOUNDCRS'):
            return _from_wkt2(t)
        if (
            t[0] not in ('PROJCS', 'GEOGCS', 'COMPD_CS', 'LOCAL_CS', 'GEOCCS', 'VERT_CS')
            or t[0] in ('PROJCS', 'GEOGCS')
            and _find(t, 'SPHEROID') is None
        ):
            raise ValueError('OGR Error: Corrupt data')
        if t[0] in ('PROJCS', 'GEOGCS'):
            if _is_esri(t) or _find(t, 'GEOGCS')[1].startswith('GCS_'):
                t = _from_esri(t)
            if not _kids(t, 'AXIS'):
                code = _kids(t, 'AUTHORITY')
                t = _axes(t, 'lat' if t[0] == 'GEOGCS' and code and code[0][1] == 'EPSG' else 'lon' if t[0] == 'GEOGCS' else 'east')
        return t

    def ImportFromWkt(self, text, *_):
        text = text[0] if isinstance(text, (list, tuple)) else text
        if not isinstance(text, str):
            raise TypeError('not a string')
        try:
            return self._set(self._read(text.strip()))
        except (ValueError, IndexError, StopIteration, TypeError) as e:
            self._t = None
            return fail(5, str(e) if str(e).startswith(('missing', 'OGR')) else 'OGR Error: Corrupt data')

    def ImportFromProj4(self, proj4):
        text = str(proj4).strip()
        init = re.search(r'\+?init=epsg:(\d+)', text, re.I)
        if init:
            if not self._user(f'EPSG:{init[1]}'):
                return fail(5, 'PROJ: proj_create: crs not found')
            t = [k for k in self._t if not (isinstance(k, list) and k[0] == 'AUTHORITY')]
            return self._set(_axes(t, 'lon' if t[0] == 'GEOGCS' else 'east'), self._box)
        t = None
        try:
            t = _build(' '.join('+' + p.lstrip('+') for p in text.split())) if 'proj=' in text else None
        except (ValueError, KeyError):
            pass
        return self._set(t) if t is not None else fail(5, 'PROJ: proj_create: unrecognized format / unknown name')

    def SetWellKnownGeogCS(self, name):
        code = {'WGS84': 4326, 'WGS 84': 4326, 'NAD83': 4269, 'NAD27': 4267, 'WGS72': 4322}.get(name) or (
            int(name[5:]) if re.fullmatch(r'EPSG:\d+', name, re.I) else 0)
        s = SpatialReference()
        if name in ('CRS84', 'CRS:84') and s._user('OGC:CRS84') or code and (s._user(f'EPSG:{code}') or s._own(code)):
            if s._t[0] == 'GEOGCS':
                self._geog(s._t)
                return 0
        return fail(6, 'OGR Error: General Error')

    def _own(self, code):
        """A geographic code the page needn't know."""
        name = next((k for k, d in _DATUMS.items() if d[3] == code), None)
        if name is None:
            return False
        t = _base({}, name)
        self._set(_axes(t, 'lat'))
        return True

    def _geog(self, geo):
        geo = copy.deepcopy(geo)
        if self._t is not None and self._t[0] == 'PROJCS':
            old = _kids(self._t, 'GEOGCS')
            self._t = [k for k in self._t if k not in old]
            self._t.insert(2, _without(geo, ('AXIS',)))
            return self._set(self._t)
        return self._set(geo)

    def SetFromUserInput(self, name, options=None):
        if not isinstance(name, str):
            raise TypeError('not a string')
        text = name.strip()
        if re.match(r'\w+\s*[\[(]\s*"', text):
            return self.ImportFromWkt(text)
        if 'proj=' in text or 'init=' in text:
            return self.ImportFromProj4(text)
        if text in ('WGS84', 'NAD83', 'NAD27', 'WGS72'):
            return self.SetWellKnownGeogCS(text)
        if text.upper().startswith(('EPSGA:', 'ESRI::', 'EPSG::')):
            text = re.sub(r'^(EPSG)A?:+|^(ESRI)::', lambda m: (m[1] or m[2]) + ':', text, flags=re.I)
        code = re.fullmatch(r'(?i)EPSG:(\d+)\+(\d+)', text)
        if code:
            text = 'EPSG:' + code[1]
        if re.match(r'(?i)(urn:|https?:|\w+:)', text):
            if self._user(text) or (own := re.search(r'(?i)EPSG:+(\d+)$', text)) and self._own(int(own[1])):
                return 0
            self._t = None
            return fail(6, f'PROJ: proj_create_from_database: crs not found: {text}')
        found = self._named(text)
        return 0 if found else fail(5, 'OGR Error: Corrupt data')

    SetFromUserInputEx = SetFromUserInput

    def _named(self, text):
        """A system by its name, or a file that holds a definition."""
        import os

        from qgis.core._crs import _CODES

        code = next((c for c, k in _CODES.items() if k[0].lower() == text.lower()), None)
        zone = re.fullmatch(r'(WGS 84|NAD83) / UTM zone (\d+)([NS])', text)
        if zone:
            code = {'WGS 84N': 32600, 'WGS 84S': 32700, 'NAD83N': 26900}.get(zone[1] + zone[3], 0) + int(zone[2])
        if code:
            return self._user(f'EPSG:{code}')
        if len(text) < 400 and os.path.isfile(text):
            with open(text, encoding='utf-8', errors='replace') as f:
                return not self.SetFromUserInput(f.read())
        return False

    def ImportFromESRI(self, ppszInput):
        return self.ImportFromWkt(''.join(ppszInput) if isinstance(ppszInput, (list, tuple)) else ppszInput)

    def ImportFromUrl(self, url):
        return self.SetFromUserInput(url)

    # Writing

    def ExportToWkt(self, options=None):
        given = _options(options)
        if self._t is None:
            return fail('', 'OGR Error: General Error')
        kind = given.get('FORMAT', 'WKT1').upper()
        if kind.startswith('WKT2') or kind == 'WKT2':
            _host.absent('osgeo.osr.SpatialReference.ExportToWkt', 'WKT 2 is not written')
        return _write(_esri(self._t) if kind == 'WKT1_ESRI' else self._t, given.get('MULTILINE', 'NO').upper() == 'YES')

    def ExportToPrettyWkt(self, simplify=0):
        if self._t is None:
            return fail('', 'OGR Error: General Error')
        return _write(_without(self._t, ('AUTHORITY', 'AXIS', 'EXTENSION')) if simplify else self._t, True)

    def __str__(self):
        return self.ExportToPrettyWkt() if self._t is not None else ''

    def ExportToProj4(self):
        if self._t is None or self._t[0] == 'LOCAL_CS':
            return fail('', 'OGR Error: General Error')
        return _to_proj(self._t)

    def ExportToPROJJSON(self, options=None):
        _host.absent('osgeo.osr.SpatialReference.ExportToPROJJSON')

    def MorphToESRI(self):
        if self._t is None:
            return fail(6, 'OGR Error: General Error')
        return self._set(_esri(self._t))

    def MorphFromESRI(self):
        if self._t is None:
            return fail(6, 'OGR Error: General Error')
        if _is_esri(self._t):
            self.ImportFromWkt(_write(self._t))
        return 0

    def __reduce__(self):
        return _again, (self._t, self._strategy, self._mapping)

    def Clone(self):
        s = SpatialReference()
        s.__dict__.update(copy.deepcopy(self.__dict__))
        return s

    def __copy__(self):
        return self.Clone()

    def __deepcopy__(self, _memo):
        return self.Clone()

    def CloneGeogCS(self):
        s, geo = SpatialReference(), _find(self._t, 'GEOGCS')
        if geo is None:
            return None
        geo = copy.deepcopy(geo)
        if not _kids(geo, 'AXIS'):
            code = _kids(geo, 'AUTHORITY')
            geo = _axes(geo, 'lat' if code and code[0][1] == 'EPSG' and int(code[0][2]) not in _LON_FIRST else 'lon')
        s._strategy = self._strategy
        s._set(geo)
        return s

    def _crs(self):
        """The same system as QGIS's class holds it."""
        from qgis.core._crs import QgsCoordinateReferenceSystem

        out = QgsCoordinateReferenceSystem()
        if self._t is None:
            return out
        code = _kids(self._t, 'AUTHORITY')
        if code:
            out = QgsCoordinateReferenceSystem(f'{code[0][1]}:{code[0][2]}')
            if out.isValid():
                return out
        out._name = self._t[1]
        out._proj = _to_proj(self._t, engine=True) or _write(self._t)
        out._wkt = _write(self._t)
        return out

    # Asking

    def _word(self, what):
        return self._t is not None and self._t[0] == what

    def IsProjected(self):
        return int(self._word('PROJCS') or self._word('COMPD_CS') and bool(_kids(self._t, 'PROJCS')))

    def IsGeographic(self):
        return int(self._word('GEOGCS') or self._word('COMPD_CS') and bool(_kids(self._t, 'GEOGCS')))

    def IsLocal(self):
        return int(self._word('LOCAL_CS'))

    def IsCompound(self):
        return int(self._word('COMPD_CS'))

    def IsVertical(self):
        return int(self._word('COMPD_CS') or self._word('VERT_CS'))

    def IsGeocentric(self):
        return int(self._word('GEOCCS'))

    def IsDerivedGeographic(self):
        return 0

    def IsDynamic(self):
        d = _find(self._t, 'DATUM')
        return bool(d and d[1] == 'WGS_1984')

    def GetName(self):
        return str(self._t[1]) if self._t is not None else None

    def GetAttrValue(self, name, child=0):
        t = self._t
        for i, word in enumerate(name.upper().split('|')):
            if t is None:
                return None
            found = _find(t, word)
            t = found if i == 0 or found is not t else None
        if t is None or not 0 <= child < len(t) - 1:
            return None
        v = t[child + 1]
        return v[0] if isinstance(v, list) else str(v)

    def SetAttrValue(self, name, value):
        words = name.upper().split('|')
        if self._t is None:
            self._t = [words[0]]
        t = self._t
        for i, word in enumerate(words):
            found = _find(t, word)
            if found is None or i and found is t:
                found = [word]
                t.append(found)
            t = found
        t[1:2] = [value]
        return self._set(self._t)

    def _coded(self, target_key):
        t = self._t if target_key is None else _find(self._t, target_key.upper())
        found = _kids(t, 'AUTHORITY') if t is not None else []
        return found[0] if found else None

    def GetAuthorityCode(self, target_key=None):
        found = self._coded(target_key)
        return str(found[2]) if found else None

    def GetAuthorityName(self, target_key=None):
        found = self._coded(target_key)
        return found[1] if found else None

    def SetAuthority(self, pszTargetKey, pszAuthority, nCode):
        t = _find(self._t, pszTargetKey.upper())
        if t is None:
            return fail(6, 'OGR Error: General Error')
        t[:] = [k for k in t if not (isinstance(k, list) and k[0] == 'AUTHORITY')] + [_ident(nCode, pszAuthority)]
        return 0

    def AutoIdentifyEPSG(self):
        return 0 if self._t is not None and _kids(self._t, 'AUTHORITY') else fail(7, 'OGR Error: Unsupported SRS')

    def FindMatches(self, options=None):
        from qgis.core._crs import QgsCoordinateReferenceSystem

        if self._t is None:
            return []
        crs = self._crs()
        if not crs.authid():
            crs = QgsCoordinateReferenceSystem()
            crs._name, crs._proj = '' if self._t[1] == 'unknown' else self._t[1], _to_proj(self._t)
            crs._match()
        s = SpatialReference()
        if not crs.authid() or not s._user(crs.authid()):
            return []
        s.SetAxisMappingStrategy(self._strategy)
        return [(s, 100 if self._t[1] == s._t[1] else 70)]

    def Validate(self):
        return 0 if self._t is not None else fail(5, 'OGR Error: Corrupt data')

    def IsSame(self, rhs, options=None):
        if rhs is None:
            raise TypeError('Received a NULL pointer.')
        a, b = self._t, rhs._t
        if a is None or b is None:
            return int(a is b)
        if _options(options).get('IGNORE_DATA_AXIS_TO_SRS_AXIS_MAPPING', 'NO').upper() not in ('YES', 'TRUE', 'ON') and self._mapping != rhs._mapping:
            return 0
        if a[0] != b[0] or not self.IsSameGeogCS(rhs):
            return 0
        if a[0] != 'PROJCS':
            return 1
        if bool(_kids(a, 'EXTENSION')) != bool(_kids(b, 'EXTENSION')):
            return 0
        x, y = (_kids(t, 'PROJECTION')[0][1].lower() for t in (a, b))
        n, m = _numbers(a), _numbers(b)
        return int(
            x == y and abs(_unit(a) - _unit(b)) < 1e-9 and all(math.isclose(n.get(k, 0), m.get(k, 0), rel_tol=1e-9, abs_tol=1e-9) for k in {*n, *m})
        )

    def IsSameGeogCS(self, rhs):
        a, b = _find(self._t, 'DATUM'), _find(rhs._t, 'DATUM')
        if a is None or b is None:
            return 0
        s, t = _find(a, 'SPHEROID'), _find(b, 'SPHEROID')
        return int(_shorten(a[1]).lower() == _shorten(b[1]).lower() and all(abs(float(s[i]) - float(t[i])) < 1e-3 for i in (2, 3)))

    def IsSameVertCS(self, rhs):
        return 0

    def _size(self, name, root):
        u = _kids(root, 'UNIT') if root is not None else []
        return (float(u[0][2]), u[0][1]) if u else (1.0, 'unknown')

    def _linear(self):
        if self.IsGeographic() or self._t is None:
            return 1.0, 'unknown'
        size, name = self._size('UNIT', self._t if self._t[0] != 'COMPD_CS' else _find(self._t, 'PROJCS'))
        return next((u[1] for u in _UNITS.values() if abs(u[1] - size) < 1e-9), size), name

    def GetLinearUnits(self):
        return self._linear()[0]

    def GetLinearUnitsName(self):
        return self._linear()[1]

    def GetTargetLinearUnits(self, target_key):
        return self.GetLinearUnits()

    def GetAngularUnits(self):
        size = self._size('UNIT', _find(self._t, 'GEOGCS'))[0]
        return _DEGREE if abs(size - _DEGREE) < 1e-12 or _find(self._t, 'GEOGCS') is None else size

    def GetAngularUnitsName(self):
        return self._size('UNIT', _find(self._t, 'GEOGCS'))[1] if _find(self._t, 'GEOGCS') is not None else 'degree'

    def SetLinearUnits(self, name, to_meters):
        return self._relabel(name, to_meters, False)

    def SetLinearUnitsAndUpdateParameters(self, name, to_meters, *_):
        return self._relabel(name, to_meters, True)

    def _relabel(self, name, size, update):
        if self._t is None or self._t[0] not in ('PROJCS', 'LOCAL_CS', 'GEOCCS'):
            return fail(6, 'OGR Error: General Error')
        old = _unit(self._t)
        for k in _kids(self._t, 'PARAMETER') if update else ():
            if k[1] in ('false_easting', 'false_northing'):
                k[2] = _n(float(k[2]) * old / float(size))
        code = next((u[2] for u in _UNITS.values() if abs(u[1] - float(size)) < 1e-9), 0)
        unit = _node('UNIT', name, _n(float(size)), *([_ident(code)] if code else []))
        there = _kids(self._t, 'UNIT')
        if there:
            there[0][:] = unit
        else:
            self._t.append(unit)
        self._t = [k for k in self._t if not (isinstance(k, list) and k[0] == 'AUTHORITY')]
        return 0

    def GetSemiMajor(self):
        s = _find(self._t, 'SPHEROID')
        return float(s[2]) if s else 6378137.0

    def GetInvFlattening(self):
        s = _find(self._t, 'SPHEROID')
        return float(s[3]) if s else 298.257223563

    def GetSemiMinor(self):
        a, rf = self.GetSemiMajor(), self.GetInvFlattening()
        return a * (1 - 1 / rf) if rf else a

    def GetProjParm(self, name, default_val=0.0):
        n, name = _numbers(self._t) if self._t is not None else {}, name.lower()
        other = {'central_meridian': 'longitude_of_center', 'latitude_of_origin': 'latitude_of_center', 'longitude_of_center': 'central_meridian',
                 'latitude_of_center': 'latitude_of_origin'}.get(name)
        return n.get(name, n.get(other, float(default_val)))

    def GetNormProjParm(self, name, default_val=0.0):
        v = self.GetProjParm(name, default_val)
        return v * self.GetLinearUnits() if name.lower() in ('false_easting', 'false_northing') else v

    def SetProjParm(self, name, val):
        found = next((k for k in _kids(self._t, 'PARAMETER') if k[1].lower() == name.lower()), None) if self._t is not None else None
        if found:
            found[2] = _n(float(val))
        elif self._t is not None:
            at = max((i for i, k in enumerate(self._t) if isinstance(k, list) and k[0] in ('PARAMETER', 'PROJECTION')), default=1) + 1
            self._t.insert(at, _node('PARAMETER', name, _n(float(val))))
        return 0

    SetNormProjParm = SetProjParm

    def GetUTMZone(self):
        p = _pars(_to_proj(self._t)) if self.IsProjected() else {}
        zone = int(p.get('zone', 0)) if p.get('proj') == 'utm' else 0
        return -zone if 'south' in p else zone

    def GetTOWGS84(self):
        found = _find(self._t, 'TOWGS84')
        return tuple(float(v) for v in found[1:8]) if found else (0.0,) * 7

    def HasTOWGS84(self):
        return _find(self._t, 'TOWGS84') is not None

    def SetTOWGS84(self, p1, p2, p3, p4=0.0, p5=0.0, p6=0.0, p7=0.0):
        d = _find(self._t, 'DATUM')
        if d is None:
            return fail(6, 'OGR Error: General Error')
        d[:] = [k for k in d if not (isinstance(k, list) and k[0] == 'TOWGS84')]
        d.insert(3, _node('TOWGS84', *(_n(float(v)) for v in (p1, p2, p3, p4, p5, p6, p7))))
        return 0

    def GetAreaOfUse(self):
        return AreaOfUse(self._box or self._crs()._box) if self._t is not None and (self._box or _kids(self._t, 'AUTHORITY')) else None

    def GetCelestialBodyName(self):
        return 'Earth' if self._t is not None else None

    # Axes

    def GetAxesCount(self):
        return len(_kids(self._t, 'AXIS')) or 2 if self._t is not None else 0

    def GetAxisName(self, target_key, iAxis):
        axes = _kids(self._t, 'AXIS') if self._t is not None else []
        if not 0 <= iAxis < len(axes):
            return None
        coded = self._t[0] == 'GEOGCS' and _kids(self._t, 'AUTHORITY')
        return 'Geodetic ' + axes[iAxis][1].lower() if coded else axes[iAxis][1]

    def GetAxisOrientation(self, target_key, iAxis):
        axes = _kids(self._t, 'AXIS') if self._t is not None else []
        words = ['OTHER', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'UP', 'DOWN']
        return words.index(axes[iAxis][2].upper()) if 0 <= iAxis < len(axes) and axes[iAxis][2].upper() in words else 0

    def EPSGTreatsAsLatLong(self):
        return int(self.IsGeographic() and bool(_kids(self._t, 'AUTHORITY')) and self._north_first())

    def EPSGTreatsAsNorthingEasting(self):
        return int(self.IsProjected() and bool(_kids(self._t, 'AUTHORITY')) and self._north_first())

    def GetAxisMappingStrategy(self):
        return self._strategy

    def SetAxisMappingStrategy(self, strategy):
        self._strategy = int(strategy)
        if self._strategy != OAMS_CUSTOM:
            self._map()

    def GetDataAxisToSRSAxisMapping(self):
        return list(self._mapping)

    def SetDataAxisToSRSAxisMapping(self, nList):
        self._strategy, self._mapping = OAMS_CUSTOM, [int(v) for v in nList]
        return 0

    def GetCoordinateEpoch(self):
        return self.__dict__.get('_epoch', 0.0)

    def SetCoordinateEpoch(self, coordinateEpoch):
        self._epoch = float(coordinateEpoch)

    # Making one by hand

    def SetGeogCS(self, pszGeogName, pszDatumName, pszEllipsoidName, dfSemiMajor, dfInvFlattening, pszPMName='Greenwich', dfPMOffset=0.0,
                  pszUnits='degree', dfConvertToRadians=0.0174532925199433):
        datum = {'WGS_1984': 'WGS_1984', 'D_WGS_1984': 'WGS_1984'}.get(pszDatumName, pszDatumName)
        return self._geog(_axes(_node('GEOGCS', pszGeogName, _node('DATUM', datum, _node('SPHEROID', pszEllipsoidName, _n(float(dfSemiMajor)), _n(
            float(dfInvFlattening)))), _node('PRIMEM', pszPMName or 'Greenwich', _n(float(dfPMOffset))),
            _node('UNIT', pszUnits or 'degree', _n(float(dfConvertToRadians)))), 'lon'))

    def CopyGeogCSFrom(self, rhs):
        geo = _find(rhs._t, 'GEOGCS')
        return self._geog(geo) if geo is not None else fail(6, 'OGR Error: General Error')

    def SetProjCS(self, name='unnamed'):
        if self._t is not None and self._t[0] == 'PROJCS':
            self._t[1] = name
            return 0
        geo = [_without(self._t, ('AXIS',))] if self._word('GEOGCS') else []
        return self._set(_node('PROJCS', name, *geo))

    def SetLocalCS(self, pszName):
        return self._set(_node('LOCAL_CS', pszName, _node('UNIT', 'metre', _Raw('1'))))

    def Clear(self):
        self._t = None
        return 0

    def _project(self, method, *values):
        if self._t is None or self._t[0] != 'PROJCS':
            self.SetProjCS('unnamed')
        m = next(m for m in _METHODS if m[1] == method)
        geo, unit = _kids(self._t, 'GEOGCS'), _kids(self._t, 'UNIT') or [_node('UNIT', 'metre', _Raw('1'), _ident(9001))]
        return self._set(
            _axes(
                _node(
                    'PROJCS',
                    self._t[1],
                    *geo,
                    _node('PROJECTION', method),
                    *(_node('PARAMETER', p[0], _n(float(v))) for p, v in zip(m[3], values)),
                    unit[0],
                ),
                'east',
            )
        )

    def SetUTM(self, zone, north=1):
        return self._project('Transverse_Mercator', 0, zone * 6 - 183, 0.9996, 500000, 0 if north else 10000000)

    def SetTM(self, clat, clong, scale, fe, fn):
        return self._project('Transverse_Mercator', clat, clong, scale, fe, fn)

    def SetACEA(self, stdp1, stdp2, clat, clong, fe, fn):
        return self._project('Albers_Conic_Equal_Area', clat, clong, stdp1, stdp2, fe, fn)

    def SetLCC(self, stdp1, stdp2, clat, clong, fe, fn):
        return self._project('Lambert_Conformal_Conic_2SP', clat, clong, stdp1, stdp2, fe, fn)

    def SetLCC1SP(self, clat, clong, scale, fe, fn):
        return self._project('Lambert_Conformal_Conic_1SP', clat, clong, scale, fe, fn)

    def SetLAEA(self, clat, clong, fe, fn):
        return self._project('Lambert_Azimuthal_Equal_Area', clat, clong, fe, fn)

    def SetAE(self, clat, clong, fe, fn):
        return self._project('Azimuthal_Equidistant', clat, clong, fe, fn)

    def SetMercator(self, clat, clong, scale, fe, fn):
        return self._project('Mercator_1SP', clong, scale, fe, fn)

    def SetPS(self, clat, clong, scale, fe, fn):
        return self._project('Polar_Stereographic', clat, clong, fe, fn)

    def SetCEA(self, stdp1, cmeridian, fe, fn):
        return self._project('Cylindrical_Equal_Area', stdp1, cmeridian, fe, fn)

    def SetMollweide(self, cm, fe, fn):
        return self._project('Mollweide', cm, fe, fn)

    def SetSinusoidal(self, clong, fe, fn):
        return self._project('Sinusoidal', clong, fe, fn)


def _again(t, strategy, mapping):
    s = SpatialReference()
    s._strategy = strategy
    s._set(t)
    s._mapping = mapping
    return s


class CoordinateTransformationOptions(Known):
    def SetAreaOfInterest(self, *_):
        return True

    def SetBallparkAllowed(self, *_):
        return True

    def SetDesiredAccuracy(self, *_):
        return True


class CoordinateTransformation(Known):
    def __init__(self, src, dst, options=None):
        self._a, self._b = (s.Clone() if s is not None and s._t is not None else None for s in (src, dst))
        self._from = self._to = None
        if self._a is None or self._b is None:
            _vector.said('Cannot create a coordinate transformation without two reference systems')
            return
        self._from, self._to = self._a._crs(), self._b._crs()

    def _move(self, points):
        """(x, y, z) for each point, infinite where it can't be moved."""
        if self._from is None:
            raise TypeError("argument 1 of type 'OSRCoordinateTransformationShadow *'")
        swap_in, swap_out = self._a._swapped(), self._b._swapped()
        flat = [float(v) for p in points for v in ((p[1], p[0]) if swap_in else p[:2])]
        if not flat:
            return []
        if self._from._proj != self._to._proj:
            bad = [math.isnan(v) or math.isinf(v) for v in flat]
            if self._a.IsGeographic():
                bad = [b or i % 2 == 1 and abs(v) > 90.000001 for i, (v, b) in enumerate(zip(flat, bad))]
            if _host.bridge is None or not getattr(_host.bridge, 'project', None):
                _host.absent('osgeo.osr.CoordinateTransformation', 'no projection engine is connected')
            from qgis.core._crs import _array

            out = _host.bridge.project(self._from._proj, self._to._proj, _array([0.0 if b else v for v, b in zip(flat, bad)]))
            out = out.to_py().tolist() if hasattr(out, 'to_py') else list(out)
            flat = [math.inf if b or not math.isfinite(v) else v for v, b in zip(out, bad)]
        found = []
        for x, y, p in zip(flat[::2], flat[1::2], points):
            if not (math.isfinite(x) and math.isfinite(y)):
                found.append((math.inf, math.inf, math.inf))
            else:
                found.append((y, x, p[2]) if swap_out else (x, y, p[2]))
        return found

    @staticmethod
    def _point(*a):
        if len(a) == 1:
            if isinstance(a[0], str) or not hasattr(a[0], '__len__') or len(a[0]) not in (3, 4) and not (isinstance(a[0], list) and len(a[0]) == 2):
                raise TypeError("Wrong number or type of arguments for overloaded function 'CoordinateTransformation_TransformPoint'.")
            a = tuple(a[0])
        if not 2 <= len(a) <= 4 or any(isinstance(v, str) for v in a):
            raise TypeError("Wrong number or type of arguments for overloaded function 'CoordinateTransformation_TransformPoint'.")
        a = tuple(float(v) for v in a)
        return (*a, 0.0) if len(a) == 2 else a

    def TransformPoint(self, *args):
        p = self._point(*args)
        out = self._move([p])[0]
        if not math.isfinite(out[0]):
            _vector.said('PROJ: proj_trans: Invalid coordinate')
        return (*out, p[3]) if len(p) == 4 else out

    def TransformPointWithErrorCode(self, x, y, z, t):
        out = self._move([(x, y, z)])[0]
        return (*out, float(t), 0 if math.isfinite(out[0]) else 2049)

    def TransformPoints(self, points):
        pts = [self._point(list(p)) for p in points]
        out = self._move(pts)
        if any(not math.isfinite(p[0]) for p in out):
            _vector.said('PROJ: proj_trans: Invalid coordinate')
        return [(*o, p[3]) if len(p) == 4 else o for o, p in zip(out, pts)]

    def TransformBounds(self, minx, miny, maxx, maxy, densify_pts):
        n = int(densify_pts) + 1
        xs, ys = [minx + (maxx - minx) * i / n for i in range(n + 1)], [miny + (maxy - miny) * i / n for i in range(n + 1)]
        edge = [(x, y, 0.0) for x in xs for y in (miny, maxy)] + [(x, y, 0.0) for y in ys for x in (minx, maxx)]
        out = [p for p in self._move(edge) if math.isfinite(p[0])]
        if not out:
            _vector.said('PROJ: proj_trans_bounds: Invalid coordinate')
            return (math.inf,) * 4
        return min(p[0] for p in out), min(p[1] for p in out), max(p[0] for p in out), max(p[1] for p in out)

    def GetInverse(self):
        return CoordinateTransformation(self._b, self._a)

    def GetSourceCS(self):
        return self._a

    def GetTargetCS(self):
        return self._b


def CreateCoordinateTransformation(src, dst, options=None):
    made = CoordinateTransformation(src, dst)
    return made if made._from is not None else None


def GetUserInputAsWKT(name):
    s = SpatialReference()
    return s.ExportToWkt() if not s.SetFromUserInput(name) else ''


def GetWellKnownGeogCSAsWKT(name):
    s = SpatialReference()
    return s.ExportToWkt() if not s.SetWellKnownGeogCS(name) else ''


def GetPROJVersionMajor():
    return 9


def GetPROJVersionMinor():
    return 0


def GetPROJVersionMicro():
    return 0


SRS_WKT_WGS84_LAT_LONG = _write(_build('+proj=longlat +datum=WGS84 +no_defs', 'WGS 84', ('EPSG', '4326')))
