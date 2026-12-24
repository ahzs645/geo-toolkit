"""What QGIS's own classes answer, asked in real QGIS and in the browser layer: every line is one question."""

import json
import math
import os
import shutil
import tempfile

from qgis.core import *  # noqa: F403
from qgis.PyQt.QtCore import QDate, QDateTime, QLocale, QRectF, QSize, Qt, QTime, QUrl, QVariant
from qgis.PyQt.QtGui import QColor

SETUP = """
def stands(where='memory', path=''):
    l = QgsVectorLayer('Polygon?crs=EPSG:3005&field=name:string(20)&field=ha:double&field=n:integer', 'stands', 'memory')
    for i, (name, n) in enumerate((('spruce', 3), ('pine', None), ('fir', 7), (None, 7))):
        f = QgsFeature(l.fields())
        x = 1200000 + 150 * i
        f.setGeometry(QgsGeometry.fromWkt(f'Polygon (({x} 1000000, {x + 100} 1000000, {x + 100} {1000100 + i * 10}, {x} 1000100, {x} 1000000))'))
        f.setAttributes([name, i * 1.25, n])
        l.dataProvider().addFeatures([f])
    l.updateExtents()
    return l


def written(driver, end):
    o = QgsVectorFileWriter.SaveVectorOptions()
    o.driverName = driver
    path = f'{tmp}/out{len(os.listdir(tmp))}{end}'
    assert QgsVectorFileWriter.writeAsVectorFormatV3(stands(), path, QgsProject.instance().transformContext(), o)[0] == 0
    return QgsVectorLayer(path, 'back', 'ogr')


def rows(l):
    return [[f.id(), f.attributes(), f.geometry().asWkt(3)] for f in l.getFeatures()]


def ex(text, l=None):
    c = QgsExpressionContext(QgsExpressionContextUtils.globalProjectLayerScopes(l or stands()))
    c.setFeature(next((l or stands()).getFeatures()))
    x = QgsExpression(text)
    v = x.evaluate(c)
    return ['parser', x.hasParserError()] if x.hasParserError() else ['error'] if x.hasEvalError() else v


L = stands()
G = QgsGeometry.fromWkt
bc = QgsCoordinateReferenceSystem('EPSG:3005')
world = QgsCoordinateReferenceSystem('EPSG:4326')
move = QgsCoordinateTransform(world, bc, QgsProject.instance())
"""

