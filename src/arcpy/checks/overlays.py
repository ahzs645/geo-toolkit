"""Checks of Weighted Overlay by hand, and of Topo to Raster against grounds whose shape is known."""
import importlib

import arcpy
import numpy as np
import shapely
from arcpy import env
from arcpy.sa import *  # noqa: F403  (as scripts write it)
from arcpy.state import ExecuteError, state
from calls import stops
from rasters import N, cells, check as fresh, grid, ok, rows, same, shapes
from rasters import CHECKS as TAKEN
from shapely.geometry import LineString, Point, box

method = importlib.import_module("arcpy.topogrid")
CHECKS = []


def check(f):
    fresh(f)
    CHECKS.append(TAKEN.pop())
    return f


def said(word):
    return any(word in text for _, text in state.messages)


@check
def weighted_overlay():
    grid("one", [[2, 1, 3], [1, 2, 9]])
    grid("two", [[3, 1, 3], [2, 5, 1]])
    remap = RemapValue([[1, 1], [2, 2], [3, 3]])
    # 2 x 0.75 + 3 x 0.25 = 2.25, and 1 x 0.75 + 2 x 0.25 = 1.25. Values the tables leave out are NoData.
    r = WeightedOverlay(WOTable([["one", 75, "VALUE", remap], ["two", 25, "", remap]], [1, 3, 1]))
    ok("by influence", same(r.nan(), [[2, 1, 3], [1, N, N]]) and r.isInteger, r.nan())
    ok("says what was left out", said("one, two"))
    half = WeightedOverlay(WOTable([["one", 50, "Value", remap], ["two", 50, "Value", remap]], [1, 3, 1]))
    ok("a half goes up", same(half.nan()[0], [3, 1, 3]), half.nan())
    # Restricted is one under the scale whatever the others say; NoData is stronger still.
    a = RemapValue([[1, "Restricted"], [2, 9], [3, "NODATA"], [9, 9]])
    b = RemapValue([[1, "NODATA"], [2, 5], [3, 5], [5, 1]])
    ok("restricted and NoData", same(WeightedOverlay(WOTable([["one", 60, "", a], ["two", 40, "", b]], [1, 9, 1])).nan(), [[7, N, N], [0, 6, N]]))
    ok("NODATA cells take a value", same(WeightedOverlay(WOTable([["none", 100, "", RemapValue([[1, 1], ["NODATA", 9]])]])).nan(), [[1, 9]]) if grid("none", np.array([[1, -1]])) and _hole("none", -1) else False)
    text = "('one' 75 'Value' (1 1; 2 2; 3 3); 'two' 25 'Value' (1 1;2 2;3 3;NODATA NODATA));1 3 1"
    arcpy.gp.WeightedOverlay(text, "by_text")
    ok("a table in text", same(cells("by_text"), r.nan()))
    ok("ranges", same(WeightedOverlay(WOTable([["one", 100, "", RemapRange([[1, 2, 4], [2, 9, 8]])]])).nan(), [[4, 4, 8], [4, 4, 8]]))
    arcpy.management.AddField("project.gdb/one", "Kind", "TEXT")
    with arcpy.da.UpdateCursor("project.gdb/one", ["Value", "Kind"]) as c:
        for row in c:
            c.updateRow([row[0], {1: "open field", 2: "forest"}.get(row[0], "water")])
    ok("by a text field", same(WeightedOverlay(WOTable([["one", 100, "Kind", RemapValue([["open field", 9], ["forest", 5], ["water", "Restricted"]])]])).nan(), [[5, 9, 0], [9, 5, 0]]))
    stops(lambda: WeightedOverlay(WOTable([["one", 50, "", remap], ["two", 49.9, "", remap]])), ExecuteError, "99 %")
    grid("real", [[1.5]])
    stops(lambda: WeightedOverlay(WOTable([["real", 100, "", remap]])), ExecuteError, "whole")


def _hole(name, value):
    r = arcpy.Raster(name)
    SetNull(r, r, "Value = %d" % value).save("project.gdb/" + name)
    return True


