"""Parameter widgets written in Python: the base class plugins derive from, and the factory that makes one for a parameter."""
from qgis._toolbox import InvalidParameterValue, QgsAbstractProcessingParameterWidgetWrapper, QgsProcessingGui, wrapper_for
from qgis.PyQt.QtWidgets import QComboBox, QLabel, QLineEdit

DIALOG_STANDARD = QgsProcessingGui.WidgetType.Standard
DIALOG_BATCH = QgsProcessingGui.WidgetType.Batch
DIALOG_MODELER = QgsProcessingGui.WidgetType.Modeler


class WidgetWrapper(QgsAbstractProcessingParameterWidgetWrapper):
    """A plugin gives `createWidget`, `setValue` and `value`; the window reads and writes through them."""

    NOT_SET_OPTION = '~~~~!!!!NOT SET!!!!~~~~~~~'

    def __init__(self, param, dialog, row=0, col=0, **kwargs):
        super().__init__(param, DIALOG_STANDARD)
        self.dialogType, self.param, self.dialog, self.row, self.col = DIALOG_STANDARD, param, dialog, row, col
        self.widget = self.createWidget(**kwargs)
        self.label = self.createLabel()
        if param.defaultValue() is not None:
            self.setValue(param.defaultValue())

    def createWidget(self, **kwargs):
        return QLineEdit()

    def createLabel(self):
        label = QgsAbstractProcessingParameterWidgetWrapper.createLabel(self)
        return label if isinstance(label, QLabel) else None

    def createWrappedWidget(self, context=None):
        self._w = self.widget[0] if isinstance(self.widget, tuple) else self.widget
        return self._w

    def createWrappedLabel(self):
        self._l = self.label
        return self._l

    def setValue(self, value):
        if isinstance(self.widget, QLineEdit):
            self.widget.setText('' if value is None else str(value))

    def value(self):
        return self.widget.text() if isinstance(self.widget, QLineEdit) else None

    def widgetValue(self):
        return self.value()

    def setWidgetValue(self, value, context):
        self.setValue(value)

    def parameterValue(self):
        return self.value()

    def comboValue(self, validator=None, combobox=None):
        box = combobox or self.widget
        at = box.findText(box.currentText())
        return box.itemData(at) if at >= 0 else box.currentText()

    def setComboValue(self, value, combobox=None):
        box = combobox or self.widget
        at = box.findData(value)
        if at >= 0:
            box.setCurrentIndex(at)
        elif isinstance(box, QComboBox) and box.isEditable():
            box.setEditText('' if value is None else str(value))

    def refresh(self):
        pass


class _Native(WidgetWrapper):
    """The page's own widget for a parameter, for plugins that build on a named wrapper of this module."""

    def createWidget(self, **kwargs):
        from qgis._toolbox import _Field

        self._f = _Field(self.param)
        self._f.widgetValueHasChanged.connect(lambda *_: self.widgetValueHasChanged.emit(self))
        return self._f.createWrappedWidget()

    def createLabel(self):
        return self._f.createWrappedLabel()

    def setValue(self, value):
        self._f.setWidgetValue(value, None)

    def value(self):
        return self._f.widgetValue()

    def postInitialize(self, wrappers):
        self._f.postInitialize([w for w in wrappers if w is not self])


class BasicWidgetWrapper(WidgetWrapper):
    pass


for _name in ('Boolean', 'Crs', 'Extent', 'Point', 'File', 'FixedTable', 'MultipleLayer', 'Number', 'Raster', 'Enum', 'FeatureSource', 'String', 'Expression',
              'VectorLayer', 'TableField', 'Band', 'Range', 'Distance', 'MapLayer', 'Date', 'Color'):
    globals()[_name + 'WidgetWrapper'] = type(_name + 'WidgetWrapper', (_Native,), {'__module__': __name__})


class WidgetWrapperFactory:
    """Makes the widget of a parameter."""

    @staticmethod
    def create_wrapper(param, dialog, row=0, col=0):
        return wrapper_for(param, dialog, row, col)

    create_wrapper_from_class = create_wrapper


__all__ = ['InvalidParameterValue', 'WidgetWrapper', 'BasicWidgetWrapper', 'WidgetWrapperFactory', 'DIALOG_STANDARD', 'DIALOG_BATCH', 'DIALOG_MODELER',
           *(n for n in list(globals()) if n.endswith('WidgetWrapper'))]
