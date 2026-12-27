"""Checks of single calls, against numbers worked out by hand or by Shapely, PROJ and a plain reading of the files.
checks.py runs them together with its own."""
import datetime
import json
import math
import os
import re
import xml.etree.ElementTree as ET
import zipfile

import arcpy
import pyproj
import shapely
from arcpy.data import Dataset, Field, SpatialReference
from arcpy.state import Unsupported, env, state
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon, box

M, X, C = arcpy.management, arcpy.analysis, arcpy.conversion
G = "project.gdb/"
CHECKS = []


def check(f):
    def fresh():
        state.reset()
        env.reset()
        env.workspace, env.overwriteOutput = "project.gdb", True
        state.places.update(dict.fromkeys(("project.gdb", "scratch", "memory", "out")))
        os.makedirs("out", exist_ok=True)
        f()
    fresh.__name__ = f.__name__
    CHECKS.append(fresh)
    return fresh


def load(path, rows, epsg=3005, **types):
    """rows: (shape or None, {field: value})"""
    kinds = {int: "Integer", float: "Double", str: "String", datetime.datetime: "Date"}
    names = {}
    for _, values in rows:
        for k, v in values.items():
            names[k] = names.get(k) or types.get(k) or (kinds[type(v)] if v is not None else None)
    shape = next((g.geom_type.replace("LineString", "Polyline") for g, _ in rows if g is not None), None)
    d = Dataset(path, shape, SpatialReference(epsg) if shape else None, [Field(k, t or "String") for k, t in names.items()])
    for g, values in rows:
        d.add(values, g)
    state.data[path.lower()] = d
    return d


def rows(path, *fields):
    return [tuple(r) for r in arcpy.da.SearchCursor(path, list(fields))]


def own(path):
    return [f.name for f in arcpy.ListFields(path) if f.type not in ("OID", "Geometry")]


def same(got, want, by=1e-6):
    def eq(a, b):
        if isinstance(b, (list, tuple)):
            return isinstance(a, (list, tuple)) and len(a) == len(b) and all(map(eq, a, b))
        return abs(a - b) <= by * max(1, abs(b)) if isinstance(b, float) and isinstance(a, (int, float)) else a == b
    assert eq(got, want), "\n   got  %r\n   want %r" % (got, want)


def stops(work, kind=Unsupported, word=""):
    try:
        work()
    except kind as e:
        assert word in str(e), str(e)
    else:
        raise AssertionError("it ran")


def squares():
    return [(box(0, 0, 10, 10), {"N": "a"}), (box(10, 0, 20, 10), {"N": "b"}), (box(0, 10, 10, 20), {"N": "c"}), (box(10, 10, 20, 20), {"N": "d"})]


# --- joins and what a layer shows


@check
def join_field_takes_the_length_and_area_of_a_shape():
    load(G + "A", [(box(0, 0, 2, 3), {"K": 1}), (box(5, 0, 6, 1), {"K": 2})])
    load(G + "T", [(None, {"K": 2})])
    load(G + "B", [(box(0, 0, 9, 9), {"K": 2})])
    M.JoinField(G + "T", "K", G + "A", "K", ["Shape_Area", "Shape_Length"])
    same(rows(G + "T", "Shape_Area", "Shape_Length"), [(1, 4)])
    M.JoinField(G + "B", "K", G + "A", "K", ["Shape_Area"])
    same((rows(G + "B", "Shape_Area_1", "Shape_Area"), own(G + "B")), ([(1, 81)], ["K", "Shape_Area_1", "Shape_Length", "Shape_Area"]))


def tables():
    load(G + "A", [(box(i, 0, i + 1, 1), {"K": k}) for i, k in enumerate([1, 2, 2, 9])])
    for place in (G + "T", "other.gdb/T"):
        load(place, [(None, {"K": 1.0, "V": "one"}), (None, {"K": 2.0, "V": "two"}), (None, {"K": 2.0, "V": "deux"})])
    M.MakeFeatureLayer(G + "A", "L")


