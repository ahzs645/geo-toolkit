"""Checks that the ways of parts.py for large shapes give what GEOS gives when it goes over the whole shapes."""
import numpy as np
import shapely

import run
from arcpy import parts
from arcpy.data import only


def spots(random, n, size):
    return shapely.union_all(shapely.buffer(shapely.points(random.random((n, 2)) * 20), random.random(n) * size, quad_segs=3))


def squares(random, n, size):
    return shapely.union_all([shapely.box(x, y, x + size, y + size) for x, y in random.integers(0, 20, (n, 2))])


def cases():
    """Polygons with holes and lines, and polygons that share edges and corners with them."""
    random = np.random.default_rng(1)
    for k in range(80):
        a = squares(random, 12, 3) if k % 5 == 0 else spots(random, 25, 2.5).difference(spots(random, 25, 1.5))
        b = squares(random, 40, 1) if k % 3 == 0 else spots(random, 60, 1.2).difference(spots(random, 60, 0.7))
        yield (a.boundary if k % 4 == 0 else a), b


def same(got, want, dimension):
    size = shapely.area if dimension == 2 else shapely.length
    got, want = [only(g, dimension) or shapely.Point() for g in (got, want)]
    assert shapely.is_valid(got), shapely.is_valid_reason(got)
    assert abs(size(got) - size(want)) < 1e-9, (size(got), size(want))
    apart = only(shapely.symmetric_difference(got, want), dimension)
    assert apart is None or size(apart) < 1e-9, size(apart)


def the_long_way(f, few=0):
    was = parts.LARGE, parts.FEW
    parts.LARGE, parts.FEW = 0, few
    try:
        f()
    finally:
        parts.LARGE, parts.FEW = was


def overlays_by_parts():
    def every():
        for a, b in cases():
            n = shapely.get_dimensions(a)
            same(parts.common(a, b), shapely.intersection(a, b), n)
            same(parts.without(a, b), shapely.difference(a, b), n)

    the_long_way(every)


def small_shapes_beside_a_large_one():
    random = np.random.default_rng(2)

    def every():
        for large in (spots(random, 400, 0.8), squares(random, 60, 1)):
            beside = parts.Beside(large)
            for n, (x, y) in enumerate(random.random((150, 2)) * 21 - 0.5):
                small = shapely.box(x, y, x + 1, y + 0.7)
                if n % 3 == 0:
                    small = shapely.box(round(x), round(y), round(x) + 2, round(y) + 1)
                if n % 5 == 0:
                    small = small.difference(small.centroid.buffer(0.2))
                if n % 2 == 0:
                    small = small.boundary
                size = shapely.get_dimensions(small)
                same(beside.common(small), shapely.intersection(small, large), size)
                same(beside.without(small), shapely.difference(small, large), size)

    the_long_way(every, few=10**6)


def rings_that_touch_themselves():
    """Files write a hole that touches the outline as part of the outline."""

    def every():
        pocket = shapely.Polygon([(0, 0), (4, 0), (4, 4), (2, 4), (1, 2), (3, 2), (2, 4), (0, 4)])
        waist = shapely.Polygon([(0, 0), (2, 0), (1, 1), (2, 2), (0, 2), (1, 1)])
        crossed = shapely.Polygon([(0, 0), (2, 2), (2, 0), (0, 2)])
        for g, area, count in ((pocket, 14, 1), (waist, 2, 2), (crossed, 2, 2)):
            got = parts.pieces(g)
            assert shapely.is_valid(got).all() and len(got) == count, (g, got)
            assert abs(shapely.area(got).sum() - area) < 1e-12, (g, got)
        assert abs(only(parts.common(pocket, shapely.box(0, 0, 4, 3)), 2).area - 10.5) < 1e-12
        assert parts.pieces(shapely.Polygon()).size == 0

    the_long_way(every)


def buffers_under_others():
    random = np.random.default_rng(3)
    start = random.random((3000, 2)) * [300, 200]
    lines = shapely.linestrings(np.stack([start, start + random.normal(0, 4, (3000, 2))], 1))
    for shapes in (lines, shapely.points(start)):
        shown = parts.showing(shapes, 12)
        assert 20 < shown.sum() < 1500, shown.sum()
        got, want = [shapely.union_all(shapely.buffer(g, 12, quad_segs=16)) for g in (shapes[shown], shapes)]
        assert abs(got.area - want.area) < 1e-6 and got.symmetric_difference(want).area < 1e-6, (got.area, want.area)
    # Far apart for their width, they are all needed.
    assert parts.showing(lines, 0.1).all()


def shapes_beside_the_job():
    import json

    square = shapely.box(1_000_000, 500_000, 1_000_100, 500_100)
    features = [{"id": n + 1, "properties": {"N": n}, "geometry": g} for n, g in enumerate((0, None))]
    job = {"files": {}, "epsg": 3005, "layers": [{"name": "A", "epsg": 3005, "fields": [{"name": "N", "type": "Long"}], "features": features}], "params": [{"name": "in_features", "type": "GPFeatureLayer", "direction": "Input", "value": "A"}, {"name": "out_feature_class", "type": "DEFeatureClass", "direction": "Output", "value": "B"}], "call": {"tool": "management.CopyFeatures"}}
    data = shapely.to_wkb(square)
    out = json.loads(run.start(json.dumps(job), None, (np.array([len(data)], "f8"), data)))
    assert out["ok"], out["messages"]
    assert [f["geometry"] for f in out["outputs"][0]["features"]] == [0, None], out["outputs"]
    ends, data = run.packed()
    assert shapely.from_wkb(data[: int(np.frombuffer(ends)[0])]).equals(square)


CHECKS = [overlays_by_parts, small_shapes_beside_a_large_one, rings_that_touch_themselves, buffers_under_others, shapes_beside_the_job]
