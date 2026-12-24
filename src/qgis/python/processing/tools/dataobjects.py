import os

from qgis.core import QgsProcessingContext, QgsProject, QgsRasterLayer, QgsVectorLayer

TYPE_VECTOR_ANY, TYPE_VECTOR_POINT, TYPE_VECTOR_LINE, TYPE_VECTOR_POLYGON, TYPE_RASTER, TYPE_FILE, TYPE_TABLE = -1, 0, 1, 2, 3, 4, 5


def createContext(feedback=None):
    context = QgsProcessingContext()
    context.setProject(QgsProject.instance())
    context.setFeedback(feedback)
    return context


def load(fileName, name=None, crs=None, style=None, isRaster=False):
    """Opens a file and adds it to the project."""
    name = name or os.path.splitext(os.path.basename(fileName))[0]
    lay = QgsRasterLayer(fileName, name) if isRaster else QgsVectorLayer(fileName, name, 'ogr')
    if not lay.isValid():
        raise RuntimeError(f'Could not load layer: {fileName}\nCheck the processing framework log to look for errors.')
    if crs is not None:
        lay.setCrs(crs)
    if style:
        lay.loadNamedStyle(style)
    QgsProject.instance().addMapLayer(lay)
    return lay


def getRasterSublayer(path, param):
    return path


__all__ = ['createContext', 'load', 'getRasterSublayer', 'TYPE_VECTOR_ANY', 'TYPE_VECTOR_POINT', 'TYPE_VECTOR_LINE', 'TYPE_VECTOR_POLYGON', 'TYPE_RASTER',
           'TYPE_FILE', 'TYPE_TABLE']
