"""The settings providers register, kept in QSettings."""
from qgis.PyQt.QtCore import QObject, QSettings, pyqtSignal
from qgis.PyQt.QtGui import QIcon


class SettingsWatcher(QObject):
    settingsChanged = pyqtSignal()


settingsWatcher = SettingsWatcher()


class ProcessingConfig:
    OUTPUT_FOLDER = 'OUTPUTS_FOLDER'
    RASTER_STYLE, VECTOR_POINT_STYLE, VECTOR_LINE_STYLE, VECTOR_POLYGON_STYLE = (k + '_STYLE' for k in ('RASTER', 'VECTOR_POINT', 'VECTOR_LINE', 'VECTOR_POLYGON'))
    FILTER_INVALID_GEOMETRIES = 'FILTER_INVALID_GEOMETRIES'
    PREFER_FILENAME_AS_LAYER_NAME = 'prefer-filename-as-layer-name'
    KEEP_DIALOG_OPEN = 'KEEP_DIALOG_OPEN'
    PRE_EXECUTION_SCRIPT, POST_EXECUTION_SCRIPT = 'PRE_EXECUTION_SCRIPT', 'POST_EXECUTION_SCRIPT'
    SHOW_CRS_DEF, WARN_UNMATCHING_CRS = 'SHOW_CRS_DEF', 'WARN_UNMATCHING_CRS'
    SHOW_PROVIDERS_TOOLTIP, SHOW_ALGORITHMS_KNOWN_ISSUES = 'SHOW_PROVIDERS_TOOLTIP', 'SHOW_ALGORITHMS_KNOWN_ISSUES'
    MAX_THREADS = 'MAX_THREADS'
    DEFAULT_OUTPUT_RASTER_LAYER_EXT, DEFAULT_OUTPUT_VECTOR_LAYER_EXT = 'default-output-raster-ext', 'default-output-vector-ext'
    TEMP_PATH, RESULTS_GROUP_NAME = 'temp-path', 'RESULTS_GROUP_NAME'
    VECTOR_SPLIT_CHARACTER = 'VECTOR_SPLIT_CHARACTER'
    settings, settingIcons = {}, {}

    @staticmethod
    def initialize():
        pass

    @staticmethod
    def setGroupIcon(group, icon):
        ProcessingConfig.settingIcons[group] = icon

    @staticmethod
    def getGroupIcon(group):
        return ProcessingConfig.settingIcons.get(group) or QIcon()

    @staticmethod
    def addSetting(setting):
        ProcessingConfig.settings[setting.name] = setting

    @staticmethod
    def removeSetting(name):
        ProcessingConfig.settings.pop(name, None)

    @staticmethod
    def getSettings():
        out = {}
        for s in ProcessingConfig.settings.values():
            out.setdefault(s.group, []).append(s)
        return out

    @staticmethod
    def readSettings():
        for s in ProcessingConfig.settings.values():
            s.read()

    @staticmethod
    def getSetting(name, readable=False):
        s = ProcessingConfig.settings.get(name)
        if s is None:
            return None
        v = s.value if not isinstance(s.value, str) or s.value else None
        return s.options.index(v) if s.valuetype == Setting.SELECTION and readable and v in s.options else v

    @staticmethod
    def setSettingValue(name, value):
        if name in ProcessingConfig.settings:
            ProcessingConfig.settings[name].setValue(value)
            ProcessingConfig.settings[name].save()


class Setting:
    STRING, FILE, FOLDER, SELECTION, FLOAT, INT, MULTIPLE_FOLDERS = range(7)

    def __init__(self, group, name, description, default, hidden=False, valuetype=None, validator=None, options=None, placeholder=''):
        self.group, self.name, self.description, self.default, self.hidden = group, name, description, default, hidden
        self.qname = 'Processing/Configuration/' + name
        self.options, self.placeholder = options, placeholder
        self.valuetype = valuetype if valuetype is not None else Setting.FLOAT if isinstance(default, float) else Setting.INT if isinstance(
            default, int) and not isinstance(default, bool) else None
        self.validator = validator or self._check
        self.value = default

    def _check(self, v):
        kind = {Setting.FLOAT: float, Setting.INT: int}.get(self.valuetype)
        if kind:
            try:
                kind(v)
            except (TypeError, ValueError):
                raise ValueError(f'Wrong parameter value:\n{v}') from None

    def setValue(self, value):
        self.validator(value)
        self.value = value

    def read(self, qsettings=None):
        v = (qsettings or QSettings()).value(self.qname, None)
        if v is None:
            return
        if isinstance(self.default, bool):
            v = str(v).lower() == 'true'
        self.value = type(self.default)(v) if isinstance(self.default, (int, float)) and not isinstance(self.default, bool) else v

    def save(self, qsettings=None):
        (qsettings or QSettings()).setValue(self.qname, self.value)

    def __str__(self):
        return f'{self.name}={self.value}'
