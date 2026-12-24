"""Runs QGIS's native algorithms on small made-up layers, in real QGIS or in the browser layer, and says what came out."""

import math

import processing
from qgis.core import *  # noqa: F403
from qgis.PyQt.QtCore import QVariant, QDateTime, QDate


def layer(kind, name, fields, rows, crs='EPSG:3005'):
    l = QgsVectorLayer(f'{kind}?crs={crs}' if kind != 'None' else 'None', name, 'memory')
    l.dataProvider().addAttributes([QgsField(n, t) for n, t in fields])
    l.updateFields()
    fs = []
    for wkt, *a in rows:
        f = QgsFeature(l.fields())
        f.setAttributes([QVariant() if v is None and False else v for v in a])
        if wkt:
            f.setGeometry(QgsGeometry.fromWkt(wkt))
        fs.append(f)
    l.dataProvider().addFeatures(fs)
    l.updateExtents()
    return l


I, D, T = QVariant.Int, QVariant.Double, QVariant.String


def build():
    X = 1200000
    Y = 1000000

    def w(t):  # shifts coordinates to BC Albers' middle
        import re

        return re.sub(r'(-?[\d.]+) (-?[\d.]+)', lambda m: f'{float(m[1]) + X} {float(m[2]) + Y}', t)

    A = layer(
        'Polygon',
        'A',
        [('id', I), ('name', T), ('val', D)],
        [
            (w('Polygon ((0 0, 100 0, 100 100, 0 100, 0 0),(20 20, 20 40, 40 40, 40 20, 20 20),(60 60, 60 65, 65 65, 65 60, 60 60))'), 1, 'red', 1.5),
            (w('Polygon ((80 50, 180 50, 180 150, 80 150, 80 50))'), 2, 'blue', 2.5),
            (w('Polygon ((200 0, 300 0, 250 80, 200 0))'), 3, 'red', None),
            (None, 4, 'none', 7.0),
            (w('Polygon ((200 0, 250 80, 200 80, 200 0))'), 5, None, 4.0),
        ],
    )
    M = layer(
        'MultiPolygon',
        'M',
        [('id', I), ('kind', T)],
        [
            (w('MultiPolygon (((0 0, 10 0, 10 10, 0 10, 0 0)),((20 0, 40 0, 40 20, 20 20, 20 0),(25 5, 25 10, 30 10, 30 5, 25 5)))'), 1, 'x'),
            (w('MultiPolygon (((100 0, 130 0, 130 30, 100 30, 100 0)))'), 2, 'y'),
        ],
    )
    B = layer(
        'Polygon',
        'B',
        [('id', I), ('zone', T)],
        [
            (w('Polygon ((50 50, 150 50, 150 120, 50 120, 50 50))'), 10, 'north'),
            (w('Polygon ((220 -20, 260 -20, 260 40, 220 40, 220 -20))'), 11, 'south'),
            (w('Polygon ((140 100, 170 100, 170 130, 140 130, 140 100))'), 12, 'east'),
        ],
    )
    L = layer(
        'LineString',
        'L',
        [('id', I), ('name', T), ('w', D)],
        [
            (w('LineString (0 0, 50 0, 50 50, 120 50)'), 1, 'a', 2.0),
            (w('LineString (-20 30, 200 60)'), 2, 'b', 3.5),
            (w('LineString (10 -10, 10 90, 90 90, 90 -10, 10 -10)'), 3, 'a', None),
            (w('LineString (120 50, 160 90, 160 140)'), 4, 'c', 1.0),
        ],
    )
    P = layer(
        'Point',
        'P',
        [('id', I), ('kind', T), ('n', I)],
        [
            (w(f'Point ({x} {y})'), i, k, n)
            for i, (x, y, k, n) in enumerate([(10, 10, 'o', 5), (30, 30, 'o', 1), (90, 80, 'f', 2), (150, 100, 'f', 9), (240, 30, 's', 4), (400, 400, 's', None), (90, 80, 'o', 3)], 1)
        ],
    )
    TB = layer('None', 'T', [('key', T), ('cost', D), ('id', I)], [(None, 'red', 10.0, 7), (None, 'blue', 20.0, 8), (None, 'red', 30.0, 9), (None, 'zz', 1.0, 1)])
    G = layer('Point', 'G', [('id', I)], [('Point (-122.75 53.92)', 1), ('Point (-123.12 49.28)', 2)], 'EPSG:4326')
    BAD = layer('Polygon', 'BAD', [('id', I)], [(w('Polygon ((0 0, 10 10, 10 0, 0 10, 0 0))'), 1), (w('Polygon ((20 0, 30 0, 30 10, 20 10, 20 0))'), 2)])
    return dict(A=A, M=M, B=B, L=L, P=P, T=TB, G=G, BAD=BAD, X=X, Y=Y)


