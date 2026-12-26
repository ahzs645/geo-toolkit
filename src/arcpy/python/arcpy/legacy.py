"""What scripts from before ArcGIS 10.1 use: the geoprocessor object with names in any case, its cursors, and Python 2."""
import ast
import copy
import ctypes
import functools
import math
import re
import sys
import types

from .app import APP
from . import core as T
from .data import Layer, SpatialReference, _to, raw, wrap
from .state import ExecuteError, Unsupported, env, state


def python3(code):
    """Python 2 in Python 3, as far as these scripts use it: print, except X, e, <>, has_key and raise X, "text"."""
    out = []
    for line in code.expandtabs(8).split("\n"):
        line = re.sub(r"^(\s*(?:[^#'\"]*[:;]\s*)?)print\s+(?!\()(.+?)\s*$", r"\1print(\2)", line)
        line = re.sub(r"^(\s*(?:[^#'\"]*:\s*)?)print\s*$", r"\1print()", line)
        line = re.sub(r"^(\s*except\s+[\w.()]+(?:\s*,\s*[\w.]+\))?)\s*,\s*(\w+)\s*:", r"\1 as \2:", line)
        line = re.sub(r"^(\s*raise\s+\w+)\s*,\s*(.+)$", r"\1(\2)", line)
        line = re.sub(r"(\w+)\.has_key\(([^()]+)\)", r"(\2 in \1)", line)
        line = re.sub(r"^([^'\"#]*)<>", r"\1!=", line)
        out.append(line)
    return "\n".join(out)


class _Halves(ast.NodeTransformer):
    """Sends every `/` through `divided`."""
    def split(self, node, a, b):
        return ast.fix_missing_locations(ast.copy_location(ast.Call(ast.Name("__divided__", ast.Load()), [a, b], []), node))

    def visit_BinOp(self, node):
        self.generic_visit(node)
        return self.split(node, node.left, node.right) if isinstance(node.op, ast.Div) else node

    def visit_AugAssign(self, node):
        self.generic_visit(node)
        if not isinstance(node.op, ast.Div):
            return node
        now = copy.deepcopy(node.target)
        now.ctx = ast.Load()
        return ast.copy_location(ast.Assign([node.target], self.split(node, now, node.value)), node)


def divided(a, b):
    return a // b if isinstance(a, int) and isinstance(b, int) else a / b


def rounded(x, n=0):
    """Halves go away from zero, and the answer is a float."""
    return math.copysign(math.floor(abs(x) * 10 ** n + 0.5) / 10 ** n, x)


# What these names mean in Python 2.
BEFORE = {"__divided__": divided, "round": rounded, "xrange": range, "unicode": str, "basestring": str, "long": int, "unichr": chr, "reduce": functools.reduce,
          "map": lambda f, *a: list(map(f, *a)), "filter": lambda f, a: list(filter(f, a)), "zip": lambda *a: list(zip(*a))}


def compiled(text, path):
    """A Python 2 script, ready to run with the names of BEFORE."""
    tree = ast.parse(python3(text), path)
    return compile(tree if re.search(r"^from __future__ import .*\bdivision\b", text, re.M) else _Halves().visit(tree), path, "exec")


class ValueTable(list):
    """Rows of values, given to a tool as its list of inputs."""
    def __init__(self, columns=1): super().__init__()
    def addRow(self, row): self.append(row)
    def getRow(self, i): return self[i] if isinstance(self[i], str) else " ".join("'%s'" % v if re.search(r"[\s;]", str(v)) else str(v) for v in self[i])
    def getValue(self, i, j): return self[i][j] if isinstance(self[i], (list, tuple)) else self[i]
    def setRow(self, i, row): self[i] = row
    def removeRow(self, i): self.pop(i)
    def exportToString(self): return ";".join(self.getRow(i) for i in range(len(self)))
    rowCount = rowcount = property(len)
    addrow, getrow = addRow, getRow
    __str__ = exportToString


class Row:
    """A row whose fields are its attributes. What is set reaches the table when the cursor is given the row."""
    def __init__(self, d, i=None, to=None):
        self.__dict__.update(_d=d, _i=i, _new={}, _to=to)

    def getValue(self, name):
        low = name.lower()
        if low in self._new:
            return self._new[low]
        if self._i is None:
            return None
        if low != "shape":
            return self._d.get(self._i, name)
        g, to = self._d.rows[self._i]["SHAPE"], self._to
        return wrap(_to(g, self._d.sr, to.crs), to) if to and to.crs and g is not None else wrap(g, self._d.sr)

    def setValue(self, name, value): self._new[name.lower()] = value
    def isNull(self, name): return self.getValue(name) is None
    def setNull(self, name): self.setValue(name, None)
    def __setattr__(self, name, value): self.setValue(name, value)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        own = {"getvalue": "getValue", "setvalue": "setValue", "isnull": "isNull", "setnull": "setNull"}.get(name.lower())
        return getattr(self, own) if own else self.getValue(name)

    def _keep(self):
        for name, v in self._new.items():
            if name == "shape":
                self._d.rows[self._i]["SHAPE"] = None if v is None else raw(v)
            else:
                self._d.put(self._i, name, v)
        self._new.clear()


