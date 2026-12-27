"""A stand-in for ArcGIS's arcpy, so toolbox scripts can run without ArcGIS.

Written from the published reference and built on Shapely and PROJ. It holds no Esri code. What it does not have stops the
script with a message that names the call, instead of a result that looks right.
"""
import contextlib as _contextlib
import glob  # noqa: F401  (scripts use arcpy.glob and arcpy.sys, which ArcGIS's arcpy imports for itself)
import math as _math
import os as _os
import sys
import sys as _sys  # noqa: F811
import types as _types

import shapely as _shapely

from . import analysis as _a, arrays as _ar, core as _c, database as _b, formats as _f, functions as _fn, heights as _h, legacy as _l, lidar as _li, management as _m, modeltools as _mt, more as _mo, openproject as _o, proximity as _p, raster as _r, rasterdata as _d, smooth as _s, spatial as _sa, surfaces as _su, topo as _tp, views as _v, weighted as _w, workspace as _ws  # noqa: F401  (each registers its tools)
from .app import APP as _APP
from .core import FieldInfo, FieldMap, FieldMappings, Result
from .data import (Array, Dataset as _Dataset, Extent, Field, Geometry, KIND as _KIND, Layer as _Layer, Multipoint, Point, PointGeometry, Polygon, Polyline, SpatialReference, lacking as _lacking,
                   matches as _matches, raw as _raw, wrap as _wrap)
from .legacy import InsertCursor as _OldInsert, SearchCursor as _OldSearch, UpdateCursor as _OldUpdate, ValueTable
from .raster import ListRasters, NumPyArrayToRaster, Raster, RasterToNumPyArray
from .state import ExecuteError, Unsupported as _Unsupported, env, state as _state

ExecuteWarning = type("ExecuteWarning", (Exception,), {})

# What a script can use besides the tools. The page reads this list.
__all__ = """
AddError AddFieldDelimiters AddIDMessage AddMessage AddReturnMessage AddWarning Array AsShape CheckExtension CheckInExtension CheckOutExtension CheckProduct ClearEnvironment
CreateScratchName CreateUniqueName Describe EnvManager ExecuteError ExecuteWarning Exists Extent Field FieldInfo FieldMap FieldMappings FromWKT Geometry GetArgumentCount GetInstallInfo GetMaxSeverity
GetMessage GetMessageCount GetMessages GetParameter GetParameterAsText GetParameterInfo GetSeverity InsertCursor ListDatasets ListEnvironments ListFeatureClasses ListFields ListIndexes ListRasters
ListTables ListTransformations ListWorkspaces Multipoint NumPyArrayToRaster Parameter ParseFieldName ParseTableName Point PointGeometry Polygon Polyline ProductInfo Raster RasterToNumPyArray RefreshActiveView RefreshCatalog RefreshTOC ResetEnvironments
ResetProgressor SearchCursor SetParameter SetParameterAsText SetParameterSymbology SetProgressor SetProgressorLabel SetProgressorPosition SpatialReference TestSchemaLock UpdateCursor ValidateFieldName ValidateTableName ValueTable env da glob sys
analysis management conversion cartography edit ddd sa lr stats mp metadata ia gp
""".split()
_DA = "Describe Editor ExtendTable FeatureClassToNumPyArray InsertCursor ListDatabaseSequences ListDomains NumPyArrayToFeatureClass NumPyArrayToTable SearchCursor TableToNumPyArray UpdateCursor Walk".split()
_EXTENSIONS = {"spatial": "sa", "3d": "ddd", "imageanalyst": "ia"}
_SUFFIX = {"3d": "ddd", **{n: n for n in "analysis management conversion cartography edit ddd sa lr stats ia server da".split()}}


def _missing(name):
    def stop(*_a, **_k):
        raise _Unsupported("arcpy." + name)
    return stop