def cases(z):
    A, M, B, L, P, TB, G, BAD, X, Y = (z[k] for k in ('A', 'M', 'B', 'L', 'P', 'T', 'G', 'BAD', 'X', 'Y'))
    ext = f'{X},{X + 100},{Y},{Y + 60} [EPSG:3005]'
    c = []

    def a(i, **p):
        c.append((i, p))

    N = 'native:'
    for l in (A, L, P, M):
        for i in (
            'centroids',
            'convexhull',
            'boundingboxes',
            'pointonsurface',
            'extractvertices',
            'promotetomulti',
            'multiparttosingleparts',
            'orientedminimumboundingbox',
            'removeduplicatevertices',
            'swapxy',
            'dropgeometries',
            'collect',
            'dissolve',
            'exportaddgeometrycolumns',
            'polygonfromlayerextent',
            'addxyfields',
            'meancoordinates',
            'subdivide',
            'reverselinedirection',
            'explodelines',
            'boundary',
        ):
            if i in ('reverselinedirection', 'explodelines') and l is not L or i == 'boundary' and l is P or i == 'addxyfields' and l is not P or i == 'pointonsurface' and l is L:
                continue
            a(N + i, INPUT=l)
    a(N + 'centroids', INPUT=M, ALL_PARTS=True)
    a(N + 'pointonsurface', INPUT=M, ALL_PARTS=True)
    a(N + 'reprojectlayer', INPUT=P, TARGET_CRS='EPSG:4326')
    a(N + 'reprojectlayer', INPUT=G, TARGET_CRS=QgsCoordinateReferenceSystem('EPSG:26910'))
    a(N + 'reprojectlayer', INPUT=A, TARGET_CRS='EPSG:3857')
    a(N + 'assignprojection', INPUT=P, CRS='EPSG:26910')
    for l in (A, L, P, M):
        a(N + 'buffer', INPUT=l, DISTANCE=10)
        a(N + 'buffer', INPUT=l, DISTANCE=10, SEGMENTS=8, END_CAP_STYLE=1, JOIN_STYLE=1, MITER_LIMIT=2, DISSOLVE=True)
        a(N + 'buffer', INPUT=l, DISTANCE=QgsProperty.fromExpression('"id"*2'), SEGMENTS=2, END_CAP_STYLE=2, JOIN_STYLE=2)
    a(N + 'buffer', INPUT=A, DISTANCE=-15, DISSOLVE=False)
    a(N + 'buffer', INPUT=P, DISTANCE=30, DISSOLVE=True, SEPARATE_DISJOINT=True)
    a(N + 'dissolve', INPUT=A, FIELD=['name'])
    a(N + 'dissolve', INPUT=L, FIELD=['name'])
    a(N + 'dissolve', INPUT=A, FIELD=[], SEPARATE_DISJOINT=True)
    a('qgis:dissolve', INPUT=A, FIELD='name')
    a(N + 'collect', INPUT=P, FIELD=['kind'])
    a(N + 'collect', INPUT=A, FIELD=['name'])
    for i in ('clip', 'intersection', 'difference', 'union', 'symmetricaldifference'):
        a(N + i, INPUT=A, OVERLAY=B)
        if i != 'symmetricaldifference' and i != 'union':
            a(N + i, INPUT=L, OVERLAY=B)
            a(N + i, INPUT=P, OVERLAY=B)
    a(N + 'union', INPUT=A)
    a(N + 'union', INPUT=A, OVERLAY=B, OVERLAY_FIELDS_PREFIX='b_')
    a(N + 'symmetricaldifference', INPUT=A, OVERLAY=B, OVERLAY_FIELDS_PREFIX='b_')
    a(N + 'intersection', INPUT=A, OVERLAY=B, INPUT_FIELDS=['name'], OVERLAY_FIELDS=['zone'], OVERLAY_FIELDS_PREFIX='b_')
    a(N + 'intersection', INPUT=A, OVERLAY=B, INPUT_FIELDS=['id'], OVERLAY_FIELDS=[])
    a(N + 'intersection', INPUT=L, OVERLAY=M)
    a(N + 'extractbyexpression', INPUT=A, EXPRESSION='"name" = \'red\'')
    a(N + 'extractbyexpression', INPUT=A, EXPRESSION='$area > 5000', FAIL_OUTPUT='TEMPORARY_OUTPUT')
    for op, v, f in (
        (0, 'red', 'name'),
        (1, 'red', 'name'),
        (2, '2', 'id'),
        (3, '2', 'id'),
        (4, '2.5', 'val'),
        (5, '2.5', 'val'),
        (6, 're', 'name'),
        (7, 'e', 'name'),
        (8, '', 'name'),
        (9, '', 'val'),
        (10, 'e', 'name'),
        (0, '2', 'id'),
    ):
        a(N + 'extractbyattribute', INPUT=A, FIELD=f, OPERATOR=op, VALUE=v)
    a(N + 'extractbyextent', INPUT=A, EXTENT=ext)
    a(N + 'extractbyextent', INPUT=A, EXTENT=ext, CLIP=True)
    a(N + 'extractbyextent', INPUT=L, EXTENT=ext, CLIP=True)
    a(N + 'extenttolayer', INPUT=ext)
    for k in range(8):
        a(N + 'extractbylocation', INPUT=A, PREDICATE=[k], INTERSECT=B)
        a(N + 'extractbylocation', INPUT=P, PREDICATE=[k], INTERSECT=A)
    a(N + 'extractbylocation', INPUT=L, PREDICATE=[7, 4], INTERSECT=B)
    a(N + 'extractbylocation', INPUT=B, PREDICATE=[0], INTERSECT=P)
    a(N + 'mergevectorlayers', LAYERS=[A, B], CRS=None)
    a(N + 'mergevectorlayers', LAYERS=[A, M])
    a(N + 'mergevectorlayers', LAYERS=[P, G], CRS=QgsCoordinateReferenceSystem('EPSG:4326'))
    for m in (0, 1):
        a(N + 'joinattributestable', INPUT=A, FIELD='name', INPUT_2=TB, FIELD_2='key', FIELDS_TO_COPY=[], METHOD=m, DISCARD_NONMATCHING=False, PREFIX='')
        a(N + 'joinattributestable', INPUT=A, FIELD='name', INPUT_2=TB, FIELD_2='key', FIELDS_TO_COPY=['cost'], METHOD=m, DISCARD_NONMATCHING=True, PREFIX='t_', NON_MATCHING='TEMPORARY_OUTPUT')
    for m in (0, 1, 2):
        a(N + 'joinattributesbylocation', INPUT=A, JOIN=P, PREDICATE=[0], JOIN_FIELDS=[], METHOD=m, DISCARD_NONMATCHING=False, PREFIX='')
        a(N + 'joinattributesbylocation', INPUT=A, JOIN=B, PREDICATE=[0, 4], JOIN_FIELDS=['zone'], METHOD=m, DISCARD_NONMATCHING=True, PREFIX='j_', NON_MATCHING='TEMPORARY_OUTPUT')
    a('qgis:joinattributesbylocation', INPUT=P, JOIN=A, PREDICATE=[5], METHOD=0)
    a(N + 'joinbylocationsummary', INPUT=A, JOIN=P, PREDICATE=[0], JOIN_FIELDS=['n', 'kind'], SUMMARIES=[], DISCARD_NONMATCHING=False)
    a(N + 'joinbylocationsummary', INPUT=A, JOIN=P, PREDICATE=[1], JOIN_FIELDS=['n'], SUMMARIES=[0, 5, 6], DISCARD_NONMATCHING=True)
    a(N + 'joinbynearest', INPUT=P, INPUT_2=L, FIELDS_TO_COPY=['name'], NEIGHBORS=1)
    a(N + 'joinbynearest', INPUT=P, INPUT_2=B, NEIGHBORS=2, MAX_DISTANCE=100, DISCARD_NONMATCHING=True, PREFIX='z_', NON_MATCHING='TEMPORARY_OUTPUT')
    a(N + 'countpointsinpolygon', POLYGONS=A, POINTS=P, FIELD='NUMPOINTS')
    a(N + 'countpointsinpolygon', POLYGONS=A, POINTS=P, WEIGHT='n', FIELD='w')
    a(N + 'countpointsinpolygon', POLYGONS=A, POINTS=P, CLASSFIELD='kind', FIELD='k')
    a(N + 'fixgeometries', INPUT=BAD)
    a(N + 'fixgeometries', INPUT=BAD, METHOD=0)
    a(N + 'fixgeometries', INPUT=A)
    a('qgis:checkvalidity', INPUT_LAYER=BAD, METHOD=2, IGNORE_RING_SELF_INTERSECTION=False, VALID_OUTPUT='TEMPORARY_OUTPUT', INVALID_OUTPUT='TEMPORARY_OUTPUT', ERROR_OUTPUT='TEMPORARY_OUTPUT')
    a(N + 'fieldcalculator', INPUT=A, FIELD_NAME='ha', FIELD_TYPE=0, FIELD_LENGTH=10, FIELD_PRECISION=3, FORMULA='$area/10000')
    a(N + 'fieldcalculator', INPUT=A, FIELD_NAME='val', FIELD_TYPE=0, FORMULA='"val"*2')
    for t in (1, 2, 3, 6):
        a(N + 'fieldcalculator', INPUT=L, FIELD_NAME='x', FIELD_TYPE=t, FIELD_LENGTH=0, FIELD_PRECISION=0, FORMULA={1: '"id"+1', 2: '"name"||\'!\'', 3: "to_date('2020-02-03')", 6: '"id">2'}[t])
    a(
        N + 'refactorfields',
        INPUT=A,
        FIELDS_MAPPING=[
            {'expression': '"id"', 'length': 0, 'name': 'nr', 'precision': 0, 'type': 6},
            {'expression': 'upper("name")', 'length': 20, 'name': 'nm', 'precision': 0, 'type': 10},
            {'expression': '"val"', 'length': 0, 'name': 'v', 'precision': 0, 'type': 2},
        ],
    )
    a(
        N + 'aggregate',
        INPUT=A,
        GROUP_BY='"name"',
        AGGREGATES=[
            {'aggregate': 'first_value', 'delimiter': ',', 'input': '"name"', 'length': 0, 'name': 'name', 'precision': 0, 'type': 10},
            {'aggregate': 'sum', 'delimiter': ',', 'input': '"val"', 'length': 0, 'name': 's', 'precision': 0, 'type': 6},
            {'aggregate': 'concatenate', 'delimiter': '-', 'input': '"id"', 'length': 0, 'name': 'ids', 'precision': 0, 'type': 10},
            {'aggregate': 'count', 'delimiter': ',', 'input': '"id"', 'length': 0, 'name': 'n', 'precision': 0, 'type': 4},
        ],
    )
    a(N + 'aggregate', INPUT=A, GROUP_BY='NULL', AGGREGATES=[{'aggregate': 'mean', 'delimiter': ',', 'input': '"val"', 'length': 0, 'name': 'm', 'precision': 0, 'type': 6}])
    a(N + 'addfieldtoattributestable', INPUT=A, FIELD_NAME='new', FIELD_TYPE=2, FIELD_LENGTH=12, FIELD_PRECISION=0)
    a(N + 'deletecolumn', INPUT=A, COLUMN=['val'])
    a(N + 'retainfields', INPUT=A, FIELDS=['val', 'id'])
    a(N + 'renametablefield', INPUT=A, FIELD='val', NEW_NAME='value')
    a(N + 'addautoincrementalfield', INPUT=A, FIELD_NAME='AUTO', START=5, GROUP_FIELDS=[], SORT_EXPRESSION='', SORT_ASCENDING=True)
    a(N + 'addautoincrementalfield', INPUT=A, FIELD_NAME='AUTO', START=1, MODULUS=2, GROUP_FIELDS=['name'], SORT_EXPRESSION='"id"', SORT_ASCENDING=False)
    a(N + 'addautoincrementalfield', INPUT=A, FIELD_NAME='id', START=0)
    for t in range(5):
        a(N + 'creategrid', TYPE=t, EXTENT=ext, HSPACING=30, VSPACING=25, HOVERLAY=0, VOVERLAY=0, CRS='EPSG:3005')
    a(N + 'creategrid', TYPE=2, EXTENT=ext, HSPACING=30, VSPACING=25, HOVERLAY=5, VOVERLAY=5, CRS='EPSG:3005')
    a(N + 'pointsalonglines', INPUT=L, DISTANCE=30)
    a(N + 'pointsalonglines', INPUT=A, DISTANCE=50, START_OFFSET=5, END_OFFSET=10)
    a(N + 'removenullgeometries', INPUT=A)
    a(N + 'removenullgeometries', INPUT=A, REMOVE_EMPTY=True, NULL_OUTPUT='TEMPORARY_OUTPUT')
    a(N + 'deleteduplicategeometries', INPUT=P)
    a(N + 'deleteholes', INPUT=A)
    a(N + 'deleteholes', INPUT=A, MIN_AREA=100)
    a(N + 'densifygeometriesgivenaninterval', INPUT=L, INTERVAL=30)
    a(N + 'densifygeometries', INPUT=L, VERTICES=2)
    for m in (0, 1, 2):
        a(N + 'simplifygeometries', INPUT=z['LL'], METHOD=m, TOLERANCE=8)
    a(N + 'splitwithlines', INPUT=A, LINES=L)
    a(N + 'splitwithlines', INPUT=L, LINES=L)
    a(N + 'extendlines', INPUT=L, START_DISTANCE=5, END_DISTANCE=QgsProperty.fromField('id'))
    a(N + 'smoothgeometry', INPUT=L, ITERATIONS=2, OFFSET=0.2, MAX_ANGLE=180)
    a(N + 'rotatefeatures', INPUT=A, ANGLE=30)
    a(N + 'rotatefeatures', INPUT=A, ANGLE=30, ANCHOR=f'{X},{Y} [EPSG:3005]')
    a(N + 'translategeometry', INPUT=A, DELTA_X=5, DELTA_Y=-3)
    a(N + 'interpolatepoint', INPUT=L, DISTANCE=60)
    a(N + 'linesubstring', INPUT=L, START_DISTANCE=10, END_DISTANCE=75)
    a(N + 'offsetline', INPUT=L, DISTANCE=5)
    a(N + 'singlesidedbuffer', INPUT=L, DISTANCE=5, SIDE=1)
    a(N + 'mergelines', INPUT=L)
    a('qgis:linestopolygons', INPUT=L)
    a(N + 'polygonstolines', INPUT=A)
    a(N + 'polygonstolines', INPUT=M)
    a(N + 'lineintersections', INPUT=L, INTERSECT=L, INPUT_FIELDS=['id'], INTERSECT_FIELDS=['name'])
    a(N + 'lineintersections', INPUT=L, INTERSECT=L, INTERSECT_FIELDS_PREFIX='o_')
    a(N + 'voronoipolygons', INPUT=P, BUFFER=10)
    a(N + 'delaunaytriangulation', INPUT=P)
    a(N + 'concavehull', INPUT=P, ALPHA=0.5, HOLES=False)
    a(N + 'snapgeometries', INPUT=P, REFERENCE_LAYER=A, TOLERANCE=15, BEHAVIOR=0)
    a(N + 'snapgeometries', INPUT=L, REFERENCE_LAYER=A, TOLERANCE=12, BEHAVIOR=0)
    a(N + 'snapgeometries', INPUT=L, REFERENCE_LAYER=A, TOLERANCE=12, BEHAVIOR=3)
    a(N + 'geometrybyexpression', INPUT=A, OUTPUT_GEOMETRY=2, EXPRESSION='centroid($geometry)')
    a(N + 'orderbyexpression', INPUT=A, EXPRESSION='"val"', ASCENDING=False, NULLS_FIRST=False)
    a(N + 'orderbyexpression', INPUT=A, EXPRESSION='"name"')
    a(N + 'createpointslayerfromtable', INPUT=P, XFIELD='id', YFIELD='n', TARGET_CRS='EPSG:3005')
    a(N + 'arraytranslatedfeatures', INPUT=P, COUNT=2, DELTA_X=5)
    a(N + 'meancoordinates', INPUT=P, WEIGHT='n', UID='kind')
    a(N + 'hublines', HUBS=B, HUB_FIELD='id', SPOKES=TB and P, SPOKE_FIELD='id')
    a(N + 'pointstopath', INPUT=P, ORDER_EXPRESSION='"n"', GROUP_EXPRESSION='"kind"')
    a('qgis:statisticsbycategories', INPUT=P, VALUES_FIELD_NAME='n', CATEGORIES_FIELD_NAME=['kind'])
    a('qgis:listuniquevalues', INPUT=A, FIELDS=['name'])
    a(N + 'basicstatisticsforfields', INPUT_LAYER=P, FIELD_NAME='n')
    a(N + 'basicstatisticsforfields', INPUT_LAYER=A, FIELD_NAME='name')
    a(N + 'nearestneighbouranalysis', INPUT=P)
    a('qgis:distancetonearesthubpoints', INPUT=P, HUBS=B, FIELD='zone', UNIT=0)
    a('qgis:distancetonearesthublinetohub', INPUT=P, HUBS=B, FIELD='zone', UNIT=3)
    a(N + 'shortestpathpointtopoint', INPUT=L, STRATEGY=0, START_POINT=f'{X},{Y} [EPSG:3005]', END_POINT=f'{X + 160},{Y + 140} [EPSG:3005]')
    a(N + 'removeduplicatevertices', INPUT=A, TOLERANCE=5)
    return c


