"""Raster functions: chains of steps on rasters that are worked out when they are asked for, and kept as plain text.

A step names a function, its parameters as a form has them (text and rows of text), and what stands behind the names of
its rasters: another step, or a layer. The functions share their arithmetic with the tools of the same name.
"""
import json
import re

import numpy as np

from . import core as T, grids
from .core import tool
from .data import Extent, Field, Layer
from .raster import RANGE, Raster, analysis, blank, cannot, chosen, each_band, made, masked, note, put, ras, sample, stacked
from .rasterdata import Clip as _clipped
from .spatial import Aspect as _aspect, ExtractByMask, surface
from .state import ExecuteError, state

# --- chains


@tool("functions.Chain")
def Chain(raster_function, out_raster_dataset):
    """Works out a chain, given as JSON: {"tool": "functions.Slope", "params": [{"name", "type", "value"}], "inputs":
    {"dem": {another step} or {"layer": "a layer"}}, "pixel": "U8"}. `inputs` is for names that are not layers."""
    try:
        step = json.loads(raster_function) if isinstance(raster_function, str) else raster_function
    except ValueError:
        cannot("a raster function that is not one of this package's chains")
    return put(worked(step), out_raster_dataset)


def worked(step):
    if "layer" in step:
        r = ras(step["layer"], False)
        if r is None:
            raise ExecuteError("ERROR 000732: The raster function needs the raster %s, which is not in the project." % step["layer"])
        return r
    run = T.TOOLS.get(step["tool"].lower())
    if run is None:
        cannot("the raster function " + step["tool"])
    # All inputs are worked out before any takes its name: two steps can use one name for different rasters.
    inner = {name.lower(): (name, _called(worked(to), name)) for name, to in (step.get("inputs") or {}).items()}
    before = {k: state.layers.get(k) for k in inner}
    try:
        for k, (name, r) in inner.items():
            state.layers[k] = Layer(name, r)
        given = {p["name"]: _given(p) for p in step["params"] if p["value"] not in (None, "", [])}
        got = run(**given)
    finally:
        for k, layer in before.items():
            state.layers.pop(k)
            if layer is not None:
                state.layers[k] = layer
    return recast(got, step.get("pixel"))


def _called(r, name):
    """The raster under the name its step has, for messages."""
    r = Raster(r)
    r.path = name
    return r


def _given(p):
    value, kind = p["value"], str(p["type"]).lower()
    if isinstance(value, list):
        return [_given({**p, "value": v}) for v in value]
    if kind == "double":
        return float(value)
    if kind == "long":
        return int(float(value))
    if re.search("layer", kind):
        return state.layers.get(value.lower()) or value
    return value


def recast(r, pixel):
    """A raster in another pixel type. Whole types round, and values past their ends become the ends."""
    pixel = chosen(pixel, "UNKNOWN")
    if pixel == "UNKNOWN":
        return r

    def band(b):
        if b.pixelType == pixel:
            return b
        if pixel[0] == "F":
            return made(b.nan(), b.frame, False, pixel)
        v = b.nan() if b.isInteger else np.floor(b.nan() + 0.5)
        return made(np.clip(v, *RANGE[pixel]), b.frame, True, pixel)
    out = each_band(r, band)
    if out is not r and r.isInteger and out.isInteger and r.table and out.minimum == r.minimum and out.maximum == r.maximum:
        out.table = r.table
    return out


# --- help for functions


def number(v, otherwise=None):
    return otherwise if blank(v) is None else float(v)


def yes(v):
    return str(v).strip().lower() in ("true", "1", "yes")


def numbers(text, what):
    try:
        return [float(x) for x in re.split(r"[\s,;]+", str(text).strip()) if x]
    except ValueError:
        raise ExecuteError("%s takes numbers with spaces between them, not %s." % (what, text)) from None


def lined(rasters, cellsize_type=None, extent_type=None):
    """The common grid of rasters, by the Cellsize Type and Extent Type of a function."""
    size = chosen(cellsize_type, "MAXOF")
    if size in ("FIRSTOF", "LASTOF", "MEANOF"):
        many = [(r.frame.cx, r.frame.cy) for r in rasters]
        x, y = many[0] if size == "FIRSTOF" else many[-1] if size == "LASTOF" else np.mean(many, axis=0)
        size = "%r %r" % (float(x), float(y))
    return analysis(rasters, size, joined="MAXOF" if chosen(extent_type, "INTERSECTION") == "UNION" else "MINOF")


