"""Checks of the tools for LAS datasets, on a made stand of trees whose heights are known. checks.py runs them."""
import base64
import json
import math

import numpy as np

import run

X, Y = 1_200_000, 500_000
TREES = ((20.5, 20.5, 12), (60.5, 30.5, 25), (35.5, 70.5, 31.5), (80.5, 80.5, 18))
CHECKS = []


def check(f):
    CHECKS.append(f)
    return f


def cloud(name, rows, epsg=3005, files=None, rgb=False, **more):
    """rows: x, y, z, class, return, returns, flags, intensity"""
    a = np.array(rows, float)
    columns = {"x": np.rint(a[:, 0] * 100).astype("i4"), "y": np.rint(a[:, 1] * 100).astype("i4"), "z": np.rint(a[:, 2] * 100).astype("i4"),
               "classes": a[:, 3].astype("u1"), "returns": (a[:, 4] + 16 * a[:, 5]).astype("u1"), "flags": a[:, 6].astype("u1"), "intensity": a[:, 7].astype("u2")}
    if rgb:
        columns["rgb"] = np.tile(np.array([10, 20, 30], "u1"), len(a))
    x, y, z = a[:, 0] + X, a[:, 1] + Y, a[:, 2]
    start, about = 0, []
    for n in files or [len(a)]:
        s = slice(start, start + n)
        about.append({"name": "%s_%d.las" % (name, len(about) + 1), "version": "1.4", "format": 6, "count": n, "min": [x[s].min(), y[s].min(), z[s].min()], "max": [x[s].max(), y[s].max(), z[s].max()]})
        start += n
    return {"name": name, "epsg": epsg, "zMetres": 1, "points": {"count": len(a), "scale": [0.01] * 3, "offset": [X, Y, 0], "system": {"epsg": epsg}, "files": about}, **more}, columns


def stand(size=100):
    """The ground rises 1 in 10 to the east from 500 m, with a point in the middle of every square metre. Under a crown,
    5 m wide and flat, that is the second return and the crown the first. A shed 4 m high stands in the south-east."""
    rows = [(0, 0, 500, 2, 1, 1, 0, 1000), (size, size, 500 + size / 10, 2, 1, 1, 0, 1000)]
    for j in range(size):
        for i in range(size):
            x, y = i + 0.5, j + 0.5
            ground = 500 + x / 10
            tree = next((h for a, b, h in TREES if math.hypot(x - a, y - b) <= 5), None)
            if x > 90 and y < 10:
                rows.append((x, y, ground + 4, 6, 1, 1, 0, 1000))
            elif tree:
                rows += [(x, y, ground + tree, 5, 1, 2, 0, 200), (x, y, ground, 2, 2, 2, 0, 1000)]
            else:
                rows.append((x, y, ground, 2, 1, 1, 0, 1000))
    return rows


STAND = stand()


def call(tool, clouds, settings=None, layers=(), rasters=(), **values):
    kinds = {float: "GPDouble"}
    params = [{"name": n, "type": kinds.get(type(v), "GPLasDatasetLayer" if not n.startswith("out") else "DERasterDataset"), "direction": "Output" if n.startswith("out") else "Input", "multiple": isinstance(v, list), "value": str(v) if isinstance(v, float) else v} for n, v in values.items()]
    job = {"files": {}, "epsg": 3005, "layers": list(layers), "rasters": list(rasters), "params": params, "live": True, "call": {"tool": tool, "settings": settings or {}},
           "clouds": [{**c, "points": {**c["points"], "columns": i}} for i, (c, _) in enumerate(clouds)]}
    out = json.loads(run.start(json.dumps(job), None, None, [dict(columns) for _, columns in clouds]))
    out["columns"] = run.clouds()
    return out


def good(*args, **more):
    r = call(*args, **more)
    assert r["ok"], r["messages"]
    return r


def cells(made, band=0):
    import rasterio
    with rasterio.io.MemoryFile(base64.b64decode(made["raster"]["data"])) as f, f.open() as r:
        return r.read(band + 1, masked=True).astype(float).filled(np.nan), r.transform


