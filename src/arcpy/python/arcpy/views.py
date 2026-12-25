"""Layers that show more or less than their dataset: with another table joined, or with fields hidden or renamed."""
import re

from .analysis import matched, overlay_inputs
from .core import FieldInfo, Result, as_layer, choice, edit, find, flag, kept, layer_of, mapped, mappings, tool, values
from .data import Dataset, Field
from .state import ExecuteError, Unsupported, env, state


def bare(name):
    return re.sub(r"(?i)\.(shp|dbf)$", "", name)


class View(Dataset):
    """A dataset as a layer shows it. Its rows are worked out again once the data behind it has changed, and a value
    put into one of the dataset's own fields goes through to it."""

    fixed = flat = False
    shortened = {}

    def __init__(self, base, view, *others):
        self.path, self.shape, self.base, self.view, self.behind, self.seen = base.path, base.shape, base, view, (base, *others), None

    def mark(self):
        return [(d.edits, len(d.rows), len(d.fields)) for d in self.behind]

    def now(self):
        if self.seen != self.mark():
            self.seen = self.mark()
            self.made()
        return self

    fields = property(lambda s: s.now()._fields)
    rows = property(lambda s: s.now()._rows)
    sr = property(lambda s: s.base.sr)
    edits = property(lambda s: s.base.edits, lambda s, n: setattr(s.base, "edits", n))

    def found(self, name):
        name = str(name).upper()
        return next((f for f in self.fields if f.name.upper() == name), None) or next((f for f in self.fields if f.name.upper().split(".")[-1] == name), None)

    def field(self, name):
        f = self.found(name)
        if not f:
            raise ExecuteError("Field %s is not in %s." % (name, self.name))
        return f

    def has(self, name):
        return self.found(name) is not None

    def get(self, oid, name, sr=None):
        text = str(name).upper()
        if text in ("OBJECTID", "OID@", "FID", bare(self.name).upper() + ".OBJECTID"):
            return self.base.get(self.keys[oid], "OID@")
        f = None if text.startswith("SHAPE") else self.found(text)
        return self.rows[oid][f.name] if f else super().get(oid, name, sr)

    def put(self, oid, name, value):
        f = self.field(name)
        if f.name not in self.own:
            raise ExecuteError("ERROR 000809: The field %s belongs to the joined table and cannot be changed" % f.name)
        self.base.put(self.keys[oid], self.own[f.name], value)
        self._rows[oid][f.name] = self.base.rows[self.keys[oid]][self.own[f.name]]


class Joined(View):
    """With the fields of another table beside its own, both under `table.field`."""

    def __init__(self, base, field, other, other_field, keep, many):
        super().__init__(base, "a join", other)
        self.other, self.on, self.keep, self.many = other, (field, other_field), keep, many
        base.field(field) if field.upper() not in ("OBJECTID", "FID") else None
        other.field(other_field) if other_field.upper() not in ("OBJECTID", "FID") else None

    def made(self):
        base, other, a, b = self.base, self.other, bare(self.base.name), bare(self.other.name)
        own = [f.copy(f.name if "." in f.name else a + "." + f.name) for f in base.fields]
        theirs = [Field(b + ".OBJECTID", "Integer")] + [f.copy(b + "." + f.name) for f in other.fields]
        self._fields, self._rows, self.keys, self.matches = own + theirs, {}, {}, 0
        self.own = {f.name: g.name for f, g in zip(own, base.fields)}
        at, field = {}, self.on[0]
        for j in other.rows:
            at.setdefault(self.same(other.get(j, self.on[1])), []).append(j)
        at.pop(None, None)
        after = max(base.rows, default=0) + 1
        for i in base.rows:
            hits = at.get(self.same(base.get(i, field)), [])
            self.matches = max(self.matches, len(hits))
            for n, j in enumerate((hits if self.many else hits[:1]) or ([None] if self.keep else [])):
                k = i if n == 0 else after
                after += n > 0
                right = [None] * len(theirs) if j is None else [other.get(j, "OID@")] + [other.rows[j][f.name] for f in other.fields]
                self.keys[k] = i
                self._rows[k] = {**{f.name: base.rows[i][g.name] for f, g in zip(own, base.fields)}, **{f.name: v for f, v in zip(theirs, right)}, "SHAPE": base.rows[i]["SHAPE"]}

    def same(self, v):
        """Numbers match whatever their type. Text needs the same capitals only when every match is joined."""
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else v if self.many or not isinstance(v, str) else v.upper()

    def copied(self):
        out, used = {}, {"OBJECTID", "SHAPE", "FID"}
        for f in self.fields:
            want = f.name.replace(".", "_") if str(env.qualifiedFieldNames).upper() not in ("FALSE", "UNQUALIFIED") else f.name.split(".")[-1]
            name, n = want, 0
            while name.upper() in used:
                n += 1
                name = "%s_%d" % (want, n)
            used.add(name.upper())
            out[f.name] = name
        return out


