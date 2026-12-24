"""Tools that only ModelBuilder has. A script cannot call them; a model does, through run.py."""
import re

from .core import Result, find, known, tool
from .state import Unsupported

#: What Parse Path gives back, in order. A model's step names them.
PATH_PARTS = ("path", "name", "extension_type", "workspace_name")


class Untold(str):
    """In the place of a part that cannot be told for certain: what it is. A step that reads it stops the model."""


@tool("model.IterateMultivalue")
def IterateMultivalue(in_values):
    """run.py repeats the other steps of the model for each value."""
    raise Unsupported("Iterate Multivalue outside a model")


@tool("model.ParsePathExt")
def ParsePathExt(in_data_element, format=False):
    given = str(find(in_data_element)[0].path if known(in_data_element) else in_data_element).rstrip("/\\")
    text = given.replace("\\", "/")
    folder, _, file = text.rpartition("/")
    name, dot, extension = file.rpartition(".")
    if not name:
        name, extension = file, ""
    inside = bool(re.search(r"\.(gdb|mdb|sde)(/|$)", folder, re.I))
    if inside and dot:
        # There a dot stands between the owner of a table and its name.
        raise Unsupported("Parse Path with a dot in the name of a dataset")
    parts = [name, extension, folder.rpartition("/")[2]]
    if str(format).lower() == "true":
        # Everything but letters, digits and _ becomes _, and one more stands before a digit at the start.
        parts = [re.sub(r"^(?=\d)", "_", re.sub(r"[^A-Za-z0-9_]", "_", p)) for p in parts]
    far = Untold("the folder of %s in Parse Path" % given)
    return Result(given[:len(folder)] or far, parts[0], parts[1], Untold("the name of a geodatabase in Parse Path") if inside else parts[2] if folder else far)
