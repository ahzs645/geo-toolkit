"""Compares the browser layer's answers with real QGIS's and GDAL's (see real.py). Returns what differs, case by case."""

import json
import re
import tempfile

from qgis.core import QgsGeometry


def close(a, b, share):
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) <= share * max(1, abs(a), abs(b))
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(close(x, y, share) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return list(a) == list(b) and all(close(a[k], b[k], share) for k in a)
    if isinstance(a, str) and isinstance(b, str):
        return re.sub(r'\{[0-9a-f-]{36}\}', '{}', a) == re.sub(r'\{[0-9a-f-]{36}\}', '{}', b)
    return a == b


def alike(a, b):
    """The same shape to a tenth of a millimetre, wherever its rings start."""
    if a == b:
        return True
    if a is None or b is None or a.split('(')[0] != b.split('(')[0]:
        return False
    g, h = QgsGeometry.fromWkt(a), QgsGeometry.fromWkt(b)
    if g.isEmpty() or h.isEmpty():
        return g.isEmpty() == h.isEmpty()
    if abs(g.area() - h.area()) > 1e-6 * max(1, h.area()):
        return False
    return g.hausdorffDistance(h) < 1e-4


def layer_differs(got, real):
    for part in ('name', 'crs', 'wkb', 'fields'):
        if got.get(part) != real.get(part):
            return f'{part}: {got.get(part)} instead of {real.get(part)}'
    left = list(real['rows'])
    if len(left) != len(got['rows']):
        return f'{len(got["rows"])} rows instead of {len(left)}'
    for shape, values in got['rows']:
        # A spatial index gives rows in another order than QGIS's does: any order will do.
        same = next((r for r in left if close(values, r[1], 1e-7) and alike(shape, r[0])), None)
        if same is None:
            return f'no such row in QGIS: {str(shape)[:120]} {values}'
        left.remove(same)
    return None


def processing(real):
    import processing_cases

    out = {}
    for (name, got), (_, want) in zip(processing_cases.main(), real):
        what = []
        if set(got) != set(want):
            what.append(f'{ {k: str(v)[:200] for k, v in got.items()} } instead of {sorted(want)}')
        for k in set(got) & set(want):
            if isinstance(want[k], dict) and isinstance(got[k], dict):
                what.append(layer_differs(got[k], want[k]))
            elif not close(got[k], want[k], 1e-7):
                what.append(f'{k}: {str(got[k])[:200]} instead of {str(want[k])[:200]}')
        if any(what):
            out[name] = [w for w in what if w]
    return out


def listed(got, real, share):
    out = {}
    for i, (asked, want) in enumerate(real):
        said = got[i][1] if i < len(got) and got[i][0] == asked else '(not asked)'
        if not close(said, want, share):
            out[asked] = [f'{json.dumps(said)[:600]} instead of {json.dumps(want)[:600]}']
    if len(got) != len(real):
        out['length'] = [f'{len(got)} answers instead of {len(real)}']
    return out


def core(real):
    import core_cases

    return listed(core_cases.main(), real, 1e-6)


def ogr(real):
    import ogr_cases

    out = {}
    with tempfile.TemporaryDirectory() as folder:
        got = ogr_cases.main(folder)
    for name, want in real:
        out.update({f'{name}: {k}': v for k, v in listed(got[name], want, 1e-9).items()})
    return out
