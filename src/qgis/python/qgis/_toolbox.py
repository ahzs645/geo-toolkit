"""The toolbox's windows: a widget for every kind of parameter, the window that asks for them and runs the algorithm, and the
panel that lists the algorithms."""
import importlib
import time
from html import escape

from . import _host
from ._enums import scoped
from .core import (NULL, Qgis, QgsApplication, QgsCoordinateReferenceSystem, QgsFieldProxyModel, QgsMapLayer, QgsMapLayerProxyModel, QgsProcessingAlgorithm,
                   QgsProcessingContext, QgsProcessingException, QgsProcessingFeatureSourceDefinition, QgsProcessingFeedback, QgsProcessingOutputLayerDefinition,
                   QgsProcessingUtils, QgsProject, QgsProperty, QgsRasterLayer, QgsReferencedPointXY, QgsReferencedRectangle, QgsUnitTypes, QgsVectorLayer)
from .gui import (QgsCheckableComboBox, QgsCollapsibleGroupBox, QgsColorButton, QgsDateTimeEdit, QgsDoubleSpinBox, QgsExtentWidget, QgsFieldComboBox,
                  QgsFieldExpressionWidget, QgsFileWidget, QgsMapLayerComboBox, QgsMapToolEmitPoint, QgsMessageBar, QgsPanelWidget, QgsProjectionSelectionWidget,
                  QgsScaleWidget, QgsSpinBox)
from .PyQt.QtCore import QCoreApplication, QObject, Qt, pyqtSignal
from .PyQt.QtGui import QColor
from .PyQt.QtWidgets import (QAction, QCheckBox, QComboBox, QDialog, QDialogButtonBox, QDockWidget, QFileDialog, QHBoxLayout, QLabel, QLineEdit, QMenu,
                             QPlainTextEdit, QProgressBar, QPushButton, QScrollArea, QTableWidget, QTableWidgetItem, QTabWidget, QTextBrowser, QToolButton,
                             QTreeWidget, QTreeWidgetItem, QVBoxLayout, QWidget)

_TEMP = 'TEMPORARY_OUTPUT'


class QgsProcessingGui:
    pass


scoped(QgsProcessingGui, 'WidgetType', Standard=0, Batch=1, Modeler=2)


class QgsProcessingContextGenerator:
    def processingContext(self):
        raise NotImplementedError


class QgsProcessingParametersGenerator:
    def createProcessingParameters(self, *_):
        raise NotImplementedError


class QgsProcessingParameterWidgetContext:
    """What a parameter's widget may look at: the map, the messages, the project."""

    def __init__(self):
        self._v = {}

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        if name.startswith('set') and len(name) > 3:
            return lambda v: self._v.__setitem__(name[3:].lower(), v)
        return lambda: self._v.get(name.lower())


class QgsAbstractProcessingParameterWidgetWrapper(QObject):
    """One parameter in a window: its label, its widget, and the value between them."""

    widgetValueHasChanged = pyqtSignal(object)

    def __init__(self, parameter=None, type=0, parent=None):  # noqa: A002
        super().__init__(parent)
        self._d, self._kind, self._w, self._l, self._x = parameter, type, None, None, QgsProcessingParameterWidgetContext()
        self._dialog_of, self._from, self._others = None, None, []

    def type(self):  # noqa: A003
        return self._kind

    def parameterDefinition(self):
        return self._d

    def createWidget(self):
        raise NotImplementedError('A parameter widget must implement createWidget()')

    def createLabel(self):
        text = self._d.description() or self._d.name()
        if self._d.flags() & self._d.FlagOptional:
            text += ' [optional]'
        label = QLabel(text)
        label.setToolTip(self._d.help() or self._d.name())
        return label

    def createWrappedWidget(self, context=None):
        if self._w is None:
            self._w = self.createWidget()
            if context is not None and self._d.defaultGuiValue() is not None:
                self.setWidgetValue(self._d.defaultGuiValue(), context)
        return self._w

    def createWrappedLabel(self):
        if self._l is None:
            self._l = self.createLabel()
        return self._l

    def wrappedWidget(self):
        return self._w

    def wrappedLabel(self):
        return self._l

    def setWidgetValue(self, value, context):
        raise NotImplementedError('A parameter widget must implement setWidgetValue()')

    def widgetValue(self):
        raise NotImplementedError('A parameter widget must implement widgetValue()')

    def setParameterValue(self, value, context):
        self.setWidgetValue(value, context)

    def parameterValue(self):
        return self.widgetValue()

    def customProperties(self):
        return {}

    def setWidgetContext(self, x):
        self._x = x

    def widgetContext(self):
        return self._x

    def setDialog(self, d):
        self._dialog_of = d

    def registerProcessingContextGenerator(self, g):
        self._from = g

    registerProcessingParametersGenerator = registerProcessingContextGenerator

    def postInitialize(self, wrappers):
        self._others = list(wrappers)

    def linkedVectorLayer(self):
        return None

    def stretch(self):
        return 0


