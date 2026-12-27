/*
 * What ModelBuilder's own tools do, for models exported to Python: arcpy has no such functions. Each stands in the exported
 * file only when the model needs it. checks/models.py runs them.
 */
const source = String.raw`
def is_true(value):
    """How ModelBuilder reads a value: false, 0 and nothing are false."""
    return str(value).strip().lower() not in ("none", "", "false", "0", "0.0")


def several(values):
    """The values of a list, those of lists in it and of text with semicolons too."""
    if isinstance(values, (list, tuple)):
        return [one for some in values for one in several(some)]
    parts = values.split(";") if isinstance(values, str) else [values]
    return [v.strip(" '\"") if isinstance(v, str) else v for v in parts if v not in (None, "")]


def as_type(value, data_type):
    """A value as the type that the tool asks for."""
    if value is None:
        return None
    if data_type == "Boolean":
        return is_true(value)
    if data_type == "Long":
        return int(float(value))
    if data_type == "Double":
        return float(value)
    return str(value) if data_type == "String" else value


def fits(name, wildcard):
    return not wildcard or fnmatch.fnmatchcase(name.lower(), wildcard.lower())


def count_up(first, last, by):
    """The numbers from the first to the last."""
    for n in range(int((last - first) / by + 1e-9) + 1):
        value = round(first + n * by, 12)
        yield int(value) if value == int(value) else value


def row_groups(table, fields, skip_nulls):
    """A layer of each group of rows with the same values in the fields, or of each row, and what the values are."""
    about = arcpy.Describe(table)
    names = [name for name, _ in fields] or [about.OIDFieldName]
    make = arcpy.management.MakeFeatureLayer if hasattr(about, "shapeType") else arcpy.management.MakeTableView
    with arcpy.da.SearchCursor(table, names) as rows:
        groups = {row for row in rows if not (skip_nulls and None in row)}
    for n, group in enumerate(sorted(groups, key=lambda row: [(v is None, v) for v in row]), 1):
        where = []
        for name, v in zip(names, group):
            text = "'" + v.replace("'", "''") + "'" if isinstance(v, str) else str(v)
            where.append(name + (" IS NULL" if v is None else " = " + text))
        nulls = [null for _, null in fields] or [""]
        shown = [null if v is None else v for v, null in zip(group, nulls)]
        layer = make(table, f"{arcpy.ValidateTableName(about.baseName)}_{n}", " AND ".join(where))[0]
        yield layer, shown[0] if len(shown) == 1 else "_".join(map(str, shown))


def field_values(table, field, unique, skip_nulls, null_value):
    """The values of a field."""
    with arcpy.da.SearchCursor(table, [field]) as rows:
        values = [v for v, in rows if not (skip_nulls and v is None)]
    if unique:
        values = sorted(set(values), key=lambda v: (v is None, v))
    return [null_value if v is None else v for v in values]


def field_names(table, types, wildcard, only):
    """The names of fields, and how many there are."""
    kinds = {"TEXT": "String", "FLOAT": "Single", "SHORT": "SmallInteger", "LONG": "Integer"}
    wanted = {kinds.get(t.upper(), t).lower() for t in types}
    only = {name.lower() for name in only}
    names = [f.name for f in arcpy.ListFields(table) if (not wanted or f.type.lower() in wanted) and (not only or f.name.lower() in only) and fits(f.name, wildcard)]
    return [(name, len(names)) for name in names]


def data_in(workspace, kind, shape, wildcard, recursive):
    """The data of a geodatabase or folder, by path and name."""
    found = []
    for at, _, names in arcpy.da.Walk(workspace, datatype=kind, type=shape or None):
        if recursive or os.path.normpath(at) == os.path.normpath(workspace):
            found += [(os.path.join(at, name), name) for name in names if fits(name, wildcard)]
    return sorted(found, key=lambda one: one[1].lower())


def datasets_in(workspace, wildcard):
    """The feature datasets of a geodatabase, by path and name."""
    with arcpy.EnvManager(workspace=workspace):
        return [(os.path.join(workspace, name), name) for name in arcpy.ListDatasets(wildcard or "*", "Feature")]


def files_in(folder, wildcard, extension, recursive):
    """The files in a folder, by path and name."""
    for at, folders, names in os.walk(folder):
        folders[:] = [name for name in folders if recursive and not name.lower().endswith(".gdb")]
        for name in sorted(names):
            if fits(name, wildcard) and name.lower().endswith(extension.lower()):
                yield os.path.join(at, name), name


def workspaces_in(folder, wildcard, kind, recursive):
    """The folders and geodatabases in a folder, by path and name."""
    for at, folders, _ in os.walk(folder):
        for name in sorted(folders):
            if fits(name, wildcard) and kind in ("", "FILEGDB" if name.lower().endswith(".gdb") else "FOLDER"):
                yield os.path.join(at, name), name
        folders[:] = [name for name in folders if recursive and not name.lower().endswith(".gdb")]


def map_layers(name, wildcard, kinds, shapes):
    """The layers of a map: each with its name, what it is, and where its data is kept."""
    found = arcpy.mp.ArcGISProject("CURRENT").listMaps(name)[0]
    for layer in found.listLayers(wildcard or "*") + found.listTables(wildcard or "*"):
        about = arcpy.Describe(layer)
        kind = re.sub("(?<=[a-z])(?=[A-Z])", "_", about.dataType).upper()
        shape = getattr(about, "shapeType", "").replace("Polyline", "Line").replace("Multipoint", "Point").upper()
        if (not kinds or kind in kinds) and (not shapes or shape in shapes):
            yield layer, layer.name, about.dataType, "FileGeodatabase"


def values_table(path, values):
    """Writes values to a table, one to a row."""
    table = arcpy.management.CreateTable(*os.path.split(path))[0]
    arcpy.management.AddField(table, "Value", "TEXT")
    with arcpy.da.InsertCursor(table, ["Value"]) as rows:
        for value in values:
            rows.insertRow([str(value)])


def path_parts(path, plain):
    """A path taken apart: its folder, name, extension, and the name of the folder."""
    folder, file = os.path.split(str(path).rstrip("/\\"))
    name, extension = os.path.splitext(file)
    parts = [name, extension.lstrip("."), os.path.basename(folder)]
    return (folder, *(re.sub(r"\W", "_", part) if plain else part for part in parts))


def is_kind(data, kinds):
    """Whether data is there, and of one of the kinds. A layer counts as its data, too."""
    if data is None or not arcpy.Exists(data):
        return False
    kind = arcpy.Describe(data).dataType.lower()
    also = {"featurelayer": "featureclass", "shapefile": "featureclass", "rasterlayer": "rasterdataset", "tableview": "table"}
    return not kinds or bool({kind, also.get(kind)} & {k.lower() for k in kinds})


def has_fields(table, test, names):
    """Whether a table has fields of these names."""
    there = {field.name.lower() for field in arcpy.ListFields(table)}
    found = [name.lower() in there for name in names]
    every = test.endswith("ALL_FIELDS")
    if "NOT" in test:
        return not any(found) if every else not all(found)
    return all(found) if every else any(found)


def in_system(data, systems):
    """Whether data has one of the coordinate systems. Geographic and Projected stand for all of a kind."""
    own = arcpy.Describe(data).spatialReference
    for one in systems:
        if one.lower() in ("geographic", "projected"):
            if own.type.lower() == one.lower():
                return True
            continue
        other = arcpy.SpatialReference(int(one)) if one.isdigit() else arcpy.SpatialReference(text=one)
        if own.factoryCode and own.factoryCode == other.factoryCode or own.name == other.name:
            return True
    return False


def has_shape(data, shapes):
    """Whether features have one of the shapes: point, line or polygon."""
    shape = arcpy.Describe(data).shapeType.upper()
    return {"POLYLINE": "LINE", "MULTIPOINT": "POINT"}.get(shape, shape) in [one.upper() for one in shapes]


def rows_in(data):
    return int(arcpy.management.GetCount(data)[0])


def counted(condition, n, every=0, count=0, low=0, high=0):
    """Whether a number of rows is as the condition says."""
    return {
        "EXISTS": n > 0, "NO_SELECTION": n == 0, "ALL_SELECTED": 0 < n == every, "IS_EQUAL_TO": n == count, "IS_BETWEEN": low <= n <= high,
        "IS_LESS_THAN": n < count, "IS_GREATER_THAN": n > count, "IS_NOT_EQUAL_TO": n != count,
    }[condition]


def selected_in(layer):
    """How many rows of a layer are selected."""
    return len([one for one in arcpy.Describe(layer).FIDSet.split(";") if one.strip()])


def rows_that_fit(data, where, invert):
    """How many rows fit an expression."""
    with arcpy.da.SearchCursor(data, ["OID@"], where) as rows:
        n = sum(1 for _ in rows)
    return rows_in(data) - n if invert else n


def rows_that_lie(data, relation, others, distance, invert):
    """How many features lie that way to those of another layer."""
    layer = arcpy.management.MakeFeatureLayer(data, "features_to_look_at")
    rule = "INVERT" if invert else "NOT_INVERT"
    arcpy.management.SelectLayerByLocation(layer, relation, others, distance, "NEW_SELECTION", rule)
    n = selected_in("features_to_look_at")
    arcpy.management.Delete("features_to_look_at")
    return n


def value_is(value, test, kind, others):
    """Whether a value is one of some others, between them, or more or less than one."""
    if test == "IS_EMPTY":
        return value is None or not str(value).strip()

    def read(one):
        text = "" if one is None else str(one)
        if kind == "STRING_CASE_SENSITIVE":
            return text
        if kind in ("LONG", "DOUBLE"):
            return int(float(text)) if kind == "LONG" else float(text)
        if kind == "AUTO" and all(re.fullmatch(r"\s*-?\d+(\.\d+)?\s*", str(v)) for v in [value, *others]):
            return float(text)
        return text.lower()

    v, others = read(value), [read(one) for one in others]
    if "BETWEEN" in test:
        return any(low <= v <= high for low, high in zip(others[::2], others[1::2])) == (test == "IS_BETWEEN_ANY")
    return {
        "IS_EQUAL_TO_ANY": v in others, "IS_NOT_EQUAL_TO_ANY": any(v != o for o in others), "IS_NOT_EQUAL_TO_ALL": v not in others,
        "IS_LESS_THAN": v < others[0], "IS_GREATER_THAN": v > others[0], "IS_LESS_THAN_OR_EQUAL": v <= others[0], "IS_GREATER_THAN_OR_EQUAL": v >= others[0],
    }[test]
`
const functions = new Map(
  source
    .trim()
    .split(/\n\n\n(?=def )/)
    .map((text) => [/^def (\w+)/.exec(text)![1], text]),
)
/** The functions that some code calls, and those that they call, in the order of this file; and the modules they need. */
export function helpersFor(code: string): { functions: string[]; modules: string[] } {
  const wanted = new Set<string>()
  const look = (text: string) => {
    for (const [name, body] of functions)
      if (!wanted.has(name) && new RegExp(`\\b${name}\\(`).test(text)) {
        wanted.add(name)
        look(body)
      }
  }
  look(code)
  const found = [...functions].filter(([name]) => wanted.has(name)).map(([, text]) => text)
  const modules = ['fnmatch', 'os', 're'].filter((name) => found.some((text) => text.includes(name + '.')))
  return { functions: found, modules }
}
/** Names an exported file may not use for its variables. */
export const helperNames = [...functions.keys()]