class Shown(View):
    """With only the visible fields of a field info, under the names it gives them."""

    def __init__(self, base, info):
        super().__init__(base, "hidden or renamed fields")
        self.info = [list(r) for r in info.rows]

    def made(self):
        info = {str(r[0]).upper(): r for r in self.info}
        self._fields, self.own = [], {}
        for f in self.base.fields:
            _, name, visible, *_ = info.get(f.name.upper(), (f.name, f.name, "VISIBLE"))
            if str(visible).upper() == "VISIBLE":
                self._fields.append(f.copy(str(name)))
                self.own[str(name)] = f.name
        self.keys = {i: i for i in self.base.rows}
        self._rows = {i: {**{to: row[name] for to, name in self.own.items()}, "SHAPE": row["SHAPE"]} for i, row in self.base.rows.items()}


def shown(d, info):
    """The dataset as a field info shows it."""
    if info is None:
        return d
    if not isinstance(info, FieldInfo):
        info = FieldInfo.read(info)
    if any(str(r[3]).upper() not in ("NONE", "") for r in info.rows if len(r) > 3):
        raise Unsupported("a field info with a split rule")
    plain = all(str(r[0]).upper() == str(r[1]).upper() and str(r[2]).upper() == "VISIBLE" for r in info.rows)
    return d if plain else Shown(d, info)


def rekey(layer, to):
    """Keeps a layer's rows when what it shows changes. `to` turns one row number into the new ones."""
    for name in ("base", "selected"):
        ids = getattr(layer, name)
        if ids is not None:
            setattr(layer, name, {k for i in ids for k in to(i)})


@tool("management.AddJoin", fixed={"index_join_fields": ("NO_INDEX_JOIN_FIELDS", "INDEX_JOIN_FIELDS", "TRUE", "FALSE"), "rebuild_index": ("NO_REBUILD_INDEX", "REBUILD_INDEX", "TRUE", "FALSE")})
def AddJoin(in_layer_or_view, in_field, join_table, join_field, join_type="KEEP_ALL", index_join_fields=None, rebuild_index=None, join_operation=None):
    layer, (other, _), side = as_layer(in_layer_or_view), find(join_table), layer_of(join_table)
    if side and (side.clause or side.selected is not None or side.base is not None):
        raise Unsupported("a join to a layer with a query or a selection")
    names = [bare(d.name).lower() for d in (layer.data, other)]
    if names[0] == names[1]:
        raise Unsupported("a join of two tables with the same name")
    # Without a choice, ArcGIS joins every match when both tables sit in one geodatabase, and the first one otherwise.
    home = [d.path.lower().rpartition("/")[0] for d in (layer.data, other)]
    together = home[0] == home[1] and (home[0].endswith(".gdb") or home[0].startswith("memory"))
    many = choice(join_operation, "JOIN_ONE_TO_FIRST", "JOIN_ONE_TO_MANY") == "JOIN_ONE_TO_MANY" if join_operation else together
    view = Joined(layer.data, str(in_field), other, str(join_field), flag(join_type, "KEEP_ALL", "KEEP_COMMON"), many)
    after = {}
    for k, i in view.now().keys.items():
        after.setdefault(i, []).append(k)
    if not view.matches:
        state.say(1, "WARNING 000970: The join field has no values that match.")
    elif view.matches > 1 and not join_operation:
        state.say(0, "Some rows match several rows of %s. Both tables are in one geodatabase here, so each match gives a row; from two workspaces ArcGIS would take one match." % other.name if many else "Some rows match several rows of %s. The first match is taken." % other.name)
    layer.data = view
    rekey(layer, lambda i: after.get(i, []))
    return Result(layer)


