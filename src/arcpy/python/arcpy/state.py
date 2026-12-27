"""What a run holds: datasets, layers, settings and messages."""
import os
import re

from .app import APP

# Parts of arcpy that draw, colour or describe a map and change no data. A script that goes on without one still finishes;
# the run says what was left out. The page reads this list.
MAPS = "mp cim metadata symbology connectionString connectionProperties showLabels transparency visible".split()
_MAPS = {name.lower() for name in MAPS}


def lack(what):
    """Notes something a script asked for that is not here."""
    kept = state.skipped if re.fullmatch(r"[\w.]+", what) and _MAPS & set(what.lower().split(".")) else state.missing
    if what not in kept:
        kept.append(what)


class ExecuteError(Exception):
    pass


class Unsupported(ExecuteError):
    """Something a script asks for that is not here. It is also kept in `state.missing`, so a script that
    catches every error still ends as failed."""

    def __init__(self, what):
        super().__init__("%s: %s does not have this yet." % (what, APP))
        lack(what)


# Settings that change what a tool makes, with the values that leave it as it is. A tool stops at any other value.
FIXED = {
    "XYTolerance": ("",), "ZTolerance": ("",), "MTolerance": ("",), "XYResolution": ("",), "ZResolution": ("",), "MResolution": ("",),
    "XYDomain": ("",), "ZDomain": ("",), "MDomain": ("",), "outputZFlag": ("", "SAME AS INPUT", "DISABLED"), "outputMFlag": ("", "SAME AS INPUT", "DISABLED"),
    "outputZValue": ("",), "transferDomains": ("", "FALSE", "NOT_TRANSFER_DOMAINS"),
    "geographicTransformations": ("",), "preserveGlobalIds": ("", "FALSE"), "maintainAttachments": ("", "TRUE", "FALSE"), "transferGDBAttributeProperties": ("", "FALSE"),
}
# Settings for rasters (raster tools read them) and ones that say how to work, not what to make.
QUIET = {
    "cellSize": None, "mask": None, "snapRaster": None, "cellSizeProjectionMethod": None, "cellAlignment": None, "resamplingMethod": None, "compression": None, "pyramid": None, "rasterStatistics": None,
    "nodata": None, "tileSize": None, "parallelProcessingFactor": None, "processorType": None, "gpuId": None, "recycleProcessingWorkers": None, "retryOnFailures": None, "randomGenerator": None,
    "addOutputsToMap": True, "autoCommit": None, "autoCancelling": True, "autoCancelled": True, "isCancelled": False, "configKeyword": None, "maintainSpatialIndex": None, "maintainCurveSegments": None,
    "scratchName": None, "packageWorkspace": None, "buildStatsAndRATForTempRaster": None, "annotationTextStringFieldLength": None, "referenceScale": None, "cartographicCoordinateSystem": None,
    "cartographicPartitions": None, "unionDimension": None, "matchMultidimensionalVariable": None, "S3TILERESOLUTION": None, "baDataSource": None, "outputCoordinateSystem": None, "extent": None, "qualifiedFieldNames": True,
}


class Env:
    def __init__(self):
        self.reset()

    def reset(self):
        self.__dict__.clear()
        self.__dict__.update(QUIET, **dict.fromkeys(FIXED), workspace=None, scratchWorkspace="scratch/scratch.gdb", scratchGDB="scratch/scratch.gdb", scratchFolder="scratch", overwriteOutput=False)

    def __setattr__(self, name, value):
        known = {k.lower(): k for k in self.__dict__}.get(name.lower())
        if not known:
            raise Unsupported("the setting arcpy.env." + name)
        if known == "cellSize" and isinstance(value, (int, float)):
            value = "%.15g" % value  # reads back as text, which scripts for ArcGIS Pro put into their messages
        self.__dict__[known] = value

    def __getattr__(self, name):
        known = {k.lower(): k for k in self.__dict__}.get(name.lower())
        if name.startswith("__"):
            raise AttributeError(name)
        if not known:
            raise Unsupported("the setting arcpy.env." + name)
        return self.__dict__[known]

    def check(self):
        for name, fine in FIXED.items():
            value = self.__dict__[name]
            if name == "XYTolerance" and value is not None and re.fullmatch(r"\s*\d*\.?\d+(e-?\d+)?\s*([a-z][a-z ]*)?", str(value), re.I):
                # Nothing here snaps together, so it is said once. The overlays weigh it as their own cluster tolerance.
                if float(re.match(r"[\s\d.]+(?:[eE]-?\d+)?", str(value))[0]):
                    text = "arcpy.env.XYTolerance = %s was not applied: points and edges closer than that are not snapped together here." % value
                    if (1, text) not in state.messages:
                        state.say(1, text)
                continue
            if name in ("outputZFlag", "outputMFlag") and str(value).upper() == "ENABLED":
                text = "arcpy.env.%s = %s was not applied: an output has %s here only where its input has." % (name, value, "heights" if name == "outputZFlag" else "measures")
                if (1, text) not in state.messages:
                    state.say(1, text)
                continue
            if value is not None and str(value).upper() not in fine:
                raise Unsupported("the setting arcpy.env.%s = %s" % (name, value))


class State:
    folder = None  # where the scripts of the run lie
    listen = None  # called with (level, text) as messages come; level -1 is progress

    def __init__(self):
        self.reset()

    def reset(self):
        self.data, self.layers, self.tables, self.places, self.messages, self.calls, self.created, self.params = {}, {}, {}, {}, [], [], [], []
        self.skipped, self.missing, self.depth, self.pending, self.windowed, self.model = [], [], 0, [], False, False

    def made(self, d):
        self.created.append(d)
        self.pending.append(d)

    def file(self, path):
        """The place on disk of a file a tool writes. The page offers what lies there afterwards."""
        path = str(path).replace("\\", "/")
        if os.path.exists(path) and not env.overwriteOutput:
            raise ExecuteError("ERROR 000725: Output %s already exists" % path)
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        return path

    def layer(self, layer):
        self.layers[layer.name.lower()] = layer
        return layer

    def say(self, level, text):
        self.messages.append((level, str(text)))
        if self.listen:
            self.listen(level, str(text))

    def progress(self, text):
        if self.listen:
            self.listen(-1, str(text))


state = State()
env = Env()
