"""QGIS's plugin manager: here the page adds and removes plugins, so using it says so."""
from qgis import _host


def __getattr__(name):
    if name in ('installer', 'installer_data', 'unzip', 'version_compare'):
        import importlib

        return importlib.import_module(f'pyplugin_installer.{name}')
    raise AttributeError(name)


def instance():
    _host.absent('pyplugin_installer.instance', 'the page installs plugins')
