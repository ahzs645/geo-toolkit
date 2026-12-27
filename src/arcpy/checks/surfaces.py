"""Checks of areas, volumes and sight over surfaces whose answers are known. checks.py runs them with those of the rasters."""
import math

import arcpy
import numpy as np
from arcpy import env
from arcpy.state import ExecuteError, state
from calls import CHECKS as ALREADY, check as fresh, stops
from rasters import cells, grid, ok, rows, same, shapes
from shapely.geometry import LineString, MultiPoint, Point, box

CHECKS = []


def check(f):
    CHECKS.append(fresh(f))
    ALREADY.pop()
    return f


def slope(name="slope", up=0.75, n=11):
    """Ground that rises 0.75 for each unit east, 0 at the first centre: its slope is 5 long for each 4 along."""
    grid(name, np.tile(np.arange(n) * 10 * up, (n, 1)).astype(float))


@check
def volumes_over_and_under_a_plane():
    slope()
    said = lambda: [float(part.split("=")[1]) for part in state.messages[-1][1].split("    ")]
    # From centre to centre the ground is 100 by 100, and 0 to 75 high.
    arcpy.ddd.SurfaceVolume("slope", "out/volume.txt")
    ok("over its lowest", same(said(), [1e4, 12500, 1e4 * 37.5], 1e-3), said())
    arcpy.SurfaceVolume_3d("slope", "out/volume.txt", "BELOW", 30)
    # The plane meets the ground 40 along: a wedge of 40 by 30 by 100.
    ok("under a plane", same(said(), [4000, 5000, 40 * 30 / 2 * 100], 1e-3), said())
    arcpy.ddd.SurfaceVolume("slope", None, "ABOVE", 33, 2)
    ok("a plane between the centres", same(said()[0::2], [5600, 56 * 42 / 2 * 100 * 2], 1e-2), said())
    lines = open("out/volume.txt").read().splitlines()
    ok("each run adds a line", len(lines) == 3 and lines[0].startswith("Dataset, Plane_Height") and '"project.gdb/slope", 30.00, BELOW, 1.000000, 4000, 5000, 60000' == lines[2], lines)
    # One centre of 10 in the midst of 0 is a corner of six triangles.
    v = np.zeros((3, 3))
    v[1, 1] = 10
    grid("tent", v)
    arcpy.ddd.SurfaceVolume("tent", None, "ABOVE", 0)
    flat, _, volume = said()
    ok("a peak", same([flat, volume], [400, 1000], 1e-3), said())
    v[0, 0] = np.nan
    grid("open", v)
    arcpy.ddd.SurfaceVolume("open", None, "BELOW", 10)
    ok("nothing where a corner has no value", said()[0] == 350, said())


@check
def cut_and_fill():
    before, after = np.full((4, 5), 10.0), np.full((4, 5), 10.0)
    after[0, :2] = 7  # 2 cells, 3 deep
    after[2:, 3:] = 14  # 4 cells, 4 high
    after[1, 4] = 9.5  # another cut, over the fill
    grid("before", before), grid("after", after)
    arcpy.CutFill_3d("before", "after", "changed")
    got = rows("changed", "VALUE", "COUNT", "VOLUME", "AREA")
    ok("regions", got == [(1, 2, 600, 200), (2, 13, 0, 1300), (3, 1, 50, 100), (4, 4, -1600, 400)], got)
    ok("cells", cells("changed")[0].tolist() == [1, 1, 2, 2, 2] and cells("changed")[3].tolist() == [2, 2, 2, 4, 4])
    out = arcpy.sa.CutFill("before", "after", 0.5)
    ok("half as high", [r["VOLUME"] for r in out.rows.values()] == [300, 0, 25, -800])


