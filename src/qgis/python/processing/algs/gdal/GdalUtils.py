"""Plugins ask this class for GDAL's programs and formats; there are no programs in a page."""
from qgis import _host
from qgis.core import QgsRasterFileWriter


class GdalUtils:
    GDAL_HELP_PATH = 'GDAL_HELP_PATH'
    supportedRasters, supportedOutputRasters = None, None

    @staticmethod
    def runGdal(commands, feedback=None):
        _host.absent('GDAL\'s command line programs', ' '.join(map(str, commands))[:120])

    @staticmethod
    def getConsoleOutput():
        return []

    @staticmethod
    def version():
        from osgeo import gdal

        return int(gdal.VersionInfo())

    readableVersion = version

    @staticmethod
    def getSupportedOutputRasterExtensions():
        return ['tif']

    getSupportedRasterExtensions = getSupportedOutputRasterExtensions

    @staticmethod
    def getFormatShortNameFromFilename(name):
        return QgsRasterFileWriter.driverForExtension(name.rsplit('.', 1)[-1]) or 'GTiff'

    @staticmethod
    def getVectorDriverFromFileName(name):
        from qgis.core import QgsVectorFileWriter

        return QgsVectorFileWriter.driverForExtension(name.rsplit('.', 1)[-1]) or 'ESRI Shapefile'

    @staticmethod
    def escapeAndJoin(strList):
        return ' '.join(f'"{s}"' if ' ' in str(s) and not str(s).startswith('-') else str(s) for s in strList)

    @staticmethod
    def ogrConnectionStringFromLayer(layer):
        return layer.source().split('|')[0]

    ogrConnectionStringAndFormatFromLayer = ogrConnectionStringFromLayer

    @staticmethod
    def ogrLayerName(uri):
        return next((p.split('=', 1)[1] for p in uri.split('|') if p.startswith('layername=')), uri.split('|')[0].rsplit('/', 1)[-1].rsplit('.', 1)[0])

    @staticmethod
    def gdal_crs_string(crs):
        return crs.authid() or crs.toWkt()


