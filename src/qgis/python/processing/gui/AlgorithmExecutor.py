from qgis.core import QgsFeature, QgsFeatureRequest, QgsProcessingContext, QgsProcessingException, QgsProcessingFeedback, QgsProject
from qgis.utils import iface


def execute(alg, parameters, context=None, feedback=None, catch_exceptions=True):
    """Runs an algorithm: (whether it worked, its results)."""
    try:
        got, ok = alg.run(parameters, context or QgsProcessingContext(), feedback or QgsProcessingFeedback(False), {}, catch_exceptions)
        return ok, got
    except QgsProcessingException as e:
        (feedback or QgsProcessingFeedback()).reportError(str(e))
        if not catch_exceptions:
            raise
        return False, {}


def execute_in_place(alg, parameters, context=None, feedback=None):
    """Runs an algorithm over the active layer's selected features and puts the results in their place."""
    lay = parameters.get('INPUT') or iface.activeLayer()
    context = context or QgsProcessingContext()
    context.setProject(context.project() or QgsProject.instance())
    if lay is None or not hasattr(lay, 'startEditing'):
        raise QgsProcessingException('Layer is not a vector layer')
    if not lay.isEditable() and not lay.startEditing():
        raise QgsProcessingException('Editing is not available for this layer')
    picked = lay.selectedFeatureIds() or lay.allFeatureIds()
    held = lay.materialize(QgsFeatureRequest().setFilterFids(picked))
    ok, got = execute(alg, {**parameters, 'INPUT': held, 'OUTPUT': 'TEMPORARY_OUTPUT'}, context, feedback)
    if not ok:
        return False, {}
    made, fields = context.getMapLayer(got['OUTPUT']), lay.fields()
    lay.beginEditCommand('Edit features in place')
    old, new = list(lay.getFeatures(QgsFeatureRequest().setFilterFids(picked))), list(made.getFeatures())
    if len(old) == len(new):  # one for one: they keep their ids
        for a, b in zip(sorted(old, key=lambda f: f.id()), sorted(new, key=lambda f: f.id())):
            lay.changeGeometry(a.id(), b.geometry())
            for i, f in enumerate(fields):
                j = b.fields().lookupField(f.name())
                if j >= 0 and a.attributes()[i] != b.attributes()[j]:
                    lay.changeAttributeValue(a.id(), i, b.attributes()[j])
    else:
        lay.deleteFeatures(picked)
        more = []
        for b in new:
            f = QgsFeature(fields)
            f.setGeometry(b.geometry())
            f.setAttributes([b.attributes()[j] if j >= 0 else None for j in (b.fields().lookupField(x.name()) for x in fields)])
            more.append(f)
        lay.addFeatures(more)
    lay.endEditCommand()
    lay.triggerRepaint()
    return True, got
