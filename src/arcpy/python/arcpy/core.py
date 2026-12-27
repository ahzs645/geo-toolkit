"""How a tool is registered, and what the tools share: looking data up, making outputs, field names and field maps."""
import functools
import inspect
import re

import numpy as np
import shapely

from .data import Dataset, Extent, Field, Geometry, Layer, SpatialReference, _to, wrap
from . import database
from .parts import touching
from .state import ExecuteError, Unsupported, env, state

TOOLS = {}
NAMES = []  # the same as they are written, for `from arcpy.sa import *`


def tool(*names, fixed=None):
    """Registers a tool under its toolbox and name, as "analysis.Buffer". The page reads these names from this source to
    say what a script needs, so write them out.

    The function lists every parameter of the published tool, by the published name. `fixed` holds the ones that work only
    with their default, or with the other values given: a tool stops at anything else rather than leave it out unsaid.
    """
    fixed = {k: tuple(str(v).upper() for v in values) for k, values in (fixed or {}).items()}

    def keep(f):
        signature = inspect.signature(f)
        # A name that Python keeps for itself has a "_" after it here: from_.
        by_name = {p.lower().rstrip("_"): p for p in signature.parameters}

        def runner(name):
            @functools.wraps(f)
            def run(*args, **kw):
                for k in list(kw):
                    if k.lower() not in by_name:
                        raise Unsupported("the parameter %s of %s" % (k, name))
                    kw[by_name[k.lower()]] = kw.pop(k)
                try:
                    given = signature.bind(*args, **kw)
                except TypeError as e:
                    raise ExecuteError("%s: %s" % (name, e)) from None
                for k, v in list(given.arguments.items()):
                    # What a tool gave stands for its first output. A number, such as a raster's mean, comes as one.
                    if isinstance(v, Result) and re.fullmatch(r"-?[\d.]+(e[+-]?\d+)?", str(v), re.I):
                        v = given.arguments[k] = str(v)
                    default = signature.parameters[k].default
                    # None, "" and "#" all mean: leave this at its default.
                    if k == "out_path" and isinstance(v, str) and not v:
                        given.arguments[k] = "."  # the folder of the project, as os.path.dirname("project.gdb") gives it
                    elif v is None or isinstance(v, str) and v in ("", "#"):
                        if default is inspect.Parameter.empty:
                            raise ExecuteError("ERROR 000735: %s: %s needs a value" % (name, k))
                        del given.arguments[k]
                    elif k in fixed and (str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)).upper() not in (str(default).upper(), *fixed[k]):
                        raise Unsupported("%s with %s = %s" % (name, k, v))
                # An empty Geometry() for the output asks for the shapes themselves, in a list.
                asked = next((k for k, v in given.arguments.items() if isinstance(v, Geometry) and v.shape is None), None)
                if asked:
                    given.arguments[asked] = "memory/geometry_%d" % id(given)
                given.apply_defaults()
                outer = state.depth == 0
                if outer:
                    env.check()
                    state.pending, state.windowed = [], False
                    state.calls.append(name)
                state.depth += 1
                try:
                    out = f(*given.args, **given.kwargs)
                    if outer:
                        settle()
                        if extent_set() and not state.windowed and any(d.shape and d.rows for d in state.pending):
                            raise Unsupported("the setting arcpy.env.extent for " + name)
                    if asked:
                        d = state.data.pop(key(given.arguments[asked]).lower())
                        state.created[:] = [one for one in state.created if one is not d]
                        return [wrap(row["SHAPE"], d.sr) for row in d.rows.values()]
                    return out
                finally:
                    state.depth -= 1
            return run

        for n in names:
            TOOLS[n.lower()] = runner(n)
            NAMES.append(n)
        return TOOLS[names[0].lower()]
    return keep


SKIPPED = set()


