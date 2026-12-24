from qgis.core import QgsFeatureRequest, QgsField, QgsPointXY, QgsWkbTypes
from qgis.PyQt.QtCore import QMetaType, QVariant


def resolveFieldIndex(source, attr):
    if isinstance(attr, int):
        return attr
    i = source.fields().lookupField(attr)
    if i == -1:
        raise ValueError(f'Wrong field name: {attr}')
    return i


def values(source, *attributes):
    """The numbers of some fields, by field."""
    at = {a: resolveFieldIndex(source, a) for a in attributes}
    out = {k: [] for k in attributes}
    for f in source.getFeatures(QgsFeatureRequest().setSubsetOfAttributes(list(at.values()))):
        for a, i in at.items():
            try:
                out[a].append(float(str(f.attributes()[i])))
            except ValueError:
                out[a].append(0.0)
    return out


def convert_nulls(values, replacement=None):  # noqa: A002
    return [i if i is not None and i != QVariant() else replacement for i in values]


def testForUniqueness(fieldList1, fieldList2):
    out, taken = [], {f.name().lower() for f in fieldList1}
    for f in fieldList2:
        name, n = f.name(), 2
        while name.lower() in taken:
            name, n = f'{f.name()}_{n}', n + 1
        taken.add(name.lower())
        g = QgsField(f)
        g.setName(name)
        out.append(g)
    return out


def createUniqueFieldName(fieldName, fieldList):
    names = {f.name().lower() for f in fieldList}
    if fieldName[:10].lower() not in names:
        return fieldName
    return next(n for n in (f'{fieldName[:8]}_{i}' for i in range(1, 1000)) if n.lower() not in names)


def findOrCreateField(layer, fieldList, fieldName, fieldLen=24, fieldPrec=15):
    i = layer.dataProvider().fieldNameIndex(fieldName)
    if i == -1:
        i = len(fieldList)
        fieldList.append(QgsField(fieldName, QMetaType.Type.Double, '', fieldLen, fieldPrec))
    return i, fieldList


def extractPoints(geom):
    return [QgsPointXY(p.x(), p.y()) for p in geom.vertices()]


def simpleMeasure(geom, method=0, ellips=None, crs=None):
    if QgsWkbTypes.geometryType(geom.wkbType()) == 0:
        p = geom.asPoint()
        return p.x(), p.y()
    return (geom.area(), geom.length()) if geom.type() == 2 else (geom.length(), None)


def checkMinDistance(point, index, distance, points):
    if distance == 0:
        return True
    near = index.nearestNeighbor(point, 1)
    return not near or near[0] not in points or points[near[0]].sqrDist(point) >= distance ** 2


