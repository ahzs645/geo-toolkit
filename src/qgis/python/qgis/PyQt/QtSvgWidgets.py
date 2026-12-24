from .._host import module_getattr
from .QtSvg import QSvgWidget  # noqa: F401

__getattr__ = module_getattr(__name__)