@check
def a_join_takes_every_match_or_the_first():
    tables()
    M.AddJoin("L", "K", G + "T", "K")
    same(rows("L", "A.K", "T.V"), [(1, "one"), (2, "two"), (2, "deux"), (2, "two"), (2, "deux"), (9, None)])
    M.RemoveJoin("L")
    same((own("L"), int(M.GetCount("L")[0])), (["K", "Shape_Length", "Shape_Area"], 4))
    M.AddJoin("L", "K", "other.gdb/T", "K", "KEEP_COMMON")
    same(rows("L", "A.K", "T.V"), [(1, "one"), (2, "two"), (2, "two")])
    M.RemoveJoin("L", "T")
    M.AddJoin("L", "K", G + "T", "K", join_operation="JOIN_ONE_TO_FIRST")
    same(len(rows("L", "A.K")), 4)


@check
def a_join_writes_through_to_its_own_table_only():
    tables()
    M.AddJoin("L", "K", "other.gdb/T", "K", "KEEP_COMMON")
    M.CalculateField("L", "A.K", "!A.K! * 10 + len(!T.V!)", "PYTHON3")
    same(rows("L", "K", "A.K"), [(13, 13), (23, 23), (23, 23)])
    stops(lambda: M.CalculateField("L", "T.V", "'x'", "PYTHON3"), arcpy.ExecuteError, "joined table")
    stops(lambda: M.AddField("L", "NEW", "LONG"), word="a join")
    M.RemoveJoin("L", "T")
    same(rows(G + "A", "K"), [(13,), (23,), (23,), (9,)])


@check
def a_copy_of_a_join_names_the_tables():
    tables()
    M.AddJoin("L", "K", "other.gdb/T", "K")
    M.CopyFeatures("L", G + "Copy")
    same(own(G + "Copy")[:4], ["A_K", "T_OBJECTID", "T_K", "T_V"])
    env.qualifiedFieldNames = False
    M.CopyFeatures("L", G + "Plain")
    same(own(G + "Plain")[:4], ["K", "OBJECTID_1", "K_1", "V"])
    X.Clip("L", "L", G + "Cut")
    same(own(G + "Cut")[:1], ["K"])


@check
def a_selection_lives_through_a_join():
    tables()
    M.SelectLayerByAttribute("L", "NEW_SELECTION", "K = 2")
    M.AddJoin("L", "K", G + "T", "K")
    same(len(rows("L", "T.V")), 4)
    M.SelectLayerByAttribute("L", "SUBSET_SELECTION", "T.V = 'deux'")
    M.RemoveJoin("L")
    same(rows("L", "OBJECTID"), [(2,), (3,)])


@check
def sums_in_arcade():
    load(G + "A", [(None, {"N": 3, "T": "x"}), (None, {"N": None, "T": None})])
    M.CalculateField(G + "A", "M", "Max($feature.N, 1) * 2 + $feature['N'] / 2;", "ARCADE", field_type="DOUBLE")
    M.CalculateField(G + "A", "S", '$feature.T + "-a"', "ARCADE")
    same(rows(G + "A", "M", "S"), [(7.5, "x-a"), (2.0, "-a")])
    stops(lambda: M.CalculateField(G + "A", "M", "var a = 1; return a", "ARCADE"), word="beyond sums")


@check
def a_field_info_hides_and_renames():
    load(G + "F", [(Point(0, 0), {"KEEP": 1, "GO": 2, "OLD": 3})])
    info = arcpy.Describe(G + "F").fields and arcpy.FieldInfo()
    for f in arcpy.ListFields(G + "F"):
        info.addField(f.name, "NEW" if f.name == "OLD" else f.name, "HIDDEN" if f.name == "GO" else "VISIBLE", "NONE")
    M.MakeFeatureLayer(G + "F", "S", "KEEP = 1", field_info=info)
    M.CopyFeatures("S", G + "FC")
    same((own(G + "FC"), rows(G + "FC", "KEEP", "NEW")), (["KEEP", "NEW"], [(1, 3)]))
    M.MakeFeatureLayer(G + "F", "Text", field_info="KEEP KEEP VISIBLE NONE;GO GO HIDDEN NONE;OLD OLD VISIBLE NONE")
    same(own("Text"), ["KEEP", "OLD"])


