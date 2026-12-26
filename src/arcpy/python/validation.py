"""The validation of a tool: code of its author that looks at the parameters before the tool runs.

ArcGIS runs it whenever a box changes. Here the form stands still, so it runs once, when the values are final."""
import os
import traceback
import types

import arcpy
from arcpy.state import state


def validator(path):
    """What makes the ToolValidator of a script tool. ArcGIS runs its code with arcpy at hand; Esri's own lessons use os there without importing it."""
    def made():
        module = types.ModuleType("tool_validation")
        module.__file__ = path
        module.arcpy, module.os = arcpy, os
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            exec(compile(f.read(), path, "exec"), module.__dict__)
        return module.ToolValidator()
    return made


def text_of(p):
    try:
        return p.valueAsText
    except Exception:
        return None


def checked(tool, params, *given, value_of=None):
    """Runs the checks. An error on a parameter stops the tool, as in ArcGIS; code that itself fails is left out.
    `value_of` makes of a typed value what the tool gets, for the names of results that the code fills in."""
    was = [(p.value, p.altered, text_of(p)) for p in params]
    lacking = list(state.missing), list(state.skipped)
    said = len(state.messages)
    try:
        t = tool() if callable(tool) else tool
        for name in ("initializeParameters", "updateParameters", "updateMessages"):
            step = getattr(t, name, None)
            # A tool of a Python toolbox has set its parameters up already.
            if not step or given and name == "initializeParameters":
                continue
            step(*given)
            if name == "initializeParameters":
                # What it sets counts for the boxes that were left empty.
                for p, (value, altered, _) in zip(params, was):
                    if altered:
                        p.value = value
    except Exception as e:
        for p, (value, altered, _) in zip(params, was):
            p.value, p.altered = value, altered
            p.clearMessage()
        at = [f.lineno for f in traceback.extract_tb(e.__traceback__) if os.path.basename(f.filename) != "validation.py"]
        del state.messages[said:]
        state.say(1, "The tool\u2019s validation code stopped%s and was left out: %s" % (" at line %d" % at[0] if at else "", e))
        return
    finally:
        # What only the checks ask for says nothing about the results.
        state.missing[:], state.skipped[:] = lacking
    for p, (_, _, text) in zip(params, was):
        now = text_of(p)
        if now != text and value_of and p.direction == "Output" and isinstance(p.value, str):
            kind = p.datatype[0] if isinstance(p.datatype, (list, tuple)) else p.datatype
            p.value = value_of(p.value, kind, p.direction)
            now = text_of(p)
        if now != text:
            state.say(0, "The tool\u2019s validation code set %s to %s." % (p.displayName or p.name, now if now is not None else "nothing"))
    for p in params:
        if p.message:
            state.say(2 if p.hasError() else 1, "%s: %s" % (p.displayName or p.name, p.message))
    if any(p.hasError() for p in params):
        raise arcpy.ExecuteError("Failed to execute. Parameters are not valid.")


def filled(params):
    """Stops where a required parameter is still empty once the validation code had its say, unless that switched it off."""
    empty = [p for p in params if p.parameterType == "Required" and p.enabled and text_of(p) in (None, "")]
    for p in empty:
        state.say(2, "ERROR 000735: %s: Value is required" % (p.displayName or p.name))
    if empty:
        raise arcpy.ExecuteError("Failed to execute. Parameters are not valid.")
