"""arcpy.mp.ArcGISProject("CURRENT") for scripts that only show their results in the open project. A run has no map, so
what adds to one or colours it is left out, and said to be. The project's folder and geodatabase are where the page puts
results anyway. Whatever else is asked of the map or the project, its layers or their data, can decide what the script
works on, so that stops the script by name."""
import ast
import linecache
import os
import sys

from .core import TOOLS
from .state import Unsupported, lack

NAME = "arcpy.mp.ArcGISProject"
# What gives nothing but a map or a view of one, and what only changes how one looks.
_GIVES = {"activemap", "activeview", "camera", "defaultview"}
_SHOWS = {"adddatafrompath", "addlayer", "addbasemap", "addlayertogroup", "movelayer", "insertlayer", "removelayer", "refresh", "save", "zoomtoalllayers"}
_LOOKS = {"visible", "transparency", "showlabels", "symbology"}


def _own_way(frame):
    """Whether the call stands in a `try` about maps alone: that script has its own way to go on without a project, and
    it is let take that. A `try` around a whole script is only there to report what went wrong."""
    try:
        tree = ast.parse("".join(linecache.getlines(frame.f_code.co_filename)))
    except SyntaxError:
        return False
    around = [n for n in ast.walk(tree) if isinstance(n, ast.Try) and n.handlers and n.body[0].lineno <= frame.f_lineno <= n.body[-1].end_lineno]
    if not around:
        return False
    inner = max(around, key=lambda n: n.lineno)
    used = {n.attr for part in inner.body for n in ast.walk(part) if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id == "arcpy"}
    return used <= {"mp", "AddMessage", "AddWarning", "AddError"}


class _Shown:
    """The open project, a map in it or a layer just added there: nothing in it is known."""

    def __init__(self, name): object.__setattr__(self, "_name", name)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        here = "%s.%s" % (self._name, name)
        if name.lower() in _GIVES:
            return _Shown(here)
        if name.lower() not in _SHOWS:
            raise Unsupported(here)

        def left_out(*_, **__):
            lack(here)
            return _Shown(here)
        return left_out

    def __setattr__(self, name, value):
        if name.lower() not in _LOOKS:
            raise Unsupported("%s.%s" % (self._name, name))
        lack("%s.%s" % (self._name, name))

    def _asked(self, *_): raise Unsupported(self._name)

    # `if project.activeMap:` is a question too: without a map a script can take another way.
    __bool__ = __str__ = __repr__ = __iter__ = __len__ = __getitem__ = __eq__ = __hash__ = __fspath__ = _asked


class _Project(_Shown):
    defaultGeodatabase = "project.gdb"

    @property
    def homeFolder(self):
        os.makedirs("out", exist_ok=True)
        return "out"


def ArcGISProject(aprx_path, *_):
    if str(aprx_path).upper() != "CURRENT" or _own_way(sys._getframe(1)):
        raise Unsupported(NAME)
    lack(NAME)
    return _Project(NAME)


# Not among what the page counts as here: it says beforehand that a script runs without it.
TOOLS["mp.arcgisproject"] = ArcGISProject