def skipped(name, why):
    """Registers a tool that only draws or files away a layer. It does nothing but say so and hand the layer on. The page
    reads these names from this source."""
    def keep(f):
        @functools.wraps(f)
        def run(*args, **kw):
            state.calls.append(name)
            state.say(1, "%s was skipped: %s" % (name, why))
            return Result(next(iter([*args, *kw.values()]), None))
        TOOLS[name.lower()] = run
        SKIPPED.add(name.lower())
        return run
    return keep


def offer(name, thing):
    """A class or a plain function that belongs to a toolbox, such as "sa.Raster"."""
    TOOLS[name.lower()] = thing
    NAMES.append(name)


def settle():
    """Outputs take arcpy.env.outputCoordinateSystem."""
    want = env.outputCoordinateSystem
    if not want:
        return
    sr = SpatialReference(want)
    for d in state.pending:
        if not getattr(d, "shape", None) or d.fixed or d.sr and d.sr.crs == sr.crs:
            continue
        for row in d.rows.values():
            if row["SHAPE"] is not None and d.sr and d.sr.crs:
                row["SHAPE"] = _to(row["SHAPE"], d.sr, sr.crs)
        d.sr = sr


def extent_set():
    return env.extent is not None and str(env.extent).upper() not in ("", "DEFAULT", "MAXOF")


def working(sr):
    """The coordinate system a tool works in: the one its output is to have, when the setting asks for one."""
    return SpatialReference(env.outputCoordinateSystem) if env.outputCoordinateSystem and sr and sr.crs else sr


def windowed(groups, sr, sources):
    """The shapes the processing extent lets through, whole: features outside it are left out, none are cut."""
    state.windowed = True
    e = env.extent
    if not extent_set():
        return groups
    if isinstance(e, str) and re.fullmatch(r"\s*-?[\d.eE+-]+(\s*,\s*-?[\d.eE+-]+){3}\s*", e):
        e = e.replace(",", " ")
    if str(e).upper() == "MINOF":
        if len(groups) == 1:
            return groups
        # The extent of a whole layer counts, not that of its selection.
        every = [list(shapes(d, list(d.rows), sr).values()) for d in sources]
        window = shapely.intersection_all([shapely.box(*shapely.total_bounds(g)) for g in every]) if all(every) else shapely.Point()
    elif isinstance(e, str) and (m := re.fullmatch(r"\s*((?:-?[\d.eE+-]+\s+){3}-?[\d.eE+-]+)(?:\s+NaN)*(?:\s+(\w+\[.*))?\s*", e, re.S)):
        window = shapely.box(*map(float, m[1].split()))
        # ArcGIS Pro writes the coordinate system of the numbers after them.
        if m[2] and sr and sr.crs:
            window = _to(shapely.segmentize(window, max(window.bounds[2] - window.bounds[0], window.bounds[3] - window.bounds[1]) / 16 or 1), SpatialReference(m[2]), sr.crs)
    elif isinstance(e, Extent):
        window = shapely.box(e.XMin, e.YMin, e.XMax, e.YMax)
        if e.spatialReference and e.spatialReference.crs and sr and sr.crs:
            window = _to(window, e.spatialReference, sr.crs)
    else:
        d, ids = find(e)
        # That of a raster is the rectangle it covers.
        g = [_to(shapely.box(*d.frame.box), d.sr, sr.crs) if d.sr and d.sr.crs and sr and sr.crs else shapely.box(*d.frame.box)] if getattr(d, "raster", False) else list(shapes(d, ids, sr).values())
        window = shapely.box(*shapely.total_bounds(g)) if g else shapely.Point()
    return [{i: s for i, s in g.items() if s.intersects(window)} for g in groups]


def inside(d, ids, sr=None):
    """The shapes of one input that the processing extent lets through."""
    return windowed([shapes(d, ids, sr)], sr or d.sr, [d])[0]


