"""Checks of layers whose corners have heights. checks.py runs them together with its own."""
import json

import run
from directs import X, Y, good, layer

CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def corners(*all):
    return [[X + x, Y + y, z] for x, y, z in all]


# A roof from 0 in the west to 10 in the east, and a road that climbs 30 over 100.
ROOF = layer("Roof", ({"type": "Polygon", "coordinates": [corners((0, 0, 0), (10, 0, 10), (10, 10, 10), (0, 10, 0), (0, 0, 0))]}, {"N": 1}), hasZ=True)
ROAD = layer("Road", ({"type": "LineString", "coordinates": corners((0, 0, 0), (100, 0, 30))}, {"N": 1}), hasZ=True)
FLAT = layer("Flat", ({"type": "Polygon", "coordinates": [[[X + x, Y + y] for x, y in ((0, -5), (4, -5), (4, 15), (0, 15), (0, -5))]]}, {"M": 1}))


def heights(out):
    found = {}

    def walk(c):
        if isinstance(c[0], (int, float)):
            found[round(c[0] - X, 6), round(c[1] - Y, 6)] = c[2] if len(c) > 2 else None
        else:
            for x in c:
                walk(x)
    for f in out["features"]:
        walk(f["geometry"]["coordinates"])
    return found


@check
def a_copy_and_a_clip_keep_heights():
    (out,) = good("management.CopyFeatures", [ROOF], in_features="Roof", out_feature_class="c")["outputs"]
    assert out["hasZ"] and heights(out) == {(0, 0): 0, (10, 0): 10, (10, 10): 10, (0, 10): 0}
    (out,) = good("analysis.Clip", [ROOF, FLAT], in_features="Roof", clip_features="Flat", out_feature_class="c")["outputs"]
    got = heights(out)
    assert out["hasZ"] and set(got) == {(0, 0), (4, 0), (4, 10), (0, 10)} and [got[0, 0], got[0, 10]] == [0, 0] and abs(got[4, 0] - 4) < 1e-9 and abs(got[4, 10] - 4) < 1e-9, got


@check
def a_buffer_is_flat():
    (out,) = good("analysis.Buffer", [ROAD], in_features="Road", out_feature_class="b", buffer_distance_or_field="5 Meters")["outputs"]
    assert "hasZ" not in out and set(heights(out).values()) == {None}


@check
def a_layer_without_heights_stays_flat():
    given = {**ROAD, "hasZ": False}
    (out,) = good("management.CopyFeatures", [given], in_features="Road", out_feature_class="c")["outputs"]
    assert "hasZ" not in out and set(heights(out).values()) == {None}


@check
def a_feature_class_can_be_made_for_heights():
    def made(has_z, **more):
        return good("management.CreateFeatureclass", [ROOF, FLAT], out_path="project.gdb", out_name="new", geometry_type="POLYGON", spatial_reference="3005", has_z=has_z, **more)["outputs"][0].get("hasZ")
    assert made("ENABLED") and not made("DISABLED") and made("SAME_AS_TEMPLATE", template=["Roof"]) and not made("SAME_AS_TEMPLATE", template=["Flat"])


@check
def points_of_a_table_take_their_heights():
    table = layer("Wells", (None, {"X": X + 1.0, "Y": Y + 2.0, "Z": 712.5}), (None, {"X": X + 3.0, "Y": Y + 4.0, "Z": -8.0}), table=True)
    (out,) = good("management.XYTableToPoint", [table], in_table="Wells", out_feature_class="p", x_field="X", y_field="Y", z_field="Z", coordinate_system="3005")["outputs"]
    assert out["hasZ"] and heights(out) == {(1, 2): 712.5, (3, 4): -8}


@check
def a_script_reads_heights_and_an_edit_keeps_them():
    code = """import arcpy
print(arcpy.Describe("Roof").hasZ, arcpy.Describe("Flat").hasZ)
with arcpy.da.SearchCursor("Road", ["SHAPE@Z", "SHAPE@"]) as rows:
    for z, shape in rows:
        print(z, [p.Z for p in shape.getPart(0)])
print([p.Z for p in next(arcpy.da.SearchCursor("Roof", ["SHAPE@"]))[0].getPart(0)])
with arcpy.da.UpdateCursor("Road", ["SHAPE@"]) as rows:
    for (shape,) in rows:
        rows.updateRow([arcpy.Polyline(arcpy.Array([arcpy.Point(p.X, p.Y) for p in shape.getPart(0)][:1] + [arcpy.Point(%d, %d)]), shape.spatialReference)])
""" % (X + 50, Y)
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [ROOF, ROAD, FLAT], "params": [], "live": True})))
    said = [t for _, t in r["messages"]]
    assert r["ok"] and said[0] == "True False" and said[1] == "15.0 [0.0, 30.0]" and sorted(eval(said[2])) == [0, 0, 0, 10, 10], said
    (change,) = r["changes"]
    # Cut short at its middle, the road is there as high as it was.
    assert change["layer"] == "Road" and [list(c) for c in change["rows"][0]["geometry"]["coordinates"]] == corners((0, 0, 0), (50, 0, 15)), change


@check
def json_has_heights_when_they_are_asked_for():
    import base64
    code = """import arcpy
arcpy.conversion.FeaturesToJSON("Road", "flat.json")
arcpy.conversion.FeaturesToJSON("Road", "high.json", include_z_values="Z_VALUES")
arcpy.conversion.FeaturesToJSON("Road", "geo.geojson", include_z_values="Z_VALUES", geoJSON="GEOJSON")"""
    r = json.loads(run.start(json.dumps({"files": {"t.py": code}, "main": "t.py", "epsg": 3005, "layers": [ROAD], "params": []})))
    assert r["ok"], r["messages"]
    files = {f["name"]: json.loads(base64.b64decode(f["data"])) for f in r["files"]}
    assert "hasZ" not in files["flat.json"] and files["flat.json"]["features"][0]["geometry"]["paths"] == [[[X, Y], [X + 100, Y]]]
    assert files["high.json"]["hasZ"] and files["high.json"]["features"][0]["geometry"]["paths"] == [corners((0, 0, 0), (100, 0, 30))]
    assert files["geo.geojson"]["features"][0]["geometry"]["coordinates"] == corners((0, 0, 0), (100, 0, 30))