class _Field(QgsAbstractProcessingParameterWidgetWrapper):
    """The widgets that come with the page, one maker for each kind of parameter (the `_as_…` methods at the end).

    A maker gives (the widget, a function that reads it, a function that writes it, the signals that tell of a change)."""

    def __init__(self, parameter, type=0, parent=None):  # noqa: A002
        super().__init__(parameter, type, parent)
        self._property, self._read, self._write, self._quiet, self._on_layer = None, None, None, False, None

    def createWidget(self):
        make = getattr(self, '_as_' + self._d.type(), None)
        w, self._read, self._write, told = (make or self._as_string)()
        for s in told:
            s.connect(self._changed)
        w.setToolTip(self._d.help() or self._d.name())
        return w

    def createLabel(self):
        return None if self._d.type() == 'boolean' else super().createLabel()

    def _changed(self, *_):
        if not self._quiet:
            self._property = None
            self.widgetValueHasChanged.emit(self)

    def setWidgetValue(self, value, context):
        self._property = value if isinstance(value, QgsProperty) and value.propertyType() else None
        if self._property is None:
            self._quiet = True
            try:
                self._write(None if value == NULL else value)
            finally:
                self._quiet = False
        self.widgetValueHasChanged.emit(self)

    def widgetValue(self):
        return self._property if self._property is not None else self._read()

    # A parameter that follows another one's layer

    def postInitialize(self, wrappers):
        super().postInitialize(wrappers)
        names = [n for n in (self._d.dependsOnOtherParameters() or ()) if n]
        for w in wrappers:
            if w.parameterDefinition() is not None and w.parameterDefinition().name() in names:
                w.widgetValueHasChanged.connect(self._follow)
                self._follow(w)

    def _follow(self, other):
        if self._on_layer is None:
            return
        v = other.parameterValue()
        if isinstance(v, (list, tuple)):
            v = v[0] if v else None
        if isinstance(v, QgsProcessingFeatureSourceDefinition):
            v = v.source.staticValue()
        if isinstance(v, str) and v:
            v = QgsProcessingUtils.mapLayerFromString(v, _context())
        self._on_layer(v)

    # Small pieces

    def _optional(self):
        return bool(self._d.flags() & self._d.FlagOptional)

    def _beside(self, first, *more):
        w = QWidget()
        lay = QHBoxLayout(w)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(first, 1)
        for x in more:
            lay.addWidget(x)
        return w

    def _checks(self, options, keys=None):
        """A list to tick: (widget, read, write)."""
        box, keys = QgsCheckableComboBox(), keys if keys is not None else list(range(len(options)))
        for text, key in zip(options, keys):
            box.addItemWithCheckState(str(text), Qt.CheckState.Unchecked, key)

        def write(v):
            some = v if isinstance(v, (list, tuple)) else str(v).split(',' if ',' in str(v) else ';') if v not in (None, '') else []
            some = {str(x) for x in some}
            for i in range(box.count()):
                box.setItemCheckState(i, Qt.CheckState.Checked if str(box.itemData(i)) in some else Qt.CheckState.Unchecked)

        return box, box.checkedItemsData, write

    # The kinds

    def _as_string(self):
        if self._d.type() == 'string' and self._d.multiLine():
            w = QPlainTextEdit()
            w.setMaximumHeight(90)
            return w, w.toPlainText, lambda v: w.setPlainText('' if v is None else str(v)), [w.textChanged]
        w = QLineEdit()
        return w, w.text, lambda v: w.setText('' if v is None else str(v)), [w.textChanged]

    def _as_boolean(self):
        w = QCheckBox(self._d.description() or self._d.name())
        return w, w.isChecked, lambda v: w.setChecked(str(v).lower() in ('true', '1', 'yes')), [w.toggled]

    def _spin(self, whole, low, high):
        w = (QgsSpinBox if whole else QgsDoubleSpinBox)()
        most = 2147483647 if whole else 1e12
        low, high = max(low, -most), min(high, most)
        step = 1
        if not whole:
            w.setDecimals(6)
            step = 1 if high - low > 100 else 0.1
        empty = self._optional()
        w.setRange(low - step if empty else low, high)
        w.setSingleStep(step)
        if empty:
            w.setSpecialValueText('Not set')
        else:
            w.setValue(max(low, 0))

        def read():
            v = w.value()
            return None if empty and v < low else v

        def write(v):
            if v is None:
                w.setValue(low - step if empty else max(low, 0))
            else:
                w.setValue(int(float(v)) if whole else float(v))

        write(None)
        return w, read, write, [w.valueChanged]

    def _as_number(self):
        return self._spin(int(self._d.dataType()) == 0, self._d.minimum(), self._d.maximum())

    def _as_distance(self):
        spin, read, write, told = self._as_number()
        unit = QLabel('')

        def follow(x):
            crs = x if isinstance(x, QgsCoordinateReferenceSystem) else x.crs() if isinstance(x, QgsMapLayer) else QgsCoordinateReferenceSystem()
            if isinstance(x, str) and x:
                crs = QgsCoordinateReferenceSystem(x)
            unit.setText(QgsUnitTypes.toString(crs.mapUnits()) if crs.isValid() else '')

        self._on_layer = follow
        return self._beside(spin, unit), read, write, told

    _as_area = _as_distance

    def _as_duration(self):
        return self._as_number()

    def _as_scale(self):
        w = QgsScaleWidget()
        return w, w.scale, lambda v: w.setScale(float(v)) if v is not None else None, [w.scaleChanged]

    def _as_range(self):
        whole = int(self._d.type_() if hasattr(self._d, 'type_') else self._d._v.get('type', 0)) == 0
        a, b = (QgsSpinBox(), QgsSpinBox()) if whole else (QgsDoubleSpinBox(), QgsDoubleSpinBox())
        for w in (a, b):
            w.setRange(-1000000000, 1000000000)

        def write(v):
            got = v if isinstance(v, (list, tuple)) else str(v).split(',') if v else (0, 0)
            for w, x in zip((a, b), got):
                w.setValue(int(float(x)) if whole else float(x))

        return self._beside(self._beside(a, QLabel('to')), b), lambda: [a.value(), b.value()], write, [a.valueChanged, b.valueChanged]

    def _as_enum(self):
        options, texts = list(self._d.options()), self._d.usesStaticStrings()
        if self._d.allowMultiple():
            w, read, write = self._checks(options, options if texts else None)
            return w, read, write, [w.checkedItemsChanged]
        w = QComboBox()
        if self._optional():
            w.addItem('[Not selected]', None)
        for i, t in enumerate(options):
            w.addItem(str(t), t if texts else i)

        def write(v):
            v = v[0] if isinstance(v, (list, tuple)) and v else v
            at = next((i for i in range(w.count()) if str(w.itemData(i)) == str(v)), -1)
            if at >= 0 or v is None:
                w.setCurrentIndex(max(at, 0))

        return w, w.currentData, write, [w.currentIndexChanged]

    def _layers(self, filters, more=()):
        box, files = QgsMapLayerComboBox(), []
        if filters is not None:
            box.setFilters(filters)
        if self._optional():
            box.setAllowEmptyLayer(True)
        button = QToolButton()
        button.setText('…')
        button.setToolTip('Browse for a file')

        def put(path):
            if path not in files:
                files.append(path)
                box.setAdditionalItems(files)
            box.setCurrentIndex(box.findText(path))

        def ask(*_):
            path, _kind = QFileDialog.getOpenFileName(None, self._d.description(), '', 'All files (*.*)')
            if path:
                put(path)

        button.clicked.connect(ask)

        def read():
            lay = box.currentLayer()
            return lay.id() if lay is not None else box.currentText() or None if box.currentText() in files else None

        def write(v):
            if v is None:
                if self._optional():
                    box.setLayer(None)
                return
            lay = v if isinstance(v, QgsMapLayer) else QgsProject.instance().mapLayer(str(v)) or next(iter(QgsProject.instance().mapLayersByName(str(v))), None)
            if lay is not None and QgsProject.instance().mapLayer(lay.id()) is not None:
                box.setLayer(lay)
            elif isinstance(v, str):
                put(v)

        return box, self._beside(box, *more, button), read, write

    def _as_source(self):
        only = QCheckBox('Selected features only')
        filters = QgsMapLayerProxyModel.Filter(_filters(self._d.dataTypes()))
        box, w, read, write = self._layers(filters)
        whole = QWidget()
        lay = QVBoxLayout(whole)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(w)
        if self._d.type() == 'source':
            lay.addWidget(only)
        extra = {}

        def look(*_):
            lay = box.currentLayer()
            some = isinstance(lay, QgsVectorLayer) and lay.selectedFeatureCount() > 0
            only.setEnabled(some)
            if not some:
                only.setChecked(False)
            if some and lay is not extra.get('watched'):
                extra['watched'] = lay
            if isinstance(lay, QgsVectorLayer) and lay not in extra.setdefault('heard', []):
                extra['heard'].append(lay)
                lay.selectionChanged.connect(look)

        box.layerChanged.connect(look)
        look()

        def get():
            v, given = read(), extra.get('given')
            if v is None or not (only.isChecked() or given):
                return v
            d = QgsProcessingFeatureSourceDefinition(v, only.isChecked())
            if given:
                d.featureLimit, d.flags, d.geometryCheck, d.filterExpression = given.featureLimit, given.flags, given.geometryCheck, given.filterExpression
            return d

        def put(v):
            extra['given'] = None
            if isinstance(v, QgsProcessingFeatureSourceDefinition):
                extra['given'] = v
                write(v.source.staticValue())
                look()
                only.setChecked(bool(v.selectedFeaturesOnly))
            else:
                write(v)
                look()

        return whole, get, put, [box.layerChanged, box.currentIndexChanged, only.toggled]

    def _as_vector(self):
        return self._as_source()

    def _as_raster(self):
        box, w, read, write = self._layers(QgsMapLayerProxyModel.Filter.RasterLayer)
        return w, read, write, [box.layerChanged, box.currentIndexChanged]

    def _as_layer(self):
        kinds = self._d.dataTypes()
        box, w, read, write = self._layers(QgsMapLayerProxyModel.Filter(_filters(kinds)) if kinds else None)
        return w, read, write, [box.layerChanged, box.currentIndexChanged]

    def _as_multilayer(self):
        kind = int(self._d.layerType())
        if kind == 4:  # files
            w = QgsFileWidget()
            w.setStorageMode(QgsFileWidget.StorageMode.GetMultipleFiles)
            return w, lambda: QgsFileWidget.splitFilePaths(w.filePath()), lambda v: w.setFilePath(' '.join(f'"{x}"' for x in v or ())), [w.fileChanged]
        layers = [x for x in QgsProject.instance().mapLayers().values() if _of_kind(x, kind)]
        w, read, write = self._checks([x.name() for x in layers], [x.id() for x in layers])
        w.setDefaultText('0 inputs selected')

        def put(v):
            some = v if isinstance(v, (list, tuple)) else [v] if v else []
            write([x.id() if isinstance(x, QgsMapLayer) else x for x in some])

        return w, read, put, [w.checkedItemsChanged]

    def _as_field(self):
        if self._d.allowMultiple():
            w, held = QgsCheckableComboBox(), {'v': None}

            def follow(lay):
                was = held['v'] if held['v'] is not None else w.checkedItems()
                w.clear()
                every = self._d.defaultToAllFields() and held['v'] is None and not was
                fields = lay.fields() if isinstance(lay, QgsVectorLayer) else []
                kind = int(self._d.dataType())
                for f in fields:
                    if kind < 0 or kind == 0 and f.isNumeric() or kind == 1 and int(f.type()) == 10 or kind == 2 and int(f.type()) in (14, 15, 16) or kind > 2:
                        w.addItemWithCheckState(f.name(), Qt.CheckState.Checked if every or f.name() in was else Qt.CheckState.Unchecked, f.name())

            def write(v):
                held['v'] = list(v) if isinstance(v, (list, tuple)) else str(v).split(';') if v else []
                w.setCheckedItems(held['v'])

            self._on_layer = follow
            return w, w.checkedItems, write, [w.checkedItemsChanged]
        w, held = QgsFieldComboBox(), {}
        w.setAllowEmptyFieldName(self._optional())
        w.setFilters(QgsFieldProxyModel.Filter({0: _NUMERIC, 1: _TEXTS, 2: _DATES}.get(int(self._d.dataType()), _ANY)))

        def follow(lay):
            w.setLayer(lay if isinstance(lay, QgsVectorLayer) else None)
            if held.get('v'):
                w.setField(held['v'])

        def write(v):
            held['v'] = v[0] if isinstance(v, (list, tuple)) and v else v
            w.setField(held['v'] or '')

        self._on_layer = follow
        return w, lambda: w.currentField() or None, write, [w.fieldChanged]

    def _as_expression(self):
        w = QgsFieldExpressionWidget()
        self._on_layer = lambda lay: w.setLayer(lay if isinstance(lay, QgsVectorLayer) else None)
        return w, w.expression, lambda v: w.setField('' if v is None else str(v)), [w.fieldChanged]

    def _as_band(self):
        many = self._d.allowMultiple()
        w, held = QgsCheckableComboBox() if many else QComboBox(), {'v': None}

        def names(lay):
            return [f'Band {i + 1}' for i in range(lay.bandCount())] if isinstance(lay, QgsRasterLayer) else []

        def write(v):
            held['v'] = v
            some = [str(x) for x in (v if isinstance(v, (list, tuple)) else [v])]
            for i in range(w.count()):
                if many:
                    w.setItemCheckState(i, Qt.CheckState.Checked if str(w.itemData(i)) in some else Qt.CheckState.Unchecked)
                elif str(w.itemData(i)) == some[0]:
                    w.setCurrentIndex(i)

        def follow(lay):
            w.clear()
            if self._optional() and not many:
                w.addItem('Not set', None)
            for i, n in enumerate(names(lay)):
                if many:
                    w.addItemWithCheckState(n, Qt.CheckState.Unchecked, i + 1)
                else:
                    w.addItem(n, i + 1)
            if held['v'] is not None:
                write(held['v'])

        self._on_layer = follow
        return w, w.checkedItemsData if many else w.currentData, write, [w.checkedItemsChanged if many else w.currentIndexChanged]

    def _as_crs(self):
        w = QgsProjectionSelectionWidget()

        def write(v):
            v = v.crs() if isinstance(v, QgsMapLayer) else QgsProject.instance().crs() if v == 'ProjectCrs' else v
            w.setCrs(v if isinstance(v, QgsCoordinateReferenceSystem) else QgsCoordinateReferenceSystem(str(v or '')))

        return w, lambda: w.crs() if w.crs().isValid() else None, write, [w.crsChanged]

    def _as_extent(self):
        w = QgsExtentWidget()
        canvas = _canvas()
        if canvas is not None:
            w.setMapCanvas(canvas)
            w.setOutputCrs(QgsProject.instance().crs())
            w.setCurrentExtent(canvas.extent(), QgsProject.instance().crs())

        def read():
            if not w.isValid():
                return None
            r, crs = w.outputExtent(), w.outputCrs().authid()
            return f'{r.xMinimum():.9f},{r.xMaximum():.9f},{r.yMinimum():.9f},{r.yMaximum():.9f}' + (f' [{crs}]' if crs else '')

        def write(v):
            if v is None:
                return
            r, crs = _extent(v)
            if r is not None:
                w.setOutputExtentFromUser(r, crs)

        return w, read, write, [w.extentChanged]

    def _as_point(self):
        w, pick, held = QLineEdit(), QToolButton(), {}
        pick.setText('…')
        pick.setToolTip('Point on canvas')

        def start(*_):
            canvas, window = _canvas(), w.window()
            if canvas is None:
                return
            held['old'], held['tool'] = canvas.mapTool(), QgsMapToolEmitPoint(canvas)

            def got(p, *_):
                w.setText(f'{p.x():.6f},{p.y():.6f} [{QgsProject.instance().crs().authid()}]')
                canvas.setMapTool(held['old']) if held['old'] is not None else canvas.unsetMapTool(held['tool'])
                window.show()

            held['tool'].canvasClicked.connect(got)
            canvas.setMapTool(held['tool'])
            window.hide() if not getattr(window, 'isModal', lambda: False)() else window.setWindowOpacity(0.2)

        pick.clicked.connect(start)

        def write(v):
            if isinstance(v, QgsReferencedPointXY):
                v = f'{v.x()!r},{v.y()!r} [{v.crs().authid()}]'
            elif hasattr(v, 'x') and hasattr(v, 'y'):
                v = f'{v.x()!r},{v.y()!r}'
            w.setText('' if v is None else str(v))

        return self._beside(w, pick), lambda: w.text() or None, write, [w.textChanged]

    def _as_color(self):
        w = QgsColorButton()
        w.setAllowOpacity(bool(self._d.opacityEnabled()))
        return w, w.color, lambda v: w.setColor(v if isinstance(v, QColor) else QColor(str(v))) if v else None, [w.colorChanged]

    def _as_datetime(self):
        w = QgsDateTimeEdit()
        kind = int(self._d.dataType())
        read = (w.dateTime, w.date, w.time)[kind]

        def write(v):
            if v is not None:
                (w.setDate if hasattr(v, 'year') and not hasattr(v, 'time') else w.setTime if hasattr(v, 'hour') else w.setDateTime)(v)

        return w, read, write, [w.dateTimeChanged]

    def _as_file(self):
        w = QgsFileWidget()
        folder = int(self._d.behavior()) == 1
        w.setStorageMode(QgsFileWidget.StorageMode.GetDirectory if folder else QgsFileWidget.StorageMode.GetFile)
        w.setFilter(self._d.fileFilter() or (f'{self._d.extension().upper()} files (*.{self._d.extension()})' if self._d.extension() else ''))
        return w, lambda: w.filePath() or None, lambda v: w.setFilePath('' if v is None else str(v)), [w.fileChanged]

    def _table(self, columns, fixed=False, rows=0):
        """Rows to fill in: (widget, table)."""
        t, whole = QTableWidget(rows, len(columns)), QWidget()
        t.setHorizontalHeaderLabels([str(c) for c in columns])
        t.setMinimumHeight(120)
        lay, side = QHBoxLayout(whole), QVBoxLayout()
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(t, 1)
        if not fixed:
            for text, tip, act in (('+', 'Add a row', lambda *_: t.insertRow(t.rowCount())),
                                   ('−', 'Remove the row', lambda *_: t.removeRow(t.currentRow() if t.currentRow() >= 0 else t.rowCount() - 1))):
                b = QToolButton()
                b.setText(text)
                b.setToolTip(tip)
                b.clicked.connect(act)
                side.addWidget(b)
            side.addStretch(1)
            lay.addLayout(side)
        return whole, t

    def _as_matrix(self):
        heads = list(self._d.headers()) or ['Value']
        w, t = self._table(heads, self._d.hasFixedNumberRows(), self._d.numberRows())

        def write(v):
            v = list(v) if isinstance(v, (list, tuple)) else str(v).split(',') if v else []
            t.setRowCount(max(len(v) // len(heads), self._d.numberRows() if not v else 0))
            for i, x in enumerate(v):
                t.setItem(i // len(heads), i % len(heads), QTableWidgetItem(str(x)))

        def read():
            cell = lambda r, c: t.item(r, c).text() if t.item(r, c) is not None else ''  # noqa: E731
            return [cell(r, c) for r in range(t.rowCount()) for c in range(len(heads))]

        return w, read, write, [t.itemChanged]

    def _plan(self, keys, start):
        """The tables of fields: an expression, a name and a type in each row."""
        w, t = self._table([k.replace('_', ' ').capitalize() for k in keys])

        def write(v):
            v = v or []
            t.setRowCount(len(v))
            for r, row in enumerate(v):
                for c, k in enumerate(keys):
                    t.setItem(r, c, QTableWidgetItem(str(row.get(k, ''))))

        def read():
            out = []
            for r in range(t.rowCount()):
                row = {k: t.item(r, c).text() if t.item(r, c) is not None else '' for c, k in enumerate(keys)}
                if row.get('name'):
                    row.update({k: int(row.get(k) or 0) for k in ('type', 'length', 'precision')})
                    out.append(row)
            return out

        def follow(lay):
            if isinstance(lay, QgsVectorLayer):
                write([start(f) for f in lay.fields()])

        self._on_layer = follow
        return w, read, write, [t.itemChanged]

    def _as_fields_mapping(self):
        return self._plan(('expression', 'name', 'type', 'length', 'precision'), lambda f: dict(
            expression=f'"{f.name()}"', name=f.name(), type=int(f.type()), length=f.length(), precision=f.precision()))

    def _as_aggregates(self):
        return self._plan(('input', 'aggregate', 'delimiter', 'name', 'type', 'length', 'precision'), lambda f: dict(
            input=f'"{f.name()}"', aggregate='sum' if f.isNumeric() else 'concatenate', delimiter=',', name=f.name(), type=int(f.type()),
            length=f.length(), precision=f.precision()))

    # What an algorithm makes

    def _save(self, layer, folder=False):
        w, held = QgsFileWidget(), {}
        w.setStorageMode(QgsFileWidget.StorageMode.GetDirectory if folder else QgsFileWidget.StorageMode.SaveFile)
        w.setFilter({'sink': 'GeoPackage (*.gpkg);;Shapefile (*.shp);;GeoJSON (*.geojson);;CSV (*.csv)', 'rasterDestination': 'GeoTIFF (*.tif)'}.get(
            'sink' if self._d.type() == 'vectorDestination' else self._d.type(), self._d.__dict__.get('_v', {}).get('fileFilter', '')) or '')
        skip = self._optional() and not self._d.createByDefault()
        w.lineEdit().setPlaceholderText('[Skip output]' if skip else '[Create temporary layer]' if layer else '[Save to temporary file]')
        check, told = None, [w.fileChanged]
        if layer:
            check = QCheckBox('Open output file after running algorithm')
            check.setChecked(not skip)
            told.append(check.toggled)
            whole = QWidget()
            lay = QVBoxLayout(whole)
            lay.setContentsMargins(0, 0, 0, 0)
            lay.addWidget(w)
            lay.addWidget(check)
        self._open = check

        def read():
            path = w.filePath()
            if not path and skip and not (check is not None and check.isChecked()):
                return None
            v = path or (_TEMP if layer else self._d.generateTemporaryDestination())
            if not layer:
                return v
            d = QgsProcessingOutputLayerDefinition(v, QgsProject.instance() if check.isChecked() else None)
            for k in ('destinationName', 'createOptions', 'remappingDefinition'):
                if held.get('given') is not None:
                    setattr(d, k, getattr(held['given'], k))
            return d

        def write(v):
            held['given'] = None
            if isinstance(v, QgsProcessingOutputLayerDefinition):
                held['given'] = v
                if check is not None:
                    check.setChecked(v.destinationProject is not None)
                v = v.sink.staticValue()
            w.setFilePath('' if v in (None, _TEMP, 'memory:') else str(v))

        return whole if layer else w, read, write, told

    def _as_sink(self):
        return self._save(True)

    def _as_vectorDestination(self):
        return self._save(True)

    def _as_rasterDestination(self):
        return self._save(True)

    def _as_fileDestination(self):
        return self._save(False)

    def _as_folderDestination(self):
        return self._save(False, True)


_ANY, _NUMERIC, _TEXTS, _DATES = (getattr(QgsFieldProxyModel.Filter, n) for n in ('AllTypes', 'Numeric', 'String', 'Date'))


def _filters(kinds):
    """The layer combo's filter for a parameter's source types."""
    f, out = QgsMapLayerProxyModel.Filter, 0
    table = {-2: f.All, -1: f.HasGeometry, 0: f.PointLayer, 1: f.LineLayer, 2: f.PolygonLayer, 3: f.RasterLayer, 5: f.VectorLayer, 6: f.MeshLayer}
    for k in kinds or [5]:
        out |= int(table.get(int(k), f.VectorLayer))
    return out


def _of_kind(layer, kind):
    if isinstance(layer, QgsRasterLayer):
        return kind in (3, -2)
    if not isinstance(layer, QgsVectorLayer):
        return kind == -2
    return kind in (-2, 5) or layer.isSpatial() and (kind == -1 or kind == int(layer.geometryType()))


def _canvas():
    from . import utils

    return utils.iface.mapCanvas() if utils.iface is not None else None


def _window():
    from . import utils

    return utils.iface.mainWindow() if utils.iface is not None else None


def _context():
    c = QgsProcessingContext()
    c.setProject(QgsProject.instance())
    return c


def _extent(v):
    from .core._processing import QgsProcessingParameterExtent, QgsProcessingParameters

    d, c = QgsProcessingParameterExtent('E'), _context()
    r = QgsProcessingParameters.parameterAsExtent(d, {'E': v}, c)
    if r.isNull():
        return None, None
    crs = v.crs() if isinstance(v, QgsReferencedRectangle) else QgsProcessingParameters.parameterAsExtentCrs(d, {'E': v}, c)
    return r, crs if crs.isValid() else QgsProject.instance().crs()


# Who makes the widget of a parameter


class QgsProcessingParameterWidgetFactoryInterface:
    """What a plugin gives to have its own widget for a kind of parameter."""

    def parameterType(self):
        raise NotImplementedError

    def createWidgetWrapper(self, parameter, type):  # noqa: A002
        raise NotImplementedError

    def compatibleParameterTypes(self):
        return []

    compatibleOutputTypes = compatibleDataTypes = compatibleParameterTypes


class QgsProcessingGuiRegistry(QObject):
    def __init__(self):
        super().__init__(None)
        self._all = {}

    def addParameterWidgetFactory(self, f):
        if f is None or f.parameterType() in self._all:
            return False
        self._all[f.parameterType()] = f
        return True

    def removeParameterWidgetFactory(self, f):
        if f is not None:
            self._all.pop(f.parameterType(), None)

    def createParameterWidgetWrapper(self, parameter, type=0):  # noqa: A002
        f = self._all.get(parameter.type())
        return f.createWidgetWrapper(parameter, type) if f is not None else _Field(parameter, type)

    def addAlgorithmConfigurationWidgetFactory(self, *_):
        return True

    def removeAlgorithmConfigurationWidgetFactory(self, *_):
        pass

    def algorithmConfigurationWidget(self, *_):
        return None


_registry = None


def registry():
    global _registry
    _registry = _registry or QgsProcessingGuiRegistry()
    return _registry


def wrapper_for(parameter, dialog, row=0, col=0):
    """The wrapper of a parameter: its own class when its metadata names one."""
    own = parameter.metadata().get('widget_wrapper') if parameter.metadata() else None
    more = {}
    if isinstance(own, dict):
        own, more = own.get('class'), {k: v for k, v in own.items() if k != 'class'}
    if isinstance(own, str):
        if own.startswith(('processing.algs.gdal', 'processing.gui.wrappers.')) and not _exists(own):
            own = None
        else:
            where, _, name = own.rpartition('.')
            own = getattr(importlib.import_module(where), name)
    if own is None:
        return registry().createParameterWidgetWrapper(parameter, QgsProcessingGui.WidgetType.Standard)
    from processing.gui.wrappers import WidgetWrapper

    return own(parameter, dialog, row, col, **more) if issubclass(own, WidgetWrapper) else own(parameter, QgsProcessingGui.WidgetType.Standard)


def _exists(path):
    where, _, name = path.rpartition('.')
    try:
        return hasattr(importlib.import_module(where), name)
    except ImportError:
        return False


class ParametersPanel(QgsPanelWidget):
    """The parameters of an algorithm, one under the other; the advanced ones folded away."""

    def __init__(self, parent=None, alg=None, in_place=False, active_layer=None):
        super().__init__(parent)
        self.alg_, self.in_place, self.active_layer = alg, in_place, active_layer
        self.wrappers, self.extra_parameters, self.context = {}, {}, _context()
        out = QVBoxLayout(self)
        out.setContentsMargins(0, 0, 0, 0)
        area, inside = QScrollArea(), QWidget()
        area.setWidgetResizable(True)
        self._rows = QVBoxLayout(inside)
        area.setWidget(inside)
        out.addWidget(area)
        self.initWidgets()

    def algorithm(self):
        return self.alg_

    alg = algorithm

    def initWidgets(self):
        more = None
        shared = QgsProcessingParameterWidgetContext()
        shared.setMapCanvas(_canvas())
        shared.setProject(QgsProject.instance())
        for d in self.alg_.parameterDefinitions():
            if d.flags() & d.FlagHidden or self.in_place and d.name() in ('INPUT', 'OUTPUT'):
                continue
            to = self._rows
            if d.flags() & d.FlagAdvanced:
                if more is None:
                    more = QgsCollapsibleGroupBox('Advanced Parameters')
                    more.setObjectName('grpAdvanced')
                    more.setCollapsed(True)
                    QVBoxLayout(more)
                to = QWidget.layout(more)
            w = wrapper_for(d, self.window())
            w.setWidgetContext(shared)
            w.registerProcessingContextGenerator(self)
            self.wrappers[d.name()] = w
            widget = w.createWrappedWidget(self.context)
            label = w.createWrappedLabel()
            if label is not None:
                to.addWidget(label)
            if widget is not None:
                to.addWidget(widget, w.stretch())
        if more is not None:
            self._rows.addWidget(more)
        self._rows.addStretch(1)
        for w in list(self.wrappers.values()):
            w.postInitialize(list(self.wrappers.values()))

    def processingContext(self):
        return self.context

    def setParameters(self, parameters):
        self.extra_parameters = {k: v for k, v in parameters.items() if k not in self.wrappers}
        for k, v in parameters.items():
            if k in self.wrappers:
                self.wrappers[k].setParameterValue(v, self.context)

    def createProcessingParameters(self, *_):
        """The values as they stand; an exception that names the parameter where one is missing."""
        out = dict(self.extra_parameters)
        for d in self.alg_.parameterDefinitions():
            w = self.wrappers.get(d.name())
            if w is None:
                continue
            v = w.parameterValue()
            given = v if v is not None else d.defaultValue()
            if not d.checkValueIsAcceptable(v, self.context) and not (d.isDestination() and v is None and d.flags() & d.FlagOptional):
                raise InvalidParameterValue(d, w.wrappedWidget())
            if v is None and given is not None:
                continue
            out[d.name()] = v
        return self.alg_.preprocessParameters(out)


class InvalidParameterValue(Exception):
    def __init__(self, parameter, widget):
        super().__init__(f'Incorrect parameter value for {parameter.name()}')
        self.parameter, self.widget = parameter, widget


class InvalidOutputExtension(Exception):
    def __init__(self, widget, message):
        super().__init__(message)
        self.widget, self.message = widget, message


class _Feedback(QgsProcessingFeedback):
    """Tells the window's log and bar, and lets the page draw (and Cancel be pressed) a few times a second."""

    def __init__(self, window):
        super().__init__(False)
        self._window_of, self._last = window, 0.0
        self.progressChanged.connect(self._moved)

    def _moved(self, v):
        self._window_of._progress.setValue(int(v))
        self._breathe()

    def _breathe(self):
        now = time.monotonic()
        if now - self._last > 0.1:
            self._last = now
            QCoreApplication.processEvents()

    def isCanceled(self):
        self._breathe()
        return super().isCanceled()

    def _say(self, kind, text):
        super()._say(kind, text)
        self._window_of._log_line(kind, str(text))

    def setProgressText(self, t):
        super().setProgressText(t)
        self._window_of._doing.setText(str(t))


class QgsProcessingAlgorithmDialogBase(QDialog):
    """The window of an algorithm: its parameters, its log, its description, Run and Cancel."""

    algorithmFinished = pyqtSignal(bool, object)
    algorithmAboutToRun = pyqtSignal(object)
    InvalidParameterValue, InvalidOutputExtension = InvalidParameterValue, InvalidOutputExtension

    def __init__(self, parent=None, *_):
        super().__init__(parent)
        self._a, self._main, self._results, self._ran, self._feedback = None, None, {}, False, None
        out, self._messages = QVBoxLayout(self), QgsMessageBar()
        middle = QHBoxLayout()
        self._tabs, self._log, self._help = QTabWidget(), QTextBrowser(), QTextBrowser()
        self._tabs.addTab(QWidget(), 'Parameters')
        self._tabs.addTab(self._log, 'Log')
        self._help.setMaximumWidth(240)
        middle.addWidget(self._tabs, 3)
        middle.addWidget(self._help, 1)
        self._progress, self._cancel, self._doing = QProgressBar(), QPushButton('Cancel'), QLabel('')
        self._progress.setRange(0, 100)
        self._cancel.setEnabled(False)
        self._cancel.clicked.connect(self._stop)
        under = QHBoxLayout()
        under.addWidget(self._progress, 1)
        under.addWidget(self._cancel)
        self._buttons = QDialogButtonBox()
        self._run = self._buttons.addButton('Run', QDialogButtonBox.ButtonRole.ActionRole)
        self._run.setDefault(True)
        self._close = self._buttons.addButton(QDialogButtonBox.StandardButton.Close)
        self._run.clicked.connect(lambda *_: self.runAlgorithm())
        self._close.clicked.connect(lambda *_: self.reject())
        out.addWidget(self._messages)
        out.addLayout(middle, 1)
        out.addWidget(self._doing)
        out.addLayout(under)
        out.addWidget(self._buttons)
        self.resize(820, 560)

    # What it's about

    def setAlgorithm(self, a):
        self._a = a
        self.setWindowTitle(a.displayName())
        text = a.shortHelpString() or a.shortDescription()
        self._help.setVisible(bool(text))
        if text:
            self._help.setHtml(f'<h2>{escape(a.displayName())}</h2>{text}')

    def algorithm(self):
        return self._a

    def setMainWidget(self, w):
        self._main = w
        self._tabs.removeTab(0)
        self._tabs.insertTab(0, w, 'Parameters')
        self._tabs.setCurrentIndex(0)

    def mainWidget(self):
        return self._main

    def tabWidget(self):
        return self._tabs

    def buttonBox(self):
        return self._buttons

    def runButton(self):
        return self._run

    def cancelButton(self):
        return self._cancel

    def progressBar(self):
        return self._progress

    def messageBar(self):
        return self._messages

    def createProcessingParameters(self, *_):
        return {}

    def createFeedback(self):
        self._feedback = _Feedback(self)
        return self._feedback

    def processingContext(self):
        return self._main.processingContext() if hasattr(self._main, 'processingContext') else _context()

    def runAlgorithm(self):
        raise NotImplementedError

    def hideShortHelp(self):
        self._help.hide()

    def saveLogToFile(self, path, *_):
        with open(path, 'w', encoding='utf-8') as f:
            f.write(self._log.toPlainText())

    # How it went

    def _stop(self, *_):
        if self._feedback is not None:
            self._feedback.cancel()

    def _busy(self, on):
        self._run.setEnabled(not on)
        self._close.setEnabled(not on)
        self._cancel.setEnabled(on)

    def showLog(self):
        self._tabs.setCurrentIndex(1)

    def showParameters(self):
        self._tabs.setCurrentIndex(0)

    def _log_line(self, kind, text):
        colour = {'error': '#c00000', 'warning': '#a65b00', 'command': '#555555', 'console': '#777777'}.get(kind)
        self._log.append(f'<span style="color:{colour}">{escape(text)}</span>' if colour else escape(text))

    def setInfo(self, text, isError=False, escapeHtml=True, *_):
        self._log_line('error' if isError else 'info', text)

    def pushInfo(self, t):
        self._log_line('info', t)

    def pushDebugInfo(self, t):
        self._log_line('debug', t)

    def pushCommandInfo(self, t):
        self._log_line('command', t)

    def pushConsoleInfo(self, t):
        self._log_line('console', t)

    def reportError(self, t, fatalError=False):
        self._log_line('error', t)

    def setPercentage(self, v):
        self._progress.setValue(int(v))

    def setProgressText(self, t):
        self._doing.setText(t)

    def clearProgress(self):
        self._progress.setValue(0)

    def resetGui(self):
        self._doing.setText('')
        self._busy(False)

    def setExecuted(self, v):
        self._ran = v

    def wasExecuted(self):
        return self._ran

    def setResults(self, r):
        self._results = r

    def results(self):
        return self._results


QgsProcessingAlgorithmWidgetBase = QgsProcessingAlgorithmDialogBase
scoped(QgsProcessingAlgorithmDialogBase, 'DialogMode', Single=0, Batch=1)


class AlgorithmDialog(QgsProcessingAlgorithmDialogBase):
    """Asks for an algorithm's parameters and runs it."""

    def __init__(self, alg, in_place=False, parent=None, context=None):
        super().__init__(parent)
        self.in_place, self.context, self.feedback, self.history_details = in_place, context, None, {}
        self.active_layer = None
        self.setAlgorithm(alg)
        self.setMainWidget(self.getParametersPanel(alg, self))

    def getParametersPanel(self, alg, parent):
        return ParametersPanel(parent, alg, self.in_place, self.active_layer)

    def setParameters(self, parameters):
        self.mainWidget().setParameters(parameters)

    def createProcessingParameters(self, *_):
        return self.mainWidget().createProcessingParameters() if self.mainWidget() is not None else {}

    getParameterValues = createProcessingParameters

    def processingContext(self):
        if self.context is None:
            self.context = _context()
        self.context.setProject(self.context.project() or QgsProject.instance())
        return self.context

    def runAlgorithm(self):
        self.messageBar().clearWidgets()
        a = self.algorithm()
        self.context = _context() if self.wasExecuted() else self.processingContext()
        try:
            parameters = self.createProcessingParameters()
            ok, why = a.checkParameterValues(parameters, self.context)
        except InvalidParameterValue as e:
            ok, why = False, f'Wrong or missing parameter value: {e.parameter.description()}'
            if e.widget is not None:
                e.widget.setFocus()
        except InvalidOutputExtension as e:
            ok, why = False, e.message
        except QgsProcessingException as e:
            ok, why = False, str(e)
        if not ok:
            self.messageBar().pushMessage('', why, Qgis.MessageLevel.Warning, 5)
            return
        self.feedback = self.createFeedback()
        self.context.setFeedback(self.feedback)
        self._busy(True)
        self.clearProgress()
        self.showLog()
        self.algorithmAboutToRun.emit(self.context)
        self.setInfo(f'Algorithm “{a.displayName()}” started')
        self.setInfo('Input parameters:')
        self.pushCommandInfo(_shown(parameters))
        QCoreApplication.processEvents()
        t0, got, ok = time.monotonic(), {}, False
        try:
            if self.in_place:
                from processing.gui.AlgorithmExecutor import execute_in_place

                ok, got = execute_in_place(a, parameters, self.context, self.feedback)
            else:
                got, ok = a.run(parameters, self.context, self.feedback, {}, True)
        except _host.NotInBrowser as e:
            self.reportError(str(e))
        except Exception as e:  # a plugin's own mistake belongs in the log, as in QGIS
            import traceback

            self.reportError(''.join(traceback.format_exception(type(e), e, e.__traceback__)))
        if ok:
            self.setInfo(f'Execution completed in {time.monotonic() - t0:.2f} seconds')
            self.setInfo('Results:')
            self.pushCommandInfo(_shown(got))
        else:
            self.reportError('Execution was cancelled' if self.feedback.isCanceled() else f'Execution failed after {time.monotonic() - t0:.2f} seconds')
        self.finish(ok, got, self.context, self.feedback, False)

    def finish(self, successful, result, context, feedback, in_place=False):
        if successful and not in_place and not self.in_place:
            from processing.gui.Postprocessing import handleAlgorithmResults

            handleAlgorithmResults(self.algorithm(), context, feedback)
        self.setExecuted(True)
        self.setResults(result)
        self.resetGui()
        if successful:
            self.setPercentage(100)
            self.setInfo(f'Algorithm “{self.algorithm().displayName()}” finished')
        self.algorithmFinished.emit(successful, result)


def _shown(values):
    def one(v):
        if isinstance(v, QgsProcessingOutputLayerDefinition):
            v = v.sink.staticValue()
        elif isinstance(v, QgsProcessingFeatureSourceDefinition):
            v = v.source.staticValue()
        if isinstance(v, QgsMapLayer):
            return repr(v.name())
        if isinstance(v, QgsProperty):
            return f'<{v.asExpression()}>'
        if isinstance(v, QgsCoordinateReferenceSystem):
            return repr(v.authid())
        if isinstance(v, (list, tuple)):
            return '[' + ', '.join(one(x) for x in v) + ']'
        return repr(v)

    return '{ ' + ', '.join(f'{k!r}: {one(v)}' for k, v in values.items()) + ' }'


def open_window(alg, parameters=None):
    """The window of an algorithm, shown: the algorithm's own if it has one."""
    a = alg.create()
    ok, why = a.canExecute()
    if not ok:
        from .PyQt.QtWidgets import QMessageBox

        QMessageBox.warning(_window(), a.displayName(), why or 'This algorithm cannot be run')
        return None
    w = a.createCustomParametersWidget(_window()) or AlgorithmDialog(a, parent=_window())
    if parameters and hasattr(w, 'setParameters'):
        w.setParameters(parameters)
    w.show()
    return w


# The panel


class QgsProcessingToolbox(QDockWidget):
    """The algorithms by provider and group, with a search."""

    actions = []  # what plugins add to an algorithm's right-click menu

    def __init__(self, parent=None):
        super().__init__('Processing Toolbox', parent)
        self.setObjectName('ProcessingToolbox')
        inside = QWidget()
        lay = QVBoxLayout(inside)
        lay.setContentsMargins(4, 4, 4, 4)
        self.searchBox, self.algorithmTree, self._open = QLineEdit(), QTreeWidget(), []
        self.searchBox.setPlaceholderText('Search…')
        self.searchBox.setClearButtonEnabled(True)
        self.algorithmTree.setHeaderHidden(True)
        self.algorithmTree.setContextMenuPolicy(Qt.ContextMenuPolicy.CustomContextMenu)
        self.algorithmTree.customContextMenuRequested.connect(self._menu)
        self.algorithmTree.itemDoubleClicked.connect(self._chosen)
        self.algorithmTree.itemActivated.connect(self._entered)
        self.searchBox.textChanged.connect(self._filter)
        lay.addWidget(self.searchBox)
        lay.addWidget(self.algorithmTree, 1)
        self.setWidget(inside)
        r = QgsApplication.processingRegistry()
        r.providerAdded.connect(self._again)
        r.providerRemoved.connect(self._again)
        self._again()

    def _again(self, *_):
        t, r = self.algorithmTree, QgsApplication.processingRegistry()
        t.clear()
        for p in sorted(r.providers(), key=lambda p: (p.id() not in ('native', 'qgis'), p.name().lower())):
            own = p.id() in ('native', 'qgis')
            some = [a for a in p.algorithms() if not a.flags() & QgsProcessingAlgorithm.Flag.FlagHideFromToolbox]
            if not some:
                continue
            top = t.invisibleRootItem()
            if not own:
                top = QTreeWidgetItem([p.name()])
                top.setIcon(0, p.icon())
                t.addTopLevelItem(top)
            groups = {top.child(i).text(0): top.child(i) for i in range(top.childCount())} if own else {}
            for a in sorted(some, key=lambda a: (a.group().lower(), a.displayName().lower())):
                under = top
                if a.group():
                    if a.group() not in groups:
                        g = groups[a.group()] = QTreeWidgetItem([a.group()])
                        top.addChild(g)
                    under = groups[a.group()]
                leaf = QTreeWidgetItem([a.displayName()])
                leaf.setData(0, Qt.ItemDataRole.UserRole, a.id())
                leaf.setToolTip(0, a.shortDescription() or a.id())
                leaf.setIcon(0, a.icon())
                under.addChild(leaf)
        self._filter(self.searchBox.text())

    def _filter(self, text):
        words = str(text).lower().split()

        def look(item):
            i = item.data(0, Qt.ItemDataRole.UserRole)
            if i:
                a = QgsApplication.processingRegistry().algorithmById(i)
                said = ' '.join([item.text(0), i, *(str(t) for t in a.tags())]).lower() if words else ''
                seen = all(w in said for w in words)
            else:
                seen = any([look(item.child(k)) for k in range(item.childCount())])
                item.setExpanded(bool(words) and seen)
            item.setHidden(not seen)
            return seen

        root = self.algorithmTree.invisibleRootItem()
        for k in range(root.childCount()):
            look(root.child(k))

    def selectedAlgorithm(self):
        item = self.algorithmTree.currentItem()
        i = item.data(0, Qt.ItemDataRole.UserRole) if item is not None else None
        return QgsApplication.processingRegistry().algorithmById(i) if i else None

    def _entered(self, item, *_):
        if item is not None and not item.childCount():
            self.executeAlgorithm()

    def _chosen(self, item, *_):
        self.algorithmTree.setCurrentItem(item)
        self.executeAlgorithm()

    def executeAlgorithm(self, *_):
        a, now = self.selectedAlgorithm(), time.monotonic()
        if a is None or self._open and now - self._open[-1][1] < 0.5:  # a double click tells twice
            return
        self._open = [(w, t) for w, t in self._open if w is not None and w.isVisible()] + [(None, now)]
        self._open[-1] = (open_window(a), now)

    def _menu(self, at):
        item = self.algorithmTree.itemAt(at)
        if item is None or not item.data(0, Qt.ItemDataRole.UserRole):
            return
        self.algorithmTree.setCurrentItem(item)
        a, m = self.selectedAlgorithm(), QMenu(self)
        m.addAction('Execute…', self.executeAlgorithm)
        for x in type(self).actions:
            x.setData(a, self)
            if x.isEnabled():
                m.addAction(x.name if isinstance(x.name, str) else x.name(), x.execute)
        m.exec(self.algorithmTree.mapToGlobal(at))


class Toolbox:
    """The Processing menu, and the panel once it's wanted: when chosen, or when a plugin brings algorithms and nothing else shows it."""

    def __init__(self, iface):
        self._iface, self.dock = iface, None
        self.action = QAction('Toolbox', iface.mainWindow())
        self.action.setObjectName('toolboxAction')
        self.action.setCheckable(True)
        self.action.setShortcut('Ctrl+Alt+T')
        self.action.triggered.connect(self.show)
        QgsApplication.processingRegistry().providerAdded.connect(lambda i: self.show(True) if i not in ('native', 'qgis') else None)

    def show(self, on=True):
        if self.dock is None and on:
            self.dock = QgsProcessingToolbox(self._iface.mainWindow())
            self.dock.visibilityChanged.connect(lambda v: self.action.setChecked(bool(v)))
            self._iface.addDockWidget(Qt.DockWidgetArea.RightDockWidgetArea, self.dock)
        if self.dock is not None:
            self.dock.setVisible(bool(on))
        self.action.setChecked(bool(on))