class _Toolbox(_types.ModuleType):
    besides = ()  # what `from arcpy.sa import *` brings that is no tool

    @property
    def __all__(self):
        head = self.__name__.partition(".")[2] + "."
        return [*self.besides, *(n[len(head):] for n in _c.NAMES if n.startswith(head))]

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        box = self.__name__.partition(".")[2]
        if (box, name) == ("management", "RemoveLocks"):  # published scripts try it, and go on where ArcGIS Pro says that it has no such tool
            raise AttributeError("module 'arcpy.management' has no attribute 'RemoveLocks'")
        return _c.TOOLS.get("%s.%s" % (box, name.lower())) or _missing("%s.%s" % (box, name))


for _n in ("analysis", "management", "conversion", "cartography", "edit", "ddd", "sa", "lr", "stats", "mp", "metadata", "ia"):
    globals()[_n] = _sys.modules["arcpy." + _n] = _Toolbox("arcpy." + _n)
# Published scripts have only `from arcpy.sa import *` and go on to use arcpy, sys and math, so that brings these too.
for _n in (sa, ia):  # noqa: F821
    _n.arcpy, _n.sys, _n.math, _n.besides = _sys.modules[__name__], _sys, _math, ("arcpy", "sys", "math")


def _tool(name):
    head, _, tail = name.rpartition("_")
    box = _SUFFIX.get(tail.lower())
    return box and _c.TOOLS.get("%s.%s" % (box, head.lower())) or _missing(name)


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    if name == "mapping":  # ArcGIS Pro lacks it as well, and scripts for both find out which they are in by that
        raise AttributeError("module 'arcpy' has no attribute 'mapping'. Only ArcMap has arcpy.mapping; ArcGIS Pro has arcpy.mp.")
    return _tool(name)


# --- cursors


class _Cursor:
    def __init__(self, in_table, field_names, where_clause=None, spatial_reference=None, explode_to_points=False, sql_clause=None, datum_transformation=None, **more):
        if explode_to_points or datum_transformation or any(v for v in more.values()):
            raise _Unsupported("a cursor with " + ("explode_to_points" if explode_to_points else "datum_transformation" if datum_transformation else ", ".join(more)))
        name = "da." + type(self).__name__
        _state.calls.append(name)
        self.d, ids = _c.find(in_table)
        names = [field_names] if isinstance(field_names, str) else list(field_names)
        self.names = [f.name for f in self.d.all_fields()] if names == ["*"] else [str(n) for n in names]
        self.fields = tuple(self.names)
        for n in self.names:
            if "@" not in n and n.upper() not in ("SHAPE", "OBJECTID", "FID") and not self.d.found(n) and not any(f.name.upper() == n.upper().split(".")[-1] for f in self.d.all_fields()):
                raise RuntimeError("A column was specified that does not exist: %s" % n)
        if where_clause:
            keep = set(_Layer("", self.d).within_query(where_clause))
            ids = [i for i in ids if i in keep]
        self.sr = SpatialReference(spatial_reference) if spatial_reference else None
        before, order = sql_clause or (None, None)
        if before:
            raise _Unsupported("a cursor with " + str(before))
        if order:
            words = order.split(None, 2)
            if [w.upper() for w in words[:2]] != ["ORDER", "BY"]:
                raise _Unsupported("a cursor with " + order)
            ids = _m.ordered(self.d, ids, [(p.split() + ["ASC"])[:2] for p in words[2].split(",")])
        self.ids, self.at = ids, None
        self.walk = iter(self._rows())

    def _rows(self):
        for i in list(self.ids):
            self.at = i
            yield self._row(i)

    def _row(self, i):
        return tuple(self.d.get(i, n, self.sr) for n in self.names)

    def __iter__(self): return self
    def __next__(self): return next(self.walk)
    next = __next__
    def __enter__(self): return self
    def __exit__(self, *_): return False
    def reset(self): self.walk = iter(self._rows())

    def _put(self, i, row):
        d = self.d
        if d.view:
            raise _Unsupported("writing with a cursor to a layer with " + d.view)
        d.edits += 1
        if len(row) != len(self.names):
            raise ExecuteError("The row has %d values for %d fields." % (len(row), len(self.names)))
        for n, v in zip(self.names, row):
            k = n.upper()
            if k in ("OBJECTID", "OID@", "FID", "SHAPE_LENGTH", "SHAPE_AREA", "SHAPE@LENGTH", "SHAPE@AREA"):
                continue  # kept by the geodatabase
            if k in ("SHAPE@", "SHAPE", "SHAPE@XY", "SHAPE@WKT", "SHAPE@WKB"):
                if k in ("SHAPE", "SHAPE@XY") and d.shape != "Point":
                    if v is not None and v != d.get(i, k, self.sr):
                        raise _Unsupported("moving a %s by its middle" % d.shape.lower())
                    continue
                if k == "SHAPE@" and isinstance(v, list) and d.shape in ("Polygon", "Polyline"):
                    v = (Polygon if d.shape == "Polygon" else Polyline)(v, self.sr or d.sr)  # its corners, as numbers or points
                g = None if v is None else _shapely.from_wkt(v) if k == "SHAPE@WKT" else _shapely.from_wkb(bytes(v)) if k == "SHAPE@WKB" else _raw(v)
                sr = getattr(v, "sr", None) or self.sr
                if g is not None and not g.is_empty:
                    if _KIND[g.geom_type] not in (d.shape, "Point" if d.shape == "Multipoint" else d.shape):
                        raise ExecuteError("A %s does not fit the %s features of %s." % (_KIND[g.geom_type].lower(), d.shape.lower(), d.name))
                    if sr and sr.crs and d.sr and d.sr.crs and sr.crs != d.sr.crs:
                        g = _raw(_wrap(g, sr).projectAs(d.sr))
                d.rows[i]["SHAPE"] = None if g is None or g.is_empty else d.level(g, d.rows[i]["SHAPE"])
            elif "@" in k:
                raise _Unsupported("writing the cursor field " + n)
            else:
                d.put(i, n, v)