def raster(c, how, size=1.0, band=0, settings=None, **more):
    r = good("conversion.LasDatasetToRaster", [c], settings, in_las_dataset=c[0]["name"], out_raster="r", interpolation_type=how, sampling_value=size, **more)
    return cells(r["outputs"][0], band)


def near(a, b, by=1e-4):
    assert np.allclose(a, b, atol=by, equal_nan=True), (a, b)


def filtered(name="Stand", **filter):
    return cloud(name, STAND, filter=filter)


@check
def a_canopy_height_model_has_the_heights_of_the_trees():
    ground, where = raster(filtered(classes=[2]), "BINNING AVERAGE LINEAR")
    top, _ = raster(filtered(returns=[1]), "BINNING MAXIMUM NONE")
    assert ground.shape == top.shape == (100, 100) and (where.c, where.f, where.a) == (X, Y + 100, 1)
    x = np.arange(100) + 0.5
    # The corner cells hold two points each, and no ground was hit under the shed: there it is between the points around.
    inner = np.ones((100, 100), bool)
    inner[-1, 0] = inner[0, -1] = False
    near(ground[inner][:50], np.tile(500 + x / 10, (100, 1))[inner][:50])
    near(ground[:89], np.where(inner, np.tile(500 + x / 10, (100, 1)), ground)[:89])
    height = top - ground
    for a, b, h in TREES:
        near(height[99 - int(b), int(a)], h)
    assert np.count_nonzero(height > 3) == sum(math.hypot(i + 0.5 - a, j + 0.5 - b) <= 5 for a, b, _ in TREES for i in range(100) for j in range(100)) + np.count_nonzero(height[90:, 90:] > 3)
    near(height[95, 91], 4)  # beside the ground, where the slope goes on


@check
def a_cell_has_the_average_lowest_highest_nearest_or_weighted_value():
    rows = [(0, 0, 0, 1, 1, 1, 0, 0), (10, 10, 0, 1, 1, 1, 0, 0), (2, 2, 10, 1, 1, 1, 0, 5), (3, 2.5, 20, 1, 1, 1, 0, 15), (4, 4, 60, 1, 1, 1, 0, 100)]
    c = cloud("C", rows, rgb=True)
    at = lambda how, **more: raster(c, how, 5.0, **more)[0][1, 0]
    near(at("BINNING AVERAGE NONE"), (0 + 10 + 20 + 60) / 4)
    near(at("BINNING MINIMUM NONE"), 0)
    near(at("BINNING MAXIMUM NONE"), 60)
    near(at("BINNING NEAREST NONE"), 20)
    w = [1 / 12.5, 1 / 0.5, 1 / 0.25, 1 / 4.5]
    near(at("BINNING IDW NONE"), sum(a * b for a, b in zip(w, (0, 10, 20, 60))) / sum(w), 1e-3)
    near(at("BINNING AVERAGE NONE", z_factor=2.0), 45)
    near(at("BINNING AVERAGE NONE", value_field="INTENSITY"), 30)
    near(at("BINNING AVERAGE NONE", data_type="INT"), 22)  # 22.5 goes to the even number, as NumPy rounds
    near([at("BINNING AVERAGE NONE", value_field="RGB", band=b) for b in range(3)], [10, 20, 30])
    v, _ = raster(c, "BINNING AVERAGE NONE", 5.0)
    assert np.isnan(v).tolist() == [[True, False], [False, True]]
    near(raster(c, "BINNING AVERAGE SIMPLE", 5.0)[0], [[11.25, 0], [22.5, 11.25]])
    near(raster(c, "BINNING AVERAGE NONE", 2.0, sampling_type="OBSERVATIONS")[0], v)


