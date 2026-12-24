"""qgis.utils: `iface`, and loading, starting and stopping plugins."""
import configparser
import importlib
import os
import sys
import time

from . import _host
from ._iface import QgisInterface

iface = None
plugin_paths, plugins, plugin_times, active_plugins, available_plugins, plugins_metadata_parser = [], {}, {}, [], [], {}


def initInterface(*_):
    """Makes the window plugins see, once."""
    global iface
    if iface is None:
        from .core import QgsApplication, QgsCoordinateReferenceSystem, QgsProject

        QgsApplication.instance()
        p = QgsProject.instance()
        if not p.crs().isValid():
            p.setCrs(QgsCoordinateReferenceSystem('EPSG:4326'), True)
            p._follow = True
        iface = QgisInterface()
        from ._toolbox import Toolbox

        iface._toolbox = Toolbox(iface)
        iface._add('processing', '', iface._toolbox.action)
    return iface


def updateAvailablePlugins(*_):
    global available_plugins
    available_plugins = []
    for root in plugin_paths:
        for name in sorted(os.listdir(root)) if os.path.isdir(root) else []:
            meta = os.path.join(root, name, 'metadata.txt')
            if os.path.exists(os.path.join(root, name, '__init__.py')) and name not in available_plugins:
                available_plugins.append(name)
                c = configparser.ConfigParser(interpolation=None, strict=False)
                try:
                    c.read(meta, encoding='utf-8')
                except configparser.Error:
                    pass
                plugins_metadata_parser[name] = c


def pluginMetadata(name, key):
    c = plugins_metadata_parser.get(name)
    return c.get('general', key, fallback='__error__') if c is not None else '__error__'


def findPlugins(path):
    for n in sorted(os.listdir(path)):
        if os.path.exists(os.path.join(path, n, '__init__.py')):
            yield n, plugins_metadata_parser.get(n)


def loadPlugin(name):
    if name in sys.modules:
        return True
    importlib.import_module(name)
    return True


def startPlugin(name):
    if name in active_plugins or name not in sys.modules and not loadPlugin(name):
        return False
    t = time.time()
    p = sys.modules[name].classFactory(initInterface())
    plugins[name] = p
    p.initGui()
    active_plugins.append(name)
    plugin_times[name] = f'{time.time() - t:.2f}s'
    return True


def startProcessingPlugin(name):
    p = sys.modules[name].classFactory(initInterface())
    plugins[name] = p
    p.initProcessing()
    active_plugins.append(name)
    return True


def canUninstallPlugin(name):
    return True


def unloadPlugin(name):
    if name not in active_plugins:
        return False
    try:
        plugins[name].unload()
    except Exception:
        _host.report()
    plugins.pop(name, None)
    active_plugins.remove(name)
    for m in [m for m in sys.modules if m == name or m.startswith(name + '.')]:
        del sys.modules[m]
    return True


def isPluginLoaded(name):
    return name in plugins and name in active_plugins


def reloadPlugin(name):
    if name in active_plugins:
        unloadPlugin(name)
    loadPlugin(name)
    startPlugin(name)


def showPluginHelp(packageName=None, filename='index', section=''):
    from .PyQt.QtCore import QUrl
    from .PyQt.QtGui import QDesktopServices

    p = os.path.join(pluginDirectory(packageName), filename + '.html') if packageName else ''
    if p and os.path.exists(p):
        QDesktopServices.openUrl(QUrl.fromLocalFile(p))


def pluginDirectory(name):
    for root in plugin_paths:
        if os.path.isdir(os.path.join(root, name)):
            return os.path.join(root, name)
    return os.path.dirname(sys.modules[name].__file__)


def showException(type_, value, tb, msg='', *_, **__):
    _host.report(value)


def qgsfunction(*a, **kw):
    from .core import qgsfunction as f

    return f(*a, **kw)


class OverrideCursor:
    """`with OverrideCursor(Qt.WaitCursor):`"""

    def __init__(self, cursor):
        self.cursor = cursor

    def __enter__(self):
        from .PyQt.QtWidgets import QApplication

        QApplication.setOverrideCursor(self.cursor)

    def __exit__(self, *_):
        from .PyQt.QtWidgets import QApplication

        QApplication.restoreOverrideCursor()
        return False


def showWarning(message, category, filename, lineno, *_):
    from .core import Qgis, QgsMessageLog

    QgsMessageLog.logMessage(f'{category.__name__}: {message} ({filename}:{lineno})', 'Python warning', Qgis.MessageLevel.Warning)


def spatialite_connect(*_, **__):
    _host.absent('qgis.utils.spatialite_connect', 'SpatiaLite is not in the browser')


def uninstallErrorHook():
    pass


installErrorHook = uninstallErrorHook


def __getattr__(name):
    if name in ('HOME_PLUGIN_PATH', 'home_plugin_path'):
        return plugin_paths[0] if plugin_paths else ''
    if name in ('Qgis', 'QgsMessageLog', 'QgsMessageOutput', 'QgsMessageBar'):  # plugins import these from here too
        from . import core, gui

        return getattr(gui if name == 'QgsMessageBar' else core, name)
    if name in ('QCoreApplication', 'QUrl', 'QLocale', 'QThread', 'QT_VERSION_STR', 'QApplication', 'QPushButton', 'QDesktopServices'):
        from .PyQt import Qt

        return getattr(Qt, name)
    raise AttributeError(f'module qgis.utils has no attribute {name!r}')