# --- neighbours and distances


@check
def neighbours_by_edge_and_corner():
    load(G + "S", squares())
    X.PolygonNeighbors(G + "S", G + "PN")
    edge, corner = (10.0, 0), (0.0, 1)
    want = {(1, 2): edge, (1, 3): edge, (1, 4): corner, (2, 3): corner, (2, 4): edge, (3, 4): edge}
    same(rows(G + "PN", "src_OBJECTID", "nbr_OBJECTID", "LENGTH", "NODE_COUNT"), [(a, b, *want[min(a, b), max(a, b)]) for a in range(1, 5) for b in range(1, 5) if a != b])
    load(G + "O", [(box(0, 0, 10, 10), {}), (box(8, 0, 20, 10), {})])
    X.PolygonNeighbors(G + "O", G + "PO", None, "AREA_OVERLAP", "NO_BOTH_SIDES")
    same(rows(G + "PO", "src_OBJECTID", "nbr_OBJECTID", "AREA"), [(1, 2, 20.0)])
    stops(lambda: X.PolygonNeighbors(G + "S", G + "PM", out_linear_units="KILOMETERS"))


@check
def near_features_and_their_table():
    load(G + "P", [(Point(0, 0), {}), (Point(100, 0), {})])
    load(G + "Q", [(Point(3, 4), {}), (Point(0, 10), {}), (Point(100, -7), {})])
    X.GenerateNearTable(G + "P", G + "Q", G + "NT", "50 Meters", "LOCATION", "ANGLE", "ALL")
    same(rows(G + "NT", "IN_FID", "NEAR_FID", "NEAR_DIST", "NEAR_RANK", "NEAR_X", "NEAR_Y", "NEAR_ANGLE"),
         [(1, 1, 5.0, 1, 3.0, 4.0, math.degrees(math.atan2(4, 3))), (1, 2, 10.0, 2, 0.0, 10.0, 90.0), (2, 3, 7.0, 1, 100.0, -7.0, -90.0)])
    X.Near(G + "P", G + "Q", "6 Meters")
    same(rows(G + "P", "NEAR_FID", "NEAR_DIST"), [(1, 5.0), (-1, -1.0)])
    X.Near(G + "P", G + "Q", distance_unit="Kilometers")
    same(rows(G + "P", "NEAR_FID", "NEAR_DIST"), [(1, 0.005), (3, 0.007)])
    X.GenerateNearTable(G + "P", G + "P", G + "NS")
    same(rows(G + "NS", "IN_FID", "NEAR_FID", "NEAR_DIST"), [(1, 2, 100.0), (2, 1, 100.0)])
    # Along the ellipsoid: metres on the ground, and an angle from the north. pyproj measures the same between the places in degrees.
    load(G + "E", [(Point(1000000, 500000), {})])
    load(G + "F", [(Point(1003000, 504000), {}), (Point(1000000, 499000), {})])
    X.GenerateNearTable(G + "E", G + "F", G + "NG", "5.5 Kilometers", "NO_LOCATION", "ANGLE", "ALL", 0, "GEODESIC", "Kilometers")
    degrees = pyproj.Transformer.from_crs(3005, 4269, always_xy=True).transform
    want = [pyproj.Geod(ellps="GRS80").inv(*degrees(1000000, 500000), *degrees(*p)) for p in ((1000000, 499000), (1003000, 504000))]
    same(rows(G + "NG", "NEAR_FID", "NEAR_DIST", "NEAR_RANK", "NEAR_ANGLE"), [(2 - k, m / 1000, k + 1, turn) for k, (turn, _, m) in enumerate(want)])
    X.Near(G + "E", G + "F", angle="ANGLE", method="GEODESIC")
    same(rows(G + "E", "NEAR_FID", "NEAR_DIST", "NEAR_ANGLE"), [(2, want[0][2], want[0][0])])
    load(G + "L", [(LineString([(0, 0), (9, 9)]), {})])
    stops(lambda: X.Near(G + "E", G + "L", method="GEODESIC"))


# --- lines and polygons


