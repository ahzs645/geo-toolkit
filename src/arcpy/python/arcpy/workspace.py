"""Upkeep of a geodatabase. It changes no data, and the ones here need none, so these tools only check what they are given."""
import arcpy

from .core import Result, find, tool
from .state import ExecuteError


@tool("management.Compact")
def Compact(in_workspace):
    if not arcpy.Exists(in_workspace):
        raise ExecuteError("ERROR 000732: Input Workspace: Dataset %s does not exist or is not supported" % in_workspace)
    return Result(in_workspace)


@tool("management.AddIndex")
def AddIndex(in_table, fields, index_name=None, unique="NON_UNIQUE", ascending="NON_ASCENDING"):
    d, _ = find(in_table)
    for name in fields if isinstance(fields, (list, tuple)) else str(fields).split(";"):
        d.field(str(name).strip("' "))
    return Result(in_table)


@tool("management.RemoveIndex")
def RemoveIndex(in_table, index_name):
    find(in_table)
    return Result(in_table)


@tool("management.AddSpatialIndex", "management.RemoveSpatialIndex")
def AddSpatialIndex(in_features, spatial_grid_1=None, spatial_grid_2=None, spatial_grid_3=None):
    find(in_features)
    return Result(in_features)


@tool("management.RecalculateFeatureClassExtent")
def RecalculateFeatureClassExtent(in_features, store_extent=None):
    find(in_features)  # the extent is always that of the shapes here
    return Result(in_features)
