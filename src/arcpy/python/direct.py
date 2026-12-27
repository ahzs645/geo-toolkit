"""Runs one tool by its name, as a form or a line of Python asks for it, and says what became of the project's layers."""
import ast
import re
import traceback

import arcpy

from arcpy.core import TOOLS, Result, find, known
from arcpy.data import Dataset, Layer, SpatialReference, _to
from arcpy.state import Unsupported, env, state
from arcpy.views import Joined

NUMBERS = {"long": lambda v: int(float(v)), "gplong": lambda v: int(float(v)), "double": float, "gpdouble": float}
SAYS = {"management.getcount": "Row Count = %s"}  # what a tool with a value for a result says it is


def runner(name):
    """A raster tool writes to a path, as its form does in `arcpy.gp`."""
    name = name.lower()
    run = TOOLS.get(re.sub(r"^(sa|ia)\.", "gp.", name)) or TOOLS.get(name)
    if not run:
        raise Unsupported("arcpy." + name)
    return run


def given(p, value_of):
    """A parameter's value as the tool takes it. Text stays text: only data and places are looked up."""
    value, kind = p["value"], str(p["type"]).lower().replace(" ", "")
    if isinstance(value, list):
        return [given({**p, "value": v}, value_of) for v in value]
    if kind in NUMBERS:
        return NUMBERS[kind](value)
    if p["direction"] == "Output":
        return value_of(value, p["type"], "Output")
    if re.search("layer|table|raster|dataset|dataelement", kind) and "valuetable" not in kind:
        return state.layers.get(value.lower()) or value
    return value


def call(job, value_of):
    """The datasets a tool made, and its other results."""
    asked = job["call"]
    run = runner(asked["tool"])
    args = {p["name"]: given(p, value_of) for p in job["params"] if p["value"] not in (None, "", [])}
    for name, value in (asked.get("settings") or {}).items():
        setattr(env, name, value)
    result = run(**args)
    results = list(result.outputs) if isinstance(result, Result) else [result]
    outs = [args[p["name"]] for p in job["params"] if p["direction"] == "Output" and p["name"] in args]
    made = []
    for v in [*outs, *results]:
        if isinstance(v, (str, Dataset)) and known(v):
            d = find(v)[0]
            if any(d is c for c in state.created) and not any(d is m for m in made):
                made.append(d)
    values = [str(v) for v in results if isinstance(v, (str, int, float)) and not known(v)]
    if values and asked["tool"].lower() in SAYS:
        state.say(0, SAYS[asked["tool"].lower()] % values[0])
    return made, values


# --- a line of Python after the other


names = {}


class Kept:
    """What a session of lines leaves for the next one: its data, layers and settings, beside the project's layers,
    which come again each time as they are by then."""

    def __init__(self):
        self.data = {k: d for k, d in state.data.items() if not any(l.listed and l.data is d for l in state.layers.values())}
        self.layers = {k: l for k, l in state.layers.items() if not l.listed}
        self.places, self.env = dict(state.places), dict(env.__dict__)

    def back(self):
        for k, d in self.data.items():
            state.data.setdefault(k, d)
        for k, l in self.layers.items():
            l.data = state.data.get(l.data.path.lower(), l.data) if not l.data.view else l.data
            state.layers.setdefault(k, l)
        state.places.update({**self.places, **state.places})
        env.__dict__.update(self.env)


def lines(text):
    """Runs lines typed one after the other. Names stay from one run to the next, and a value alone is shown."""
    names.setdefault("__name__", "__main__")
    names.setdefault("arcpy", arcpy)
    try:
        body = ast.parse(text, "<string>").body
        for node in body:
            mode = "single" if node is body[-1] else "exec"
            exec(compile(ast.Interactive([node]) if mode == "single" else ast.Module([node], []), "<string>", mode), names)
        return True
    except SystemExit:
        return True
    except BaseException as e:
        own = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == "<string>"]
        where = "".join('  File "<string>", line %d, in %s\n' % (f.lineno, f.name) for f in own)
        said = "".join(traceback.TracebackException.from_exception(e).format_exception_only())
        if own and not isinstance(e, SyntaxError):
            said = "Traceback (most recent call last):\n" + where + said
        state.say(2, said.replace("arcpy.state.ExecuteError", "arcgisscripting.ExecuteError").replace("arcpy.state.Unsupported", "arcgisscripting.ExecuteError").rstrip("\n"))
        return False