def table_of(r, rows):
    """An attribute table with a class name and a colour for the values that `rows` has: {5: ("Forest", (0, 120, 0))}."""
    if not r.isInteger:
        raise ExecuteError("Only rasters of whole numbers have an attribute table. Remap the values first.")
    fields = [Field("Value", "Integer"), Field("Count", "Double"), Field("ClassName", "String", 255), Field("Red", "Integer"), Field("Green", "Integer"), Field("Blue", "Integer")]
    out = {}
    for i, row in r.rows.items():
        name, colour = rows.get(row["Value"], (None, None))
        red, green, blue = colour or (None, None, None)
        out[i] = {"Value": row["Value"], "Count": row.get("Count"), "ClassName": name, "Red": red, "Green": green, "Blue": blue, "SHAPE": None}
    out_r = made(r.nan(), r.frame, True, r.pixelType)
    out_r.table = (fields, out)
    return out_r


def rgb(text):
    m = re.fullmatch(r"#?([0-9a-f]{6})([0-9a-f]{2})?", str(text).strip().lower())
    if not m:
        raise ExecuteError("%s is not a colour like #33aa55." % text)
    return tuple(int(m[1][i:i + 2], 16) for i in (0, 2, 4))


# --- surface


def _scaled(z_factor, scaled, f, power, factor):
    """The z factor, with what "Adjusted" and "Scaled" add for large cells."""
    z = number(z_factor, 1.0)
    return z + f.cx ** number(power, 0.664) * number(factor, 0.024) if scaled else z


def _rimless(out, z, off):
    """Takes the cells beside the edge or a gap away, where the user does not want their neighbours guessed."""
    if yes(off):
        p = grids._padded(z)
        out = np.where(grids._rim(~np.isnan(p))[1:-1, 1:-1], np.nan, out)
    return out


@tool("functions.Hillshade")
def Hillshade(raster, hillshade_type="TRADITIONAL", azimuth=315, altitude=45, scaling="NONE", z_factor=1, pixel_size_power=0.664, pixel_size_factor=0.024, remove_edge_effect="false"):
    if chosen(hillshade_type, "TRADITIONAL") != "TRADITIONAL":
        cannot("Hillshade with light from several directions")
    z, f = surface(raster)
    zf = _scaled(z_factor, chosen(scaling, "NONE") == "ADJUSTED", f, pixel_size_power, pixel_size_factor)
    return made(_rimless(grids.hillshade(z, f.cx, f.cy, number(azimuth, 315), number(altitude, 45), zf, True), z, remove_edge_effect), f, True, "U8")


@tool("functions.ShadedRelief")
def ShadedRelief(raster, color_ramp, azimuth=315, altitude=45, scaling="NONE", z_factor=1, pixel_size_power=0.664, pixel_size_factor=0.024, remove_edge_effect="false"):
    z, f = surface(raster)
    shade = Hillshade(raster, "TRADITIONAL", azimuth, altitude, scaling, z_factor, pixel_size_power, pixel_size_factor, remove_edge_effect).nan() / 255
    known = z[~np.isnan(z)]
    low, high = (known.min(), known.max()) if known.size else (0, 1)
    stops = np.array([rgb(c) for c in color_ramp.split(",")], float)
    at = (z - low) / ((high - low) or 1) * (len(stops) - 1)
    bands = []
    for c in range(3):
        colour = np.interp(at, np.arange(len(stops)), stops[:, c])
        lit = np.where(shade < 0.5, colour * (0.25 + 1.5 * shade), colour + (255 - colour) * (shade - 0.5) * 0.6)
        bands.append(made(np.floor(np.clip(lit, 0, 255) + 0.5), f, True, "U8"))
    return stacked(bands, ["Red", "Green", "Blue"])


