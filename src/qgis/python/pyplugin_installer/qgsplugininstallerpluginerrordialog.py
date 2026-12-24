from qgis import _host


def __getattr__(name):
    if name.startswith('__'):
        raise AttributeError(name)
    return _host.placeholder('pyplugin_installer.qgsplugininstallerpluginerrordialog.' + name)