class SearchCursor(_Cursor):
    pass


class UpdateCursor(_Cursor):
    def _row(self, i): return list(super()._row(i))
    def updateRow(self, row): self._put(self.at, row)
    def deleteRow(self):
        if self.d.view:
            raise _Unsupported("deleting rows of a layer with " + self.d.view)
        self.d.edits += 1
        del self.d.rows[self.at]


class InsertCursor(_Cursor):
    def insertRow(self, row):
        i = self.d.add({})
        try:
            self._put(i, row)
        except BaseException:
            del self.d.rows[i]
            raise
        return i


class Editor:
    """Edits here apply at once, so there is a session to open and close but nothing to undo."""
    isEditing = False
    def __init__(self, *_, **__): pass
    def __enter__(self): return self
    def __exit__(self, *_): return False
    def startEditing(self, *_, **__): self.isEditing = True
    def startOperation(self): return None
    def stopOperation(self): return None
    def abortOperation(self): raise _Unsupported("taking back edits with da.Editor")
    undoOperation = redoOperation = abortOperation
    def stopEditing(self, save_changes=True):
        if not save_changes:
            self.abortOperation()
        self.isEditing = False


def _inside(top):
    """The path of a workspace as the datasets in it start with."""
    return _c.key(top).lower().rstrip("/") + "/"


