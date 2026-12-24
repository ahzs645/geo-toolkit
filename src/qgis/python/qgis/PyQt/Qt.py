"""PyQt5's `Qt` module: every other module's names in one."""
from . import QtCore, QtGui, QtNetwork, QtWidgets, QtXml

_all = QtCore, QtGui, QtWidgets, QtNetwork, QtXml
for _m in _all:
    globals().update({k: v for k, v in vars(_m).items() if not k.startswith('_')})


def __getattr__(name):
    if name.startswith('__'):
        raise AttributeError(name)
    if hasattr(QtCore.Qt, name):  # `from PyQt5 import Qt; Qt.AlignLeft`
        return getattr(QtCore.Qt, name)
    return QtCore.__getattr__(name)
