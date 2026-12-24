"""qgis.core for the browser: the public names of QGIS's API that this layer answers. Anything else can be imported and
named, and fails with its own name when it is used."""
from .. import _host
from .._enums import complete
from . import _crs, _data, _enums, _expression, _geometry, _layers, _locator, _misc, _processing, _project, _rasterfile, _style

for _m in (_enums, _geometry, _crs, _data, _expression, _layers, _style, _misc, _project, _processing, _locator, _rasterfile):
    complete(vars(_m))
    for _n in getattr(_m, '__all__', dir(_m)):
        if _n.startswith(('Qgs', 'Qgis', 'qgs', 'edit')):
            globals()[_n] = getattr(_m, _n)

NULL = _data.NULL
QgsFeatureId, QgsFeatureIds = int, set
# QGIS 2's name for what QgsProject does since version 3
_fallback = _host.module_getattr('qgis.core', ('Qgs', 'Qgis'))


def __getattr__(name):
    return _fallback(name)


del _m, _n