class Result:
    status, maxSeverity = 4, 0

    def __init__(self, *outputs):
        self.outputs = outputs

    def getOutput(self, i): return str(self.outputs[i])
    def __getitem__(self, i): return self.outputs[i]
    def __str__(self): return str(self.outputs[0])
    def __repr__(self): return "<Result %r>" % str(self.outputs[0])
    outputCount = property(lambda s: len(s.outputs))
    def getMessages(self, *_): return ""


# --- arguments


def choice(value, *names):
    """One of the published keywords, by its first spelling. Each name is a keyword or a tuple of its spellings."""
    text = str(value).upper()
    for n in names:
        if text in (n if isinstance(n, tuple) else (n,)):
            return n[0] if isinstance(n, tuple) else n
    raise ExecuteError("ERROR 000800: %s is not one of %s" % (value, " | ".join(n[0] if isinstance(n, tuple) else n for n in names)))


def flag(value, yes, no):
    """A check box: true or false, or the keywords for them."""
    return choice(value, (yes, "TRUE"), (no, "FALSE")) == yes


def pieces(text, sep=";"):
    """The parts of a multiple value, leaving separators inside quotes alone."""
    out, now, quote = [], "", None
    for c in text:
        if quote:
            quote = None if c == quote else quote
        elif c in "'\"":
            quote = c
        elif c == sep:
            out.append(now)
            now = ""
            continue
        now += c
    return [p.strip() for p in [*out, now] if p.strip()]


def listed(item):
    """Several inputs: a list, or text joined with semicolons."""
    if isinstance(item, str):
        return [p.strip("'\"") for p in pieces(item)]
    return list(item) if isinstance(item, (list, tuple)) else [item]


def table_of(item, width):
    """A value table: rows of `width` values, from lists or from text such as "POP SUM;AREA MEAN"."""
    rows = [pieces(r, " ") if isinstance(r, str) else list(r) if isinstance(r, (list, tuple)) else [r] for r in (pieces(item) if isinstance(item, str) else item if isinstance(item, (list, tuple)) else [item])]
    if any(len(r) > width for r in rows):
        raise ExecuteError("Cannot read the value table %s" % item)
    return [[v.strip("'\"") if isinstance(v, str) else v for v in r] + [None] * (width - len(r)) for r in rows]


def names_of(item):
    return [str(getattr(n, "name", n)) for n in listed(item)] if item else []


def layers_of(item):
    """The inputs of an overlay. ArcGIS lets each carry a rank for snapping within the tolerance; there is none here."""
    out = []
    for i in item if isinstance(item, (list, tuple)) else pieces(item) if isinstance(item, str) else [item]:
        if isinstance(i, (list, tuple)):
            i = i[0]
        elif isinstance(i, str):
            whole = i.strip("'\"")
            i = whole if known(whole) or not re.search(r"\s\d+$|\s#$", i) else i.rsplit(None, 1)[0].strip("'\"")
        out.append(i)
    return out


# --- looking things up


def key(path):
    path = str(path).replace("\\", "/").strip("'\"")
    head = path.split("/")[0].lower()
    space = str(env.workspace or "").replace("\\", "/")
    # A bare name is in the workspace, unless it is a geodatabase or the workspace itself.
    if "/" not in path and head not in ("in_memory", "memory", space.lower()) and not head.endswith(".gdb") and space:
        path = space + "/" + path
    path = re.sub("/+", "/", path).rstrip("/")
    return "memory" + path[9:] if re.match(r"in_memory(/|$)", path, re.I) else path


def raster_named(item):
    """The project's raster that takes the place of one a script opens by a path on its author's computer or server."""
    text = str(item).replace("\\", "/")
    if not re.match(r"/|[A-Za-z]:/", text):
        return None
    name = re.sub(r"(?i)\.(asc|tiff?|img|bil|dem|flt|jp2|png|jpe?g)$", "", text.rstrip("/").split("/")[-1])
    here = [l for l in state.layers.values() if l.listed and getattr(l.data, "raster", False)]
    # By the name of the file it came from, then by the name it has in the project.
    d = next((l.data for called in (lambda l: l.data.file or "", lambda l: l.name) for l in here if database.plain(called(l)) == database.plain(name)), None)
    if d is not None:
        said = "The project’s raster %s takes the place of the one the script opens by a path outside the project." % name
        if all(said != t for _, t in state.messages):
            state.say(1, said)
    return d


