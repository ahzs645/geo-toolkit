from qgis import _native
from qgis.core import QgsApplication, QgsProcessingAlgorithm, QgsProcessingContext, QgsProcessingException, QgsProcessingFeedback
from qgis.PyQt.QtCore import QCoreApplication

# Ids whose work needs a program or library that a page doesn't have
_ENGINES = {'gdal': 'GDAL', 'grass': 'GRASS GIS', 'grass7': 'GRASS GIS', 'saga': 'SAGA', 'otb': 'Orfeo ToolBox', 'pdal': 'PDAL', 'r': 'R'}


class Processing:
    BASIC_PROVIDERS = []

    @staticmethod
    def initialize():
        _native.add_to(QgsApplication.processingRegistry())

    @staticmethod
    def deinitialize():
        pass

    @staticmethod
    def activateProvider(provider, activate=True):
        pass

    @staticmethod
    def _find(what):
        if isinstance(what, QgsProcessingAlgorithm):
            return what
        Processing.initialize()
        a = QgsApplication.processingRegistry().createAlgorithmById(what)
        if a is None:
            engine = _ENGINES.get(str(what).partition(':')[0])
            raise QgsProcessingException(f'Error: Algorithm {what} not found\n' + (
                f'It needs {engine}, which is not available in the browser yet' if engine else ''))
        return a

    @staticmethod
    def runAlgorithm(algOrName, parameters, onFinish=None, feedback=None, context=None):
        a = Processing._find(algOrName)
        feedback = feedback or QgsProcessingFeedback(False)
        context = context or QgsProcessingContext()
        if context.feedback() is None:
            context.setFeedback(feedback)
        ok, why = a.checkParameterValues(parameters, context)
        if not ok:
            raise QgsProcessingException(f'Unable to execute algorithm\n{why}')
        got, ok = a.run(parameters, context, feedback, {}, False)
        if not ok:
            raise QgsProcessingException('There were errors executing the algorithm.')
        if onFinish is not None:
            onFinish(a, context, feedback)
        else:
            for k, v in got.items():  # layers that only live in the context go to whoever asked
                d = a.outputDefinition(k)
                if d is not None and d.type() in ('outputVector', 'outputRaster', 'outputLayer') and isinstance(v, str):
                    lay = context.takeResultLayer(v)
                    if lay is not None:
                        got[k] = lay
        return got

    @staticmethod
    def tr(text, context='Processing'):
        return QCoreApplication.translate(context, text)


