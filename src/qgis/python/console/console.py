from qgis import _host

_console = None


def show_console():
    _host.absent('console.show_console', 'the page has no Python console window')