@check
def points_make_lines():
    load(G + "T1", [(Point(0, 0), {"T": "a", "S": 2}), (Point(10, 0), {"T": "a", "S": 1}), (Point(10, 5), {"T": "a", "S": 3}), (Point(50, 50), {"T": "b", "S": 1})])
    M.PointsToLine(G + "T1", G + "TL", "T", "S")
    same(rows(G + "TL", "T", "SHAPE@LENGTH"), [("a", 10 + math.hypot(10, 5))])
    M.PointsToLine(G + "T1", G + "TC", "T", "S", "CLOSE")
    same(rows(G + "TC", "SHAPE@LENGTH"), [(10 + math.hypot(10, 5) + 5,)])


@check
def polygons_make_lines():
    load(G + "S", squares())
    M.PolygonToLine(G + "S", G + "PL")
    same(sorted(rows(G + "PL", "LEFT_FID", "RIGHT_FID", "SHAPE@LENGTH")), [(-1, i, 20.0) for i in (1, 2, 3, 4)] + [(1, 2, 10.0), (1, 3, 10.0), (2, 4, 10.0), (3, 4, 10.0)])
    # 1 lies west of 2, so with 1 on the left the edge runs north.
    line = next(s for a, b, s in rows(G + "PL", "LEFT_FID", "RIGHT_FID", "SHAPE@") if (a, b) == (1, 2))
    assert line.lastPoint.Y > line.firstPoint.Y
    M.PolygonToLine(G + "S", G + "PI", "IGNORE_NEIGHBORS")
    same(rows(G + "PI", "N", "ORIG_FID", "SHAPE@LENGTH"), [(n, i, 40.0) for i, n in enumerate("abcd", 1)])
    load(G + "O", [(box(0, 0, 10, 10), {}), (box(8, 0, 20, 10), {})])
    stops(lambda: M.PolygonToLine(G + "O", G + "PX"), word="overlap")


@check
def densify_splits_long_parts():
    d = load(G + "D", [(LineString([(0, 0), (100, 0)]), {})])
    arcpy.edit.Densify(G + "D", "DISTANCE", "30 Meters")
    c = list(d.rows[1]["SHAPE"].coords)
    assert max(math.dist(a, b) for a, b in zip(c, c[1:])) <= 30
    stops(lambda: arcpy.edit.Densify(G + "D"), arcpy.ExecuteError, "distance")


@check
def eliminate_by_border_or_area():
    # A sliver of 1 x 10 between a (they share 10 m) and c above both (1 m).
    load(G + "E", [(box(0, 0, 10, 10), {"N": "a"}), (box(10, 0, 11, 10), {"N": "s"}), (box(0, 10, 11, 100), {"N": "c"})])
    M.MakeFeatureLayer(G + "E", "EL")
    stops(lambda: M.Eliminate("EL", G + "E0"), arcpy.ExecuteError, "selection")
    M.SelectLayerByAttribute("EL", "NEW_SELECTION", "N = 's'")
    M.Eliminate("EL", G + "E1", "LENGTH")
    M.Eliminate("EL", G + "E2", "AREA")
    same(rows(G + "E1", "N", "SHAPE@AREA"), [("a", 110.0), ("c", 990.0)])
    same(rows(G + "E2", "N", "SHAPE@AREA"), [("a", 100.0), ("c", 1000.0)])


@check
def geometry_problems_are_listed():
    load(G + "Bad", [(Polygon([(0, 0), (10, 10), (10, 0), (0, 10)]), {}), (box(0, 0, 1, 1), {}), (None, {})])
    M.CheckGeometry(G + "Bad", G + "BadT")
    same(rows(G + "BadT", "FEATURE_ID", "PROBLEM"), [(1, "self intersections"), (3, "null geometry")])


# --- files