def known(item):
    return str(item).lower() in state.layers or key(item).lower() in state.data or database.look(key(item)) is not None or raster_named(item) is not None


def as_layer(item):
    """The layer itself, or a new one for a path, as the selection tools give."""
    layer = layer_of(item)
    if layer:
        return layer
    d, _ = find(item)
    return state.layer(Layer(d.name + "_Layer", d))


def layer_of(item):
    """The layer an argument names, or None for a dataset."""
    if isinstance(item, Result):
        item = item[0]
    return item if isinstance(item, Layer) else state.layers.get(str(item).lower()) if isinstance(item, str) else None


def find(item):
    """(dataset, ids) of a path, a layer or its name. A layer gives only its selected rows."""
    layer = layer_of(item)
    if layer:
        return layer.data, layer.ids()
    if isinstance(item, Result):
        item = item[0]
    if getattr(type(item), "raster", False):
        item = state.data.get(item.path.lower(), item)  # Raster("dem") stands for the dataset, whose table a tool may change
    if isinstance(item, Dataset):
        return item, list(item.rows)
    if isinstance(item, Geometry):
        item = [item]
    if isinstance(item, (list, tuple)) and item and isinstance(item[0], Geometry):
        d = Dataset("memory/geometry", item[0].type.capitalize(), item[0].sr)
        for g in item:
            d.add({}, g.shape)
        return d, list(d.rows)
    d = state.data.get(key(item).lower()) or database.look(key(item)) or raster_named(item)
    if not d:
        raise ExecuteError("ERROR 000732: %s does not exist or is not supported%s" % (item, database.hint(item)))
    return d, list(d.rows)


def edit(item, through=False):
    """The same for a tool that changes its input in place. `through`: it can also do so on a layer with a join."""
    d, ids = find(item)
    if d.view and not through:
        raise Unsupported("changing a layer with " + d.view)
    d.edits += 1
    return d, ids


def shapes(d, ids, sr=None):
    """Geometry by row, in the asked coordinate system."""
    out = {i: d.rows[i]["SHAPE"] for i in ids if d.rows[i]["SHAPE"] is not None}
    if sr and sr.crs and d.sr and d.sr.crs and d.sr.crs != sr.crs:
        out = dict(zip(out, _to(np.array(list(out.values()), object), d.sr, sr.crs)))
    return out


def new(path, shape=None, sr=None, fields=()):
    k = key(path)
    if k.lower() in state.data and not env.overwriteOutput:
        raise ExecuteError("ERROR 000725: Output %s already exists" % path)
    if any("." in f.name for f in fields):
        raise Unsupported("this tool on a layer with a join")
    d, old = Dataset(k, shape, sr, fields), state.data.get(k.lower())
    state.data[k.lower()] = d
    # A layer of the data this replaces shows the new, as it goes by the path.
    for layer in state.layers.values() if old else ():
        if layer.data is old:
            layer.data, layer.selected = d, None
    state.made(d)
    return d


def kept(d):
    """The fields a copy of these rows gets."""
    names = d.copied()
    return [f.copy(names[f.name]) for f in d.fields]


def several(items, folder, ending=""):
    """Each input with its output, named after the layer or the data. A number tells apart what would have the same name."""
    used = set()
    for item in items:
        layer = layer_of(item)
        base = re.sub(r"\W", "_", re.sub(r"(?i)\.(shp|dbf)$", "", layer.name if layer else find(item)[0].name), flags=re.A)
        name, n = base, 0
        while (path := "%s/%s%s" % (folder, name, ending)).lower() in used or key(path).lower() in state.data:
            n += 1
            name = "%s_%d" % (base, n)
        used.add(path.lower())
        yield item, path


