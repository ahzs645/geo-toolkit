"""`import processing`: runs algorithms by their id, and the window that asks for their parameters."""
from .tools.dataobjects import *  # noqa: F403
from .tools.general import *  # noqa: F403
from .tools.system import *  # noqa: F403
from .core.Processing import Processing
from .core.ProcessingConfig import ProcessingConfig

__all__ = ['Processing', 'ProcessingConfig']


def classFactory(iface):
    return None