@check
def a_triangulation_goes_through_the_points_and_can_be_thinned():
    # A plane, z = 3 + x / 2 - y / 4, at uneven places: any triangles give it back.
    r = np.random.default_rng(4)
    xy = np.vstack([[(0, 0), (40, 0), (0, 40), (40, 40)], np.round(r.uniform(0, 40, (500, 2)), 2)])
    plane = lambda x, y: 3 + x / 2 - y / 4
    rows = [(x, y, plane(x, y), 2, 1, 1, 0, 0) for x, y in xy]
    x, y = np.meshgrid(np.arange(20) * 2 + 1, 39 - np.arange(20) * 2)
    near(raster(cloud("P", rows), "TRIANGULATION LINEAR NO_THINNING", 2.0)[0], plane(x, y), 0.02)
    near(raster(cloud("P", rows), "BINNING AVERAGE LINEAR", 2.0, settings={"extent": "%d %d %d %d" % (X + 10, Y + 10, X + 20, Y + 20)})[0].shape, (5, 5))
    # Spikes in every window are the points that a thinning by the highest keeps, and one by the lowest leaves out.
    spikes = rows + [(5 + 10 * i, 5 + 10 * j, 100, 1, 1, 1, 0, 0) for i in range(4) for j in range(4)]
    high = raster(cloud("P", spikes), "TRIANGULATION LINEAR WINDOW_SIZE MAXIMUM 10", 2.0)[0]
    assert np.nanmin(high[4:16, 4:16]) == 100
    low = raster(cloud("P", spikes), "TRIANGULATION LINEAR WINDOW_SIZE MINIMUM 10", 2.0)[0]
    assert np.nanmax(low) < 30


@check
def statistics_of_the_points_of_each_cell():
    rows = [(0, 0, 1, 2, 1, 1, 0, 10), (1, 1, 5, 5, 1, 3, 0, 20), (1, 1, 4, 5, 2, 3, 0, 60), (1, 1, 2, 2, 3, 3, 0, 5), (2, 2, 2, 2, 1, 1, 0, 5), (10, 10, 3, 1, 2, 2, 0, 1)]
    c = cloud("C", rows)

    def of(method, c=c):
        return cells(good("management.LasPointStatsAsRaster", [c], in_las_dataset="C", out_raster="r", method=method, sampling_value=5.0)["outputs"][0])[0].tolist()
    n = math.nan
    for method, corner, other in (("PULSE_COUNT", 3, 1), ("POINT_COUNT", 5, 1), ("PREDOMINANT_LAST_RETURN", 1, 2), ("PREDOMINANT_CLASS", 2, 1), ("INTENSITY_RANGE", 55, 0), ("Z_RANGE", 4, 0)):
        near(of(method), [[n, other], [corner, n]])
    near(of("POINT_COUNT", cloud("C", rows, filter={"classes": [5]})), [[n, n], [2, n]])
    near(of("PULSE_COUNT", cloud("C", rows, filter={"classes": [5]})), [[n, 1], [3, n]])


@check
def ground_is_found_under_trees_and_not_on_roofs():
    r = np.random.default_rng(1)
    for method, bump in (("STANDARD", 0), ("AGGRESSIVE", 0), ("CONSERVATIVE", 0), ("STANDARD", 3)):
        # Hills of 3 m over 80 m, with 5 cm of noise.
        shape = lambda x, y: bump * math.sin(x / 80 * 2 * math.pi) * math.cos(y / 80 * 2 * math.pi)
        rows = [(x, y, z + shape(x, y) + r.normal(0, 0.05), 1, *rest) for x, y, z, _, *rest in STAND]
        real = np.array([row[3] for row in STAND])
        out = good("ddd.ClassifyLasGround", [cloud("Raw", rows)], in_las_dataset="Raw", method=method)
        change, = out["changes"]
        found = out["columns"][change["cloud"]]["classes"]
        assert change["layer"] == "Raw" and set(np.unique(found)) == {1, 2}
        assert np.mean(found[real == 2] == 2) > 0.97, (method, bump, np.mean(found[real == 2] == 2))
        assert np.mean(found[real != 2] == 2) < 0.005, (method, bump, np.mean(found[real != 2] == 2))
    # What is far below or above it is noise when that is asked for, and ground that is there already stays.
    rows = [(*row[:3], 1, *row[4:]) for row in STAND] + [(50.2, 50.2, 480, 1, 1, 1, 0, 0), (55.2, 50.2, 700, 1, 1, 1, 0, 0), (91.5, 5.5, 520, 2, 1, 1, 0, 0)]
    out = good("ddd.ClassifyLasGround", [cloud("Raw", rows)], in_las_dataset="Raw", reuse_ground="REUSE_GROUND", classify_low_noise="CLASSIFY_LOW_NOISE", minimum_depth_below_ground="5 Meters", classify_high_noise="CLASSIFY_HIGH_NOISE", minimum_height_above_ground="100 Meters")
    assert out["columns"][0]["classes"][-3:].tolist() == [7, 18, 2]


