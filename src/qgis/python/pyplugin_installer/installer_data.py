from qgis import _host


def __getattr__(name):
    if name == 'plugins':
        from .installer import plugins

        return plugins
    if name.startswith('__'):
        raise AttributeError(name)
    return _host.placeholder('pyplugin_installer.installer_data.' + name)