@check
def zonal_statistics():
    grid("values", [[1, 2, 3, 4], [5, 6, 7, -9]])
    _hole("values", -9)
    grid("zones", [[1, 1, 2, 2], [1, 3, 3, 3]])
    ok("mean", same(ZonalStatistics("zones", "Value", "values").nan(), [[8 / 3, 8 / 3, 3.5, 3.5], [8 / 3, 6.5, 6.5, 6.5]]))
    r = ZonalStatistics("zones", "Value", "values", "MAXIMUM", "NODATA")
    ok("a zone with NoData", same(r.nan(), [[5, 5, 4, 4], [5, N, N, N]]) and r.isInteger, r.nan())
    shapes("half", (box(0, 0, 20, 20), {"name": "west"}))
    ok("features", np.nanmax(ZonalStatistics("half", "name", "values", "SUM").nan()) == 14)


def hills(x, y):
    """A ground of 1000 m a side: two hills on a slope, between 200 and 350 m."""
    return 200 + 0.05 * x + 100 * np.exp(-((x - 350) ** 2 + (y - 400) ** 2) / 30000) + 60 * np.exp(-((x - 700) ** 2 + (y - 650) ** 2) / 20000)


def level_lines(f, step, side=1000, n=201):
    """The contours of a ground, from the triangles between the points of a fine grid."""
    t = np.linspace(0, side, n)
    x, y = np.meshgrid(t, t)
    z = f(x, y)
    a = [np.stack([x[i], y[i], z[i]], -1).reshape(-1, 3) for i in (np.s_[:-1, :-1], np.s_[:-1, 1:], np.s_[1:, :-1], np.s_[1:, 1:])]
    corners = np.concatenate([np.stack([a[0], a[1], a[2]], 1), np.stack([a[3], a[2], a[1]], 1)])
    out = []
    for level in np.arange(np.ceil(z.min() / step) * step, z.max(), step):
        level = level + 1e-9
        ends = []
        for i, j in ((0, 1), (1, 2), (2, 0)):
            p, q = corners[:, i], corners[:, j]
            on = (p[:, 2] < level) != (q[:, 2] < level)
            with np.errstate(all="ignore"):
                k = (level - p[:, 2]) / (q[:, 2] - p[:, 2])
            ends.append(np.where(on[:, None], p[:, :2] + k[:, None] * (q[:, :2] - p[:, :2]), np.nan))
        e = np.stack(ends, 1)
        cut = ~np.isnan(e[:, :, 0])
        e = e[cut.sum(1) == 2]
        pairs = e[~np.isnan(e[:, :, 0])].reshape(-1, 2, 2)
        merged = shapely.line_merge(shapely.multilinestrings(shapely.linestrings(np.round(pairs, 6))))
        out += [(g, {"elev": float(round(level, 3))}) for g in shapely.get_parts(merged)]
    return out


def ground(name, cell=10):
    r = arcpy.Raster(name) if isinstance(name, str) else name
    x, y = np.meshgrid(*r.frame.centres())
    return r.nan(), x, y


@check
def contours_to_ground():
    shapes("lines", *level_lines(hills, 10))
    r = TopoToRaster([TopoContour([["lines", "elev"]])], 10, "0 0 1000 1000")
    v, x, y = ground(r)
    miss = v - hills(x, y)
    inner = np.s_[8:-8, 8:-8]
    ok("shape", v.shape == (100, 100))
    # Ten metres between contours: the ground between them is right to about a metre.
    ok("the ground comes back", np.sqrt(np.mean(miss[inner] ** 2)) < 1 and np.abs(miss[inner]).max() < 5, (np.sqrt(np.mean(miss[inner] ** 2)), np.abs(miss[inner]).max()))
    # Steps would gather the cells near the contours' own heights: a tenth of an interval round them holds a fifth.
    near = np.abs((v[inner] / 10 + 0.5) % 1 - 0.5) < 0.1
    real = np.abs((hills(x, y)[inner] / 10 + 0.5) % 1 - 0.5) < 0.1
    ok("no steps at the contours", near.mean() < real.mean() + 0.04, (near.mean(), real.mean()))
    ok("the hilltop is above its last contour", v[60, 35] > 311, v[60, 35])
    ok("says what it is", said("own method"))
    ok("no sinks", len(method.sinks(v)) == 0)
    ok("the text of a form", same(cells(str(arcpy.gp.TopoToRaster("'lines' elev Contour", "again", 10, "0 0 1000 1000"))), v))
    ok("ddd", same(cells(str(arcpy.ddd.TopoToRaster("lines elev Contour", "third", 10, "0 0 1000 1000"))), v))


