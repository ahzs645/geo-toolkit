"""Heights from a raster put on shapes, and profiles along lines."""
import numpy as np
import pyproj
import shapely

from . import core as T
from .core import tool
from .data import Field, SpatialReference, _to
from .raster import agreed, blank, cannot, chosen, features, note, ras
from .state import ExecuteError


def heights(r, xy):
    """Heights at points, between the four nearest cell centres; NaN outside the raster."""
    f, z = r.frame, r.nan()
    c, w = (xy[:, 0] - f.x) / f.cx, (f.top - xy[:, 1]) / f.cy
    ok = (c >= 0) & (c <= f.cols) & (w >= 0) & (w <= f.rows)
    c, w = np.where(ok, c, 0) - 0.5, np.where(ok, w, 0) - 0.5
    near = z[np.clip(np.floor(w + 0.5).astype(int), 0, f.rows - 1), np.clip(np.floor(c + 0.5).astype(int), 0, f.cols - 1)]
    c0, w0 = np.floor(c).astype(int), np.floor(w).astype(int)
    total, weight = np.zeros(len(c)), np.zeros(len(c))
    for i in (0, 1):
        for j in (0, 1):
            v = z[np.clip(w0 + i, 0, f.rows - 1), np.clip(c0 + j, 0, f.cols - 1)]
            k = np.abs(1 - i - (w - w0)) * np.abs(1 - j - (c - c0))
            good = ~np.isnan(v)
            total, weight = total + np.where(good, v, 0) * k, weight + good * k
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(ok & ~np.isnan(near) & (weight > 1e-9), total / weight, np.nan)


@tool("ddd.InterpolateShape", "sa.InterpolateShape")
def InterpolateShape(in_surface, in_feature_class, out_feature_class, sample_distance=None, z_factor=1, method="BILINEAR", vertices_only="DENSIFY", pyramid_level_resolution=0, preserve_features="EXCLUDE"):
    if chosen(method, "BILINEAR") != "BILINEAR":
        cannot("InterpolateShape with the %s method" % method)
    r = ras(in_surface)
    d, ids = T.find(in_feature_class)
    step = float(sample_distance) if blank(sample_distance) is not None else min(r.frame.cx, r.frame.cy)
    out, lost = T.new(out_feature_class, d.shape, d.sr, [f.copy() for f in d.fields]), 0
    here = SpatialReference(d.sr)
    for i, g in T.windowed([T.shapes(d, ids)], d.sr, [d])[0].items():
        if d.shape in ("Polyline", "Polygon") and not agreed(vertices_only, "VERTICES_ONLY"):
            g = shapely.segmentize(g, step)
        xy = shapely.get_coordinates(g)
        there = xy if not here.crs or not r.sr or here.crs == r.sr.crs else np.column_stack(pyproj.Transformer.from_crs(here.crs, r.sr.crs, always_xy=True).transform(*xy.T))
        z = heights(r, there) * float(blank(z_factor) or 1)
        if np.isnan(z).any():
            lost += 1
            continue
        out.add({f.name: d.rows[i][f.name] for f in d.fields}, shapely.set_coordinates(shapely.force_3d(g), np.column_stack([xy, z])))
    if lost:
        note("InterpolateShape: %d features reach outside the surface or over NoData and were left out." % lost)
    note("InterpolateShape: the shapes keep their heights during this run. On the map and in later runs they are flat.")
    return T.Result(out.path)


@tool("ddd.AddZInformation")
def AddZInformation(in_feature_class, out_property, noise_filtering="NO_FILTER"):
    d, _ = T.edit(in_feature_class)
    make = {"Z": lambda z, g: z[0], "Z_MIN": lambda z, g: z.min(), "Z_MAX": lambda z, g: z.max(), "VERTEX_COUNT": lambda z, g: len(z)}
    for name in [n.strip().upper() for n in (out_property if isinstance(out_property, (list, tuple)) else str(out_property).split(";"))]:
        if name not in make:
            cannot("AddZInformation with %s" % name)
        label = {"Z_MIN": "Z_Min", "Z_MAX": "Z_Max", "VERTEX_COUNT": "VertexCnt"}.get(name, name)
        if not d.has(label):
            d.fields.append(Field(label, "Integer" if name == "VERTEX_COUNT" else "Double"))
        for row in d.rows.values():
            z = shapely.get_coordinates(row["SHAPE"], include_z=True)[:, 2] if row["SHAPE"] is not None else np.array([])
            if len(z) and np.isnan(z).all():
                raise ExecuteError("%s has no heights: run Interpolate Shape first." % d.name)
            row[d.field(label).name] = float(make[name](z, None)) if len(z) else None
    return T.Result(d.path)


@tool("ddd.StackProfile")
def StackProfile(in_line_features, profile_targets, out_table, out_graph=None, *more):
    """The table of ArcGIS Pro up to 3.6. From 3.7 on its fields are DISTANCE, Z, LINE_ID, SRC_NAME and LINE_TARG."""
    d, g, sr = features(in_line_features)
    out = T.new(out_table, None, None, [Field(n, "Double") for n in ("FIRST_DIST", "FIRST_Z", "SEC_DIST", "SEC_Z")] + [Field("LINE_ID", "Integer"), Field("SRC_TYPE"), Field("SRC_ID", "Integer"), Field("SRC_NAME")])
    for name in profile_targets if isinstance(profile_targets, (list, tuple)) else T.listed(profile_targets):
        r = ras(name)
        for i, line in g.items():
            if r.sr and sr and r.sr.crs != sr.crs:
                line = _to(line, sr, r.sr.crs)
            at = 0.0
            for part in shapely.get_parts(line):
                part = shapely.segmentize(shapely.force_2d(part), min(r.frame.cx, r.frame.cy))
                xy = shapely.get_coordinates(part)
                far, z = at + np.concatenate([[0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]), heights(r, xy)
                for a in range(len(xy) - 1):
                    if not np.isnan(z[a:a + 2]).any():
                        out.add({"FIRST_DIST": far[a], "FIRST_Z": z[a], "SEC_DIST": far[a + 1], "SEC_Z": z[a + 1], "LINE_ID": i, "SRC_TYPE": "Surface", "SRC_NAME": r.name})
                at = far[-1]
    return T.Result(out.path)