def Walk(top, topdown=True, onerror=None, followlinks=False, datatype=None, type=None):
    shapes = {str(t).upper() for t in (type if isinstance(type, (list, tuple)) else [type]) if t and str(t).upper() not in ("ANY", "ALL")}
    if not shapes <= {"POINT", "MULTIPOINT", "POLYLINE", "POLYGON"} or datatype and str(datatype).upper() not in ("ANY", "FEATURECLASS", "TABLE", "RASTERDATASET"):
        raise _Unsupported("da.Walk for " + str(type if shapes else datatype))
    head, kind, places = _inside(top), str(datatype or "ANY").upper(), {}
    for k, d in _state.data.items():
        of = "RASTERDATASET" if getattr(d, "raster", False) else "FEATURECLASS" if d.shape else "TABLE"
        if k.startswith(head) and kind in ("ANY", of) and (not shapes or of == "FEATURECLASS" and str(d.shape).upper() in shapes):
            places.setdefault(d.path[len(head):].rpartition("/")[0], []).append(d.name)
    # Feature datasets and folders are places of their own, also when they are empty.
    seen = {p.lower() for p in places}
    below = [p for p in places if p] + [k[len(head):] for k in _state.places if k.startswith(head) and k[len(head):] not in seen]
    out = [(str(top), sorted({p.split("/")[0] for p in below}), places.get("", [])), *(("%s/%s" % (str(top).rstrip("/"), p), [], places.get(p, [])) for p in sorted(below))]
    yield from out if topdown else reversed(out)


from .arrays import ExtendTable, FeatureClassToNumPyArray, NumPyArrayToFeatureClass, NumPyArrayToTable, TableToNumPyArray  # noqa: E402,F401


def ListDomains(workspace=None): return []  # layers here carry no domains
def ListDatabaseSequences(workspace=None): return []


def _told(d):
    """What `da.Describe` gives: a dictionary of the same properties, with the fields and anything inside it as they are."""
    out = {}
    for name in {*dir(d), *(d.OF_RASTER if isinstance(d, _RasterDescription) else ())}:
        if name.startswith("_") or name in ("MORE", "OF_RASTER", "layer", "dataElement", "featureClass", "table"):
            continue
        value = getattr(d, name)
        if not callable(value):
            out[name] = [_told(v) if isinstance(v, (_Description, _RasterDescription)) and v is not d else v for v in value if v is not d] if name == "children" else value
    if out.get("FIDSet") is not None:
        out["FIDSet"] = [int(i) for i in out["FIDSet"].split(";") if i.strip()] or None
    return out


da = _types.ModuleType("arcpy.da")
da.__dict__.update({n: globals()[n] for n in _DA if n != "Describe"}, Describe=lambda value, datatype=None: _told(Describe(value, datatype)), __all__=_DA, __getattr__=lambda name: _missing("da." + name))
for _n in _DA:
    globals().pop(_n, None)
SearchCursor, UpdateCursor, InsertCursor = _OldSearch, _OldUpdate, _OldInsert  # arcpy's own work another way
_sys.modules["arcpy.da"] = da
_sys.modules["arcpy.env"] = env
gp = _l.Geoprocessor()


class EnvManager(_contextlib.ContextDecorator):
    def __init__(self, **kw): self.new = kw
    def reset(self): self.__exit__()
    def __enter__(self):
        self.old = {k: getattr(env, k) for k in self.new}
        for k, v in self.new.items():
            setattr(env, k, v)
        return self
    def __exit__(self, *_):
        for k, v in self.old.items():
            setattr(env, k, v)


def ListTransformations(from_sr, to_sr, extent=None, vertical=None):
    """Esri's names of datum transformations are not known here."""
    a, b = SpatialReference(from_sr).crs, SpatialReference(to_sr).crs
    if a and b and a.geodetic_crs.datum != b.geodetic_crs.datum:
        _r.note("No named datum transformation is given for %s to %s; PROJ's default is used. NAD83 and WGS84 can differ by 1 to 2 m." % (a.name, b.name))
    return []


# --- describing


class _Described:
    """Scripts write the properties of Describe in any case: `Describe(x).SpatialReference`."""

    def __getattr__(self, name):
        same = None if name.startswith("_") else next((n for n in (*vars(self), *dir(type(self)), *self.MORE) if n.lower() == name.lower() and n != name), None)
        return getattr(self, same) if same else _lacking("Describe", name)
    MORE = ()


