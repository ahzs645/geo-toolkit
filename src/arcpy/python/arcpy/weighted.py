"""Weighted Overlay: rasters of classes on one scale, added up by their influence."""
import re

import numpy as np

from .core import offer
from .raster import analysis, blank, made, masked, note, ras, sample
from .spatial import RemapRange, RemapValue, gives
from .state import ExecuteError


class WOTable:
    def __init__(self, weightedOverlayTable, evaluationScale=(1, 9, 1)):
        self.weightedOverlayTable, self.evaluationScale = [list(r) for r in weightedOverlayTable], list(evaluationScale)


offer("sa.WOTable", WOTable)
WORDS = ("NODATA", "RESTRICTED")


def told(text):
    """The table in a tool's text: ('slope' 60 'Value' (1 9; 2 5; NODATA NODATA); 'land' 40 'Name' (forest 5)); 1 9 1"""
    marks = re.findall(r"""'[^']*'|"[^"]*"|[();]|[^\s();'"]+""", str(text))
    at = [0]

    def take(want=None):
        if at[0] >= len(marks) or want and marks[at[0]] != want:
            raise ExecuteError("ERROR 000622: The weighted overlay table cannot be read%s." % (" at " + marks[at[0]] if at[0] < len(marks) else ""))
        at[0] += 1
        return marks[at[0] - 1]
    plain = lambda t: t[1:-1] if t[:1] in "'\"" else t
    table, word = [], None
    take("(")
    while word != ")":
        name, share, field = plain(take()), take(), plain(take())
        take("(")
        rows, word = [], None
        while word != ")":
            row = []
            while (word := take()) not in (";", ")"):
                row.append(plain(word))
            if row:
                rows.append(row)
        table.append([name, share, field, (RemapRange if rows and len(rows[0]) == 3 else RemapValue)(rows)])
        word = take()
    if at[0] < len(marks) and marks[at[0]] == ";":
        take()
    return WOTable(table, [float(v) for v in marks[at[0]:]] or [1, 9, 1])


@gives(1)
def WeightedOverlay(in_weighted_overlay_table):
    given = in_weighted_overlay_table
    given = told(given) if isinstance(given, str) else given if isinstance(given, WOTable) else WOTable(*given)
    if not given.weightedOverlayTable:
        raise ExecuteError("Weighted Overlay needs at least one raster.")
    rows, total = [], 0
    for item, share, field, remap in given.weightedOverlayTable:
        r = ras(item)
        if not r.isInteger:
            raise ExecuteError("ERROR 010157: %s holds decimal numbers, and Weighted Overlay takes whole ones. Reclassify it first." % (r.name or "A raster"))
        share = int(float(share))
        total += share
        rows.append((r, share, "Value" if blank(field) is None else str(field), remap))
    if total != 100:
        raise ExecuteError("The influences add up to %d %%, and they have to add up to 100 %%." % total)
    barred = float(given.evaluationScale[0]) - 1
    f = analysis([r for r, *_ in rows])
    out, closed, empty, lost = np.zeros((f.rows, f.cols)), np.zeros((f.rows, f.cols), bool), np.zeros((f.rows, f.cols), bool), []
    for r, share, field, remap in rows:
        v, unlisted = _scaled(r, sample(r, f), field, remap.table)
        if unlisted:
            lost.append(r.name)
        closed |= np.isneginf(v)
        empty |= np.isnan(v)
        out += share * np.where(np.isfinite(v), v, 0)
    if lost:
        note("Weighted Overlay: values of %s that its table leaves out became NoData." % ", ".join(dict.fromkeys(lost)))
    # The sum is of whole shares, so a half is a half: it goes up.
    out = np.where(empty, np.nan, np.where(closed, barred, np.floor(out / 100 + 0.5)))
    return made(masked(out, f), f, True)


def _scaled(r, v, field, table):
    """The scale value of each cell: NaN for NoData, minus infinity for Restricted. And whether a value was left out."""
    def scale(x):
        word = str(x).strip().upper()
        return {"NODATA": np.nan, "RESTRICTED": -np.inf}[word] if word in WORDS else float(x)
    if field.upper() == "VALUE":
        of = lambda x: float(x)
    else:
        name = r.field(field).name
        look = {row["Value"]: row[name] for row in r.rows.values()}
        of = lambda x: look.get(int(x))
    u, back = np.unique(v[~np.isnan(v)], return_inverse=True)
    single, ranges, none = {}, [], np.nan
    for row in table:
        if str(row[0]).strip().upper() == "NODATA":
            none = scale(row[-1])
        elif len(row) == 3:
            ranges.append((float(row[0]), float(row[1]), scale(row[2])))
        else:
            single[_key(row[0])] = scale(row[1])
    got, unlisted = [], False
    for x in u:
        key = of(x)
        to = single.get(_key(key))
        if to is None and ranges and isinstance(key, (int, float)):
            to = next((t for a, b, t in sorted(ranges, key=lambda q: q[:2]) if a <= key <= b), None)
        unlisted |= to is None
        got.append(np.nan if to is None else to)
    out = np.full(v.shape, none)
    out[~np.isnan(v)] = np.array(got, float)[back] if len(u) else 0
    return out, unlisted


def _key(x):
    """5, 5.0 and "5" are one value; text is compared as it is."""
    try:
        return float(x)
    except (TypeError, ValueError):
        return str(x)