# --- the project's layers after a run


class Before:
    """The project's layers as a run was given them."""

    def __init__(self, epsg):
        """`epsg` has the number of each layer's own system: a run can work in another."""
        self.epsg = epsg
        self.sr = {l.name: l.data.sr for l in state.layers.values()}
        self.layers = {l.name: (l, l.data, list(l.data.rows), {i: r["SHAPE"] for i, r in l.data.rows.items()}, l.selected) for l in state.layers.values() if l.listed and not getattr(l.data, "raster", False) and not getattr(l.data, "las", False)}
        self.clouds = {l.name: l.data for l in state.layers.values() if l.listed and getattr(l.data, "las", False)}

    def told(self, dump, tell, points):
        """What a run changed: rows, selections, joins, and layers it deleted. Rows and selections count from 0 in the
        order the run was given them; a row that was not there has none, and one that kept its shape does not repeat it."""
        out = []
        for title, (layer, d, order, shapes, selected) in self.layers.items():
            at, said = {i: n for n, i in enumerate(order)}, {"layer": title}
            now, inner = state.layers.get(title.lower()), layer.data
            joins = []
            while isinstance(inner, Joined):
                joins.insert(0, inner)
                inner = inner.base
            if now is layer and layer.data is not d and any(layer.data is c for c in state.created):
                continue  # an output of its name took its place
            if now is not layer or not any(v is d for v in state.data.values()):
                out.append({**said, "deleted": True})
                continue
            if d.edits:
                whole = dump(d, edited=True, shapes=False)
                # With another system defined the same numbers are other places, for every row.
                moved = d.sr is not self.sr[title]
                if moved:
                    said.update({k: whole[k] for k in ("crs", "epsg", "wkt") if k in whole})
                to = SpatialReference(whole["epsg"] if moved else self.epsg[title])
                place = lambda g: tell(g if d.sr.factoryCode == to.factoryCode else _to(g, d.sr, to.crs)) if g is not None else None
                said.update(fields=whole["fields"], rows=[
                    {"properties": f["properties"], **({"from": at[i]} if i in at else {}), **({} if i in at and not moved and d.rows[i]["SHAPE"] is shapes[i] else {"geometry": place(d.level(d.rows[i]["SHAPE"], shapes.get(i)))})}
                    for i, f in zip(d.rows, whole["features"])])
            if joins:
                said["joins"] = [{"field": j.on[0], "table": self.named(j.other), "tableField": j.on[1], "keep": j.keep, "many": j.many, **({} if any(d is j.other for _, d, *_ in self.layers.values()) else {"made": dump(j.other)})} for j in joins]
            keys = layer.data.now().keys if joins else None
            ids = None if layer.selected is None else {keys[i] for i in layer.selected if i in keys} if keys else layer.selected
            if ids != selected:
                kept = {i: n for n, i in enumerate(d.rows)}
                said["selected"] = None if ids is None else sorted(kept[i] for i in ids if i in kept)
            if len(said) > 1:
                out.append(said)
        # Of a LAS dataset the tools change only the classes and flags.
        for title, c in self.clouds.items():
            if c.edits:
                out.append({"layer": title, "cloud": points({"classes": c.classes, "flags": c.flags})})
        return out

    def named(self, d):
        """The project's name of a joined table, or the one the run gives it."""
        return next((title for title, (_, own, *_) in self.layers.items() if own is d), d.name)