@check
def heights_to_ground():
    at = [(i * 125. + 40, j * 125. + 40) for i in range(8) for j in range(8)]
    shapes("spots", *((Point(x, y), {"elev": 100 + 0.1 * x - 0.2 * y}) for x, y in at))
    v, x, y = ground(TopoToRaster([TopoPointElevation([["spots", "elev"]])], 10, "50 50 900 900", data_type="SPOT"))
    # Tension bends a plane a little between far points.
    ok("a plane stays one", np.abs(v - (100 + 0.1 * x - 0.2 * y)).max() < 1, np.abs(v - (100 + 0.1 * x - 0.2 * y)).max())
    r = TopoToRaster([TopoPointElevation([["spots", "elev"]])], 10, "50 50 900 900", 20, 60, 120, data_type="SPOT")
    ok("least and most", r.minimum >= 60 and r.maximum <= 120)
    r = TopoToRaster([TopoPointElevation([["spots", "elev"]])])
    ok("cells of a 250th", abs(r.meanCellWidth - 875 / 250) < 1e-9 and r.width == 250)


@check
def water_runs_off():
    # A valley falling to the south along x = 500, told by few spots: between them the surface dips.
    f = lambda x, y: 100 + 0.05 * y + 0.15 * np.abs(x - 500)
    chance = np.random.default_rng(4)
    at = [(x, y) for x, y in chance.random((90, 2)) * 1000]
    shapes("few", *((Point(x, y), {"elev": float(f(x, y) + e)}) for (x, y), e in zip(at, chance.normal(0, 4, 90))))
    few = TopoPointElevation([["few", "elev"]])
    loose = TopoToRaster([few], 10, "0 0 1000 1000", enforce="NO_ENFORCE", data_type="SPOT").nan()
    tight = TopoToRaster([few], 10, "0 0 1000 1000", data_type="SPOT", tolerance_1=8, out_stream_features="ways", out_sink_features="left").nan()
    ok("sinks without it", len(method.sinks(loose)) >= 3, len(method.sinks(loose)))
    ok("none with it", len(method.sinks(tight)) == 0 and not rows("left", "OBJECTID"), len(method.sinks(tight)))
    ok("its ways out", {c for c, in rows("ways", "Code")} == {3})
    ok("little else moves", np.median(np.abs(loose - tight)) < 1, np.median(np.abs(loose - tight)))
    # A stream line makes the valley's floor fall all the way, and lie lowest.
    shapes("river", (LineString([(505, 995), (505, 5)]), {}))
    v = TopoToRaster([few, TopoStream(["river"])], 10, "0 0 1000 1000", data_type="SPOT", tolerance_1=8).nan()
    floor = v[:, 50]
    ok("falls along the stream", (np.diff(floor) <= 0).all() and floor[0] - floor[-1] > 20, floor[::10])
    ok("which is lowest", (floor <= np.minimum(v[:, 49], v[:, 51]) + 1e-3).all())
    # A hollow that is known stays; NONE takes only its place.
    shapes("bowl", *((Point(x, y), {"elev": 100 + float(0.1 * np.hypot(x - 500, y - 500))}) for x, y in at))
    shapes("bottom", (Point(505, 495), {"elev": 98.0}))
    bowl = TopoPointElevation([["bowl", "elev"]])
    kept = TopoToRaster([bowl, TopoSink([["bottom", "elev"]])], 10, "0 0 1000 1000", data_type="SPOT", tolerance_1=100).nan()
    lost = TopoToRaster([bowl], 10, "0 0 1000 1000", data_type="SPOT", tolerance_1=100).nan()
    ok("a known sink stays", len(method.sinks(kept)) == 1 and abs(kept[50, 50] - 98) < 1, (len(method.sinks(kept)), kept[50, 50]))
    ok("one that is not is opened", len(method.sinks(lost)) == 0)
    # With no tolerance the heights win, and the tool says that sinks are left.
    TopoToRaster([bowl], 10, "0 0 1000 1000", data_type="SPOT", tolerance_1=0, tolerance_2=5, out_sink_features="still")
    ok("sinks it may not open", len(rows("still", "Elevation")) == 1 and said("sinks are left"))