def values(d, oid, names):
    return {to: (oid if name == "OID@" else d.rows[oid][name]) for name, to in names.items()}


def merged(sources, fids=False):
    """The fields of several inputs side by side; a repeated name gets _1, _12, _123 as ArcGIS gives it."""
    used, fields, maps = {"OBJECTID", "SHAPE", "SHAPE_LENGTH", "SHAPE_AREA"}, [], []

    def free(name):
        out, n = name, 1
        while out.upper() in used:
            out = name + "_" + "".join(str(i) for i in range(1, n + 1))
            n += 1
        used.add(out.upper())
        return out
    for d in sources:
        m = {}
        if fids:
            m["OID@"] = free("FID_" + re.sub(r"\W", "_", re.sub(r"(?i)\.shp$", "", d.name).split(".")[-1], flags=re.A))
            fields.append(Field(m["OID@"], "Integer"))
        for f in d.fields:
            m[f.name] = free(d.copied()[f.name])
            fields.append(f.copy(m[f.name]))
        maps.append(m)
    return fields, maps


# --- statistics, for tables of them and for field maps


def _mean(v): return sum(v) / len(v)
def _variance(v): return sum((x - _mean(v)) ** 2 for x in v) / (len(v) - 1) if len(v) > 1 else 0.0


STATS = {
    "SUM": sum, "MEAN": _mean, "MIN": min, "MAX": max, "RANGE": lambda v: max(v) - min(v), "COUNT": len, "FIRST": lambda v: v[0], "LAST": lambda v: v[-1], "UNIQUE": lambda v: len(set(v)),
    "MEDIAN": lambda v: (sorted(v)[(len(v) - 1) // 2] + sorted(v)[len(v) // 2]) / 2, "VARIANCE": _variance, "STD": lambda v: _variance(v) ** 0.5,
    "MODE": lambda v: min(set(v), key=lambda x: (-v.count(x), x)), "CONCATENATE": None,
}
KEEPS_TYPE = ("FIRST", "LAST", "MIN", "MAX", "MODE")
NUMBERS_ONLY = ("SUM", "MEAN", "RANGE", "MEDIAN", "STD", "VARIANCE")


def statistic(how, found, separator=""):
    """One statistic of the values that are not null."""
    v = [x for x in found if x is not None]
    if not v:
        return 0 if how in ("COUNT", "UNIQUE") else None
    return separator.join(str(x) for x in v) if how == "CONCATENATE" else STATS[how](v)


class FieldInfo:
    """Which fields a layer shows, and under what names."""

    def __init__(self):
        self.rows = []

    @classmethod
    def of(cls, fields):
        out = cls()
        out.rows = [[f.name, f.name, "VISIBLE", "NONE"] for f in fields]
        return out

    @classmethod
    def read(cls, text):
        out = cls()
        out.rows = [[str(v) for v in r] for r in table_of(text, 4)]
        if any("None" in r for r in out.rows):
            raise Unsupported("the field info %s" % str(text)[:60])
        return out

    count = property(lambda s: len(s.rows))
    def addField(self, field_name, new_field_name, visible, split_rule): self.rows.append([field_name, new_field_name, visible, split_rule])
    def removeField(self, i): self.rows.pop(i)
    def findFieldByName(self, name): return next((i for i, r in enumerate(self.rows) if r[0].upper() == str(name).upper()), -1)
    findfieldbyname = findFieldByName
    def findFieldByNewName(self, name): return next((i for i, r in enumerate(self.rows) if r[1].upper() == str(name).upper()), -1)
    def getFieldName(self, i): return self.rows[i][0]
    def getNewName(self, i): return self.rows[i][1]
    def getVisible(self, i): return self.rows[i][2]
    def getSplitRule(self, i): return self.rows[i][3]
    def setFieldName(self, i, v): self.rows[i][0] = v
    def setNewName(self, i, v): self.rows[i][1] = v
    def setVisible(self, i, v): self.rows[i][2] = v
    def setSplitRule(self, i, v): self.rows[i][3] = v
    def exportToString(self): return ";".join(" ".join(map(str, r)) for r in self.rows)


class FieldMap:
    """One output field: the input fields it reads and how several values become one."""

    def __init__(self):
        self.outputField, self.mergeRule, self.joinDelimiter, self.inputs = None, "First", "", []

    def addInputField(self, table_dataset, field_name, start_position=None, end_position=None):
        if start_position not in (None, -1) or end_position not in (None, -1):
            raise Unsupported("a field map that slices text")
        d = find(table_dataset)[0]
        f = next((f for f in d.all_fields() if f.name.upper() == str(field_name).upper()), None)
        if not f:
            raise ExecuteError("Field %s is not in %s." % (field_name, d.name))
        self.inputs.append((d, f.name))
        self.outputField = self.outputField or f.copy()

    inputFieldCount = property(lambda s: len(s.inputs))
    def getInputFieldName(self, i): return self.inputs[i][1]
    def getInputTableName(self, i): return self.inputs[i][0].path
    def removeAll(self): self.inputs.clear()


class FieldMappings:
    def __init__(self): self.maps = []

    def addTable(self, table_dataset):
        d = find(table_dataset)[0]
        for f in d.fields:
            at = self.findFieldMapIndex(f.name)
            m = self.maps[at] if at >= 0 else FieldMap()
            m.addInputField(d, f.name)
            if at < 0:
                self.maps.append(m)

    # As in ArcGIS, what comes back is a copy: it counts once replaceFieldMap puts it back.
    def getFieldMap(self, i):
        m = FieldMap()
        m.__dict__.update(self.maps[i].__dict__, inputs=list(self.maps[i].inputs), outputField=self.maps[i].outputField.copy())
        return m

    def addFieldMap(self, m): self.maps.append(m)
    def removeFieldMap(self, i): self.maps.pop(i)
    def replaceFieldMap(self, i, m): self.maps[i] = m
    def removeAll(self): self.maps.clear()
    def findFieldMapIndex(self, name): return next((i for i, m in enumerate(self.maps) if m.outputField.name.upper() == str(name).upper()), -1)
    fieldCount = property(lambda s: len(s.maps))
    fields = property(lambda s: [m.outputField for m in s.maps])
    fieldMappings = property(lambda s: list(s.maps))

    def loadFromString(self, text):
        self.maps = mappings(text, None).maps


_HEAD = re.compile(r'\s*(\w+)\s+"([^"]*)"\s+(?:true|false)\s+(?:true|false)\s+(?:true|false)\s+(\d+)\s+(\w+)\s+[\d.]+\s+[\d.]+\s*', re.I)


def mappings(item, sources):
    """A field map given as an object, or as the text a model keeps."""
    if item is None or isinstance(item, FieldMappings):
        return item
    if not isinstance(item, str):
        raise ExecuteError("Cannot read the field map.")
    out = FieldMappings()
    for part in pieces(item):
        head, *rest = pieces(part, ",")
        m = _HEAD.fullmatch(head)
        if not m or len(rest) < 2 or (len(rest) - 2) % 4:
            raise Unsupported("the field map %s" % part[:60])
        if m[4].upper() in ("OID", "GEOMETRY") or m[1].upper() in ("SHAPE_LENGTH", "SHAPE_AREA"):
            continue  # kept by the geodatabase
        made = FieldMap()
        made.mergeRule, made.joinDelimiter = rest[0], rest[1].strip("'\"").replace("#", "")
        for at in range(2, len(rest), 4):
            table, name, start, end = (v.strip("'\"") for v in rest[at:at + 4])
            tail = re.split(r"[\\/]", table)[-1].lower()
            found = [d for d in sources or [] if d.path.lower() == key(table).lower() or d.name.lower() == tail]
            if not found and sources:
                # A model keeps the paths of the data it was made with. The input that has the field takes their place.
                having = [d for d in sources if any(f.name.upper() == name.upper() for f in d.all_fields())]
                if not having:
                    state.say(1, "The field map reads %s, which the input does not have. It is left empty." % name)
                    continue
                if len(having) > 1 and len({id(d) for d in having}) > 1:
                    raise Unsupported("a field map for other data (%s)" % name)
                found = having
            found = found or [find(table)[0]]
            # The last two are the part of a text to take. It is the whole of it unless a value is longer.
            if start not in ("-1", "0") or end != "-1" and any(len(str(found[0].get(i, name))) > int(end) + 1 for i in found[0].rows):
                raise Unsupported("a field map that slices text")
            made.addInputField(found[0], name)
        made.outputField = Field(m[1], m[4], int(m[3]), m[2])
        out.maps.append(made)
    return out


def mapped(maps, d, ids):
    """The output row that field maps give for these rows of one input."""
    row = {}
    for m in maps.maps:
        how = str(m.mergeRule).upper()
        how = {"MINIMUM": "MIN", "MAXIMUM": "MAX", "STANDARD DEVIATION": "STD", "STDDEV": "STD", "JOIN": "CONCATENATE"}.get(how, how)
        if how not in STATS:
            raise Unsupported("the merge rule " + str(m.mergeRule))
        # Several input fields are read one after the other, for each row.
        found = [d.get(i, name) for i in ids for source, name in m.inputs if source is d]
        row[m.outputField.name] = statistic(how, found, m.joinDelimiter) if found else None
    return row


def summarise(d, ids, by, statistics, separator=""):
    """Groups of rows with equal values: the output fields, the row of values and the members of each group."""
    names = d.copied()
    wanted, fields = [], [d.field(n).copy(names[d.field(n).name]) if d.has(n) else next((Field(n, "Double" if f.type == "Double" else "Integer") for f in d.all_fields() if f.name.upper() == n.upper()), None) for n in by]
    if None in fields:
        raise ExecuteError("Field %s is not in %s." % (by[fields.index(None)], d.name))
    for name, how in table_of(statistics, 2) if statistics else []:
        how = str(how or "SUM").upper()
        if how not in STATS:
            raise Unsupported("the statistic " + how)
        source = next((f for f in d.all_fields() if f.name.upper() == str(name).upper()), None)
        if not source:
            raise ExecuteError("Field %s is not in %s." % (name, d.name))
        if source.type == "String" and how in NUMBERS_ONLY:
            raise ExecuteError("%s needs a number field, and %s is text." % (how, source.name))
        to = how + "_" + names.get(source.name, source.name)
        wanted.append((to, source.name, how))
        kind = source.type if how in KEEPS_TYPE and source.type != "OID" else "Integer" if how in ("COUNT", "UNIQUE") or how in KEEPS_TYPE else "String" if how == "CONCATENATE" else "Double"
        fields.append(Field(to, kind, 4000 if how == "CONCATENATE" else source.length if kind == "String" else None))
    groups = {}
    for i in ids:
        groups.setdefault(tuple(d.get(i, n) for n in by), []).append(i)
    rows = []
    for g in sorted(groups, key=lambda g: [(v is not None, v if v is not None else 0) for v in g]):
        rows.append(({**dict(zip([f.name for f in fields], g)), **{to: statistic(how, [d.get(i, name) for i in groups[g]], separator) for to, name, how in wanted}}, groups[g]))
    return fields, rows


# --- pairs of shapes


def pairs(a, b, predicate="intersects"):
    """Rows of two layers whose shapes touch."""
    ka, kb = list(a), list(b)
    if not ka or not kb:
        return []
    A, B = [a[k] for k in ka], [b[k] for k in kb]
    left, right = touching(A, B) if predicate == "intersects" else shapely.STRtree(B).query(A, predicate=predicate)
    return sorted((ka[i], kb[j]) for i, j in zip(left, right))