class _Description(_Described):
    def __init__(self, item):
        d, ids = _c.find(item)
        layer = _c.layer_of(item)
        shown = d.shape and not (layer and layer.table)
        # A layer's own name is `nameString`; `name` is that of its data, as the tools name fields after it.
        self.name, self.nameString = d.name, layer.name if layer else d.name
        self.baseName = d.name.rsplit(".", 1)[0]
        self.file, self.extension = d.name, ""
        self.path, self.catalogPath = d.path.rpartition("/")[0], d.path
        self.dataType = ("FeatureLayer" if shown else "TableView") if layer else ("FeatureClass" if d.shape else "Table")
        self.datasetType, self.hasOID, self.OIDFieldName = "FeatureClass" if d.shape else "Table", True, "OBJECTID"
        self.fields, self.isVersioned, self.hasGlobalID, self.globalIDFieldName, self.children, self.attributeRules = d.all_fields(), False, False, "", [], []
        if d.flat:
            self.OIDFieldName, self.dataType, self.extension = "FID", "ShapeFile" if d.shape else "DbaseTable", d.name[-3:]
        self.whereClause = layer.clause if layer else ""
        self.FIDSet = "; ".join(map(str, sorted(layer.selected))) if layer and layer.selected is not None else ""
        self.dataElement = self.featureClass = self.table = self
        if layer:
            self.layer = layer
            self.fieldInfo = FieldInfo.of(self.fields)
        if d.shape:
            self.featureType, self.shapeType, self.shapeFieldName, self.hasZ, self.hasM, self.hasSpatialIndex = "Simple", d.shape, "Shape", d.hasZ, d.hasM, True
            self.lengthFieldName, self.areaFieldName = "Shape_Length" if d.shape in ("Polyline", "Polygon") else "", "Shape_Area" if d.shape == "Polygon" else ""
            self.spatialReference = d.sr or SpatialReference()
            shapes = [d.rows[i]["SHAPE"] for i in d.rows if d.rows[i]["SHAPE"] is not None]
            self.extent = Extent(*(map(float, _shapely.total_bounds(shapes)) if shapes else (float("nan"),) * 4), d.sr)


class _Place(_Described):
    def __init__(self, path):
        text = str(path).replace("\\", "/").rstrip("/")
        self.path, _, self.name = text.rpartition("/")
        self.baseName, self.file, self.catalogPath, self.children = self.name.rsplit(".", 1)[0], self.name, str(path), []
        sr = _state.places.get(_c.key(path).lower())
        self.dataType = "FeatureDataset" if sr else "Workspace" if self.name.lower().endswith((".gdb", ".sde")) or self.name.lower() in ("memory", "in_memory") else "Folder"
        self.workspaceType, self.workspaceFactoryProgID = "LocalDatabase" if self.dataType == "Workspace" else "FileSystem", ""
        self.extension = self.name.rpartition(".")[2] if "." in self.name and self.dataType != "FeatureDataset" else ""
        if sr:
            head = _inside(path)
            self.spatialReference, self.datasetType = sr, "FeatureDataset"
            self.children = [_Description(d) for k, d in _state.data.items() if k.startswith(head)]


def _is_place(item):
    k = _c.key(item).lower()
    if k.endswith(".sde") and _b.connected():
        return True  # the project's layers stand in for its tables
    return k in _state.places or str(item).replace("\\", "/").rstrip("/").lower() in _state.places