@check
def shapefiles_keep_ten_letters_and_no_nulls():
    d = load(G + "Long", [(Point(1e6 + 100, 9e5), {"A_VERY_LONG_NAME": None, "A_VERY_LONG_NUMBER": None, "EMPTY": "q", "NUM": 1.5}), (Point(1e6, 9e5), {"A_VERY_LONG_NAME": "x", "A_VERY_LONG_NUMBER": 5, "EMPTY": None, "NUM": None})])
    d.field("A_VERY_LONG_NAME").length = 300
    d.put(2, "A_VERY_LONG_NAME", "x" * 300)
    C.FeatureClassToShapefile([G + "Long"], "out")
    same((own("out/Long.shp"), rows("out/Long.shp", "A_VERY_LON", "A_VERY_L_1", "NUM")), (["A_VERY_LON", "A_VERY_L_1", "EMPTY", "NUM"], [(" ", 0, 1.5), ("x" * 254, 5, 0.0)]))
    C.FeatureClassToShapefile([G + "Long"], "out")
    assert arcpy.Exists("out/Long_1.shp")
    C.TableToDBASE(G + "Long", "out")
    same((int(M.GetCount("out/Long.dbf")[0]), arcpy.Describe("out/Long.dbf").dataType), (2, "DbaseTable"))
    load(G + "Sq", squares()[:1])
    M.CopyFeatures(G + "Sq", "out/Sq.shp")
    same(rows("out/Sq.shp", "Shape_Leng", "Shape_Area"), [(40.0, 100.0)])
    stops(lambda: M.AddField("out/Sq.shp", "ELEVEN_LONG", "LONG"), arcpy.ExecuteError, "10 characters")


