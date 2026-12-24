from qgis.core import (QgsApplication, QgsProcessingAlgorithm, QgsProcessingContext, QgsProcessingOutputLayerDefinition, QgsProject)
from ..core.Processing import Processing


def algorithmHelp(id):  # noqa: A002
    """Prints an algorithm's parameters and outputs."""
    a = id if isinstance(id, QgsProcessingAlgorithm) else QgsApplication.processingRegistry().algorithmById(id)
    if a is None:
        print(f'Algorithm "{id}" not found.')
        return
    a = a.create()
    print(f'{a.displayName()} ({a.id()})\n')
    if a.shortHelpString():
        print(a.shortHelpString() + '\n')
    print('\n----------------\nInput parameters\n----------------')
    for d in a.parameterDefinitions():
        print(f'\n{d.name()}: {d.description()}\n\n\tParameter type:\t{type(d).__name__}')
        for i, o in enumerate(d.options() if d.type() == 'enum' else ()):
            print(f'\t\t- {i}: {o}')
    print('\n----------------\nOutputs\n----------------')
    for d in a.outputDefinitions():
        print(f'\n{d.name()}:  <{type(d).__name__}>\n\t{d.description()}')


def run(algOrName, parameters, onFinish=None, feedback=None, context=None, is_child_algorithm=False):
    """Runs an algorithm: the results by output name, layers as layers."""
    if onFinish or not is_child_algorithm:
        return Processing.runAlgorithm(algOrName, parameters, onFinish, feedback, context)
    # Inside another algorithm the layers stay in the context, and its id is what's passed on
    return Processing.runAlgorithm(algOrName, parameters, lambda *_: None, feedback, context)


def runAndLoadResults(algOrName, parameters, feedback=None, context=None):
    """Runs it, and adds what it makes to the project."""
    a = Processing._find(algOrName)
    asked = context or QgsProcessingContext()
    asked.setProject(asked.project() or QgsProject.instance())
    parameters = dict(parameters)
    for d in a.parameterDefinitions():
        if d.isDestination() and d.type() in ('sink', 'vectorDestination', 'rasterDestination'):
            v = parameters.get(d.name())
            if v in (None, '') and (d.flags() & d.FlagOptional or not d.createByDefault()):
                continue
            if not isinstance(v, QgsProcessingOutputLayerDefinition):
                v = QgsProcessingOutputLayerDefinition(v if v is not None else 'TEMPORARY_OUTPUT')
            v.destinationProject = asked.project()
            parameters[d.name()] = v
    from ..gui.Postprocessing import handleAlgorithmResults

    return Processing.runAlgorithm(a, parameters, handleAlgorithmResults, feedback, asked)


def createAlgorithmDialog(algOrName, parameters={}):  # noqa: B006
    """The window that asks for an algorithm's parameters; `show()` it."""
    from ..gui.AlgorithmDialog import AlgorithmDialog
    from qgis.utils import iface

    a = Processing._find(algOrName).create()
    d = a.createCustomParametersWidget(iface.mainWindow() if iface else None) or AlgorithmDialog(a, parent=iface.mainWindow() if iface else None)
    if parameters and hasattr(d, 'setParameters'):
        d.setParameters(parameters)
    return d


def execAlgorithmDialog(algOrName, parameters={}):  # noqa: B006
    """Shows that window and waits: the results, or {} if it was closed."""
    d = createAlgorithmDialog(algOrName, parameters)
    d.show()
    d.exec()
    got = d.results() if hasattr(d, 'results') else {}
    d.close()
    return got or {}


__all__ = ['algorithmHelp', 'run', 'runAndLoadResults', 'createAlgorithmDialog', 'execAlgorithmDialog']