class _RasterDescription(_Described):
    """A raster and its one band."""
    dataType = property(lambda s: "RasterLayer" if s._layer else "RasterDataset")
    datasetType, extension, sensorType, permanent = "RasterDataset", "", "", True
    OF_RASTER = ("extent", "spatialReference", "meanCellWidth", "meanCellHeight", "height", "width", "pixelType", "isInteger", "noDataValue", "bandCount", "format", "compressionType")
    MORE = ("fields", "hasOID", "OIDFieldName", *OF_RASTER)

    def __init__(self, item):
        self._r, self._layer = _r.ras(item), _c.layer_of(item)
        self.name, self.nameString = self._r.name, self._layer.name if self._layer else self._r.name
        self.path, self.catalogPath, self.file = self._r.path.rpartition("/")[0], self._r.path, self._r.name
        self.baseName, self.children, self.dataElement = self._r.name.rsplit(".", 1)[0], [self], self

    def __getattr__(self, name):
        if name in ("fields", "hasOID", "OIDFieldName"):
            whole = self._r.isInteger
            return self._r.all_fields() if name == "fields" else whole if name == "hasOID" else "OBJECTID" if whole else ""
        if name in self.OF_RASTER:
            return getattr(self._r, name)
        return super().__getattr__(name)


def Describe(value, datatype=None):
    if isinstance(value, str) and not _c.known(value) and _is_place(value):
        return _Place(value)
    if isinstance(value, Geometry):
        return value
    return _RasterDescription(value) if _r.is_raster(value) else _Description(value)


def Exists(dataset, datatype=None):
    if isinstance(dataset, (_Layer, _Dataset)):
        return True
    return bool(str(dataset).strip()) and (_c.known(dataset) or _is_place(dataset))


def ListFields(dataset, wild_card=None, field_type=None):
    return [f for f in _c.find(dataset)[0].all_fields() if _matches(f.name, wild_card) and (not field_type or str(field_type).upper() in ("ALL", f.type.upper()))]


def _listed(features, wild_card):
    if not env.workspace:
        return []
    head = _inside(env.workspace)
    return [d for k, d in _state.data.items() if k.startswith(head) and "/" not in k[len(head):] and bool(d.shape) == features and not getattr(d, "raster", False) and _matches(d.name, wild_card)]


def ListFeatureClasses(wild_card=None, feature_type=None, feature_dataset=None):
    kind = {"LINE": "POLYLINE", "ALL": "", "NONE": ""}.get(str(feature_type).upper(), str(feature_type or "").upper())
    with EnvManager(workspace="%s/%s" % (env.workspace, feature_dataset) if feature_dataset else env.workspace):
        return [d.name for d in _listed(True, wild_card) if kind in ("", d.shape.upper())]


def ListTables(wild_card=None, table_type=None): return [d.name for d in _listed(False, wild_card)]
def ListIndexes(dataset, wild_card=None): return []


def ListWorkspaces(wild_card=None, workspace_type="All"):
    """The geodatabases and folders in the workspace, by their paths."""
    kind = str(workspace_type or "All").upper()
    if kind not in ("ALL", "FILEGDB", "FOLDER"):
        return []
    head = str(env.workspace or "").replace("\\", "/").rstrip("/") + "/"
    found = [k for k, sr in _state.places.items() if sr is None and k.startswith(head.lower()) and "/" not in k[len(head):]]
    return [head + k[len(head):] for k in found if kind in ("ALL", "FILEGDB" if k.endswith(".gdb") else "FOLDER") and _matches(k[len(head):], wild_card)]


def TestSchemaLock(dataset):
    """Nobody else has a run's data open."""
    return Exists(dataset)


def ListEnvironments(wild_card=None): return [k for k in env.__dict__ if _matches(k, wild_card)]


def ListDatasets(wild_card=None, feature_type=None):
    if str(feature_type or "ALL").upper() not in ("ALL", "FEATURE"):
        return []
    head = _inside(env.workspace) if env.workspace else None
    return [k[len(head):] for k, sr in _state.places.items() if head and sr and k.startswith(head) and _matches(k[len(head):], wild_card)]


# --- names


def AddFieldDelimiters(datasource, field): return str(field)
def ParseTableName(name, workspace=None): return "(null), (null), " + str(name)
def ParseFieldName(name, workspace=None): return "(null), (null), (null), " + str(name)


def ValidateTableName(name, workspace=None):
    out = _c.re.sub(r"\W", "_", str(name), flags=_c.re.A)
    return "T" + out if out[:1].isdigit() or out[:1] == "_" else out