ASKED = r"""
# Expressions
[ex(t) for t in ('1 + 2 * 3', '7 / 2', '7 // 2', '-7 % 3', '2 ^ 10', "'a' || 'b'", "'a' + 'b'", '1 = 1.0', "'10' > '9'", 'NULL = NULL', 'NULL IS NULL', 'not NULL')]
[ex(t) for t in ('"name"', '"ha" * 4', '"n" + 1', '$id', '$area', '$perimeter', '@layer_name', '"nothing"', 'attribute($currentfeature, \'n\')')]
[ex(t) for t in ("upper('abc')", "substr('abcdef', 2, 3)", "replace('banana', 'an', 'x')", "regexp_replace('a1b22', '[0-9]+', '#')", "lpad('7', 3, '0')", "left('hello', 2)", "strpos('hello', 'l')", "title('white spruce')", "trim('  x ')", "concat('a', NULL, 'b')")]
[ex(t) for t in ('round(2.567, 1)', 'round(2.5)', 'floor(-1.5)', 'sqrt(16)', 'max(1, 5, 3)', 'min(4, 2)', 'coalesce(NULL, 3)', 'if(1 > 2, 1, 2)', 'clamp(1, 9, 5)', 'scale_linear(5, 0, 10, 0, 100)', "to_int('42')", "to_real('4.5')", "to_string(3)")]
[ex(t) for t in ("CASE WHEN 1 = 2 THEN 'a' WHEN 2 = 2 THEN 'b' END", "'x' IN ('x', 'y')", "3 BETWEEN 1 AND 5", "'spruce' LIKE 'spr%'", "'Spruce' ILIKE 'spr%'", "'a.b' ~ 'a.b'", "array_length(array(1, 2, 3))", "array_to_string(array(1, 2))", "map_get(map('a', 1), 'a')")]
[ex(t) for t in ("day('2024-02-29')", "month(to_date('2024-02-29'))", "format_date('2024-02-29', 'dd/MM/yyyy')", "to_date('2024-03-01') - to_date('2024-02-28')", "format_number(12345.678, 2)")]
[ex(t) for t in ('geom_to_wkt(centroid($geometry))', 'area(buffer(make_point(0, 0), 10))', 'num_points($geometry)', 'x(make_point(3, 4))', 'distance(make_point(0, 0), make_point(3, 4))', 'geom_to_wkt(make_line(make_point(0, 0), make_point(1, 1)))', 'degrees(azimuth(make_point(0, 0), make_point(1, 1)))')]
$ QgsProject.instance().addMapLayer(L)
[ex(t, L) for t in ('sum("ha")', 'count(1)', 'mean("n")', 'maximum("ha")', 'concatenate("name", filter:="name" is not null, concatenator:=\',\')')]
[ex(t) for t in ('1 +', 'nosuch(1)', "to_int('x')", '1 / 0')]
sorted(QgsExpression('"ha" > 2 and upper("name") = \'X\' or @project_title = 1').referencedColumns())
[QgsExpression(t).dump() for t in ('a + b * 2', 'NOT "x" IS NULL', "f IN (1, 2)")]
[QgsExpression.quotedString("it's"), QgsExpression.quotedColumnRef('a"b'), QgsExpression.quotedValue(None), QgsExpression.quotedValue(2.5)]
[QgsExpression(t).dump() for t in ('(a+b)*2', 'a-(b-c)', '(a-b)-c', 'a and (b or c)', '"1a" + 1', 'a not in (1)', "a not like 'x'", '-(a+b)', 'not a = b', '(a = b) = c', 'a = (b = c)', '0.1', '@layer_name', 'case when a then 1 else 2 end')]
# Layers
[L.featureCount(), L.fields().names(), L.extent().toString(1), L.crs().authid(), int(L.wkbType()), L.isEditable()]
rows(L)
[f.id() for f in L.getFeatures(QgsFeatureRequest().setFilterExpression('"n" = 7'))]
[f.id() for f in L.getFeatures(QgsFeatureRequest(QgsRectangle(1200140, 1000000, 1200260, 1000050)))]
[f['name'] for f in L.getFeatures(QgsFeatureRequest().addOrderBy('name', False).setLimit(2))]
[L.uniqueValues(1) == {0.0, 1.25, 2.5, 3.75}, L.minimumValue(1), L.maximumValue(1)]
$ E = stands(); E.startEditing(); E.changeAttributeValue(1, 0, 'larch'); E.deleteFeature(2); E.addAttribute(QgsField('new', QVariant.Int)); E.updateFields()
[E.featureCount(), E.fields().names(), E.isModified(), E.undoStack().count()]
[E.commitChanges(), rows(E)]
$ E.startEditing(); E.changeAttributeValue(1, 0, 'x')
[E.rollBack(), E.getFeature(1)['name']]
$ E.selectByExpression('"n" = 7')
[E.selectedFeatureCount(), sorted(E.selectedFeatureIds())]
$ E.setSubsetString('"n" = 7')
[E.featureCount(), E.subsetString()]
$ E = stands(); E.startEditing(); E.changeAttributeValue(1, 0, 'larch'); E.beginEditCommand('two'); E.deleteFeature(3); E.changeAttributeValue(2, 2, 9); E.endEditCommand(); E.renameAttribute(1, 'area')
[E.undoStack().count(), E.undoStack().text(1), E.fields().names(), [f.attributes() for f in E.getFeatures()]]
$ E.undoStack().undo(); E.undoStack().undo()
[E.undoStack().index(), E.undoStack().redoText(), E.isModified(), E.fields().names(), rows(E)]
$ E.undoStack().setIndex(0)
[E.isModified(), rows(E)]
# Files
rows(written('GPKG', '.gpkg'))
rows(written('ESRI Shapefile', '.shp'))
rows(written('GeoJSON', '.geojson'))
[written('GPKG', '.gpkg').crs().authid(), [[f.name(), int(f.type()), f.length(), f.precision()] for f in written('ESRI Shapefile', '.shp').fields()]]
# Projections
[bc.isValid(), bc.description(), bc.isGeographic(), int(bc.mapUnits()), bc.postgisSrid(), QgsCoordinateReferenceSystem('EPSG:3005') == bc]
[[c, QgsCoordinateReferenceSystem(f'EPSG:{c}').hasAxisInverted()] for c in (4326, 3005, 2193, 3035, 3857, 26910, 32610)]
[round(v, 4) for v in move.transform(QgsPointXY(-122.75, 53.92))]
[round(v, 7) for v in move.transform(QgsPointXY(1220000, 990000), QgsCoordinateTransform.ReverseTransform)]
[round(v, 2) for v in (lambda r: (r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum()))(move.transformBoundingBox(QgsRectangle(-123, 53, -122, 54)))]
$ d = QgsDistanceArea(); d.setSourceCrs(world, QgsProject.instance().transformContext()); d.setEllipsoid('WGS84')
[round(d.measureLine(QgsPointXY(-122, 53), QgsPointXY(-123, 54)), 3), round(d.measureArea(G('Polygon ((-122 53, -121 53, -121 54, -122 54, -122 53))')), 0)]
# Geometry
[G('LineString (0 0, 3 4)').length(), G('Polygon ((0 0, 4 0, 4 4, 0 4, 0 0))').area(), G('Point (1 2)').asWkt(), G('nothing').isNull(), G('PointZ (1 2 3)').asWkt()]
[G('Polygon ((0 0, 4 0, 4 4, 0 4, 0 0))').intersection(G('Polygon ((2 2, 6 2, 6 6, 2 6, 2 2))')).area(), G('LineString (0 0, 10 0)').buffer(1, 8).asWkt(3)]
[round(G('LineString (0 0, 10 0, 10 10)').interpolate(15).asPoint().y(), 6), G('LineString (0 0, 10 0)').lineLocatePoint(G('Point (4 3)')), G('LineString (0 0, 10 0)').closestSegmentWithContext(QgsPointXY(4, 3))[0]]
[G('MultiPoint ((0 0), (1 1))').asMultiPoint() == [QgsPointXY(0, 0), QgsPointXY(1, 1)], [p.asWkt() for p in G('MultiLineString ((0 0, 1 1), (2 2, 3 3))').asGeometryCollection()]]
[G('Polygon ((0 0, 4 4, 4 0, 0 4, 0 0))').isGeosValid(), G('Polygon ((0 0, 4 4, 4 0, 0 4, 0 0))').makeValid().area()]
G('PolygonZ ((0 0 1, 4 0 2, 4 4 3, 0 0 1))').asWkb().toHex().data().decode()
G('Polygon ((0 0, 4 0, 4 4, 0 4, 0 0),(1 1, 2 1, 2 2, 1 1))').asJson()
[QgsRectangle(0, 0, 4, 3).toString(), QgsRectangle(0, 0, 4, 3).center().toString(1), QgsRectangle(0, 0, 4, 3).intersect(QgsRectangle(2, 1, 9, 9)).asWktPolygon()]
# Qt's own values
[QUrl('https://a.example:81/b c?x=1#f').toString(), QUrl('https://a.example/x').resolved(QUrl('../y')).toString(), QUrl.fromLocalFile('/a b/c').toString(), QUrl('file:///a%20b').toLocalFile()]
[QDate(2024, 2, 29).addYears(1).toString('yyyy-MM-dd'), QDate(2024, 1, 31).addMonths(1).toString(Qt.ISODate), QDate(2023, 2, 29).isValid(), QDate(2024, 3, 1).daysTo(QDate(2024, 2, 28)), QDate(2024, 12, 24).dayOfWeek()]
[QDateTime.fromString('2024-02-29 13:05', 'yyyy-MM-dd HH:mm').toString('d MMM yy h:mm AP'), QTime(1, 2, 3).addSecs(3600).toString(), QTime(1, 2, 3).toString('hh:mm:ss.zzz')]
[QColor('#336699').name(), QColor(10, 20, 30, 40).alpha(), QColor('tomato').name(), QColor('nonsense').isValid(), QColor(255, 0, 0).hsvHue(), QColor('#336699').lighter(150).name(), QColor('#336699').darker(150).name()]
[QRectF(0, 0, 10, 5).intersected(QRectF(5, 2, 10, 10)).width(), QSize(10, 20).scaled(100, 100, Qt.KeepAspectRatio).width(), QLocale.c().toString(1234567), QVariant(3) == 3]
"""


def plain(v):
    if v is None or isinstance(v, QVariant) and v.isNull() or repr(v) in ('NULL', '<NULL>'):
        return None
    if isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return int(v)
    if isinstance(v, float):
        return round(v, 6) if math.isfinite(v) else str(v)
    if isinstance(v, (QDate, QDateTime)):
        return v.toString(Qt.ISODate)
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    if isinstance(v, QgsGeometry):
        return v.asWkt(6)
    return f'<{type(v).__name__}>'


def main():
    tmp = tempfile.mkdtemp()
    env = {**globals(), 'tmp': tmp}
    exec(SETUP, env)
    out = []
    for line in ASKED.strip().splitlines():
        if line.startswith('# '):
            continue
        try:
            if line.startswith('$ '):
                exec(line[2:], env)
                continue
            said = plain(eval(line, env))
        except Exception as e:
            said = f'!{type(e).__name__}: {e}'
        out.append([line, json.loads(json.dumps(said))])
    env.clear()
    shutil.rmtree(tmp, ignore_errors=True)
    return out
