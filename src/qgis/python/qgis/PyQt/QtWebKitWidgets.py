from .._host import module_getattr
from ._web import QWebInspector, QWebPage, QWebView  # noqa: F401

__getattr__ = module_getattr(__name__)