@tool("management.AddSpatialJoin", fixed={"join_operation": ("JOIN_ONE_TO_ONE",), "match_fields": ()})
def AddSpatialJoin(target_features, join_features, join_operation=None, join_type="KEEP_ALL", field_mapping=None, match_option="INTERSECT", search_radius=None, distance_field_name=None, permanent_join="NO_PERMANENT_FIELDS", match_fields=None):
    ((d, _, a), (e, _, b)), sr = overlay_inputs([target_features, join_features])
    if d is e:
        raise Unsupported("a spatial join of a layer to itself")
    maps = mappings(field_mapping, [e])
    hit, away = matched(a, b, sr, match_option, search_radius)
    names = e.copied()
    count = Field("Join_Count", "Integer")
    fields = [m.outputField.copy() for m in maps.maps] if maps else kept(e)
    if distance_field_name and str(match_option).upper() == "CLOSEST":
        fields.append(Field(distance_field_name, "Double"))
    rows = {i: {"Join_Count": len(js), **(mapped(maps, e, js) if maps else values(e, js[0], names)), **({distance_field_name: away[i]} if distance_field_name and i in away else {})} for i, js in hit.items()}
    if flag(permanent_join, "PERMANENT_FIELDS", "NO_PERMANENT_FIELDS"):
        # Every target feature stays, whatever is asked for, and the fields become its own.
        d, _ = edit(target_features)
        used, to = {f.name.upper() for f in d.all_fields()}, {}
        for f in [count, *fields]:
            name, n = f.name, 0
            while name.upper() in used:
                n += 1
                name = "%s_%d" % (f.name, n)
            used.add(name.upper())
            to[f.name] = name
            d.fields.append(f.copy(name))
        for i, row in d.rows.items():
            row.update({to[k]: v for k, v in {**dict.fromkeys(to), "Join_Count": 0, **rows.get(i, {})}.items()})
        return Result(layer_of(target_features) or d.path)
    layer = as_layer(target_features)
    # The joined values are a copy of now, in a table of their own. Changes of the join features do not reach it.
    table = Dataset("memory/%s" % bare(e.name), None, None, [count, Field("TARGET_FID", "Integer"), *fields])
    for i in a:
        if i in rows or flag(join_type, "KEEP_ALL", "KEEP_COMMON"):
            table.add({"TARGET_FID": i, "Join_Count": 0, **rows.get(i, {})})
    state.data[table.path.lower()] = table
    view = Joined(layer.data, "OBJECTID", table, "TARGET_FID", flag(join_type, "KEEP_ALL", "KEEP_COMMON"), False)
    layer.data = view
    rekey(layer, lambda i: [i] if i in view.now().keys else [])
    return Result(layer)


@tool("management.RemoveJoin")
def RemoveJoin(in_layer_or_view, join_name=None):
    layer = as_layer(in_layer_or_view)
    if join_name and not (isinstance(layer.data, Joined) and str(join_name).lower() == bare(layer.data.other.name).lower()):
        inner = layer.data
        while isinstance(inner, Joined):
            if str(join_name).lower() == bare(inner.other.name).lower():
                raise Unsupported("RemoveJoin of a join under another one")
            inner = inner.base
        raise ExecuteError("ERROR 000238: No join named %s" % join_name)
    while isinstance(layer.data, Joined):
        keys = layer.data.keys
        layer.data = layer.data.base
        rekey(layer, lambda i: [keys[i]] if i in keys else [])
        if join_name:
            break
    return Result(layer)