def ValidateFieldName(name, workspace=None):
    out = _c.re.sub(r"\W", "_", str(name), flags=_c.re.A)
    return "F" + out if out[:1].isdigit() or out[:1] == "_" else out


def CreateUniqueName(base_name, workspace=None):
    head, n = "%s/" % (workspace or env.workspace) if workspace or env.workspace else "", 0
    while Exists(head + str(base_name) + (str(n) if n else "")):
        n += 1
    return head + str(base_name) + (str(n) if n else "")


def CreateScratchName(prefix="", suffix="", data_type="", workspace=None):
    n = 0
    while Exists("%s/%s%d%s" % (workspace or env.scratchGDB, prefix or "xx", n, suffix or "")):
        n += 1
    return "%s/%s%d%s" % (workspace or env.scratchGDB, prefix or "xx", n, suffix or "")


def AsShape(geojson_struct, esri_json=False):
    if esri_json:
        raise _Unsupported("AsShape with Esri JSON")
    from shapely.geometry import shape
    return _wrap(_shapely.force_2d(shape(geojson_struct)), SpatialReference(4326))


def FromWKT(wkt_string, spatial_reference=None):
    return _wrap(_shapely.force_2d(_shapely.from_wkt(wkt_string)), spatial_reference and SpatialReference(spatial_reference))


# --- messages, settings and parameters


def AddMessage(message): _state.say(0, message)
def AddWarning(message): _state.say(1, message)
def AddError(message): _state.say(2, message)
def AddReturnMessage(index): return None
def AddIDMessage(message_type, message_ID, add_argument1=None, add_argument2=None):
    kind = str(message_type).upper()
    _state.say({"ERROR": 2, "WARNING": 1}.get(kind, 0), " ".join(str(v) for v in (kind, "%06d" % int(message_ID), add_argument1, add_argument2) if v is not None))
def GetMessages(severity=None): return "\n".join(t for s, t in _state.messages if severity is None or s == severity)
def GetMessage(index): return _state.messages[index][1]
def GetSeverity(index): return _state.messages[index][0]
def GetMessageCount(): return len(_state.messages)
def GetMaxSeverity(): return max([s for s, _ in _state.messages] or [0])


def CheckExtension(extension_code):
    box = _EXTENSIONS.get(str(extension_code).lower())
    return "Available" if box and any(n.startswith(box + ".") for n in _c.TOOLS) else "NotLicensed"


def CheckOutExtension(extension_code):
    return "CheckedOut" if CheckExtension(extension_code) == "Available" else "NotLicensed"


def CheckInExtension(extension_code): return "CheckedIn"
def CheckProduct(product_code): return "AlreadyInitialized" if str(product_code).lower() == "arcinfo" else "Available"
def ProductInfo(): return "ArcInfo"
def GetInstallInfo(install_name=None): return {**dict.fromkeys(("BuildNumber", "InstallDate", "InstallTime", "InstallType", "SPBuild", "SPNumber", "SourceDir"), "N/A"), "InstallDir": _os.getcwd(), "Version": "3.4", "ProductName": "ArcGISPro", "LicenseLevel": "Advanced", "LicenseType": "Single Use", "Installer": _APP}
def ClearEnvironment(environment_name): setattr(env, environment_name, None)
def ResetEnvironments(): env.reset()
def RefreshActiveView(*_): return None
RefreshTOC = RefreshCatalog = ResetProgressor = RefreshActiveView
def SetProgressor(type, message=None, min_range=0, max_range=100, step_value=1): _state.progress(message) if message else None
def SetProgressorLabel(label): _state.progress(label)
def SetProgressorPosition(position=None): return None


class _Filter:
    def __init__(self): self.type, self.list = "ValueList", []


