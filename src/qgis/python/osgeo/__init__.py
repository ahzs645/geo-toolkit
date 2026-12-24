"""GDAL's Python modules can be imported here, so a plugin that only sometimes uses them starts. Using them says what is missing."""
from qgis import _host

__version__ = '3.10.0'


def fill(name, module):
    """The few calls that only set how GDAL behaves do nothing; the rest are placeholders."""

    def quiet(*_, **__):
        return None

    for n in ('UseExceptions', 'DontUseExceptions', 'AllRegister', 'SetConfigOption', 'PushErrorHandler', 'PopErrorHandler', 'ErrorReset', 'RegisterAll'):
        module.setdefault(n, quiet)
    module['GetUseExceptions'] = lambda: 0
    return _host.module_getattr(f'osgeo.{name}', ('',))