@tool("functions.Slope")
def Slope(dem, scaling="DEGREE", z_factor=1, pixel_size_power=0.664, pixel_size_factor=0.024, remove_edge_effect="false"):
    z, f = surface(dem)
    how = chosen(scaling, "DEGREE")
    zf = _scaled(z_factor, how == "SCALED", f, pixel_size_power, pixel_size_factor)
    return made(_rimless(grids.slope(z, f.cx, f.cy, how == "PERCENT_RISE", zf, True), z, remove_edge_effect), f)


@tool("functions.Aspect")
def Aspect(raster):
    z, f = surface(raster)
    return made(grids.aspect(z, True), f)


@tool("functions.Curvature")
def Curvature(raster, curvature_type="STANDARD", z_factor=1):
    z, f = surface(raster)
    how = chosen(curvature_type, "STANDARD")
    if how not in ("STANDARD", "PROFILE", "PLANFORM"):
        cannot("Curvature of the type %s" % how)
    return made(grids.curvature(z, f.cx, f.cy, how, number(z_factor, 1)), f)


# Slope as strength and aspect as hue, after Brewer and Marlow (1993): eight directions from north, in three strengths.
_HUES = {19: "a1a1a1", 21: "98b581", 22: "72a890", 23: "7c8ead", 24: "8c75a0", 25: "b47ba1", 26: "cb8b8f", 27: "c5a58a", 28: "bdbf89",
         31: "8dc458", 32: "3dab71", 33: "5078b6", 34: "77479d", 35: "c04d9c", 36: "e76f7a", 37: "e2a66c", 38: "d6db5e",
         41: "84d600", 42: "00ab44", 43: "0068c0", 44: "6c00a3", 45: "ca009c", 46: "ff5568", 47: "ffab47", 48: "f4fa00"}
_FACES = "north northeast east southeast south southwest west northwest".split()


@tool("functions.AspectSlope")
def AspectSlope(raster, z_factor=1):
    z, f = surface(raster)
    steep, face = grids.slope(z, f.cx, f.cy, False, number(z_factor, 1), True), grids.aspect(z, True)
    way = np.floor(((face + 22.5) % 360) / 45) + 1
    strength = np.where(steep < 20, 20, np.where(steep < 40, 30, 40))
    v = np.where(np.isnan(steep), np.nan, np.where(steep < 5, 19, strength + way))
    said = {19: "Flat"} | {s * 10 + i: "%s slope to the %s" % (word, face) for s, word in ((2, "Low"), (3, "Moderate"), (4, "High")) for i, face in enumerate(_FACES, 1)}
    return table_of(made(v, f, True, "U8"), {k: (said[k], rgb(c)) for k, c in _HUES.items()})


# --- appearance and colour


KERNELS = {
    "GRADIENT_EAST": "1 0 -1/2 0 -2/1 0 -1", "GRADIENT_NORTH": "-1 -2 -1/0 0 0/1 2 1", "GRADIENT_NORTH_EAST": "0 -1 -2/1 0 -1/2 1 0", "GRADIENT_NORTH_WEST": "-2 -1 0/-1 0 1/0 1 2",
    "GRADIENT_SOUTH": "1 2 1/0 0 0/-1 -2 -1", "GRADIENT_WEST": "-1 0 1/-2 0 2/-1 0 1", "LAPLACIAN_3X3": "0 -1 0/-1 4 -1/0 -1 0", "LAPLACIAN_5X5": "0 0 -1 0 0/0 -1 -2 -1 0/-1 -2 17 -2 -1/0 -1 -2 -1 0/0 0 -1 0 0",
    "LINE_DETECTION_HORIZONTAL": "-1 -1 -1/2 2 2/-1 -1 -1", "LINE_DETECTION_LEFT_DIAGONAL": "2 -1 -1/-1 2 -1/-1 -1 2", "LINE_DETECTION_RIGHT_DIAGONAL": "-1 -1 2/-1 2 -1/2 -1 -1", "LINE_DETECTION_VERTICAL": "-1 0 -1/-1 2 -1/-1 2 -1",
    "SOBEL_HORIZONTAL": "-1 -2 -1/0 0 0/1 2 1", "SOBEL_VERTICAL": "-1 0 1/-2 0 2/-1 0 1", "SHARPEN": "0 -.25 0/-.25 2 -.25/0 -.25 0", "SHARPEN_MORE": "-.25 -.25 -.25/-.25 3 -.25/-.25 -.25 -.25",
    "SHARPENING_3X3": "-1 -1 -1/-1 9 -1/-1 -1 -1", "SHARPENING_5X5": "-1 -3 -4 -3 -1/-3 0 6 0 -3/-4 6 21 6 -4/-3 0 6 0 -3/-1 -3 -4 -3 -1", "SMOOTH_ARITHMETIC_MEAN": ".111 .111 .111/.111 .111 .111/.111 .111 .111",
    "SMOOTHING_3X3": "1 2 1/2 4 2/1 2 1", "SMOOTHING_5X5": "1 1 1 1 1/1 4 4 4 1/1 4 12 4 1/1 4 4 4 1/1 1 1 1 1", "POINT_SPREAD": "-0.627 0.352 -0.627/0.352 2.923 0.352/-0.627 0.352 -0.627",
}


