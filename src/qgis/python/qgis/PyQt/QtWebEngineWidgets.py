from .._host import module_getattr
from ._web import QWebEnginePage, QWebEngineProfile, QWebEngineSettings, QWebEngineView  # noqa: F401

__getattr__ = module_getattr(__name__)
