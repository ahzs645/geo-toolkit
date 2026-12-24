"""QGIS's Python API for the browser, written from its public documentation. It holds no QGIS code.

Plugins import `qgis.core`, `qgis.gui`, `qgis.PyQt` and `qgis.utils` as they do on the desktop; what they ask for is
answered here or by the page through `_host.bridge`. A call that isn't here raises `NotInBrowser` with its full name.
"""
import importlib
import importlib.abc
import importlib.machinery
import sys


class _Alias(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Other names for the modules here, giving the same module and not a copy: `PyQt5.QtCore` and `PyQt6.QtCore` are
    `qgis.PyQt.QtCore`, `qgis._core` is `qgis.core`, and the headers Designer's code imports (`qgsmaplayercombobox`) are `qgis.gui`."""

    names = ('PyQt5', 'PyQt6')
    same = {'sip': 'qgis.PyQt.sip', 'qgis._core': 'qgis.core', 'qgis._gui': 'qgis.gui', 'qgis._analysis': 'qgis.analysis', 'qgis._3d': 'qgis.core',
            'qgis.3d': 'qgis.core', 'qgis.processing': 'processing', 'qgis.core.additions': 'qgis.core', 'qgis.core.additions.edit': 'qgis.core',
            **{f'matplotlib.backends.{n}': 'qgis._mpl' for n in ('backend_qt', 'backend_qtagg', 'backend_qt5', 'backend_qt5agg', 'qt_compat')}}

    def find_spec(self, name, path=None, target=None):
        top, _, rest = name.partition('.')
        real = self.same.get(name)
        if real is None and name.startswith('qgs') and not rest:
            from . import gui

            real = 'qgis.gui' if any(n.lower() == name for n in vars(gui)) else None
        if real is None and top not in self.names:
            return None
        rest = rest if real is None else 'x' if name != 'qgis.core.additions' else ''
        real = real or 'qgis.PyQt' + ('.' + rest if rest else '')
        try:
            if importlib.util.find_spec(real) is None:
                return None
        except ModuleNotFoundError:
            return None
        spec = importlib.machinery.ModuleSpec(name, self, is_package=not rest)
        spec.loader_state = real
        return spec

    def create_module(self, spec):
        module = importlib.import_module(spec.loader_state)
        spec.loader_state = (module, module.__spec__)
        return module

    def exec_module(self, module):
        state = module.__spec__.loader_state
        if isinstance(state, tuple):
            module.__spec__ = state[1]


if not any(type(f).__name__ == '_Alias' for f in sys.meta_path):
    import importlib.util

    sys.meta_path.insert(0, _Alias())


def __getattr__(name):
    if name == 'processing':
        return importlib.import_module('processing')
    raise AttributeError(f'module {__name__!r} has no attribute {name!r}')
