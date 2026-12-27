"""Runs one tool of a toolbox, or the steps of a model, on the project's layers and gives back what it made."""
import base64
import contextlib
import importlib.abc
import importlib.machinery
import inspect
import itertools
import json
import linecache
import math
import os
import re
import shutil
import sys
import traceback
import types

import numpy as np
import shapely
from shapely.geometry import mapping, shape

import arcpy
import direct
from arcpy import database, legacy, lidar, raster
from arcpy.app import APP
from arcpy.core import TOOLS, find, key, known, layer_of, pieces, table_of
from arcpy.data import Dataset, Field, Layer, SpatialReference, _to
from arcpy.modeltools import ALWAYS, ITERATORS, Named, Untold, is_true, several
from arcpy.state import Unsupported, env, state
from arcpy.oldnumpy import accept as old_names
from arcpy.winpaths import accept
from fixed import geodatabases
from validation import checked, filled, look, validator

GDB = "project.gdb"  # a run can give it another name
GROUP = "Layers"  # the feature dataset for a tool that asks for one
TYPES = ("Point", "LineString", "LinearRing", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection")  # by the number shapely gives them
SHAPES = {"Point": "Point", "MultiPoint": "Multipoint", "LineString": "Polyline", "MultiLineString": "Polyline", "Polygon": "Polygon", "MultiPolygon": "Polygon"}
KINDS = {"Short": "SHORT", "Long": "LONG", "Big Integer": "BIGINTEGER", "Float": "FLOAT", "Double": "DOUBLE", "Date": "DATE", "GUID": "TEXT", "Global ID": "TEXT"}
FOLDER = "out"  # where a tool that asks for a folder writes
LIMIT = 20_000_000  # bytes of files one run gives back
# pandas reads this when it is imported. Text columns are then as in pandas 2, which ArcGIS Pro has and scripts are written for:
# from pandas 3 on, an empty cell is no longer None after `df.where(df.notnull(), None)`.
os.environ.setdefault("PANDAS_FUTURE_INFER_STRING", "0")
accept()
old_names()
SYSTEM = {"OBJECTID", "SHAPE", "SHAPE_LENGTH", "SHAPE_AREA", "FID"}


def name_of(title):
    """The feature class behind a project layer: letters, digits and underscores."""
    name = re.sub(r"\W+", "_", title, flags=re.A).strip("_") or "Layer"
    return "T" + name if name[0].isdigit() else name


def system(job):
    """What the layers of a run are worked with in: by its number, or as well known text for one that has none."""
    return job.get("wkt") or job["epsg"]


class Crossing:
    """The shapes that come with a job and go back with its outcome, as well-known binary (see src/arcpy/shapes.ts).
    In the JSON each is its number. Without it the shapes are in the JSON itself."""

    given = back = None

    def open(self, packed):
        self.given, self.back = None, None
        if packed is not None:
            ends, data = (x.to_py() if hasattr(x, "to_py") else x for x in packed)
            ends = np.asarray(ends, "f8").astype("i8").tolist()
            self.given, self.back = shapely.from_wkb([bytes(data[a:b]) for a, b in zip([0, *ends], ends)], on_invalid="fix") if ends else [], []

    def tell(self, g):
        if self.back is None:
            return mapping(g)
        self.back.append(g)
        return len(self.back) - 1

    def close(self):
        """Where each shape that goes back ends, and their bytes."""
        texts = shapely.to_wkb(np.array(self.back or [], object), flavor="iso", byte_order=1)
        self.given = self.back = None
        return np.cumsum([len(t) for t in texts], dtype="f8").tobytes(), b"".join(texts)


crossing = Crossing()
packed = crossing.close


class Columns:
    """The points of LAS datasets, which come and go beside the JSON as columns of numbers. In it each cloud has the
    place of its columns. The page hands over typed arrays and takes them back."""

    given, back = (), []

    def open(self, clouds):
        self.given, self.back = clouds or (), []

    def taken(self, i):
        got = self.given[i]
        out = {}
        for name in lidar.COLUMNS:
            v = got.get(name) if isinstance(got, dict) else getattr(got, name, None)
            if v is not None:
                out[name] = np.array(v.to_py() if hasattr(v, "to_py") else v)
        return out

    def tell(self, columns):
        self.back.append(columns)
        return len(self.back) - 1

    def close(self):
        out, self.given, self.back = self.back, (), []
        return out


points = Columns()
clouds = points.close


def load(layer, epsg, path=None):
    """A project layer as a feature class of the project's geodatabase, with a layer of the same name on it; or only the feature class, at a path of its own."""
    source, to = SpatialReference(layer["epsg"]), SpatialReference(epsg)
    fields = [Field(f["name"], KINDS.get(f["type"], "TEXT"), f.get("length") or (4000 if f["type"] not in KINDS else None), f.get("alias")) for f in layer["fields"] if f["name"].upper() not in SYSTEM]
    shapes = np.empty(len(layer["features"]), object)
    shapes[:] = [crossing.given[g] if isinstance(g, int) else shape(g) if g else None for g in (f.get("geometry") for f in layer["features"])]
    if not layer.get("hasZ"):
        shapes = shapely.force_2d(shapes)
    # A line or polygon as a multipart shape of one part is that part.
    alone = np.isin(shapely.get_type_id(shapes), (5, 6)) & (shapely.get_num_geometries(shapes) == 1)
    shapes[alone] = shapely.get_geometry(shapes[alone], 0)
    # Files give single points as multipoints too. They are points when no feature has more than one.
    id, many = shapely.get_type_id(shapes), shapely.get_num_geometries(shapes)
    if ((id == -1) | (id == 0) | (id == 4) & (many == 1)).all():
        shapes[id == 4] = shapely.get_geometry(shapes[id == 4], 0)
    kinds = {SHAPES[TYPES[i]] for i in np.unique(shapely.get_type_id(shapes)) if i >= 0}
    if len(kinds - {"Point", "Multipoint"}) + bool(kinds & {"Point", "Multipoint"}) > 1:
        raise Unsupported("a layer that mixes points, lines and polygons (%s)" % layer["name"])
    kind = None if layer.get("table") else "Multipoint" if "Multipoint" in kinds else next(iter(kinds), layer.get("shape") or "Polygon")
    d = Dataset(key(path or "%s/%s" % (GDB, name_of(layer["name"]))), kind, None if layer.get("table") else to, fields)
    names = {f.name for f in fields}
    text = {f.name for f in fields if f.type == "String"}
    # The features keep their numbers, which the outputs of many tools refer to.
    given = [str(f.get("id")) for f in layer["features"]]
    own = [int(i) for i in given] if all(re.fullmatch("[1-9][0-9]{0,8}", i) for i in given) and len(set(given)) == len(given) else range(1, len(given) + 1)
    if kind == "Multipoint":
        lone = shapely.get_type_id(shapes) == 0
        shapes[lone] = [shapely.multipoints([g]) for g in shapes[lone]]
    if kinds:
        shapes = _to(shapes, source, to.crs)
    if layer.get("hasZ"):
        shapes = shapely.force_3d(shapes)
    for number, f, g in zip(own, layer["features"], shapes):
        d.next = number
        d.add({k: (json.dumps(v) if isinstance(v, (dict, list)) else str(v)) if k in text and v is not None else v for k, v in (f.get("properties") or {}).items() if k in names}, g)
    d.next = max(own, default=0) + 1
    d.high = bool(layer.get("hasZ"))
    state.data[d.path.lower()] = d
    if path:
        return d
    shown = state.layer(Layer(layer["name"], d))
    shown.listed = True
    if layer.get("selected"):
        at = list(d.rows)
        shown.selected = {at[i] for i in layer["selected"]}
    return d


def dataset_of(params):
    """A project has no feature datasets. Where a tool asks for one, the layers chosen for it are put in one together."""
    made = 0
    for p in params:
        if not re.fullmatch("DE ?Feature ?Dataset|Feature ?Dataset", str(p["type"]), re.I) or p["direction"] == "Output" or not p["value"]:
            continue
        names = p["value"] if isinstance(p["value"], list) else [v.strip() for v in p["value"].split(";") if v.strip()]
        found = [state.layers[n.lower()].data for n in names if n.lower() in state.layers]
        if not found:
            continue
        made += 1
        at = "%s/%s" % (GDB, GROUP) + ("" if made == 1 else "_%d" % made)
        state.places[at.lower()] = found[0].sr
        for d in found:
            if d.path.count("/") > 1:
                raise arcpy.ExecuteError("%s can be in one feature dataset only. Choose it once." % d.name)
            del state.data[d.path.lower()]
            d.path = "%s/%s" % (at, d.name)
            state.data[d.path.lower()] = d
        p["value"] = [at] if p.get("multiple") else at


def connections_of(params):
    """A connection file named in the form is on the person's computer. An empty one of that name lets a script find it;
    the layers of the project take the place of the tables."""
    for p in params:
        if p["direction"] == "Input" and isinstance(p["value"], str) and p["value"].strip().lower().endswith(".sde") and "\n" not in p["value"]:
            if p["value"] not in uploads and not os.path.exists(p["value"]):
                p["value"] = re.split(r"[\\/]", p["value"].strip())[-1]
                with open(p["value"], "w"):
                    pass


def load_raster(given, path=None):
    """A raster of the project, from its GeoTIFF."""
    r = raster.load(path or "%s/%s" % (GDB, name_of(given["name"])), base64.b64decode(given["data"]))
    # A GeoTIFF holds no attribute table, so the page gives it back.
    own = {f["name"].lower(): f["name"] for f in (given.get("table") or {}).get("fields", [])}
    if r.isInteger and "value" in own:
        fields = [Field(f["name"], KINDS.get(f["type"], "TEXT"), f.get("length"), f.get("alias")) for f in given["table"]["fields"] if f["name"].upper() not in SYSTEM]
        rows = [row for row in given["table"]["rows"] if row.get(own["value"]) is not None]
        r.table = fields, {i: {**{f.name: row.get(f.name) for f in fields}, "SHAPE": None} for i, row in enumerate(rows, 1)}
    if path:
        return r
    state.layer(Layer(given["name"], r)).listed = True
    return r


def load_cloud(given, path=None):
    """A LAS dataset of the project. The layer's filter goes with it."""
    about = given["points"]
    sr = SpatialReference(given.get("wkt") or given.get("epsg"))
    clip = shape({"type": "MultiPolygon", "coordinates": about["clip"]}) if about.get("clip") else None
    c = lidar.Cloud(path or "%s/%s" % (GDB, name_of(given["name"])), points.taken(about["columns"]), about["scale"], about["offset"], sr, about["files"], clip, given.get("zMetres"))
    c.filter, c.like = given.get("filter") or {}, given["name"]
    state.data[c.path.lower()] = c
    if not path:
        state.layer(Layer(given["name"], c)).listed = True
    return c


def dump_cloud(d, edited):
    """A LAS dataset for the page. One with the points of a layer of the project only names that layer."""
    own = d.sr and d.sr.factoryCode
    clip = d.clip and mapping(shapely.multipolygons([d.clip] if d.clip.geom_type == "Polygon" else [g for g in shapely.get_parts(d.clip) if g.geom_type == "Polygon"]))["coordinates"]
    like = d.like if not edited and not any(d.columns["classes"] is o.columns["classes"] and o.edits for o in state.data.values() if getattr(o, "las", False)) else None
    return {"name": d.name, "shape": "LAS", "epsg": 4326, "crs": d.sr.crs.name if d.sr and d.sr.crs else "", "edited": edited, "fields": [], "features": [], **spelled(d.sr),
            "cloud": {**({"like": like} if like else {"points": {"columns": points.tell(d.columns), "count": d.count, "scale": d.scale, "offset": d.offset, "files": d.files, "system": {**({"epsg": own} if own else {}), **spelled(d.sr), **({"zMetres": d.metres} if d.metres else {})}, **({"clip": clip} if clip else {})}}),
                      **({"filter": d.filter} if d.filter else {})}}


def put(folder, files):
    """Files a person gave for a folder, or to lie beside a chosen one. ArcGIS finds the rasters in a folder by their names."""
    os.makedirs(folder, exist_ok=True)
    paths = [os.path.join(folder, re.split(r"[\\/]", name)[-1]) for name in files]
    for path, data in zip(paths, files.values()):
        if os.path.exists(path):
            raise arcpy.ExecuteError("%s has the name of another file of this run. Give it another name." % os.path.basename(path))
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
    return paths


def open_rasters(paths):
    for path in paths:
        name = os.path.basename(path)
        if re.search(r"(?i)\.(tiff?|img|asc|bil|flt|dem)$", name):
            try:
                raster.load(path, path)
            except Exception as e:
                state.say(1, "%s could not be read as a raster: %s" % (name, e))
        elif name.lower().endswith(".shp"):
            state.say(1, "The tool’s ArcGIS calls cannot open %s from a folder here. Add it under Your layers instead." % name)


def stand_ins(job):
    """For a script that opens a layer of the project by a fixed path in a geodatabase of its author: the geodatabases it
    names so exist in this run, with that layer in its place."""
    out = []
    here = {database.plain(name_of(l["name"])): (l, open_) for some, open_ in ((job["layers"], lambda l, at: load(l, system(job), at)), (job.get("rasters") or [], load_raster)) for l in some}
    fixed = geodatabases((job.get("files") or {}).get(job.get("main")) or "")
    wanted = [(gdb, inside, *here[database.plain(re.split(r"[\\/]", inside)[-1])]) for gdb, names in fixed.items() for inside in names if database.plain(re.split(r"[\\/]", inside)[-1]) in here]
    if not wanted:
        return out
    for gdb in fixed:
        state.places[key(gdb).lower()] = None
        if gdb not in [w[0] for w in wanted]:
            state.say(1, "The script works in %s, on its author’s computer or server. An empty geodatabase takes its place in this run, and what the tool leaves there is among its results." % gdb)
    for gdb, inside, layer, open_ in wanted:
        d = open_(layer, key(gdb) + "/" + inside.replace("\\", "/"))
        state.say(1, "The project’s layer %s/%s takes the place of %s in %s, which is on the author’s computer or server. That geodatabase holds nothing else in this run." % (GDB, name_of(layer["name"]), inside, gdb))
        out.append((layer["name"], d))
    return out


def declared():
    """What the tool says are its results: the values of its output parameters, as datasets, files and geodatabases. The
    project's own geodatabase says nothing, as every layer is in it."""
    datasets, places = [], []
    for p in state.params:
        if p.direction != "Output" or p.value is None or isinstance(p.value, (bool, int, float)):
            continue
        for v in p.value if isinstance(p.value, (list, tuple)) else [p.value[0] if isinstance(p.value, arcpy.Result) else p.value]:
            for v in str(v).split(";") if isinstance(v, str) and not known(v) else [v]:
                if known(v):
                    datasets.append(find(v)[0])
                elif str(v).strip() and key(v).lower() not in (GDB.lower(), FOLDER):
                    places.append(str(v))
    return datasets, places


def spared(inputs):
    """Says what the tool did to the copies it was given, and which of them hold changes worth keeping.

    Every run works on its own copies, so nothing here reaches the project. In ArcGIS the same tool would have
    changed the person's data, which is worth knowing before they run it there.
    """
    changed = []
    for title, d, fields, count, path in inputs:
        now = state.data.get(path.lower())
        said = 'In ArcGIS this tool would have %s your input layer "' + title + '". ' + APP + ' kept it'
        if now is None:
            moved = any(d is v for v in state.data.values())
            state.say(1, said % ("renamed" if moved else "deleted") + (" as it was." if moved else "."))
        elif now is not d:
            state.say(1, said % "replaced" + " and added the new one beside it.")
        elif count and not d.rows:
            state.say(1, 'In ArcGIS this tool would have deleted every feature of your input layer "%s" (%d). %s kept them.' % (title, count, APP))
        elif d.edits:
            names = {f.name for f in d.fields}
            what = [*(["added the fields " + ", ".join(n for n in (f.name for f in d.fields) if n not in fields)] if names - fields else []),
                    *(["deleted the fields " + ", ".join(sorted(fields - names))] if fields - names else []),
                    *(["deleted %d of its %d rows" % (count - len(d.rows), count)] if len(d.rows) < count else [])]
            state.say(1, 'In ArcGIS this tool would have changed your input layer "%s" itself%s. %s kept it as it was; the changed copy is a new layer.' % (title, " (%s)" % "; ".join(what) if what else "", APP))
            changed.append(d)
    return changed


def files_of(folder, before, results=()):
    """The files a tool wrote, for the page to offer, its results first, and those too big for it."""
    out, left, size = [], [], 0
    for at, _, names in sorted(os.walk(folder)):
        for f in sorted(names):
            path = os.path.join(at, f)
            stamp = os.stat(path)
            if f.endswith((".pyc", ".sde")) or f == "gdb" and at.lower().endswith(".gdb") or before.get(path) == (stamp.st_mtime_ns, stamp.st_size):
                continue
            # A path as Windows writes it is one file name here.
            name = re.split(r"[\\/]", f)[-1] or "file"
            size += stamp.st_size
            if size > LIMIT:
                left.append(name)
                continue
            with open(path, "rb") as opened:
                out.append({"name": name, "data": base64.b64encode(opened.read()).decode("ascii"), **({} if path.lower() in results else {"working": True})})
    return sorted(out, key=lambda f: "working" in f), left


def dump_raster(d, edited):
    """A raster for the page: a GeoTIFF, what to say about it, and the attribute table of whole numbers with few values."""
    f, table = d.frame, []
    if d.isInteger and (d.table or len(raster.np.unique(d.v[d.known])) <= 1000):
        table = [{"type": "Feature", "id": i, "properties": values, "geometry": None} for i, values in zip(d.rows, passed_on(d))]
    low, high = d.minimum, d.maximum
    if not all(v is None or math.isfinite(v) for v in (low, high)):
        cells = d.v[np.isfinite(d.v)]
        low, high = (float(cells.min()), float(cells.max())) if cells.size else (None, None)
    return {"name": re.sub(r"(?i)\.(tiff?|img|asc|png|jpe?g|bil)$", "", d.name), "shape": "Raster", "epsg": 4326, "crs": d.sr.crs.name if d.sr and d.sr.crs else "", "edited": edited,
            "fields": [{"name": x.name, "type": x.type, "length": x.length} for x in d.fields] if table else [], "features": table, **spelled(d.sr),
            "raster": {"width": f.cols, "height": f.rows, "cellX": f.cx, "cellY": f.cy, "low": low, "high": high, "whole": d.isInteger, "data": base64.b64encode(raster.geotiff(d)).decode("ascii")}}


def wkt_of(d, own):
    """The system a dataset is in, which its lengths and areas are measured in, unless `epsg` says it all."""
    return {} if own or not d.shape else spelled(d.sr)


def spelled(sr):
    if not sr or not sr.crs:
        return {}
    try:
        return {"wkt": sr.crs.to_wkt("WKT1_ESRI")}
    except Exception:  # not every system can be written that way
        return {}


def passed_on(d):
    """The rows of a dataset as JSON has them. It has no infinity and no "not a number", so such a value goes on as null."""
    lost, out = {}, []
    for row in d.rows.values():
        values = {}
        for k, v in row.items():
            if k == "SHAPE":
                continue
            if isinstance(v, float) and not math.isfinite(v):
                lost[k], v = lost.get(k, 0) + 1, None
            values[k] = v if isinstance(v, (int, float, str, type(None))) else v.isoformat() if hasattr(v, "isoformat") else str(v)
        out.append(values)
    for k, n in lost.items():
        state.say(1, "%s: %d %s of the field %s %s infinite or not a number, and shown as <Null>." % (d.name, n, "value" if n == 1 else "values", k, "is" if n == 1 else "are"))
    return out


def told(d):
    """The fields for the page. An alias that is another field's name would mix the two up, and a shapefile keeps none."""
    names = {f.name.upper() for f in d.fields}
    return [{"name": f.name, "type": f.type, "length": f.length, **({"alias": f.aliasName} if not d.flat and f.aliasName and f.aliasName.upper() not in names else {})} for f in d.fields]


def dump(d, edited=False, shapes=True):
    """A dataset for the page: BC Albers stays as it is, everything else goes to longitude and latitude."""
    if getattr(d, "raster", False):
        return dump_raster(d, edited)
    if getattr(d, "las", False):
        return dump_cloud(d, edited)
    own = d.sr and d.sr.factoryCode == 3005
    rows, placed, high = [], np.empty(len(d.rows), object), bool(d.shape) and d.hasZ
    placed[:] = [row["SHAPE"] if shapes else None for row in d.rows.values()]
    # One feature class has heights for all of its features or for none.
    measured = bool(np.any(shapely.has_m(placed)))
    if measured:
        state.say(0, "The measures (M) of %s end with this run, as layers here do not keep them. A tool that needs them has to make its routes itself." % d.name)
    if high and measured:
        placed = shapely.transform(placed, lambda c: c, include_z=True)  # without the measures of routes
    placed = shapely.force_3d(placed) if high else shapely.force_2d(placed)
    if not own and any(g is not None for g in placed):
        if not d.sr or not d.sr.crs:
            raise arcpy.ExecuteError("%s has no coordinate system, so it cannot be placed on the map." % d.name)
        placed = _to(placed, d.sr, SpatialReference(4326).crs)
    for i, values, g in zip(d.rows, passed_on(d), placed):
        rows.append({"type": "Feature", "id": i, "properties": values, "geometry": crossing.tell(g) if g is not None else None})
    return {"name": re.sub(r"(?i)\.(shp|dbf)$", "", d.name), "shape": d.shape, "epsg": 3005 if own else 4326, "crs": d.sr.crs.name if d.sr and d.sr.crs else "", **wkt_of(d, own), **({"hasZ": True} if high else {}), "edited": edited,
            "fields": told(d), "features": rows, **({"alias": d.alias} if getattr(d, "alias", None) else {})}


uploads = {}  # files the person chose and folders they filled: the value of the parameter, and where the content lies


class Path(str):
    """What a parameter for data gives: text with the path, which some scripts read as its `value`."""
    value = property(str)


def rows_of(text, columns):
    """The rows of a value table, as lists. In a table of one column a row is one value, spaces and all."""
    types = [str(c[0] if isinstance(c, (list, tuple)) else c) for c in columns or []]
    rows = [[p.strip("'\"")] for p in pieces(text)] if len(types) == 1 else table_of(text, max([len(types), *(len(pieces(r, " ")) for r in pieces(text))]))
    out = legacy.ValueTable()
    for row in rows:
        out.addRow([value_of(v, types[i] if i < len(types) else None, "Input") if v not in (None, "", "#") else "" for i, v in enumerate(row)])
    return out


def value_of(text, kind, direction, columns=None):
    """What a script gets for a value typed in the pane."""
    # A step of a model hands on what another made as it is.
    if isinstance(text, (Layer, Dataset, arcpy.Result)):
        return text[0] if isinstance(text, arcpy.Result) else text
    if text in (None, ""):
        return None
    kind = str(kind or "").lower().replace(" ", "")
    if kind in ("gplong", "long"):
        return int(float(text))
    if kind in ("gpdouble", "double"):
        return float(text)
    if kind in ("gpboolean", "boolean"):
        return str(text).lower() in ("true", "1", "yes")
    if kind == "gpvaluetable":
        return rows_of(str(text), columns)
    if text in uploads:
        return uploads[text]
    if direction == "Output" and re.search("file|kml|text", kind) and not re.search("shapefile", kind):
        return text if re.search(r"[\\/]", text) else "%s/%s" % (FOLDER, text)
    # A script that makes the geodatabase splits its path in a folder and a name, so there has to be a folder.
    if direction == "Output" and "workspace" in kind and not re.search(r"[\\/]", text):
        return "%s/%s" % (FOLDER, text)
    if direction == "Output":
        return text if re.search(r"[\\/]", text) else "%s/%s" % (GDB, text) if re.search("feature|table|dataset|shapefile|raster", kind) else text
    layer = state.layers.get(text.lower())
    # A box for data gives its path, one for a layer the layer itself. Selected rows are only on the layer, so its name stands for them.
    if layer and kind.startswith("de") and not re.search("datatype", kind):
        return Path(layer.name if layer.selected is not None else layer.data.path)
    return layer or text


class _Print:
    """What a script prints is a message."""
    encoding = "utf-8"

    def __init__(self): self.rest = ""

    def write(self, text):
        *lines, self.rest = (self.rest + str(text)).split("\n")
        for line in lines:
            if line.strip():
                state.say(0, line)
        return len(str(text))

    def flush(self): return None
    def isatty(self): return False


def script(job, folder):
    path = os.path.join(folder, job["main"])
    values = [value_of(p["value"], p["type"], p["direction"]) if not p.get("multiple") else [value_of(v, p["type"], p["direction"]) for v in p["value"] or []] or None for p in job["params"]]
    with open(path, encoding="utf-8-sig", errors="replace") as f:
        text = f.read()
    older = {}
    try:
        code = compile(text, path, "exec")
    except SyntaxError as e:
        try:
            code, older = legacy.compiled(text, path), legacy.BEFORE
        except SyntaxError:
            raise e from None
        state.say(0, "This script is written for Python 2, which ArcMap had. It is rewritten for Python 3 as it runs, and whole numbers divide as they did there.")
    module = types.ModuleType("arcpy_tool" if job.get("tool") else "__main__")
    module.__file__ = path
    module.__dict__.update(older)
    if job.get("tool"):
        exec(code, module.__dict__)
        # A toolbox can list a class of another file, under a name that its own file does not have.
        t = (getattr(module, job["tool"], None) or next(c for c in module.Toolbox().tools if c.__name__ == job["tool"]))()
        params = t.getParameterInfo() or []
        for p, given in zip(params, job["params"]):
            if given["value"] not in (None, "", []):
                kind = p.datatype[0] if isinstance(p.datatype, (list, tuple)) else p.datatype
                p.value = [value_of(v, kind, p.direction) for v in given["value"]] if isinstance(given["value"], list) else value_of(given["value"], kind, p.direction, p.columns)
                p.altered = "altered" not in job or p.name in job["altered"]
            elif given["value"] is not None:
                p.value = None  # a box that was emptied
        state.params = params
        if job.get("check") is not None:
            return look(t, params, job, params)
        checked(t, params, params, value_of=value_of)
        t.execute(params, arcpy.Messages())
        return
    for given, v in zip(job["params"], values):
        p = arcpy.Parameter(name=given["name"], displayName=given.get("label"), datatype=given["type"], direction=given["direction"], multiValue=bool(given.get("multiple")), parameterType="Required" if given.get("required") else "Optional")
        p.value = v
        p.altered = v is not None and ("altered" not in job or p.name in job["altered"])
        p.filter.list = list(given.get("choices") or [])
        state.params.append(p)
    if job.get("check") is not None:
        return look(validator(os.path.join(folder, job["validation"])), state.params, job)
    if job.get("validation"):
        checked(validator(os.path.join(folder, job["validation"])), state.params, value_of=value_of, laid=job.get("laid", ()))
    filled(state.params)
    sys.argv = [path] + [p.valueAsText or "#" for p in state.params]
    sys.modules["__main__"], before = module, sys.modules.get("__main__")
    try:
        exec(code, module.__dict__)
    finally:
        sys.modules["__main__"] = before


class Elsewhere(importlib.abc.MetaPathFinder):
    """Modules of the import that do not lie beside the script. A toolbox's validation code puts their folder on sys.path
    in ArcGIS, and a run has none of that, so a name nothing else has is looked for in the whole import."""

    def __init__(self, folder): self.folder = folder

    def find_spec(self, name, path=None, target=None):
        if path is not None:
            return None
        found = [at for at, folders, files in os.walk(self.folder) if name + ".py" in files or name in folders and any(f.endswith(".py") for f in os.listdir(os.path.join(at, name)))]
        return importlib.machinery.PathFinder.find_spec(name, [min(found, key=len)]) if found else None


PASSES = 10_000  # after so many, While goes on for no reason
INLINE = {"scratchgdb": "scratch/scratch.gdb", "scratchfolder": "scratch", "scratchworkspace": "scratch/scratch.gdb"}


class Held:
    """The values of a model's variables. One is worked out when a step reads it, as it may name others between percent
    signs, and those may come from steps before it."""

    def __init__(self, variables, inside=""):
        # What a model in this one is called, for the messages.
        self.inside = inside
        self.about = {v["id"]: v for v in variables}
        self.named = {str(name).lower(): v["id"] for v in variables for name in (v.get("param"), v.get("label")) if name}
        self.made, self.n = {}, 0
        # What steps that did not run would have made.
        self.left = set()
        # What Collect Values has so far, by the place of its step.
        self.gathered = {}
        # The results of the steps that ran.
        self.came = set()
        # Whether Stop ended the iteration, and whether While goes on.
        self.stopped = self.again = False

    def tell(self, told):
        """Adds what the variables are now, by their ids: names of data, or values as text."""
        for i, some in self.made.items():
            for v in some if isinstance(some, list) else [some]:
                if v is None or isinstance(v, Untold):
                    continue
                data = isinstance(v, (Layer, Dataset, arcpy.Result)) or isinstance(v, str) and known(v)
                layer = layer_of(v) if data else None
                v = layer.name if layer else find(v)[0].name if data and known(v) else ("true" if v else "false") if isinstance(v, bool) else str(v)
                if v not in told.setdefault(i, []):
                    told[i].append(v)

    def text(self, value, seen=()):
        if isinstance(value, list):
            return [self.text(v, seen) for v in value]
        if not isinstance(value, str):
            return value

        def filled(m):
            name = m[1].lower()
            if name in self.named:
                if name in seen:
                    raise Unsupported("a model variable that names itself (%s)" % m[1])
                at = self.named[name]
                inner = self.ready(at) if at in self.made else self.text(self.about[at].get("value"), (*seen, name))
                if inner is None:
                    raise arcpy.ExecuteError("The model variable %s has no value." % m[1])
                return ";".join(map(str, inner)) if isinstance(inner, list) else ("true" if inner else "false") if isinstance(inner, bool) else str(inner)
            if name == "n":
                return str(self.n)
            if name not in INLINE and name != "workspace":
                raise Unsupported("the model variable %%%s%% inside another value" % m[1])
            return INLINE.get(name, GDB)
        return re.sub(r"%([^%\s][^%]*)%", filled, value)

    def names_in(self, value):
        return [self.named[n.lower()] for n in re.findall(r"%([^%\s][^%]*)%", json.dumps(value)) if n.lower() in self.named]

    def says_no(self, i):
        """Whether a step that has this variable as its precondition stays out: ModelBuilder runs it unless this is false, 0 or empty."""
        if i in self.left:
            return True
        return not is_true(self.made[i] if i in self.made else self.text(self.about[i].get("value")))

    def ready(self, i):
        """What a step made."""
        if isinstance(self.made[i], Untold):
            raise Unsupported(self.made[i])
        return self.made[i]

    def __getitem__(self, i):
        if i in self.made:
            return self.ready(i)
        v = self.about[i]
        value = self.text(v.get("value"))
        if not v.get("given"):
            return value
        return [value_of(x, v.get("type"), v.get("direction")) for x in value] if isinstance(value, list) else value_of(value, v.get("type"), v.get("direction"))


def model(job):
    """The steps of a ModelBuilder model, in the order the page worked out from what feeds what. Gives the data to show, and
    what each variable was."""
    held, shown, told = Held(job["model"]["variables"]), [], {}
    state.model = True

    def after_each():
        held.tell(told)
        shown.extend(shown_of(held, job))
    with settings_of(held, {**job["model"], "label": None}):
        repeated(held, job["model"]["steps"], after_each)
    return shown, told


def repeated(held, steps, after_each=lambda: None):
    """Runs the steps. An iterator repeats those after it, once for each of its values; what comes before it, it needs, and
    runs once. While stands among the others, and repeats them all until its inputs change."""
    at = next((i for i, step in enumerate(steps) if step["call"].lower() in ITERATORS), None)
    loops = any(step["call"].lower() == "mb.iteratecondition" for step in steps)
    values, outs = [None], []
    if at is not None:
        first = steps[at]
        run_steps(held, steps[:at])
        steps = steps[at + 1:]
        if not stays_out(held, first):
            outs = [p for p in first["ports"] if p.get("out")]
            state.progress(held.inside + first["label"])
            with settings_of(held, first):
                values = TOOLS[first["call"].lower()](**arguments(held, first, outs))
            if not values:
                state.say(1, "%s has no values to go through, so it did nothing." % (held.inside.rstrip(": ") or "The model"))
    made, left = dict(held.made), set(held.left)
    for n, value in enumerate(values if not loops else [None] * PASSES):
        held.n, held.made, held.left = n, dict(made), set(left)
        # A list of values has one result, whatever a model calls it.
        if value is not None:
            held.made.update({i: value.get(p["name"].lower(), value.get("value")) for p in outs for i in p["ids"]})
        held.again = False
        run_steps(held, steps)
        after_each()
        if held.stopped or loops and not held.again:
            return
    if loops:
        raise arcpy.ExecuteError("While went on for %d times. Something in the model has to change what it looks at." % PASSES)


def shown_of(held, job):
    ready = [v for i in job["model"]["show"] if i not in held.left and not isinstance(held.made.get(i), Untold) for v in [held[i]]]
    return [v for some in ready for v in (some if isinstance(some, list) else [some]) if v is not None and known(v)]


def unused(held, label):
    """A place for data in the run's geodatabase, named by what a model calls it. No other data of the model has the name."""
    name = re.sub(r"\W+", "_", label).strip("_") or "Output"
    used = {re.split(r"[\\/]", k.lower())[-1] for k in [*state.data, *(str(v.get("value")) for v in held.about.values())]}
    return "%s/%s" % (GDB, next(own for n in itertools.count(1) for own in [name if n == 1 else "%s_%d" % (name, n)] if own.lower() not in used))


def typed(port, value):
    """A value as the tool takes it, by the type its form gives the parameter. What a step made is that already."""
    if isinstance(value, list):
        return [typed(port, v) for v in value]
    if port.get("keywords") and (isinstance(value, bool) or str(value).lower() in ("true", "false")):
        return port["keywords"][0 if str(value).lower() == "true" else 1]
    if not port.get("type") or not isinstance(value, str) or value == "":
        return value
    try:
        return direct.given({"value": value, "type": port["type"], "direction": "Output" if port.get("out") else "Input"}, value_of)
    except ValueError:
        raise arcpy.ExecuteError("ERROR 000800: %s is not a number for %s" % (value, port["name"])) from None


def arguments(held, step, derived):
    args = {}
    always = step["call"].lower() in ALWAYS
    for p in step["ports"]:
        if p in derived:
            continue
        ids = p.get("ids")
        if ids and always and not p.get("out"):
            value = [v for i in ids if i not in held.left for v in [held[i]] if v not in (None, "", [])]
            value = value if len(value) != 1 else value[0]
            value = None if value == [] else value
        else:
            value = (held[ids[0]] if len(ids) == 1 else [held[i] for i in ids]) if ids else held.text(p.get("value"))
        # A variable can hold a list, such as one of Collect Values.
        if isinstance(value, list) and ids and len(ids) > 1 and any(isinstance(v, list) for v in value):
            value = [v for some in value for v in (some if isinstance(some, list) else [some])]
        args[p["name"]] = typed(p, value)
        if p.get("out") and p.get("type") and value:
            held.made[p["ids"][0]] = args[p["name"]]
    return args


@contextlib.contextmanager
def settings_of(held, step):
    """The step's own environment settings, for as long as it runs."""
    was = {name: getattr(env, name) for name in step.get("settings") or {}}
    try:
        for name, value in (step.get("settings") or {}).items():
            setattr(env, name, held.text(value))
        yield
    except Exception:
        if step["label"]:
            state.say(2, 'In the step "%s"' % step["label"])
        raise
    finally:
        for name, value in was.items():
            setattr(env, name, value)


def stays_out(held, step):
    """Says so when a step does not run: a precondition is false, or a step before it did not make what it needs."""
    no = next((i for i in step.get("after") or [] if held.says_no(i)), None)
    needed = [i for p in step["ports"] for i in [*([] if p.get("out") else p.get("ids") or []), *held.names_in(p.get("value"))]]
    lacks = next((i for i in needed if i in held.left), None) if step["call"].lower() not in ALWAYS else None
    if no is None and lacks is None:
        return False
    held.left.update(i for p in step["ports"] if p.get("out") for i in p["ids"])
    why = lacks if no is None or no in held.left else no
    label = held.about[why].get("label") or why
    state.say(0, "%s did not run: %s %s." % (held.inside + step["label"], label, "was not made" if why in held.left else "is false, 0 or empty"))
    return True


def run_steps(held, steps):
    for step in steps:
        if stays_out(held, step):
            continue
        state.progress(held.inside + step["label"])
        held.came.update(i for p in step["ports"] if p.get("out") for i in p["ids"])
        if step.get("tool"):
            with settings_of(held, step):
                run_nested(held, step)
            continue
        # In a model a Spatial Analyst tool writes to a path, as its form does in `arcpy.gp`.
        call = step["call"].lower()
        run = TOOLS.get(re.sub(r"^(sa|ia)\.", "gp.", call)) or TOOLS[call]
        names = {n.lower().rstrip("_"): p for n, p in inspect.signature(run).parameters.items()}
        # What a step gives back besides the outputs it is told a name for, such as the layer it changed or a count.
        derived = [p for p in step["ports"] if p.get("out") and p["name"].lower() not in names]
        args = arguments(held, step, derived)
        # An output the step has to have, which its author gave no path, gets the name it has in the model.
        # Of a tool's outputs the first is that one, but for a report that Delete Identical can write besides.
        main = next((n for n in names if n.startswith("out")), None) if call != "management.deleteidentical" and not call.startswith("mb.") else None
        for p in step["ports"]:
            if p.get("out") and args.get(p["name"], "") is None and (p["name"].lower() == main or names[p["name"].lower()].default is inspect.Parameter.empty):
                args[p["name"]] = held.made[p["ids"][0]] = unused(held, held.about[p["ids"][0]]["label"])
        if call == "mb.collectvalues":
            # Over all the times an iterator repeats the model.
            name = next((n for n in args if n.lower() == "in_value"), "in_value")
            args[name] = held.gathered[id(step)] = [*held.gathered.get(id(step), []), *several(args.get(name))]
        with settings_of(held, step):
            result = run(**args)
        if call in ("mb.stop", "mb.iteratecondition"):
            held.again = result[0]
            held.stopped = held.stopped or call == "mb.stop" and not result[0]
        for p in derived:
            low = p["name"].lower()
            if isinstance(result, Named):
                if low not in result.named:
                    raise Unsupported("the result %s of %s" % (p["name"], step["call"]))
                held.made[p["ids"][0]] = result.named[low]
                if result.named[low] is None:
                    held.left.add(p["ids"][0])
                continue
            if len(derived) > 1 and not (low.endswith("count") or low.startswith(("out_layer", "updated", "out_table", "out_"))):
                raise Unsupported("the result %s of %s" % (p["name"], step["call"]))
            held.made[p["ids"][0]] = result[result.outputCount - 1] if low.endswith("count") else result[0]


def run_nested(held, step):
    """A step that is a model or a script of a toolbox."""
    tool = step["tool"]
    outs = [p for p in step["ports"] if p.get("out")]
    args = {name.lower(): v for name, v in arguments(held, step, []).items()}
    results = (run_model if tool.get("model") else run_script)(held, step, tool, args)
    for p in outs:
        i, value = p["ids"][0], results.get(p["name"].lower())
        value = value[0] if isinstance(value, arcpy.Result) else value
        if value in (None, ""):
            held.made.pop(i, None)
            held.left.add(i)
        else:
            held.made[i] = value


def run_model(held, step, tool, args):
    """A model in a model. An iterator in it repeats only its own steps. Gives its parameters as they are afterwards."""
    inner = Held([dict(v) for v in tool["model"]["variables"]], "%s%s: " % (held.inside, step["label"]))
    made_inside = {i for s in tool["model"]["steps"] for p in s["ports"] if p.get("out") for i in p["ids"]}
    by_name = {str(v["param"]).lower(): v["id"] for v in inner.about.values() if v.get("param")}
    kinds = {p["name"].lower(): p for p in tool["params"]}
    for name, i in by_name.items():
        value, kind = args.get(name), kinds.get(name) or {}
        if value in (None, "", []):
            continue
        if i in made_inside:
            inner.about[i]["value"] = value
        else:
            inner.made[i] = [value_of(v, kind.get("type"), "Input") for v in several(value)] if kind.get("multiple") else value_of(value, kind.get("type"), "Input")
    with settings_of(inner, {**tool["model"], "label": None}):
        repeated(inner, tool["model"]["steps"])
    given = {p["name"].lower() for p in step["ports"] if p.get("out")}
    return {name: None if i in inner.left or i in made_inside and i not in inner.came else inner[i] for name, i in by_name.items() if name in given}


def run_script(held, step, tool, args):
    """A script tool in a model. What it sets in arcpy.env goes no further, and an error it reports stops the model."""
    folder = state.folder
    before = env.__dict__.copy(), state.params, list(sys.path), sys.argv, set(sys.modules), len(state.messages)
    state.params = []
    here = os.path.dirname(os.path.join(folder, tool["main"]))
    sys.path.insert(0, here)
    params = [{"name": p["name"], "label": p.get("label"), "type": p["type"], "direction": "Output" if p.get("output") else "Input", "multiple": p.get("multiple"), "required": False,
               "value": several(args.get(p["name"].lower())) if p.get("multiple") else args.get(p["name"].lower())} for p in tool["params"]]
    try:
        try:
            script({**tool, "params": params}, folder)
        except SystemExit as e:
            if e.code not in (None, 0):
                raise arcpy.ExecuteError(str(e.code)) from None
        if any(level == 2 for level, _ in state.messages[before[5]:]):
            raise arcpy.ExecuteError("The tool reported an error, so the model stopped.")
        return {p.name.lower(): p.value for p in state.params if p.direction == "Output"}
    finally:
        env.__dict__.clear()
        env.__dict__.update(before[0])
        state.params, sys.path[:], sys.argv = before[1:4]
        for n in set(sys.modules) - before[4]:
            if (getattr(sys.modules[n], "__file__", None) or "").startswith(folder):
                del sys.modules[n]


def start(job, listen=None, shapes=None, clouds=None):
    """Runs a job (see src/arcpy/engine.ts) and returns its outcome as JSON. With `shapes`, those of the job come beside
    it, and `packed` then gives those of the outcome. `clouds` has the columns of its LAS datasets, and the function
    `clouds` gives those of the outcome."""
    global GDB
    crossing.open(shapes)
    points.open(clouds)
    job = json.loads(job) if isinstance(job, str) else job
    GDB = job.get("workspace") or "project.gdb"
    home = os.getcwd()
    folder = os.path.abspath("run")
    shutil.rmtree(folder, ignore_errors=True)
    for path, text in (job.get("files") or {}).items():
        at = os.path.normpath(os.path.join(folder, path))
        if not at.startswith(folder + os.sep):
            raise ValueError("A script lies outside its toolbox: " + path)
        os.makedirs(os.path.dirname(at), exist_ok=True)
        with open(at, "w", encoding="utf-8") as f:
            f.write(text)
    os.makedirs(folder, exist_ok=True)
    main_folder = os.path.dirname(os.path.join(folder, job.get("main") or "x"))
    uploads.clear()
    chosen, given = job.get("uploads") or {}, job.get("beside") or {}
    laid, wrong = [], None
    for n, name in enumerate({**chosen, **given}):
        at = os.path.join(folder, "chosen", str(n))
        # A geodatabase is a name in the folder a run works in, so that is what lies beside it.
        if name == GDB:
            try:
                laid += put(main_folder, given[name])
            except arcpy.ExecuteError as e:
                wrong = e
            continue
        last = re.split(r"[\\/]", name.rstrip("\\/"))[-1]
        uploads[name] = os.path.join(at, last)
        paths = put(at if name in chosen else uploads[name], {**({last: chosen[name]} if name in chosen else {}), **given.get(name, {})})
        laid += paths if name in given else []
    session, kept = job.get("lines") is not None, None
    if session and direct.names:
        kept = direct.Kept()
    env.reset()
    state.reset()
    state.listen, state.folder = listen, folder
    env.workspace, env.overwriteOutput = GDB, True
    state.places.update(dict.fromkeys((GDB, "scratch", "scratch/scratch.gdb", "memory", FOLDER)))
    state.places.update((at.lower(), None) for name, at in uploads.items() if name not in chosen)
    for place in ("scratch", FOLDER):
        os.makedirs(os.path.join(main_folder, place), exist_ok=True)
    modules, paths, argv, stdout = set(sys.modules), list(sys.path), sys.argv, sys.stdout
    before = {(path := os.path.join(at, f)): (os.stat(path).st_mtime_ns, os.stat(path).st_size) for at, _, names in os.walk(folder) for f in names}
    elsewhere = Elsewhere(folder)
    ok, shown, inputs, outputs, files, values, variables, before_run, form = True, [], [], [], [], [], {}, None, None
    try:
        if wrong:
            raise wrong
        for layer in job["layers"]:
            d = load(layer, system(job))
            d.edits = 0
            inputs.append((layer["name"], d, {f.name for f in d.fields}, len(d.rows), d.path))
        # Kept apart from the project's layers, so that a script that copies BLOCKS under the same name finds its copy.
        for layer in job.get("tables") or []:
            d = load(layer, system(job), "database.sde/" + layer["name"])
            d.edits = 0
            state.tables[database.plain(layer["name"])] = d
        for given in job.get("rasters") or []:
            d = load_raster(given)
            d.file = given.get("file")
            inputs.append((given["name"], d, {"Value", "Count"}, 0, d.path))
        for given in job.get("clouds") or []:
            d = load_cloud(given)
            inputs.append((given["name"], d, set(), 0, d.path))
        for title, d in stand_ins(job):
            inputs.append((title, d, {f.name for f in d.fields}, len(d.rows), d.path))
        open_rasters(laid)
        dataset_of(job["params"])
        inputs = [(*i[:4], i[1].path) for i in inputs]
        sys.path.insert(0, main_folder)
        sys.meta_path.append(elsewhere)
        os.chdir(main_folder)
        connections_of(job["params"])
        sys.stdout = _Print()
        for name, value in (job.get("environments") or {}).items():
            setattr(env, name, value)
        if kept:
            kept.back()
        before_run = direct.Before({l["name"]: l["epsg"] for l in job["layers"]}) if job.get("live") else None
        if job.get("call"):
            shown, values = direct.call(job, value_of)
        elif session:
            ok = direct.lines(job["lines"])
        elif job.get("model"):
            shown, variables = model(job)
            shown = [find(v)[0] for v in shown]
        elif job.get("check") is not None:
            form = script(job, folder)
        else:
            script(job, folder)
            shown = [find(p.value)[0] for p in state.params if p.direction == "Output" and p.value is not None and not isinstance(p.value, (bool, int, float)) and known(p.value if not isinstance(p.value, arcpy.Result) else p.value[0])]
        if sys.stdout.rest.strip():
            state.say(0, sys.stdout.rest)
        changed = [d.name for d in state.tables.values() if d.edits]
        if changed:
            state.say(1, "The tool changed %s. It changed this run's copy: nothing was written to the database." % ", ".join(changed))
    except SystemExit as e:
        ok = e.code in (None, 0)
        if isinstance(e.code, str):
            state.say(2, e.code)
    except BaseException as e:
        ok = False
        state.say(2, str(e) if isinstance(e, arcpy.ExecuteError) else "%s: %s" % (type(e).__name__, e))
        if isinstance(e, OSError) and database.elsewhere(e.filename or ""):
            state.say(2, database.FAR + ".")
        if isinstance(e, FileNotFoundError) and str(e.filename).startswith(os.path.join(folder, "chosen")):
            state.say(2, "The script looks for %s there. Add that file to the box of the one you chose, and run the tool again." % os.path.basename(e.filename))
        inside = [f for f in traceback.extract_tb(e.__traceback__) if f.filename.startswith(folder)]
        at = (e.lineno, e.filename) if isinstance(e, SyntaxError) and str(e.filename).startswith(folder) else (inside[-1].lineno, inside[-1].filename) if inside else None
        if at:
            state.say(2, "Line %d of %s: %s" % (at[0], os.path.basename(at[1]), linecache.getline(at[1], at[0]).strip()))
    finally:
        sys.stdout, sys.argv = stdout, argv
        sys.path[:] = paths
        if elsewhere in sys.meta_path:
            sys.meta_path.remove(elsewhere)
        os.chdir(home)
        for n in set(sys.modules) - modules:
            if (getattr(sys.modules[n], "__file__", None) or "").startswith(folder):
                del sys.modules[n]
        linecache.clearcache()
    if job.get("check") is not None:
        return json.dumps({"ok": ok and form is not None, "messages": state.messages, "calls": [], "missing": [], "outputs": [], "files": [], "form": form}, default=str)
    said = "\n".join(t for _, t in state.messages)
    for what in state.skipped:
        if what not in said:
            state.say(1, "%s was left out: %s does not have it yet. It concerns how data is shown or connected, and changes none of it." % (what, APP))
    for what in state.missing:
        if what not in said:
            state.say(2, "%s: %s does not have this yet. The script went on without it, so its results may be incomplete." % (what, APP))
    ok = ok and not state.missing and not any(s == 2 for s, _ in state.messages)
    # What a run made before it stopped goes to the page as well, which marks it.
    try:
        results, places = declared()
    except Exception:
        results, places = [], []
    files, left = files_of(folder, before, {os.path.normpath(os.path.join(main_folder, p.replace("\\", "/"))).lower() for p in places})
    if left:
        state.say(1, "Too big to pass on: %s" % ", ".join(left[:5]))
    # A run on the project itself tells what it changed; one on copies only what it would have changed.
    changed = [] if before_run else spared(inputs)
    # A model shows what it marks for the map; a script everything it leaves in a geodatabase, and its outputs.
    # What a model writes in a folder has no such mark, and in ArcGIS it is there after the run.
    own = [d for d in state.data.values() if any(d is c for c in state.created) and not d.path.lower().startswith("scratch/" if session else ("memory/", "scratch/")) and not (job.get("model") and ok and ".gdb/" in d.path.lower())]
    for d in [*own, *shown]:
        if not any(d is o for o in outputs) and not any(d is i[1] for i in inputs) and not getattr(d, "written", None):
            outputs.append(d)
    given = []
    for d, edited in [*((d, False) for d in outputs), *((d, True) for d in changed)]:
        try:
            path = d.path.lower()
            main = edited or job.get("model") or any(d is r for r in results) or any(path.startswith(key(p).lower() + "/") for p in places)
            given.append({**dump(d, edited), "place": d.path.rpartition("/")[0].rpartition("/")[2], **({} if main else {"working": True})})
        except Exception as e:
            ok = False
            state.say(2, str(e) if isinstance(e, arcpy.ExecuteError) else "%s could not be passed on: %s" % (d.name, e))
    told = {"values": values, "changes": before_run.told(dump, crossing.tell, points.tell) if ok or session else []} if before_run else {}
    if variables:
        told["variables"] = variables
    return json.dumps({**told, "ok": ok, "messages": state.messages, "calls": state.calls, "missing": state.missing, "outputs": given, "files": files}, allow_nan=False, default=str)