@check
def shapes_of_the_ground():
    shapes("lines", *level_lines(hills, 10))
    lines = TopoContour([["lines", "elev"]])
    shapes("lake", (box(850, 100, 950, 200), {}))
    v, x, y = ground(TopoToRaster([lines, TopoLake(["lake"])], 10, "0 0 1000 1000"))
    on = (x > 850) & (x < 950) & (y > 100) & (y < 200)
    ring = (x > 840) & (x < 960) & (y > 90) & (y < 210) & ~on
    ok("a lake is flat, at its lowest shore", np.ptp(v[on]) == 0 and abs(v[on][0] - v[ring].min()) < 1e-3, (np.ptp(v[on]), v[on][0], v[ring].min()))
    shapes("edge", (box(200, 200, 700, 600), {}))
    r = TopoToRaster([lines, TopoBoundary(["edge"])], 10)
    ok("a boundary ends the raster", (r.width, r.height) == (50, 40) and r.extent.XMin == 200 and not np.isnan(r.nan()).any())
    shapes("edge", (shapely.Polygon([(200, 200), (700, 200), (200, 600)]), {}))
    ok("NoData past it", 0.45 < np.isnan(TopoToRaster([lines, TopoBoundary(["edge"])], 10).nan()).mean() < 0.55)
    shapes("land", (box(0, 0, 500, 1000), {}))
    v = TopoToRaster([lines, TopoCoast(["land"])], 10, "0 0 1000 1000", 20, 150).nan()
    ok("the sea is under the least height", (v[:, 50:] == 149).all() and v[:, :50].min() >= 150)
    # Two flats 50 m apart, met by a cliff: without it the surface leans from one to the other.
    at = [(x, y) for x in (50, 200, 350, 450, 550, 650, 800, 950) for y in range(50, 1000, 150)]
    shapes("steps", *((Point(x, y), {"elev": 100. if x < 500 else 150.}) for x, y in at))
    shapes("wall", (LineString([(500, -300), (500, 1300)]), {}))
    steps = TopoPointElevation([["steps", "elev"]])
    v = TopoToRaster([steps, TopoCliff(["wall"])], 10, "0 0 1000 1000", data_type="SPOT").nan()
    ok("a cliff breaks the ground", np.abs(v[:, :50] - 100).max() < 0.5 and np.abs(v[:, 50:] - 150).max() < 0.5, (v[50, 45:55]))
    ok("which leans without one", TopoToRaster([steps], 10, "0 0 1000 1000", data_type="SPOT").nan()[50, 49] > 110)
    # Heights inside an exclusion do not count.
    shapes("dam", (Point(300, 300), {"elev": 900.}))
    shapes("shut", (box(290, 290, 310, 310), {}))
    v = TopoToRaster([lines, TopoPointElevation([["dam", "elev"]]), TopoExclusion(["shut"])], 10, "0 0 1000 1000").nan()
    ok("an exclusion", v.max() < 330)
    stops(lambda: TopoToRaster([lines], 10, roughness_penalty=0.3), word="roughness")
    stops(lambda: TopoToRaster([TopoStream(["wall"])], 10), ExecuteError, "needs heights")
    stops(lambda: TopoToRaster([TopoContour([["steps", "elev"]])], 10), ExecuteError, "no lines")
    stops(lambda: TopoToRaster([TopoContour([["lines", None]])], 10), ExecuteError, "field")
    stops(lambda: TopoToRaster([lines], 0.1), ExecuteError, "million cells")