class Parameter:
    def __init__(self, name=None, displayName=None, direction="Input", datatype=None, parameterType="Required", enabled=True, category=None, symbology=None, multiValue=False):
        self.name, self.displayName, self.direction, self.datatype, self.parameterType = name, displayName, direction, datatype, parameterType
        self.enabled, self.category, self.symbology, self.multiValue = enabled, category, symbology, multiValue
        self.value, self.filter, self.filters, self.altered, self.hasBeenValidated = None, _Filter(), [_Filter() for _ in range(9)], False, True
        self.parameterDependencies, self.schema, self.message, self.columns, self.controlCLSID, self._severity = [], _types.SimpleNamespace(clone=False), "", None, None, 0

    @property
    def valueAsText(self):
        v = self.value
        if v is None or v == "": return None
        if isinstance(v, bool): return "true" if v else "false"
        if isinstance(v, ValueTable): return v.exportToString()
        if isinstance(v, (list, tuple)) and any(isinstance(x, (list, tuple)) for x in v): return ";".join(ValueTable.getRow(v, i) for i in range(len(v)))
        if isinstance(v, (list, tuple)): return ";".join("'%s'" % x if " " in str(x) or ";" in str(x) else str(x) for x in v)
        # A Double of 100 reads "100", as ArcGIS writes it, which scripts give to int().
        return str(int(v)) if isinstance(v, float) and v.is_integer() and abs(v) < 1e15 else str(v)

    values = property(lambda s: list(s.value) if isinstance(s.value, list) else s.value if s.value is None else [s.value], lambda s, v: setattr(s, "value", v))
    def hasError(self): return self._severity == 2
    def hasWarning(self): return self._severity == 1
    def isInputValueDerived(self): return False
    def setErrorMessage(self, message): self.message, self._severity = str(message), 2
    def setWarningMessage(self, message): self.message, self._severity = str(message), 1
    def clearMessage(self): self.message, self._severity = "", 0

    def setIDMessage(self, message_type, message_ID, add_argument1=None, add_argument2=None):
        kind = str(message_type).upper()
        text = " ".join(str(v) for v in (kind, "%06d" % int(message_ID), add_argument1, add_argument2) if v is not None)
        self.setErrorMessage(text) if kind == "ERROR" else self.setWarningMessage(text)


def GetParameterInfo(tool_name=None):
    if tool_name:
        raise _Unsupported("GetParameterInfo of another tool")
    return _state.params


def _parameter(index, how):
    if index < len(_state.params):
        return _state.params[index]
    # As in ArcGIS Pro. A script without any parameters is one that runs by itself, where nothing is no error.
    if _state.params:
        raise RuntimeError("Object: Error in getting parameter%s. The script asks for parameter %d, and the tool has %d, counted from 0." % (how, index, len(_state.params)))


def GetParameter(index): return getattr(_parameter(index, ""), "value", None)
def GetParameterAsText(index): return getattr(_parameter(index, " as text"), "valueAsText", None) or ""
def GetArgumentCount(): return len(_state.params)
def SetParameter(index, value):
    if index < len(_state.params):
        _state.params[index].value = value
SetParameterAsText = SetParameter
def SetParameterSymbology(index, symbology): _state.say(1, "SetParameterSymbology was skipped: a run has no map to colour.")


class Messages:
    """What a tool of a Python toolbox gets as `messages`."""
    addMessage = AddMessage = staticmethod(AddMessage)
    addWarningMessage = AddWarningMessage = staticmethod(AddWarning)
    addErrorMessage = AddErrorMessage = staticmethod(AddError)
    addIDMessage = AddIDMessage = staticmethod(AddIDMessage)
    addGPMessages = AddGPMessages = staticmethod(lambda: None)
    setProgressor = SetProgressor = staticmethod(SetProgressor)
    setProgressorLabel = SetProgressorLabel = staticmethod(SetProgressorLabel)
    setProgressorPosition = SetProgressorPosition = staticmethod(SetProgressorPosition)
    def GetMessages(self, severity=None): return GetMessages(severity)
