from qgis._toolbox import InvalidOutputExtension, InvalidParameterValue, QgsProcessingAlgorithmDialogBase


class AlgorithmDialogBase(QgsProcessingAlgorithmDialogBase):
    InvalidParameterValue, InvalidOutputExtension = InvalidParameterValue, InvalidOutputExtension