@check
def classes_by_height_by_a_table_and_by_features():
    rows = [(*row[:3], 2 if row[3] == 2 else 1, *row[4:]) for row in STAND] + [(50.5, 10.5, 505.05 - 3, 1, 1, 1, 0, 0), (52.5, 10.5, 505.25 + 60, 0, 1, 1, 0, 0), (54.5, 10.5, 505.45 + 60, 1, 1, 1, 4, 0)]
    out = good("ddd.ClassifyLasByHeight", [cloud("Raw", rows)], in_las_dataset="Raw", ground_source="GROUND", height_classification=[["3", "6"], ["4", "20"], ["5", "50"]], noise="ALL_NOISE")
    got = out["columns"][0]["classes"]
    high = {12: 4, 25: 5, 31.5: 5, 18: 4}
    for row, code in zip(STAND, got):
        want = 2 if row[3] == 2 else 3 if row[3] == 6 else high[next(h for a, b, h in TREES if math.hypot(row[0] - a, row[1] - b) <= 5)]
        assert code == want, (row, code)
    assert got[-3:].tolist() == [7, 18, 1]  # a withheld point is left alone
    # Every row of the table counts from the classes as they were.
    c = cloud("Swap", [(0, 0, 0, 2, 1, 1, 0, 0), (1, 0, 0, 5, 1, 1, 8, 0), (0, 1, 0, 9, 1, 1, 0, 0)], filter={"classes": [9]})
    out = good("ddd.ChangeLasClassCodes", [c], in_las_dataset="Swap", class_codes=[["2", "5", "SET", "NO_CHANGE", "NO_CHANGE", "NO_CHANGE"], ["5", "2", "", "", "", "CLEAR"]])["columns"][0]
    assert out["classes"].tolist() == [5, 2, 9] and out["flags"].tolist() == [1, 0, 0]
    out = good("ddd.ChangeLasClassCodes", [c], in_las_dataset="Swap", class_codes=[["-1", "1", "", "", "", ""]])["columns"][0]
    assert out["classes"].tolist() == [1, 1, 1]
    line = {"name": "Road", "epsg": 3005, "fields": [], "features": [{"id": 1, "geometry": {"type": "LineString", "coordinates": [[X, Y + 50.5], [X + 100, Y + 50.5]]}, "properties": {}}]}
    out = good("ddd.SetLasClassCodesUsingFeatures", [filtered(classes=[2])], layers=[line], in_las_dataset="Stand", feature_class=[["Road", "1.2 Meters", "11", "NO_CHANGE", "NO_CHANGE", "NO_CHANGE", "NO_CHANGE"]])["columns"][0]
    assert np.count_nonzero(out["classes"] == 11) == 300