def norm(v):
    if v is None or isinstance(v, QVariant) and v.isNull() or repr(v) in ('NULL', '<NULL>'):
        return None
    if isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if hasattr(v, 'toString'):
        return v.toString(1) if type(v).__name__ in ('QDate', 'QDateTime') else v.toString()
    if isinstance(v, (list, tuple)):
        return [norm(x) for x in v]
    return str(v)


def show(l):
    if not isinstance(l, QgsVectorLayer):
        return norm(l)
    return dict(
        name=l.name(),
        crs=l.crs().authid(),
        wkb=QgsWkbTypes.displayString(l.wkbType()),
        fields=[[f.name(), int(f.type()), f.length(), f.precision()] for f in l.fields()],
        rows=[[None if not f.hasGeometry() else f.geometry().asWkt(6), [norm(v) for v in f.attributes()]] for f in l.getFeatures()],
    )


def main():
    z = build()
    X, Y = z['X'], z['Y']
    z['LL'] = layer('LineString', 'LL', [('id', I)], [('LineString (' + ', '.join(f'{X + i * 7} {Y + 30 * math.sin(i * 0.7) + 3 * math.cos(i * 3)}' for i in range(40)) + ')', 1)])
    out = []
    for n, (i, p) in enumerate(cases(z)):
        q = dict(p)
        alg = QgsApplication.processingRegistry().createAlgorithmById(i)
        tag = f'{n} {i} ' + ' '.join(f'{k}={v.name() if hasattr(v, "name") else v.expressionString() if isinstance(v, QgsProperty) else v}'[:40] for k, v in p.items())
        if alg is None:
            out.append([tag, {'!': 'no such algorithm'}])
            continue
        if 'OUTPUT' not in q and any(d.name() == 'OUTPUT' for d in alg.destinationParameterDefinitions()):
            q['OUTPUT'] = 'TEMPORARY_OUTPUT'
        try:
            got = processing.run(i, q)
            out.append([tag, {k: show(v) for k, v in got.items() if not k.endswith('HTML_FILE')}])
        except Exception as x:
            out.append([tag, {'!': f'{type(x).__name__}: {x}'[:300]}])
    return out
