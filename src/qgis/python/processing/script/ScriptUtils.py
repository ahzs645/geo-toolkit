"""Where scripts for the toolbox are kept, and loading one."""
import importlib.util
import os
import traceback

from processing.tools.system import mkdir, userFolder
from qgis.core import Qgis, QgsMessageLog, QgsProcessingAlgorithm

SCRIPTS_FOLDERS = 'SCRIPTS_FOLDERS'


def defaultScriptsFolder():
    return mkdir(os.path.join(userFolder(), 'scripts'))


def scriptsFolders():
    return [defaultScriptsFolder()]


def loadAlgorithm(moduleName, filePath):
    """The algorithm a script file holds."""
    try:
        spec = importlib.util.spec_from_file_location(moduleName, filePath)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for thing in vars(module).values():
            if isinstance(thing, type) and issubclass(thing, QgsProcessingAlgorithm) and thing.__module__ == module.__name__:
                return thing()
    except Exception:
        QgsMessageLog.logMessage(f'Could not import script algorithm "{moduleName}" from "{filePath}"\n{traceback.format_exc()}', 'Processing', Qgis.MessageLevel.Critical)
    return None