@check
def ground_under_features():
    slope()
    shapes("spots", (Point(25, 50), {"v": 1}), (Point(500, 50), {"v": 2}))
    arcpy.ddd.AddSurfaceInformation("spots", "slope", "Z")
    ok("points", same([rows("spots", "Z")[0][0]], [15]) and rows("spots", "Z")[1] == (None,))
    shapes("many", (MultiPoint([(15, 50), (55, 50), (65, 50)]), {"v": 1}))
    arcpy.ddd.AddSurfaceInformation("many", "slope", ["Z_MIN", "Z_MAX", "Z_MEAN"])
    ok("several points", same(rows("many", "Z_Min", "Z_Max", "Z_Mean"), [(7.5, 45, 30)]))
    shapes("ways", (LineString([(15, 55), (55, 55)]), {"v": 1}), (LineString([(35, 15), (35, 95)]), {"v": 2}), (LineString([(55, 55), (95, 55), (95, 85)]), {"v": 3}))
    arcpy.AddSurfaceInformation_3d("ways", "slope", "Z_MIN;Z_MAX;Z_MEAN;SURFACE_LENGTH;MIN_SLOPE;MAX_SLOPE;AVG_SLOPE")
    got = rows("ways", "Z_Min", "Z_Max", "Z_Mean", "SLength", "Min_Slope", "Max_Slope", "Avg_Slope")
    ok("lines", same(got[:2], [(7.5, 37.5, 22.5, 50, 75, 75, 75), (22.5, 22.5, 22.5, 80, 0, 0, 0)], 1e-4), got)
    # 50 along the slope and 30 across it.
    ok("a bend", same(got[2:], [(37.5, 67.5, (50 * 52.5 + 30 * 67.5) / 80, 80, 0, 75, 75 * 50 / 80)], 1e-4), got[2])
    # One polygon between the centres, a triangle askew of them, and one that hangs over the edge.
    from shapely.geometry import Polygon
    shapes("fields", (box(12, 13, 88, 97), {"v": 1}), (Polygon([(20, 20), (80, 20), (50, 77)]), {"v": 2}), (box(-50, 20, 45, 60), {"v": 3}), (box(300, 0, 400, 9), {"v": 4}), (box(41, 42, 43, 44), {"v": 5}))
    arcpy.ddd.AddSurfaceInformation("fields", "slope", "Z_MIN;Z_MAX;Z_MEAN;SURFACE_AREA;AVG_SLOPE")
    got = rows("fields", "Z_Min", "Z_Max", "Z_Mean", "SArea", "Avg_Slope")
    high = lambda x: (x - 5) * 0.75
    ok("areas", same(got[:3], [(high(12), high(88), high(50), 76 * 84 * 1.25, 75), (high(20), high(80), high(50), 60 * 57 / 2 * 1.25, 75), (0, 30, 15, 40 * 40 * 1.25, 75)], 1e-3), got)
    ok("one within a cell", got[3] == (None,) * 5 and same(got[4:], [(high(41), high(43), high(42), 5, 75)], 1e-3), got)
    # Ground of any form: against a sum over fine squares.
    y, x = np.mgrid[0:11, 0:11]
    grid("hills", 20 + 8 * np.sin(x / 2.0) * np.cos(y / 3.0))
    shapes("odd", (Polygon([(17, 23), (91, 31), (64, 88), (40, 61)], [[(50, 45), (60, 45), (60, 55), (50, 55)]]), {"v": 1}))
    arcpy.ddd.AddSurfaceInformation("odd", "hills", "Z_MIN;Z_MAX;Z_MEAN;SURFACE_AREA")
    low, top, mean, area = rows("odd", "Z_Min", "Z_Max", "Z_Mean", "SArea")[0]
    flat = rows("odd", "SHAPE@AREA")[0][0]
    ok("rough ground", 12 < low < mean < top < 28 and flat < area < 1.25 * flat, (low, mean, top, area, flat))
    stops(lambda: arcpy.ddd.AddSurfaceInformation("spots", "slope", "SURFACE_AREA"), kind=ExecuteError, word="SURFACE_AREA")


@check
def features_with_heights():
    shapes("stakes", (LineString([(0, 0), (40, 0), (40, 60)]), {"FROM_": 10, "TO_": 60}), (LineString([(0, 0), (4, 0)]), {"FROM_": 5, "TO_": 5}))
    arcpy.ddd.FeatureTo3DByAttribute("stakes", "level", "FROM_")
    arcpy.FeatureTo3DByAttribute_3d("stakes", "sloped", "FROM_", "TO_")
    z = lambda name: [[p.Z for p in g.getPart(0)] for g, in rows(name, "SHAPE@")]
    ok("one height", z("level") == [[10, 10, 10], [5, 5]] and arcpy.Describe("level").hasZ and rows("level", "TO_") == [(60,), (5,)])
    ok("from one to the other", same(z("sloped")[0], [10, 30, 60]), z("sloped"))
    arcpy.ddd.AddZInformation("sloped", "Z_MIN;Z_MAX;Z_MEAN;LENGTH_3D;VERTEX_COUNT;MIN_SLOPE;MAX_SLOPE;AVG_SLOPE")
    first, second = math.hypot(40, 20), math.hypot(60, 30)
    got = rows("sloped", "Z_Min", "Z_Max", "Z_Mean", "Length3D", "VertexCnt", "Avg_Slope")
    ok("what the shapes say", same(got, [(10, 60, (20 * first + 45 * second) / (first + second), first + second, 3, 50), (5, 5, 5, 4, 2, 0)]), got)
    stops(lambda: arcpy.ddd.AddZInformation("stakes", "Z_MIN"), kind=ExecuteError, word="has no heights")


