from qgis.core import QgsProcessingAlgorithm, QgsProcessingFeatureBasedAlgorithm
from qgis.PyQt.QtCore import QCoreApplication


class QgisAlgorithm(QgsProcessingAlgorithm):
    def trAlgorithm(self, text, context=''):
        return text, context or self.__class__.__name__

    def tr(self, text, context=''):
        return QCoreApplication.translate(context or self.__class__.__name__, text)

    def createInstance(self):
        return type(self)()


class QgisFeatureBasedAlgorithm(QgsProcessingFeatureBasedAlgorithm):
    trAlgorithm, tr, createInstance = QgisAlgorithm.trAlgorithm, QgisAlgorithm.tr, QgisAlgorithm.createInstance