class SearchCursor:
    """A row at a time, by `for` or by `next()`, which gives None after the last."""
    changes = False

    def __init__(self, dataset, where_clause="", spatial_reference=None, fields="", sort_fields=""):
        self.sr = None if spatial_reference in (None, "", "#") else SpatialReference(spatial_reference)
        if self.sr and self.changes:
            raise Unsupported("a cursor that projects the shapes it changes")
        state.calls.append(type(self).__name__)
        self.d, ids = T.edit(dataset) if self.changes else T.find(dataset)
        if where_clause:
            keep = set(Layer("", self.d).within_query(where_clause))
            ids = [i for i in ids if i in keep]
        for name, *way in reversed([p.split() for p in str(sort_fields or "").split(";") if p.strip()]):
            ids.sort(key=lambda i: ((v := self.d.get(i, name)) is not None, v), reverse=bool(way) and way[-1].upper().startswith("D"))
        self.all = ids
        self.reset()

    def reset(self): self.left = iter(list(self.all))

    def next(self):
        i = next(self.left, None)
        return None if i is None else Row(self.d, i, self.sr)

    # Published scripts for ArcGIS Pro write `row = next(rows)` and `while row:`, so that gives None after the last too.
    def __iter__(self): return iter(self.next, None)
    def __next__(self): return self.next()

    def __getattr__(self, name):
        own = {n.lower(): n for n in dir(type(self)) if not n.startswith("_")}.get(name.lower())
        if name.startswith("__") or own in (None, name):
            raise AttributeError(name)
        return getattr(self, own)


class UpdateCursor(SearchCursor):
    changes = True
    def updateRow(self, row): row._keep()
    def deleteRow(self, row): del self.d.rows[row._i]


class InsertCursor(SearchCursor):
    changes = True
    def newRow(self): return Row(self.d)

    def insertRow(self, row):
        row.__dict__["_i"] = self.d.add({})
        row._keep()


class Geoprocessor:
    """arcpy.gp and arcgisscripting.create(): every call of arcpy in any case. A raster tool takes the path of its output."""
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        import arcpy
        low = name.lower()
        if low in OWN:
            return OWN[low]
        if low in {k.lower() for k in vars(env)}:
            return getattr(env, name)
        plain, _, box = low.rpartition("_")
        found = T.TOOLS.get("gp." + (plain if box in ("sa", "3d") else low)) or {k.lower(): v for k, v in vars(arcpy).items() if callable(v) and not k.startswith("_")}.get(low)
        if found:
            return found
        # It finds a tool without the name of its toolbox too: gp.Merge.
        same = {k.partition(".")[0]: f for k, f in T.TOOLS.items() if k.partition(".")[2] == low and not k.startswith("functions.")}
        if len(same) > 1:
            raise Unsupported("gp.%s without its toolbox, as several have it (%s)" % (name, ", ".join(sorted(same))))
        return next(iter(same.values()), None) or arcpy.__getattr__(name)

    def __setattr__(self, name, value): setattr(env, name, value)


OWN = {"createobject": lambda kind, *a: {"valuetable": ValueTable, "spatialreference": SpatialReference}[str(kind).lower()](*a), "addtoolbox": lambda *_: None, "setproduct": lambda *_: "CheckedOut"}
module = types.ModuleType("arcgisscripting")
module.create = lambda *_: Geoprocessor()
module.ExecuteError = ExecuteError
sys.modules["arcgisscripting"] = module


# tkinter, for scripts that ask for a folder in a window of their own: they get the one a run writes to, and say so.
class _Window:
    def __getattr__(self, name): return lambda *_, **__: None


def _folder(*_, title=None, **__):
    state.say(0, "%s: %s opens no window for this. The folder of the run is used, whose files you can download after it." % (title or "Choose a folder", APP))
    return "out"


def _dialog(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise Unsupported("the window tkinter.filedialog." + name)


window, dialog = types.ModuleType("tkinter"), types.ModuleType("tkinter.filedialog")
dialog.askdirectory, dialog.__getattr__ = _folder, _dialog
window.Tk, window.filedialog, window.__path__ = lambda *_, **__: _Window(), dialog, []
sys.modules.update({"tkinter": window, "tkinter.filedialog": dialog})


class _Windows:
    """ctypes.windll, of which scripts ask how much memory there is before they start on something large."""
    MOST = 4 << 30  # bytes a page can give Python

    @property
    def kernel32(self): return self

    def GlobalMemoryStatusEx(self, status):
        status = getattr(status, "_obj", status)
        try:
            from pyodide_js import _module
            used = int(_module.HEAP8.length)
        except ImportError:
            used = 0
        status.dwMemoryLoad = used * 100 // self.MOST
        status.ullTotalPhys = status.ullTotalPageFile = status.ullTotalVirtual = self.MOST
        status.ullAvailPhys = status.ullAvailPageFile = status.ullAvailVirtual = self.MOST - used
        return 1

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        raise Unsupported("ctypes.windll with " + name)


if not hasattr(ctypes, "windll"):
    ctypes.windll = _Windows()