def cells(path):
    """What a workbook's first sheet holds, read without any library."""
    with zipfile.ZipFile(path) as z:
        sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        assert ET.fromstring(z.read("xl/styles.xml")) is not None and ET.fromstring(z.read("[Content_Types].xml")) is not None
        names = [s.get("name") for s in ET.fromstring(z.read("xl/workbook.xml")).iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet")]
    return names, {c.get("r"): "".join(c.itertext()) for c in sheet.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}c")}


@check
def excel_files_hold_text_numbers_and_dates():
    load(G + "XT", [(None, {"T": "a & <b>", "D": datetime.datetime(2024, 3, 1, 12), "I": 3, "F": 0.1}), (None, {"T": None, "D": None, "I": None, "F": None})])
    C.TableToExcel(G + "XT", "out/t.xlsx")
    # 45352 days from Excel's day 0 to 1 March 2024, and half a day.
    same(cells("out/t.xlsx"), (["t"], {"A1": "OBJECTID", "B1": "T", "C1": "D", "D1": "I", "E1": "F", "A2": "1", "B2": "a & <b>", "C2": "45352.5", "D2": "3", "E2": "0.1", "A3": "2"}))
    stops(lambda: C.TableToExcel(G + "XT", "out/t.xls"), word=".xls")
    # And back again.
    C.ExcelToTable("out/t.xlsx", G + "Back")
    same(rows(G + "Back", "T", "D", "I", "F"), [("a & <b>", datetime.datetime(2024, 3, 1, 12), 3, 0.1), (None, None, None, None)])


@check
def tables_come_out_of_workbooks():
    import openpyxl
    book = openpyxl.Workbook()
    one, two = book.active, book.create_sheet("Second one")
    for line in (["city", None, "2020 pop", "City", "big"], ["Quesnel", 1.5, 40000, 1, 3000000000], ["#N/A", 2, 12, "x", 1], [None] * 5):
        one.append(line)
    for line in (["skip", "a", "b"], ["-", 1, 2], ["-", 3, 4], ["-", 5, 6]):
        two.append(line)
    book.defined_names["Part"] = openpyxl.workbook.defined_name.DefinedName("Part", attr_text="'Second one'!$B$2:$C$4")
    book.save("in.xlsx")
    C.ExcelToTable("in.xlsx", G + "E1")
    same([(f.name, f.type, f.aliasName) for f in arcpy.ListFields(G + "E1")][1:], [("city", "String", "city"), ("COL_B", "Double", "COL_B"), ("F2020_pop", "Integer", "2020 pop"), ("City_1", "String", "City"), ("big", "Double", "big")])
    same(rows(G + "E1", "city", "COL_B", "F2020_pop", "City_1"), [("Quesnel", 1.5, 40000, "1"), (None, 2.0, 12, "x")])
    # Names come from the first row whatever the cells are.
    C.ExcelToTable("in.xlsx", G + "E2", "Second one", cell_range="B3:C4")
    same(rows(G + "E2", "a", "b"), [(3, 4), (5, 6)])
    C.ExcelToTable("in.xlsx", G + "E3", "Second one", 0)
    same((len(rows(G + "E3", "COL_A")), rows(G + "E3", "COL_C")[1]), (4, ("2",)))
    C.ExcelToTable("in.xlsx", G + "E4", "Part")
    same(rows(G + "E4", "F1", "F2"), [(3, 4), (5, 6)])
    stops(lambda: C.ExcelToTable("in.xlsx", G + "E5", "Third"), arcpy.ExecuteError, "which has Sheet, Second one, Part")
    stops(lambda: C.ExcelToTable("in.xlsx", G + "E5", cell_range="C3:A1"), arcpy.ExecuteError, "cell range")
    stops(lambda: C.ExcelToTable("no.xlsx", G + "E5"), arcpy.ExecuteError, "000732")


@check
def json_in_both_forms():
    x, y = 1e6, 9e5
    load(G + "H", [(Polygon(box(x, y, x + 100, y + 100).exterior, [box(x + 20, y + 20, x + 40, y + 40).exterior.coords]), {"NAME": "h"})])
    C.FeaturesToJSON(G + "H", "out/h", geoJSON="GEOJSON", outputToWGS84="WGS84")
    with open("out/h.geojson") as f:
        g = shapely.geometry.shape(json.load(f)["features"][0]["geometry"])
    back = Transformer.from_crs(4326, 3005, always_xy=True).transform
    same(shapely.transform(g, back, interleaved=False).area, 9600.0, 1e-5)
    assert g.exterior.is_ccw and -180 < g.bounds[0] < 0
    # Without that option GeoJSON keeps the layer's own coordinates and names their system.
    C.FeaturesToJSON(G + "H", "out/own", geoJSON="GEOJSON")
    with open("out/own.geojson") as f:
        j = json.load(f)
    same((j["crs"]["properties"]["name"], shapely.geometry.shape(j["features"][0]["geometry"]).area), ("EPSG:3005", 9600.0))
    C.FeaturesToJSON(G + "H", "out/e.json")
    with open("out/e.json") as f:
        j = json.load(f)
    ring = shapely.LinearRing(j["features"][0]["geometry"]["rings"][0])
    same((j["spatialReference"]["wkid"], len(j["features"][0]["geometry"]["rings"]), ring.is_ccw, j["features"][0]["attributes"]["NAME"]), (3005, 2, False, "h"))


@check
def kml_there_and_back():
    x, y = 1e6, 9e5
    load(G + "H", [(Polygon(box(x, y, x + 100, y + 100).exterior, [box(x + 20, y + 20, x + 40, y + 40).exterior.coords]), {"NAME": "h & h"})])
    M.MakeFeatureLayer(G + "H", "Holes")
    C.LayerToKML("Holes", "out/h.kmz")
    C.KMLToLayer("out/h.kmz", "out", "back")
    back = Transformer.from_crs(4326, 3005, always_xy=True).transform
    (name, folder, g), = rows("out/back.gdb/Placemarks/Polygons", "Name", "FolderPath", "SHAPE@")
    same((name, folder, shapely.transform(g.shape, back, interleaved=False).area), ("h & h", "h/Holes", 9600.0), 1e-4)
    stops(lambda: C.LayerToKML("Holes", "out/p.kmz", is_composite="COMPOSITE"))
    stops(lambda: C.KMLToLayer("out/none.kmz", "out"), arcpy.ExecuteError, "none.kmz")


@check
def gpx_points_and_tracks():
    with open("out/t.gpx", "w") as f:
        f.write('<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="54" lon="-128"><ele>12.5</ele><time>2024-05-01T10:00:00Z</time><name>W</name></wpt><trk><name>T</name>'
                '<trkseg><trkpt lat="54" lon="-128"/><trkpt lat="54.01" lon="-128"/></trkseg><trkseg><trkpt lat="54.02" lon="-128"/><trkpt lat="54.03" lon="-128"/></trkseg></trk></gpx>')
    C.GPXtoFeatures("out/t.gpx", G + "G1")
    got = rows(G + "G1", "Name", "Type", "Elevation", "DateTime")
    same((got[0], len(got)), (("W", "WPT", 12.5, datetime.datetime(2024, 5, 1, 10)), 5))
    C.GPXtoFeatures("out/t.gpx", G + "G2", "TRACKS_AS_LINES")
    (g,), = rows(G + "G2", "SHAPE@")
    same((g.partCount, g.shape.length), (2, 0.02))
    with open("out/bad.gpx", "w") as f:
        f.write('<!DOCTYPE x [<!ENTITY a "b">]><gpx/>')
    stops(lambda: C.GPXtoFeatures("out/bad.gpx", G + "G3"), arcpy.ExecuteError, "entity")


# --- expressions, settings and databases


@check
def vbscript_expressions():
    load(G + "V", [(box(0, 0, 200, 100), {"A": "ab cd", "N": 7, "S": "", "Z": None, "R": 0.0})])
    for text, want in {
        'Left([A],2) & "-" & [N]': "ab-7", "UCase([A])": "AB CD", "Mid([A],4,2)": "cd", 'Replace([A]," ","_")': "ab_cd", 'Trim(" x ")': "x", "CStr([N]*2)": "14",
        "Round(2.5)": "2", '[Z] & "k"': "k", "7 \\ 2 & 7 Mod 4": "33", 'Len([A]) & ""': "5", "Right([A], 2)": "cd",
    }.items():
        M.CalculateField(G + "V", "S", text, "VB")
        same((text, rows(G + "V", "S")[0][0]), (text, want))
    M.CalculateField(G + "V", "R", "[Shape_Area] / 10000", "VB")
    same(rows(G + "V", "R"), [(2.0,)])
    stops(lambda: M.CalculateField(G + "V", "S", "DateDiff([A], 1)", "VB"), word="DateDiff")
    stops(lambda: M.CalculateField(G + "V", "S", "x", "VB", "x = 1"))


@check
def dates_in_fields_and_queries():
    day = datetime.datetime(2024, 5, 1)
    load(G + "Days", [(None, {"D": day, "N": 1}), (None, {"D": day.replace(year=2020), "N": 2}), (None, {"D": None, "N": 3})])
    for query in ("D > date '2021-01-01'", "D >= timestamp '2024-05-01 00:00:00'", "D = '2024-05-01'"):
        same([r[0] for r in arcpy.da.SearchCursor(G + "Days", ["N"], query)], [1])
    with arcpy.da.InsertCursor(G + "Days", ["D"]) as cursor:
        cursor.insertRow(["2022-02-03T04:05:06Z"])
        stops(lambda: cursor.insertRow(["next week"]), arcpy.ExecuteError, "Not a date")
    same(rows(G + "Days", "D")[-1][0], datetime.datetime(2022, 2, 3, 4, 5, 6))


@check
def the_extent_leaves_features_out_whole():
    load(G + "W1", [(box(0, 0, 10, 10), {"N": 1}), (box(100, 0, 110, 10), {"N": 2})])
    load(G + "W2", [(box(0, 0, 50, 50), {})])
    env.extent = "MINOF"
    X.Erase(G + "W1", G + "W2", G + "WE")
    same(rows(G + "WE", "N"), [])
    env.extent = "5.0, 5.0, 20.0, 20.0"
    M.CopyFeatures(G + "W1", G + "WD")
    env.extent = "5 5 20 20"
    M.CopyFeatures(G + "W1", G + "WC")
    X.Buffer(G + "W1", G + "WB", "1 Meters")
    M.FeatureToPoint(G + "W1", G + "WP")
    same([rows(G + n, "N") for n in ("WC", "WB", "WP", "WD")], [[(1,)]] * 4)
    same(rows(G + "WC", "SHAPE@AREA"), [(100.0,)])
    env.extent = arcpy.Extent(90, 0, 120, 10)
    M.CopyFeatures(G + "W1", G + "WC")
    same(rows(G + "WC", "N"), [(2,)])
    env.extent = None
    M.CopyFeatures(G + "W1", G + "WC")
    same(len(rows(G + "WC", "N")), 2)


@check
def outputs_take_the_coordinate_system_asked_for():
    load(G + "U", [(box(1e6, 9e5, 1e6 + 100, 9e5 + 100), {})])
    env.outputCoordinateSystem = arcpy.SpatialReference(26910)
    corner = Transformer.from_crs(3005, 26910, always_xy=True).transform(1e6, 9e5)
    M.CopyFeatures(G + "U", G + "UC")
    d = state.data[(G + "UC").lower()]
    assert d.sr.factoryCode == 26910 and min(math.dist(corner, c) for c in d.rows[1]["SHAPE"].exterior.coords) < 1e-3
    # The buffer is 10 m wide in the system of the output.
    X.Buffer(G + "U", G + "UB", "10 Meters")
    d = state.data[(G + "UB").lower()]
    same((d.sr.factoryCode, min(math.dist(corner, c) for c in d.rows[1]["SHAPE"].exterior.coords)), (26910, 10.0), 1e-4)


@check
def rings_together_or_for_each_feature():
    load(G + "R", [(Point(0, 0), {}), (Point(15, 0), {})])
    X.MultipleRingBuffer(G + "R", G + "R1", [10, 20], "Meters", "distance", "ALL")
    # Two circles whose centres are 15 apart cover 2 pi r2 less the lens between them.
    both = [2 * math.pi * r * r - (2 * r * r * math.acos(15 / (2 * r)) - 7.5 * math.sqrt(4 * r * r - 225)) for r in (10, 20)]
    same(rows(G + "R1", "distance", "SHAPE@AREA"), [(10.0, both[0]), (20.0, both[1] - both[0])], 1e-3)
    X.MultipleRingBuffer(G + "R", G + "R2", [10, 20], "Meters", "distance", "NONE")
    same(sorted(rows(G + "R2", "distance", "SHAPE@AREA")), [(10.0, math.pi * 100)] * 2 + [(20.0, math.pi * 400)] * 2, 1e-3)


@check
def layers_stand_in_for_database_tables():
    d = load(G + "WHSE_THINGS_BIG_ROCKS", [(box(0, 0, 1, 1), {"N": 5})])
    stops(lambda: arcpy.da.SearchCursor("Database Connections/x.sde/WHSE_THINGS.BIG_ROCKS", ["N"]), arcpy.ExecuteError, "add the layer WHSE_THINGS.BIG_ROCKS")
    state.layer(arcpy.data.Layer("WHSE_THINGS.BIG_ROCKS", d)).listed = True
    same(rows(r"C:\any\login.sde\WHSE_THINGS.SET\WHSE_THINGS.BIG_ROCKS", "N"), [(5,)])
    parcels = load(G + "PMBC_PARCEL_FABRIC_POLY_SVW", [(box(0, 0, 1, 1), {"OWNER_TYPE": "Private"})])
    state.layer(arcpy.data.Layer("PMBC_PARCEL_FABRIC_POLY_SVW", parcels)).listed = True
    same(rows("x.sde/WHSE_CADASTRE.CBM_INTGD_CADASTRAL_FABRIC_SVW", "OWNERSHIP_CLASS"), [("PRIVATE",)])
    assert any("takes the place" in text for _, text in state.messages)
    M.CreateDatabaseConnection("out", "db.sde", "ORACLE", "server", "DATABASE_AUTH", "me", "not-a-real-password")
    assert arcpy.Exists("out/db.sde") and os.path.getsize("out/db.sde") == 0 and "password" not in json.dumps(state.messages)


@check
def places_are_listed():
    M.CreateFeatureDataset("project.gdb", "Set", arcpy.SpatialReference(3005))
    M.CreateFeatureclass("project.gdb/Set", "In", "POINT")
    M.CreateTable("project.gdb", "Tab")
    found = {n for _, _, names in arcpy.da.Walk("project.gdb") for n in names}
    same((found, [n.lower() for n in arcpy.ListDatasets()], arcpy.da.ListDomains("project.gdb")), ({"Tab", "In"}, ["set"], []))
    same([c.name for c in arcpy.Describe("project.gdb/Set").children], ["In"])
