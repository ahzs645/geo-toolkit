import os
import tempfile
import uuid

from qgis.core import QgsApplication, QgsProcessingUtils


def userFolder():
    return mkdir(os.path.join(QgsApplication.qgisSettingsDirPath(), 'processing'))


def defaultOutputFolder():
    return mkdir(os.path.join(userFolder(), 'outputs'))


def isWindows():
    return False


def isMac():
    return False


def getTempFilename(ext=None, context=None):
    name = QgsProcessingUtils.generateTempFilename(f'{uuid.uuid4().hex}.{ext}' if ext else uuid.uuid4().hex)
    return name


def getTempDirInTempFolder():
    return tempfile.mkdtemp(dir=mkdir(QgsProcessingUtils.tempFolder()))


def getNumExportedLayers():
    return 0


def mkdir(newdir):
    os.makedirs(newdir, exist_ok=True)
    return newdir


__all__ = ['userFolder', 'defaultOutputFolder', 'isWindows', 'isMac', 'getTempFilename', 'getTempDirInTempFolder', 'mkdir']
