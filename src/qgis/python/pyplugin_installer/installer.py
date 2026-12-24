from qgis import _host


def initPluginInstaller():
    pass


class _Plugins:
    """What the plugin manager knows: here, the plugins the page has loaded."""

    def rebuild(self):
        pass

    def all(self):
        from qgis import utils

        out = {}
        for name, meta in utils.plugins_metadata_parser.items():
            get = lambda k, d='', m=meta: m.get('general', k, fallback=d)  # noqa: E731
            folder = utils.pluginDirectory(name)
            icon = get('icon')
            out[name] = {'id': name, 'plugin_id': '', 'name': get('name', name), 'description': get('description'), 'about': get('about'), 'icon': f'{folder}/{icon}' if icon else '',
                         'version_installed': get('version'), 'version_available': '', 'author_name': get('author'), 'homepage': get('homepage'), 'tracker': get('tracker'),
                         'code_repository': get('repository'), 'library': folder, 'installed': True, 'available': False, 'status': 'installed', 'error': '', 'error_details': '',
                         'experimental': False, 'deprecated': False, 'readonly': True, 'zip_repository': ''}
        return out

    def keyByUrl(self, name):
        return name if name in self.all() else None


plugins = _Plugins()


def __getattr__(name):
    if name.startswith('__'):
        raise AttributeError(name)
    return _host.placeholder('pyplugin_installer.installer.' + name)