@tool("functions.Convolution")
def Convolution(raster, type="SHARPEN", kernel=None):  # noqa: A002  (the published name)
    how = chosen(type, "SHARPEN")
    if how == "USER_DEFINED":
        rows = [numbers(line, "A kernel") for line in re.split(r"[/\n;]+", str(blank(kernel) or "")) if line.strip()]
    elif how in KERNELS:
        rows = [numbers(line, "A kernel") for line in KERNELS[how].split("/")]
    else:
        cannot("Convolution of the type %s" % how)
    if not rows or len({len(r) for r in rows}) != 1 or not len(rows) % 2 or not len(rows[0]) % 2:
        raise ExecuteError("A kernel has an odd number of rows, all with the same odd number of weights.")
    k = np.array(rows)
    if how.startswith("SMOOTHING"):
        k = k / k.sum()
    return each_band(ras(raster), lambda b: made(grids.convolve(b.nan(), k), b.frame))


@tool("functions.Statistics")
def Statistics(raster, statistics_type="MEAN", kernel_rows=3, kernel_columns=3, fill_nodata_only="false"):
    rows, cols = int(kernel_rows), int(kernel_columns)
    if min(rows, cols) < 1:
        raise ExecuteError("The neighborhood needs at least one row and one column.")

    def band(b):
        z = b.nan()
        got = grids.focal(z, np.ones((rows, cols), bool), (rows // 2, cols // 2), chosen(statistics_type, "MEAN"))
        got = np.where(np.isnan(z), got, z) if yes(fill_nodata_only) else got
        whole = b.isInteger and chosen(statistics_type, "MEAN") in ("MINIMUM", "MAXIMUM")
        return made(got, b.frame, whole, b.pixelType if whole else None)
    return each_band(ras(raster), band)


@tool("functions.Stretch")
def Stretch(raster, type="STDDEV", min=0, max=255, number_of_standard_deviations=2, percent_min=0.25, percent_max=0.5, use_gamma="false", gamma=1):  # noqa: A002
    how, low, high = chosen(type, "STDDEV"), number(min, 0), number(max, 255)
    bend = 1 / number(gamma, 1) if yes(use_gamma) else 1

    def band(b):
        v = b.nan()
        known = v[~np.isnan(v)]
        if not known.size:
            return b
        a, z = known.min(), known.max()
        if how == "STDDEV":
            reach = number(number_of_standard_deviations, 2) * known.std()
            a, z = np.maximum(a, known.mean() - reach), np.minimum(z, known.mean() + reach)
        elif how == "PERCENT_CLIP":
            a, z = np.percentile(known, [number(percent_min, 0), 100 - number(percent_max, 0)])
        elif how == "NONE":
            a, z = low, high
        elif how != "MINMAX":
            cannot("Stretch of the type %s" % how)
        if how == "NONE" and bend == 1:
            return b
        out = low + (high - low) * np.clip((v - a) / ((z - a) or 1), 0, 1) ** bend
        whole = b.isInteger or (low, high) == (0, 255)
        return made(np.floor(out + 0.5) if whole else out, b.frame, whole, "U8" if whole and 0 <= low and high <= 255 else None)
    return each_band(ras(raster), band)


@tool("functions.Colormap")
def Colormap(raster, color_scheme_type="COLORMAP", colormap="RANDOM", color_ramp=None):
    r = ras(raster)
    if chosen(color_scheme_type, "COLORMAP") == "RAMP":
        return r  # the application draws it along the ramp
    how = chosen(colormap, "RANDOM")
    if how not in ("RANDOM", "GRAY"):
        cannot("the colormap %s" % how)
    if len(r.rows) > 1000:
        raise ExecuteError("The raster has %d different values, too many for a colormap. Remap it first, or choose a color ramp." % len(r.rows))
    values = [row["Value"] for row in r.rows.values()]
    return table_of(r, {v: (str(v), (max(0, min(255, v)),) * 3 if how == "GRAY" else _any(i)) for i, v in enumerate(values)})


def _any(i):
    """Colours that neighbours in a list do not share: hues a golden angle apart."""
    import colorsys
    return tuple(int(c * 255 + 0.5) for c in colorsys.hls_to_rgb((i * 137.508 + 20) % 360 / 360, 0.42 + i % 3 * 0.12, 0.65))


@tool("functions.AttributeTable")
def AttributeTable(raster, table):
    rows = {}
    for value, name, colour in table:
        rows[int(float(value))] = (blank(name), rgb(colour) if blank(colour) else None)
    return table_of(ras(raster), rows)


# --- values


@tool("functions.Remap")
def Remap(raster, remap, replacement_value=None, change_missing_to_nodata="false"):
    """Rows "from to new": from is in the range and to is not, but where both are one value it is that value. "NODATA new" is for cells without a value."""
    rows, empty = [], None
    new = lambda text: np.nan if text.strip("'\"").upper() == "NODATA" else float(text)
    for line in str(remap).split(";"):
        parts = line.split()
        if parts and parts[0].strip("'\"").upper() == "NODATA":
            empty = new(parts[-1])
        elif parts:
            if len(parts) not in (2, 3):
                raise ExecuteError("The remap table cannot be read at %s." % line)
            rows.append((float(parts[0]), float(parts[-2]), new(parts[-1])))

    def band(b):
        v = b.nan()
        out, done = v.copy(), np.isnan(v)
        for low, high, to in rows:
            with np.errstate(invalid="ignore"):
                hit = ~done & ((v == low) if low == high else (v >= low) & (v < high))
            out[hit] = to
            done |= hit
        if yes(change_missing_to_nodata):
            out[~done] = np.nan
        elif blank(replacement_value) is not None:
            out[~done] = float(replacement_value)
        if empty is not None and empty == empty:
            out[np.isnan(v)] = empty
        known = out[~np.isnan(out)]
        whole = bool((known == np.trunc(known)).all()) and (b.isInteger or done.all() or yes(change_missing_to_nodata) or blank(replacement_value) is not None)
        return made(out, b.frame, whole)
    return each_band(ras(raster), band)


@tool("functions.Mask")
def Mask(raster, nodata_values=None, included_ranges=None, nodata_interpretation="MATCH_ANY"):
    """Rows (band, "0 255") of values to leave out, and rows (band, lowest, highest) of ranges to keep."""
    r = ras(raster)
    bands = r.bands()
    v = np.stack([b.nan() for b in bands])
    empty, ranged, inside = [], False, np.zeros(v.shape[1:], bool)
    for band, values in nodata_values or []:
        if blank(values):
            empty.append(np.isin(v[r._band(band)], numbers(values, "NoData Values")))
    with np.errstate(invalid="ignore"):
        for band, low, high in included_ranges or []:
            b, ranged = v[r._band(band)], True
            inside |= (b >= number(low, -np.inf)) & (b <= number(high, np.inf))
    gone = np.zeros(v.shape[1:], bool)
    if empty:
        gone |= np.all(empty, 0) if chosen(nodata_interpretation, "MATCH_ANY") == "MATCH_ALL" else np.any(empty, 0)
    if ranged:
        gone |= ~inside
    return stacked([made(np.where(gone, np.nan, x), b.frame, b.isInteger, b.pixelType) for x, b in zip(v, bands)], r.named)


@tool("functions.Clip")
def Clip(raster, clipping_type="OUTSIDE", clipping_geometry=None, extent=None):
    r = ras(raster)
    if blank(clipping_geometry) is None and blank(extent) is None:
        raise ExecuteError("Clip needs a layer or an extent to clip by.")
    if chosen(clipping_type, "OUTSIDE") == "INSIDE":
        if blank(clipping_geometry) is not None:
            return ExtractByMask(r, clipping_geometry, "OUTSIDE")
        x0, y0, x1, y1 = numbers(extent, "An extent")[:4]
        x, y = r.frame.centres()
        gone = (np.reshape(x, (1, -1)) >= x0) & (np.reshape(x, (1, -1)) <= x1) & (np.reshape(y, (-1, 1)) >= y0) & (np.reshape(y, (-1, 1)) <= y1)
        return each_band(r, lambda b: made(np.where(gone, np.nan, b.nan()), b.frame, b.isInteger, b.pixelType))
    whole = blank(clipping_geometry) is not None
    out = _clipped(r, None if whole else " ".join("%r" % x for x in numbers(extent, "An extent")[:4]), None, clipping_geometry if whole else None, None, "ClippingGeometry" if whole else "NONE")
    return ras(out[0])


# --- bands


@tool("functions.ExtractBands")
def ExtractBands(raster, combination):
    r = ras(raster)
    return r.getRasterBands([b if not re.fullmatch(r"\d+", b) else int(b) for b in re.split(r"[\s,;]+", str(combination).strip())])


@tool("functions.CompositeBands")
def CompositeBands(rasters, cellsize_type="MAXOF", extent_type="INTERSECTION"):
    items = [ras(x) for x in (rasters if isinstance(rasters, list) else [rasters])]
    f = lined(items, cellsize_type, extent_type)
    return stacked([made(masked(sample(b, f), f), f, b.isInteger, b.pixelType) for r in items for b in r.bands()])


_near = lambda a, b: (a - b) / (a + b)  # noqa: E731
# What each index is worked out from, in the order its band numbers are given. Letters at the end are plain numbers.
INDEXES = {
    "BAI": ("RED NIR", lambda r, n: 1 / ((0.1 - r) ** 2 + (0.06 - n) ** 2)), "CIG": ("NIR GREEN", lambda n, g: n / g - 1), "CIRE": ("NIR REDEDGE", lambda n, e: n / e - 1), "CLAY_MINERALS": ("SWIR1 SWIR2", lambda a, b: a / b),
    "EVI": ("NIR RED BLUE", lambda n, r, b: 2.5 * (n - r) / (n + 6 * r - 7.5 * b + 1)), "FERROUS_MINERALS": ("SWIR NIR", lambda s, n: s / n), "GEMI": ("NIR RED", lambda n, r: _gemi((2 * (n ** 2 - r ** 2) + 1.5 * n + 0.5 * r) / (n + r + 0.5), r)),
    "GNDVI": ("NIR GREEN", _near), "GVI": ("B1 B2 B3 B4 B5 B7", lambda a, b, c, d, e, g: -0.2848 * a - 0.2435 * b - 0.5436 * c + 0.7243 * d + 0.0840 * e - 1.1800 * g), "IRON_OXIDE": ("RED BLUE", lambda r, b: r / b), "MNDWI": ("GREEN SWIR", _near),
    "MSAVI": ("NIR RED", lambda n, r: (2 * n + 1 - np.sqrt((2 * n + 1) ** 2 - 8 * (n - r))) / 2), "MTVI2": ("NIR RED GREEN", lambda n, r, g: 1.5 * (1.2 * (n - g) - 2.5 * (r - g)) / np.sqrt((2 * n + 1) ** 2 - (6 * n - 5 * np.sqrt(r)) - 0.5)),
    "NBR": ("NIR SWIR", _near), "NDBI": ("SWIR NIR", _near), "NDMI": ("NIR SWIR1", _near), "NDSI": ("GREEN SWIR", _near), "NDVI": ("NIR RED", _near), "NDVIRE": ("NIR REDEDGE", _near), "NDWI": ("NIR GREEN", lambda n, g: (g - n) / (g + n)),
    "PVI": ("NIR RED a b", lambda n, r, a, b: (n - a * r - b) / np.sqrt(1 + a ** 2)), "RTVICORE": ("NIR REDEDGE GREEN", lambda n, e, g: 100 * (n - e) - 10 * (n - g)), "SAVI": ("NIR RED L", lambda n, r, k: (n - r) / (n + r + k) * (1 + k)), "SR": ("NIR RED", lambda n, r: n / r),
    "SRRE": ("NIR REDEDGE", lambda n, e: n / e), "TSAVI": ("NIR RED s a X", lambda n, r, s, a, x: s * (n - s * r - a) / (a * n + r - a * s + x * (1 + s ** 2))), "VARI": ("RED GREEN BLUE", lambda r, g, b: (g - r) / (g + r - b)),
    "WNDWI": ("GREEN NIR SWIR a", lambda g, n, s, a: (g - a * n - (1 - a) * s) / (g + a * n + (1 - a) * s)),
}


def _gemi(eta, r):
    return eta * (1 - 0.25 * eta) - (r - 0.125) / (1 - r)


@tool("functions.BandArithmetic")
def BandArithmetic(raster, method="USER_DEFINED", band_indexes=None):
    r, how = ras(raster), chosen(method, "USER_DEFINED")
    if how == "USER_DEFINED":
        return _counted(r, formula(band_indexes, r))
    if how not in INDEXES:
        cannot("Band Arithmetic with the method %s" % how)
    asks, work = INDEXES[how]
    asks, given = asks.split(), numbers(blank(band_indexes) or "", "Band Indexes")
    if not given and how == "GVI":
        given = [1, 2, 3, 4, 5, 6]
    if len(given) != len(asks):
        raise ExecuteError("%s needs %d numbers: %s." % (how, len(asks), ", ".join(asks)))
    return _counted(r, lambda: work(*(float(x) if ask in ("a", "b", "s", "X", "L") else _values(r, "%d" % x) for x, ask in zip(given, asks))))


def _values(r, band):
    return r.bands()[r._band(int(band))].nan()


def _counted(r, work):
    with np.errstate(all="ignore"):
        out = np.array(np.broadcast_to(np.asarray(work(), float), (r.frame.rows, r.frame.cols)))
    out[~np.isfinite(out)] = np.nan
    return made(out, r.frame)


def formula(text, r):
    """Works on B1, B2... with + - * / ^ and parentheses. 2(B3 * B5) is a product too."""
    text = str(blank(text) or "").strip()
    marks = re.findall(r"\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+|(?i:b(?:and)?_?\d+)|\*\*|[-+*/^()]|\S", text)
    out, used = [], {}
    for m in marks:
        band = re.fullmatch(r"(?i:b(?:and)?_?)(\d+)", m)
        if not band and not re.fullmatch(r"[\d.]+(?:[eE][-+]?\d+)?|\*\*|[-+*/^()]", m):
            raise ExecuteError("The formula cannot be read at %s. It takes B1, B2 and so on, numbers, + - * / ^ and parentheses." % m)
        if out and (band or m == "(" or m[0] in ".0123456789") and (out[-1] == ")" or out[-1][-1:] in "].0123456789"):
            out.append("*")
        if band:
            used[band[1]] = _values(r, band[1])
            out.append('b["%s"]' % band[1])
        else:
            out.append("**" if m == "^" else m if m in ("**", "(", ")", "+", "-", "*", "/") else "float(%s)" % m)
            if out[-1].startswith("float"):
                out[-1] = repr(float(m))
    try:
        code = compile(" ".join(out), "formula", "eval")
    except SyntaxError:
        raise ExecuteError("The formula %s cannot be read." % (text or "is missing and")) from None
    return lambda: eval(code, {"__builtins__": {}}, {"b": used})


@tool("functions.NDVI")
def NDVI(raster, visible_band_id=1, infrared_band_id=2, scientific_output="false"):
    r = ras(raster)
    out = _counted(r, lambda: _near(_values(r, "%d" % int(infrared_band_id)), _values(r, "%d" % int(visible_band_id))))
    if yes(scientific_output):
        return out
    # Of -1 to 1 it makes 0 to 200, which fit a byte.
    return made(np.floor(np.clip(out.nan() * 100 + 100, 0, 255) + 0.5), r.frame, True, "U8")


# --- several rasters


_SUMS = {"PLUS": np.add, "MINUS": np.subtract, "MULTIPLY": np.multiply, "DIVIDE": lambda a, b: np.where(b == 0, np.nan, a / b), "POWER": np.power, "MODE": lambda a, b: np.where(b == 0, np.nan, np.mod(a, b))}


@tool("functions.Arithmetic")
def Arithmetic(raster, raster2, operation="PLUS", extent_type="INTERSECTION", cellsize_type="MAXOF"):
    how = chosen(operation, "PLUS")
    if how not in _SUMS:
        cannot("Arithmetic with the operation %s" % how)
    constant = lambda x: isinstance(x, (int, float)) or isinstance(x, str) and re.fullmatch(r"[-+]?[\d.]+(?:[eE][-+]?\d+)?", x.strip()) and ras(x, False) is None
    given = [float(x) if constant(x) else ras(x) for x in (raster, raster2)]
    rasters = [x for x in given if not isinstance(x, float)]
    if not rasters:
        raise ExecuteError("Arithmetic needs at least one raster.")
    f = lined(rasters, cellsize_type, extent_type)
    count = max(r.bandCount for r in rasters)
    whole = how != "DIVIDE" and all(x.is_integer() if isinstance(x, float) else x.isInteger for x in given)
    out = []
    for i in range(count):
        a, b = (x if isinstance(x, float) else sample(x.bands()[min(i, x.bandCount - 1)], f) for x in given)
        with np.errstate(all="ignore"):
            v = np.asarray(_SUMS[how](a, b), float)
        out.append(made(masked(np.where(np.isfinite(v), v, np.nan), f), f, whole))
    return stacked(out)


@tool("functions.CellStatistics")
def CellStatistics(rasters, operation="MEAN", ignore_nodata="true", extent_type="INTERSECTION", cellsize_type="MAXOF"):
    import warnings
    items, how = [ras(x) for x in (rasters if isinstance(rasters, list) else [rasters])], chosen(operation, "MEAN")
    f = lined(items, cellsize_type, extent_type)
    bands = [b for r in items for b in r.bands()] if len(items) == 1 else items
    v = np.stack([masked(sample(b, f), f) for b in bands])
    work = {"MEAN": np.nanmean, "MAXIMUM": np.nanmax, "MEDIAN": np.nanmedian, "MINIMUM": np.nanmin, "RANGE": lambda a, axis: np.nanmax(a, axis) - np.nanmin(a, axis), "STD": np.nanstd, "SUM": np.nansum}
    if how == "VARIETY":
        s = np.sort(v, 0)
        out = (np.diff(s, axis=0) > 0).sum(0) + 1.0
    elif how in work:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            out = work[how](v, axis=0)
    else:
        cannot("Cell Statistics with the operation %s" % how)
    empty = np.isnan(v)
    out = np.where(empty.all(0) if yes(ignore_nodata) else empty.any(0), np.nan, out)
    return made(out, f, how == "VARIETY" or how in ("MAXIMUM", "MINIMUM", "RANGE", "SUM") and all(b.isInteger for b in bands))


@tool("functions.WeightedSum")
def WeightedSum(rasters, extent_type="INTERSECTION", cellsize_type="MAXOF"):
    """Rows (raster, field, weight)."""
    items = [(ras(name), number(weight, 1), blank(field)) for name, field, weight in rasters]
    f = lined([r for r, *_ in items], cellsize_type, extent_type)
    total = np.zeros((f.rows, f.cols))
    for r, weight, field in items:
        v = sample(r, f)
        if field and str(field).upper() != "VALUE":
            name = r.field(str(field)).name
            look = {row["Value"]: row[name] for row in r.rows.values()}
            u, back = np.unique(np.nan_to_num(v), return_inverse=True)
            v = np.where(np.isnan(v), np.nan, np.array([look.get(int(x), np.nan) for x in u], float)[back].reshape(v.shape))
        total += v * weight
    return made(masked(total, f), f)