@check
def datasets_are_joined_clipped_filtered_and_told_about():
    a, b = cloud("A", [(0, 0, 1, 2, 1, 1, 0, 0), (10, 10, 2, 2, 1, 1, 0, 0)]), cloud("B", [(20, 0, 3, 2, 1, 1, 0, 0), (30, 10, 4, 5, 1, 1, 0, 0), (25, 5, 9, 5, 1, 1, 4, 0)])
    out = good("management.CreateLasDataset", [a, b], input=["A", "B"], out_las_dataset="Both.lasd")
    both, = out["outputs"]
    points = both["cloud"]["points"]
    assert both["name"] == "Both" and both["shape"] == "LAS" and points["count"] == 5 and [f["count"] for f in points["files"]] == [2, 3] and points["system"]["epsg"] == 3005
    assert out["columns"][points["columns"]]["x"].tolist() == [0, 1000, 2000, 3000, 2500]
    zone = {"name": "Zone", "epsg": 3005, "fields": [], "features": [{"id": 1, "geometry": {"type": "Polygon", "coordinates": [[[X + 18, Y - 5], [X + 27, Y - 5], [X + 27, Y + 20], [X + 18, Y + 20], [X + 18, Y - 5]]]}, "properties": {}}]}
    only = good("management.CreateLasDataset", [a, b], layers=[zone], input=["A", "B"], out_las_dataset="One", boundary="Zone")["outputs"][0]
    assert [f["name"] for f in only["cloud"]["points"]["files"]] == ["B_1.las"]
    clipped = good("management.CreateLasDataset", [filtered()], layers=[zone], input=["Stand"], out_las_dataset="Clipped", in_surface_constraints=[["Zone", "<None>", "Hard_Clip"]])
    points = clipped["outputs"][0]["cloud"]["points"]
    assert len(points["clip"]) == 1 and points["count"] == len(STAND)
    v, _ = raster(({**filtered()[0], "points": {**filtered()[0]["points"], "clip": points["clip"]}}, filtered()[1]), "BINNING AVERAGE LINEAR")
    assert np.count_nonzero(~np.isnan(v)) == 9 * 20
    # In another system the numbers change and the heights do not.
    moved = good("ddd.ExtractLas", [b], {"outputCoordinateSystem": "26910"}, in_las_dataset="B", out_las_dataset="U")
    points = moved["outputs"][0]["cloud"]["points"]
    assert points["system"]["epsg"] == 26910 and moved["columns"][0]["z"].tolist() == [300, 400, 900] 
    near(points["files"][0]["min"][:2] + points["files"][0]["max"][:2], [482557.0735, 5480981.0269, 482567.4755, 5480990.5988], 0.006)  # as GDAL has them
    out = good("ddd.ExtractLas", [filtered(returns=[1])], layers=[zone], in_las_dataset="Stand", boundary="Zone", out_las_dataset="Part")
    x = out["columns"][0]["x"] / 100
    assert len(x) == 9 * 20 and (x.min(), x.max()) == (18.5, 26.5) and out["outputs"][0]["cloud"]["points"]["files"][0]["name"] == "Stand_1.las"
    out = good("management.MakeLasDatasetLayer", [b], in_las_dataset="B", out_layer="High", class_code=["5"], return_values=["1", "LAST"])
    assert out["outputs"][0]["cloud"] == {"like": "B", "filter": {"classes": [5], "returns": [1, "last"], "without": ["withheld"]}} and out["columns"] == []


@check
def files_and_points_become_features():
    a = cloud("A", [(0, 0, 1, 2, 1, 1, 0, 0), (10, 10, 2, 2, 1, 1, 0, 0), (20, 0, 3, 2, 1, 1, 0, 0), (30, 10, 4, 5, 1, 1, 0, 0), (25, 5, 9, 5, 1, 1, 4, 0)], files=[2, 3])
    out = good("ddd.PointFileInformation", [a], input=["A"], out_feature_class="Files")["outputs"][0]
    p = [f["properties"] for f in out["features"]]
    assert [(q["FileName"], q["Pt_Count"], q["Z_Min"], q["Z_Max"]) for q in p] == [("A_1.las", 2, 1, 2), ("A_2.las", 3, 3, 9)]
    near([q["Pt_Spacing"] for q in p], [50 ** 0.5, (100 / 3) ** 0.5])
    out = good("ddd.PointFileInformation", [a], input=["A"], out_feature_class="Files", summarize_by_class_code="SUMMARIZE")["outputs"][0]
    assert [(f["properties"]["Class"], f["properties"]["Pt_Count"]) for f in out["features"]] == [(2, 2), (2, 1), (5, 2)]
    out = good("ddd.LASToMultipoint", [filtered()], input=["Stand"], out_feature_class="Points", average_point_spacing=1.0, class_code=["2"])["outputs"][0]
    n = sum(row[3] == 2 for row in STAND)
    assert out["shape"] == "Multipoint" and out["hasZ"] and sum(f["properties"]["PointCount"] for f in out["features"]) == n and max(f["properties"]["PointCount"] for f in out["features"]) <= 3500
    text = good("management.LasDatasetStatistics", [filtered()], in_las_dataset="Stand", out_file="stats.txt", delimiter="COMMA")["files"][0]
    lines = [l.split(",") for l in base64.b64decode(text["data"]).decode().splitlines()]
    assert lines[1][:4] == ["Stand", "Return", "First", str(sum(row[4] == 1 for row in STAND))] and next(l for l in lines if l[2] == "6_Building")[3] == "100"
