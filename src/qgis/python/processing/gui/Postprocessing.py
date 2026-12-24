from qgis.core import QgsProcessingFeedback, QgsProcessingUtils


def handleAlgorithmResults(alg, context, feedback=None, parameters=None, *_):
    """Adds the layers an algorithm made to the project, as their details say."""
    feedback, wrong = feedback or QgsProcessingFeedback(), []
    for i, details in list(context.layersToLoadOnCompletion().items()):
        lay = QgsProcessingUtils.mapLayerFromString(i, context)
        if lay is None:
            wrong.append(str(i))
            continue
        if details.name:
            lay.setName(details.name)
        project = details.project or context.project()
        owned = context.takeResultLayer(lay.id())
        if project.mapLayer(lay.id()) is None:
            project.addMapLayer(owned or lay)
        after = details.postProcessor()
        if after is not None:
            after.postProcessLayer(lay, context, feedback)
    context.setLayersToLoadOnCompletion({})
    if wrong:
        feedback.reportError('The following layers were not correctly generated.\n' + '\n'.join(f'• {w}' for w in wrong))
    return not wrong