@check
def lines_of_sight():
    v = np.zeros((11, 11))
    v[:, 5] = 10  # a wall 50 from the first centre, whose foot is 10 wide on both sides
    grid("wall", v)
    line = LineString([(5, 55), (105, 55)])
    shapes("looks", (line, {"OffsetA": 5, "OffsetB": 0}), (line, {"OffsetA": 5, "OffsetB": 15.0}), (LineString([(5, 55), (45, 55)]), {"OffsetA": 5, "OffsetB": 0}))
    arcpy.ddd.LineOfSight("wall", "looks", "sight", "blocks", output_graphing_attributes="OUTPUT_GRAPHING_ATTRIBUTES")
    got = rows("sight", "SourceOID", "VisCode", "TarIsVis", "OBSTR_MPID", "SHAPE@LENGTH")
    ok("parts", [r[:4] for r in got] == [(1, 1, 0, -1), (1, 2, 0, -1), (2, 1, 1, -9999), (2, 2, 1, -9999), (3, 1, 1, -9999)], got)
    # Beyond the wall the first eye sees nothing: its look over the top rises.
    ok("how far", same([r[4] for r in got], [50, 50, 50, 50, 40]), got)
    # The straight look goes from 5 down to 0 and meets the wall's face, which rises 1 a unit from 40 on.
    hit = 45 / 1.05
    ok("where it is blocked", same(rows("blocks", "SourceOID", "SHAPE@X", "SHAPE@Z"), [(1, 5 + hit, hit - 40)]), rows("blocks", "SHAPE@XY"))
    ok("for a chart", same(rows("sight", "OBSERVERZ", "TARGETZ", "OBSTR_DIST")[::2], [(5, 0, hit), (5, 15, -1), (5, 0, -1)]))
    # From 20 up the ground is seen again where the look over the wall comes down: 20 - x / 5 = 0 at 100.
    shapes("tall", (line, {"OffsetA": 25.0}))
    arcpy.LineOfSight_3d("wall", "tall", "sight")
    got = rows("sight", "VisCode", "SHAPE@LENGTH")
    ok("again beyond it", same(got, [(1, 50 + 100 - 25 / 0.3), (2, 25 / 0.3 - 50)]), got)
    # Over 20 km of flat ground the Earth sinks by 31 m, and 27 with the air's bending.
    grid("sea", np.zeros((3, 201)), cell=100)
    for name, target, seen in (("low", 20., 0), ("high", 40., 1)):
        shapes(name, (LineString([(50, 150), (20050, 150)]), {"OffsetA": 0.0, "OffsetB": target}))
        arcpy.ddd.LineOfSight("sea", name, "over", None, "CURVATURE", "NO_REFRACTION")
        ok("round the Earth", {r[0] for r in rows("over", "TarIsVis")} == {seen}, rows("over", "VisCode", "TarIsVis"))


@check
def sight_lines():
    shapes("eyes", (Point(0, 0), {"HEIGHT": 10, "k": 1}), (Point(0, 100), {"HEIGHT": 10, "k": 2}))
    shapes("aims", (LineString([(100, 0), (100, 25)]), {"ELEV": 110, "k": 1}), (LineString([(50, 0), (50, 10)]), {"ELEV": 0, "k": 2}))
    arcpy.ddd.ConstructSightLines("eyes", "aims", "to", sample_distance=10, output_the_direction="OUTPUT_THE_DIRECTION")
    got = rows("to", "OID_OBSERV", "OID_TARGET", "DIST_ALONG", "AZIMUTH", "VERT_ANGLE")
    ok("each to each", len(got) == 12 and [r[2] for r in got[:6]] == [0, 10, 20, 25, 0, 10] and same(got[0], (1, 1, 0, 90, 45)), got)
    z = [[p.Z for p in g.getPart(0)] for g, in rows("to", "SHAPE@")]
    ok("their heights", z[0] == [10, 110] and z[4] == [10, 0])
    arcpy.ConstructSightLines_3d("eyes", "aims", "to", "<None>", "<None>", "k", 5)
    ok("by a field", {r for r in rows("to", "OID_OBSERV", "OID_TARGET")} == {(1, 1), (2, 2)} and len(rows("to", "OID_TARGET")) == 9 and not arcpy.Describe("to").hasZ)
    shapes("block", (box(10, 10, 30, 30), {"k": 1}))
    arcpy.ddd.ConstructSightLines("eyes", "block", "to", join_field="k", sample_distance=20)
    ok("round an area", [r[0] for r in rows("to", "DIST_ALONG")] == [0, 20, 40, 60], rows("to", "DIST_ALONG"))
