"""The application, messages, tasks, settings, network, map settings and the item models of layers and fields."""
import json
import math
import os
import statistics
import time
import zipfile
from bisect import bisect_left

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import (NULL, QAbstractItemModel, QByteArray, QCoreApplication, QEventLoop, QModelIndex, QObject, QSettings, QSize,
                           QSortFilterProxyModel, Qt, QUrl, pyqtSignal)
from ..PyQt.QtGui import QColor, QIcon, QTransform
from ..PyQt.QtNetwork import QNetworkAccessManager, QNetworkReply, QNetworkRequest
from ..PyQt.QtWidgets import QApplication
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsCoordinateTransformContext
from ._data import QgsFeature, QgsFields, _geojson
from ._enums import (BOOL, BYTES, DATE, DATETIME, DOUBLE, INT, LIST, LONG, MAP, STRING, TIME, Named, Qgis, QgsUnitTypes,
                     QgsWkbTypes)
from ._expression import QgsExpressionContext
from ._geometry import QgsGeometry, QgsPointXY, QgsRectangle, _from_json

# Messages


class QgsMessageLog(QObject):
    messageReceived = pyqtSignal(str, str, int)

    @staticmethod
    def logMessage(message, tag='', level=1, notifyUser=True, *_, **__):
        level = Qgis.MessageLevel(int(level))
        log = QgsApplication.messageLog()
        log._kept.append((str(message), tag, level))
        show = getattr(_host.bridge, 'log', None) if _host.bridge is not None else None
        if show:
            show(str(message), tag or 'General', level.name)
        log.messageReceived.emit(str(message), tag, level)

    def __init__(self, *_):
        super().__init__(None)
        self._kept = []


class QgsLogger:
    @staticmethod
    def debug(*_):
        pass

    @staticmethod
    def warning(text):
        QgsMessageLog.logMessage(text, 'QGIS', 1)

    critical = fatal = warning


class QgsRuntimeProfiler(QObject):
    def _quiet(self, *_):
        pass

    start = end = clear = record = _quiet

    @staticmethod
    def profile(*_):
        from contextlib import nullcontext

        return nullcontext()


class QgsMessageOutput(QObject):
    MessageText, MessageHtml = 0, 1

    @staticmethod
    def showMessage(title, message, *_):
        from ..PyQt.QtWidgets import QMessageBox

        QMessageBox.information(None, title, message)


# Tasks: they run on the page's one thread, after the call that starts them


class QgsFeedback(QObject):
    canceled = pyqtSignal()
    progressChanged = pyqtSignal(float)
    processedCountChanged = pyqtSignal(int)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._stop, self._done, self._count = False, 0.0, 0

    def isCanceled(self):
        _host.breathe()
        return self._stop

    def cancel(self):
        if not self._stop:
            self._stop = True
            self.canceled.emit()

    def progress(self):
        return self._done

    def setProgress(self, v):
        if v != self._done:
            self._done = v
            self.progressChanged.emit(v)

    def processedCount(self):
        return self._count

    def setProcessedCount(self, n):
        self._count = n
        self.processedCountChanged.emit(n)


class QgsTask(QObject):
    progressChanged = pyqtSignal(float)
    begun = pyqtSignal()
    statusChanged = pyqtSignal(int)
    taskCompleted = pyqtSignal()
    taskTerminated = pyqtSignal()

    def __init__(self, description='', flags=2):
        super().__init__(None)
        self._text, self._flags, self._status, self._done, self._stop = description, flags, QgsTask.TaskStatus.Queued, 0.0, False
        self._subs, self._needs, self._layers = [], [], []

    @classmethod
    def fromFunction(cls, description, function, *args, on_finished=None, flags=2, **kwargs):
        return _FunctionTask(description, flags, function, args, kwargs, on_finished)

    def description(self):
        return self._text

    def setDescription(self, v):
        self._text = v

    def flags(self):
        return self._flags

    def canCancel(self):
        return bool(int(self._flags) & 2)

    def status(self):
        return self._status

    def isActive(self):
        return self._status == QgsTask.TaskStatus.Running

    def progress(self):
        return self._done

    def setProgress(self, v):
        if v != self._done:
            self._done = v
            self.progressChanged.emit(v)
            _host.breathe()

    def isCanceled(self):
        if not self._stop:
            _host.breathe()
        return self._stop

    def cancel(self):
        self._stop = True
        if self._status in (QgsTask.TaskStatus.Queued, QgsTask.TaskStatus.OnHold):
            self._become(QgsTask.TaskStatus.Terminated)
            self.taskTerminated.emit()

    def hold(self):
        if self._status == QgsTask.TaskStatus.Queued:
            self._become(QgsTask.TaskStatus.OnHold)

    def unhold(self):
        if self._status == QgsTask.TaskStatus.OnHold:
            self._become(QgsTask.TaskStatus.Queued)

    def addSubTask(self, task, dependencies=(), *_):
        self._subs.append(task)

    def setDependentLayers(self, layers):
        self._layers = list(layers)

    def dependentLayers(self):
        return self._layers

    def elapsedTime(self):
        return int((time.monotonic() - self.__dict__.get('_t0', time.monotonic())) * 1000)

    def run(self):
        return True

    def finished(self, result):
        pass

    def waitForFinished(self, timeout=30000):
        if self._status in (QgsTask.TaskStatus.Queued, QgsTask.TaskStatus.OnHold):
            self._go()
        return self._status in (QgsTask.TaskStatus.Complete, QgsTask.TaskStatus.Terminated)

    def _become(self, s):
        self._status = s
        self.statusChanged.emit(s)

    def _go(self):
        if self._status != QgsTask.TaskStatus.Queued:
            return
        self._t0 = time.monotonic()
        for s in self._subs:
            s._go()
        self._become(QgsTask.TaskStatus.Running)
        self.begun.emit()
        ok = False
        try:
            ok = bool(self.run()) and all(s._status == QgsTask.TaskStatus.Complete for s in self._subs)
        except Exception:
            _host.report()
        ok = ok and not self._stop
        try:
            self.finished(ok)
        except Exception:
            _host.report()
        if ok:
            self.setProgress(100.0)
        self._become(QgsTask.TaskStatus.Complete if ok else QgsTask.TaskStatus.Terminated)
        (self.taskCompleted if ok else self.taskTerminated).emit()


scoped(QgsTask, 'TaskStatus', _='Queued OnHold Running Complete Terminated')
scoped(QgsTask, 'Flag', CanCancel=2, CancelWithoutPrompt=4, Hidden=8, Silent=16, AllFlags=2, flag=True)
scoped(QgsTask, 'SubTaskDependency', _='SubTaskIndependent ParentDependsOnSubTask')


class _FunctionTask(QgsTask):
    def __init__(self, text, flags, fn, args, kwargs, on_finished):
        super().__init__(text, flags)
        self.function, self.args, self.kwargs, self.on_finished = fn, args, kwargs, on_finished
        self.returned_values = self.exception = None

    def run(self):
        try:
            self.returned_values = self.function(self, *self.args, **self.kwargs)
        except Exception as e:
            self.exception = e
            return False
        return True

    def finished(self, result):
        if self.on_finished is None:
            if self.exception is not None:
                _host.report(self.exception)
            return
        if not result and self.exception is None:
            self.exception = Exception('Task canceled')
        if self.returned_values is not None and result:
            self.on_finished(self.exception, self.returned_values)
        else:
            self.on_finished(self.exception)


class QgsTaskManager(QObject):
    progressChanged = pyqtSignal(int, float)
    finalTaskProgressChanged = pyqtSignal(float)
    statusChanged = pyqtSignal(int, int)
    taskAdded = pyqtSignal(int)
    allTasksFinished = pyqtSignal()
    countActiveTasksChanged = pyqtSignal(int)
    taskTriggered = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._tasks, self._last = {}, -1

    def addTask(self, task, *_):
        if isinstance(task, QgsTaskManager.TaskDefinition):
            task = task.task
        self._last += 1
        i = self._last
        self._tasks[i] = task
        task.statusChanged.connect(lambda s: self._moved(i, s))
        task.progressChanged.connect(lambda v: self.progressChanged.emit(i, v))
        self.taskAdded.emit(i)
        self._start(task)
        return i

    def _start(self, task):
        def go():
            if task._status == QgsTask.TaskStatus.OnHold:
                task.statusChanged.connect(lambda s: s == QgsTask.TaskStatus.Queued and self._start(task))
            else:
                task._go()

        _host.later(0, go)

    def _moved(self, i, s):
        self.statusChanged.emit(i, s)
        self.countActiveTasksChanged.emit(self.countActiveTasks())
        if s in (QgsTask.TaskStatus.Complete, QgsTask.TaskStatus.Terminated):
            self._tasks.pop(i, None)
            if not self._tasks:
                self.allTasksFinished.emit()

    def task(self, i):
        return self._tasks.get(i)

    def tasks(self):
        return list(self._tasks.values())

    def activeTasks(self):
        return [t for t in self._tasks.values() if t.isActive()]

    def taskId(self, t):
        return next((i for i, x in self._tasks.items() if x is t), -1)

    def count(self):
        return len(self._tasks)

    def countActiveTasks(self, *_):
        return len(self.activeTasks())

    def cancelAll(self):
        for t in list(self._tasks.values()):
            t.cancel()

    def triggerTask(self, t):
        t._go()

    class TaskDefinition:
        def __init__(self, task, dependentTasks=()):
            self.task, self.dependentTasks = task, dependentTasks


class QgsProxyProgressTask(QgsTask):
    def finalize(self, ok):
        self._become(QgsTask.TaskStatus.Complete if ok else QgsTask.TaskStatus.Terminated)

    def setProxyProgress(self, v):
        self.setProgress(v)

    def _go(self):
        self._become(QgsTask.TaskStatus.Running)


class QgsScopedProxyProgressTask(QgsProxyProgressTask):
    def setProgress(self, v):
        QgsTask.setProgress(self, v)


# Settings


class QgsSettings(QSettings):
    def __init__(self, *_, **__):
        super().__init__('QGIS', 'QGIS3')

    def _at(self, key, section):
        name = ['', 'core', 'gui', 'server', 'plugins', 'auth', 'app', 'providers', 'expressions', 'misc', 'qgis'][int(section)]
        return f'{name}/{key}' if name else key

    def value(self, key, defaultValue=None, type=None, section=0, **more):  # noqa: A002
        return super().value(self._at(key, section), defaultValue, type, **more)

    def setValue(self, key, value, section=0):
        super().setValue(self._at(key, section), value)

    def remove(self, key, section=0):
        super().remove(self._at(key, section))

    def contains(self, key, section=0):
        return super().contains(self._at(key, section))

    def enumValue(self, key, default, section=0):
        v = self.value(key, None, section=section)
        try:
            return default if v is None else type(default)(int(v)) if str(v).lstrip('-').isdigit() else type(default)[v]
        except (KeyError, ValueError):
            return default

    def setEnumValue(self, key, value, section=0):
        self.setValue(key, getattr(value, 'name', value), section)

    flagValue, setFlagValue = enumValue, setEnumValue

    def globalChildGroups(self):
        return []


scoped(QgsSettings, 'Section', _='NoSection Core Gui Server Plugins Auth App Providers Expressions Misc Gps')


# The application


class _Themes:
    """QGIS's own icons are not here. The page may lend one by its name (`bridge.themeIcon`); otherwise the icon is empty."""

    @staticmethod
    def icon(name):
        find = getattr(_host.bridge, 'themeIcon', None) if _host.bridge is not None else None
        url = find(name.strip('/')) if find else None
        return QIcon(url) if url else QIcon()


class QgsApplication(QApplication):
    _variables = {}
    _log = _tasks = _registry = _auth = _net = None
    settingsInitialized = pyqtSignal()
    customVariablesChanged = pyqtSignal()
    requestForTranslatableObjects = pyqtSignal(object)
    _folder = '/home/web_user/.qgis'

    @staticmethod
    def instance():
        return QCoreApplication._app or QgsApplication([], True)

    @staticmethod
    def messageLog():
        QgsApplication._log = QgsApplication._log or QgsMessageLog()
        return QgsApplication._log

    @staticmethod
    def taskManager():
        QgsApplication._tasks = QgsApplication._tasks or QgsTaskManager()
        return QgsApplication._tasks

    @staticmethod
    def processingRegistry():
        from ._processing import QgsProcessingRegistry

        if QgsApplication._registry is None:
            QgsApplication._registry = QgsProcessingRegistry()
            from .._native import add_to  # QGIS starts with its own algorithms

            add_to(QgsApplication._registry)
        return QgsApplication._registry

    @staticmethod
    def authManager():
        QgsApplication._auth = QgsApplication._auth or QgsAuthManager()
        return QgsApplication._auth

    @staticmethod
    def symbolLayerRegistry():
        from ._style import QgsSymbolLayerRegistry

        return QgsSymbolLayerRegistry()

    @staticmethod
    def profiler():
        return QgsRuntimeProfiler()

    @staticmethod
    def getThemeIcon(name, *_):
        return _Themes.icon(name)

    @staticmethod
    def getThemePixmap(name, *_):
        return _Themes.icon(name).pixmap(QSize(16, 16))

    @staticmethod
    def getThemeCursor(*_):
        from ..PyQt.QtGui import QCursor

        return QCursor(Qt.CursorShape.CrossCursor)

    @staticmethod
    def iconPath(name):
        return ':/images/themes/default/' + name

    @staticmethod
    def qgisSettingsDirPath():
        os.makedirs(QgsApplication._folder, exist_ok=True)
        return QgsApplication._folder + '/'

    @staticmethod
    def qgisUserDatabaseFilePath():
        return QgsApplication.qgisSettingsDirPath() + 'qgis.db'

    @staticmethod
    def pkgDataPath():
        return '/usr/share/qgis'

    @staticmethod
    def prefixPath():
        return '/usr'

    @staticmethod
    def pluginPath():
        return QgsApplication.qgisSettingsDirPath() + 'python/plugins'

    @staticmethod
    def applicationFilePath():
        return '/usr/bin/qgis'

    @staticmethod
    def applicationDirPath():
        return '/usr/bin'

    @staticmethod
    def svgPaths():
        return []

    @staticmethod
    def locale():
        return QgsSettings().value('locale/userLocale', 'en_US') or 'en_US'

    @staticmethod
    def platform():
        return 'desktop'

    @staticmethod
    def osName():
        return 'web'

    @staticmethod
    def themeName():
        return 'default'

    @staticmethod
    def nullRepresentation():
        return 'NULL'

    @staticmethod
    def endian():
        return 1

    @staticmethod
    def maxThreads():
        return 1

    @staticmethod
    def translate(context, text, *_):
        return text

    @staticmethod
    def customVariables():
        return dict(QgsApplication._variables)

    @staticmethod
    def setCustomVariables(v):
        QgsApplication._variables = dict(v)

    @staticmethod
    def setCustomVariable(k, v):
        QgsApplication._variables[k] = v

    @staticmethod
    def initQgis():
        pass

    exitQgis = initQgis

    @staticmethod
    def setPrefixPath(*_):
        pass

    setPkgDataPath = setMaxThreads = setThemeName = removeTranslator = setPrefixPath

    @staticmethod
    def dataItemProviderRegistry():
        QgsApplication._items = QgsApplication.__dict__.get('_items') or QgsDataItemProviderRegistry()
        return QgsApplication._items

    @staticmethod
    def libexecPath():
        return '/usr/lib/qgis/'

    @staticmethod
    def rendererRegistry():
        return _Registry('QgsRendererRegistry')

    @staticmethod
    def projectStorageRegistry():
        QgsApplication._stores = QgsApplication.__dict__.get('_stores') or QgsProjectStorageRegistry()
        return QgsApplication._stores

    @staticmethod
    def pluginLayerRegistry():
        QgsApplication._kinds = QgsApplication.__dict__.get('_kinds') or QgsPluginLayerRegistry()
        return QgsApplication._kinds

    @staticmethod
    def fieldFormatterRegistry():
        return _Registry('QgsFieldFormatterRegistry')

    @staticmethod
    def layoutItemRegistry():
        return QgsLayoutItemRegistry()


class _Registry(QObject):
    """Something plugins add their own parts to that has no counterpart on the page: kept, and never asked for."""

    def __init__(self, name):
        super().__init__(None)
        self._name = name

    def __getattr__(self, name):
        if name.startswith(('add', 'remove', 'register', 'unregister')):
            return lambda *_: True
        if name.startswith('_'):
            raise AttributeError(name)
        return _host.absent(f'{self._name}.{name}')


class QgsAuthMethodConfig(Checked):
    def __init__(self, method='', version=0):
        self._m, self._id, self._name, self._map, self._uri = method, '', '', {}, ''

    def id(self):
        return self._id

    def setId(self, v):
        self._id = v

    def name(self):
        return self._name

    def setName(self, v):
        self._name = v

    def method(self):
        return self._m

    def setMethod(self, v):
        self._m = v

    def uri(self):
        return self._uri

    def setUri(self, v):
        self._uri = v

    def config(self, key, default=''):
        return self._map.get(key, default)

    def setConfig(self, key, v):
        self._map[key] = v

    def configMap(self):
        return dict(self._map)

    def setConfigMap(self, m):
        self._map = dict(m)

    def isValid(self, *_):
        return bool(self._m)


class QgsAuthManager(QObject):
    """Sign-in details, kept in memory only and gone with the page."""

    def __init__(self):
        super().__init__(None)
        self._all = {}

    def isDisabled(self):
        return False

    def masterPasswordIsSet(self):
        return True

    def setMasterPassword(self, *_):
        return True

    def authenticationDatabasePath(self):
        return ''

    def availableAuthMethodConfigs(self, *_):
        return dict(self._all)

    def configIds(self):
        return list(self._all)

    def uniqueConfigId(self):
        import random

        return ''.join(random.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(7))

    def storeAuthenticationConfig(self, c, *_):
        if not c.id():
            c.setId(self.uniqueConfigId())
        self._all[c.id()] = c
        return True, c

    updateAuthenticationConfig = storeAuthenticationConfig

    def loadAuthenticationConfig(self, i, c=None, full=False):
        got = self._all.get(i)
        if got is not None and c is not None:
            c.__dict__.update(got.__dict__)
        return got is not None, got or c

    def removeAuthenticationConfig(self, i):
        return self._all.pop(i, None) is not None

    def updateNetworkRequest(self, request, i, *_):
        c = self._all.get(i)
        if c is None:
            return False, request
        if c.method() == 'Basic':
            import base64

            request.setRawHeader(b'Authorization', b'Basic ' + base64.b64encode(f"{c.config('username')}:{c.config('password')}".encode()))
        elif c.method() == 'APIHeader':
            for k, v in c.configMap().items():
                request.setRawHeader(k.encode(), v.encode())
        return True, request


# Network


class QgsNetworkReplyContent(Checked):
    def __init__(self, reply=None):
        self._r = reply

    def content(self):
        return QByteArray(self._r.content()) if self._r is not None else QByteArray()

    def error(self):
        return self._r.error() if self._r is not None else QNetworkReply.NetworkError.NoError

    def errorString(self):
        return self._r.errorString() if self._r is not None else ''

    def attribute(self, a):
        return self._r.attribute(a) if self._r is not None else None

    def rawHeader(self, n):
        return self._r.rawHeader(n) if self._r is not None else QByteArray()

    def hasRawHeader(self, n):
        return self._r is not None and self._r.hasRawHeader(n)

    def rawHeaderPairs(self):
        return self._r.rawHeaderPairs() if self._r is not None else []

    def rawHeaderList(self):
        return self._r.rawHeaderList() if self._r is not None else []

    def request(self):
        return self._r.request() if self._r is not None else QNetworkRequest()

    def clear(self):
        self._r = None


def _waited(start):
    """A request's reply, once it is in."""
    r = start()
    if not r.isFinished():
        loop = QEventLoop()
        r.finished.connect(loop.quit)
        if not r.isFinished():
            loop.exec()
    return r


class QgsNetworkAccessManager(QNetworkAccessManager):
    requestAboutToBeCreated = pyqtSignal(object)
    requestTimedOut = pyqtSignal(object)
    requestCreated = pyqtSignal(object)
    downloadProgress = pyqtSignal(int, int, int)
    _timeout = 60000

    @staticmethod
    def instance(*_):
        QgsApplication._net = QgsApplication._net or QgsNetworkAccessManager()
        return QgsApplication._net

    @staticmethod
    def timeout():
        return QgsNetworkAccessManager._timeout

    @staticmethod
    def setTimeout(ms):
        QgsNetworkAccessManager._timeout = ms

    _before = {}

    @staticmethod
    def setRequestPreprocessor(fn):
        key = str(id(fn))
        QgsNetworkAccessManager._before[key] = fn
        return key

    @staticmethod
    def removeRequestPreprocessor(key):
        QgsNetworkAccessManager._before.pop(key, None)

    def _start(self, verb, request, data=None):
        request = request if isinstance(request, QNetworkRequest) else QNetworkRequest(request)
        for fn in list(self._before.values()):
            fn(request)
        return super()._start(verb, request, data)

    @staticmethod
    def _asked(request, authcfg):
        r = QNetworkRequest(request) if isinstance(request, (QUrl, str)) else request
        if authcfg:
            QgsApplication.authManager().updateNetworkRequest(r, authcfg)
        return r

    @staticmethod
    def blockingGet(request, authCfg='', forceRefresh=False, feedback=None):
        m = QgsNetworkAccessManager.instance()
        return QgsNetworkReplyContent(_waited(lambda: m.get(m._asked(request, authCfg))))

    @staticmethod
    def blockingPost(request, data, authCfg='', forceRefresh=False, feedback=None):
        m = QgsNetworkAccessManager.instance()
        return QgsNetworkReplyContent(_waited(lambda: m.post(m._asked(request, authCfg), data)))

    def setupDefaultProxyAndCache(self, *_):
        pass

    setFallbackProxyAndExcludes = setProxyFactory = setCache = insertProxyFactory = setupDefaultProxyAndCache

    def fallbackProxy(self):
        return self.proxy()

    def proxyFactories(self):
        return []

    def cache(self):
        return None


class QgsBlockingNetworkRequest(QObject):
    downloadProgress = pyqtSignal(int, int)
    finished = pyqtSignal()

    def __init__(self, *_):
        super().__init__(None)
        self._reply, self._auth = QgsNetworkReplyContent(), ''

    def setAuthCfg(self, v):
        self._auth = v

    def authCfg(self):
        return self._auth

    def _do(self, verb, request, data=None):
        m = QgsNetworkAccessManager.instance()
        r = m._asked(request, self._auth)
        got = _waited(lambda: getattr(m, verb)(r) if data is None else getattr(m, verb)(r, data))
        self._reply = QgsNetworkReplyContent(got)
        self.finished.emit()
        e = int(got.error())
        status = got.attribute(QNetworkRequest.Attribute.HttpStatusCodeAttribute)
        return QgsBlockingNetworkRequest.ErrorCode(0 if e == 0 else 3 if status and int(status) >= 400 else 1)

    def get(self, request, forceRefresh=False, feedback=None, *_):
        return self._do('get', request)

    def head(self, request, *_):
        return self._do('head', request)

    def post(self, request, data, *_):
        return self._do('post', request, data)

    def put(self, request, data, *_):
        return self._do('put', request, data)

    def deleteResource(self, request, *_):
        return self._do('deleteResource', request)

    def reply(self):
        return self._reply

    def errorMessage(self):
        return self._reply.errorString()

    def abort(self):
        pass


scoped(QgsBlockingNetworkRequest, 'ErrorCode', _='NoError NetworkError TimeoutError ServerExceptionError')


class QgsFileDownloader(QObject):
    downloadCompleted = pyqtSignal(QUrl)
    downloadExited = pyqtSignal()
    downloadCanceled = pyqtSignal()
    downloadError = pyqtSignal(object)
    downloadProgress = pyqtSignal(int, int)

    def __init__(self, url, outputFileName, authcfg='', delayStart=False, *_):
        super().__init__(None)
        self._u, self._f, self._auth = QUrl(url), outputFileName, authcfg
        if not delayStart:
            _host.later(0, self.startDownload)

    def startDownload(self):
        m = QgsNetworkAccessManager.instance()
        self._r = r = m.get(m._asked(QNetworkRequest(self._u), self._auth))

        def done():
            if int(r.error()):
                self.downloadError.emit([f'Download failed: {r.errorString()}'])
            else:
                with open(self._f, 'wb') as f:
                    f.write(bytes(r.readAll()))
                self.downloadCompleted.emit(self._u)
            self.downloadExited.emit()

        r.finished.connect(done)

    def cancelDownload(self):
        self._r.abort()
        self.downloadCanceled.emit()


# Where data comes from


class QgsDataSourceUri(Checked):
    def __init__(self, uri=''):
        self._p, self._schema, self._table, self._geom, self._sql, self._key = {}, '', '', '', '', ''
        self._srid, self._wkb, self._auth = '', QgsWkbTypes.Type.Unknown, ''
        self._read(str(uri))

    def _read(self, t):
        import re

        i, n = 0, len(t)
        while i < n:
            m = re.compile(r'\s*(\w[\w:\-]*)\s*=\s*').match(t, i)
            if not m:
                break
            k, i = m.group(1), m.end()
            if k == 'sql':
                self._sql = t[i:]
                break
            if i < n and t[i] in '\'"' and k != 'table':
                q, i, v = t[i], i + 1, []
                while i < n and t[i] != q:
                    if t[i] == '\\' and i + 1 < n:
                        i += 1
                    v.append(t[i])
                    i += 1
                v, i = ''.join(v), i + 1
            elif k == 'table':
                m = re.compile(r'(?:"((?:[^"\\]|\\.|"")*)"\s*\.\s*)?"((?:[^"\\]|\\.|"")*)"|(\S+)').match(t, i)
                v = ''
                if m:
                    self._schema, self._table = m.group(1) or '', m.group(2) or m.group(3) or ''
                    i = m.end()
                    g = re.compile(r'\s*\(((?:[^)\\]|\\.)*)\)').match(t, i)
                    if g:
                        self._geom, i = g.group(1), g.end()
                continue
            else:
                m = re.compile(r'\S*').match(t, i)
                v, i = m.group(), m.end()
            if k == 'key':
                self._key = v
            elif k == 'srid':
                self._srid = v
            elif k == 'type':
                self._wkb = QgsWkbTypes.parseType(v)
            elif k == 'authcfg':
                self._auth = v
            else:
                self._p.setdefault(k, []).append(v)

    def _one(self, k):
        return (self._p.get(k) or [''])[-1]

    def setConnection(self, host, port='', database='', username='', password='', *rest):
        if len(rest) and isinstance(rest[-1], str):
            self._auth = rest[-1]
        for k, v in dict(host=host, port=str(port), dbname=database, user=username, password=password).items():
            self._p.pop(k, None)
            if v:
                self._p[k] = [v]

    def setDataSource(self, schema, table, geometryColumn='', sql='', keyColumn=''):
        self._schema, self._table, self._geom, self._sql, self._key = schema, table, geometryColumn or '', sql, keyColumn

    def setDatabase(self, v):
        self._p['dbname'] = [v]

    def database(self):
        return self._one('dbname')

    def host(self):
        return self._one('host')

    def port(self):
        return self._one('port')

    def username(self):
        return self._one('user')

    def password(self):
        return self._one('password')

    def service(self):
        return self._one('service')

    def setUsername(self, v):
        self._p['user'] = [v]

    def setPassword(self, v):
        self._p['password'] = [v]

    def schema(self):
        return self._schema

    def setSchema(self, v):
        self._schema = v

    def table(self):
        return self._table

    def setTable(self, v):
        self._table = v

    def quotedTablename(self):
        return (f'"{self._schema}".' if self._schema else '') + f'"{self._table}"'

    def geometryColumn(self):
        return self._geom

    def setGeometryColumn(self, v):
        self._geom = v or ''

    def sql(self):
        return self._sql

    def setSql(self, v):
        self._sql = v

    def keyColumn(self):
        return self._key

    def setKeyColumn(self, v):
        self._key = v

    def srid(self):
        return self._srid

    def setSrid(self, v):
        self._srid = str(v)

    def wkbType(self):
        return self._wkb

    def setWkbType(self, v):
        self._wkb = QgsWkbTypes.Type(int(v))

    def authConfigId(self):
        return self._auth

    def setAuthConfigId(self, v):
        self._auth = v

    def param(self, k):
        return self._one(k)

    def params(self, k):
        return self._p.get(k, [])

    def hasParam(self, k):
        return k in self._p

    def setParam(self, k, v):
        for x in v if isinstance(v, (list, tuple)) else [v]:
            self._p.setdefault(k, []).append(str(x))

    def removeParam(self, k):
        return len(self._p.pop(k, []))

    def parameterKeys(self):
        return set(self._p)

    def connectionInfo(self, *_):
        return ' '.join(f"{k}='{v}'" if k in ('dbname', 'user', 'password') else f'{k}={v}' for k in ('service', 'dbname', 'host', 'port', 'user',
                                                                                                      'password') for v in self._p.get(k, []))

    def uri(self, expandAuthConfig=True):
        esc = lambda v: v.replace('\\', '\\\\').replace("'", "\\'")  # noqa: E731
        out = [self.connectionInfo()] if self.connectionInfo() else []
        if self._auth:
            out.append(f'authcfg={self._auth}')
        if self._key:
            out.append(f"key='{esc(self._key)}'")
        if self._srid:
            out.append(f'srid={self._srid}')
        if self._wkb not in (QgsWkbTypes.Type.Unknown, QgsWkbTypes.Type.NoGeometry):
            out.append(f'type={QgsWkbTypes.displayString(self._wkb)}')
        out += [f"{k}='{esc(v)}'" for k, vs in self._p.items() if k not in ('service', 'dbname', 'host', 'port', 'user', 'password') for v in vs]
        if self._table:
            out.append(f'table={self.quotedTablename()}' + (f' ({self._geom})' if self._geom else ''))
        if self._sql:
            out.append(f'sql={self._sql}')
        return ' '.join(out)

    def encodedUri(self):
        from urllib.parse import quote

        return QByteArray('&'.join(f'{k}={quote(v, safe="/:")}' for k, vs in self._p.items() for v in vs).encode())

    def setEncodedUri(self, v):
        from urllib.parse import parse_qsl

        t = v.decode() if isinstance(v, bytes) else str(v)
        self._p = {}
        for k, x in parse_qsl(t, keep_blank_values=True):
            self._p.setdefault(k, []).append(x)

    def __str__(self):
        return self.uri()


scoped(QgsDataSourceUri, 'SslMode', _='SslPrefer SslDisable SslAllow SslRequire SslVerifyCa SslVerifyFull')


class QgsProviderSublayerDetails(Named):
    _start = dict(name='', uri='', providerKey='', type=0, layerNumber=0, featureCount=-1, wkbType=0, description='')


class _Provider(Checked):
    def __init__(self, key):
        self._k = key

    def key(self):
        return self._k

    def description(self):
        return f'{self._k} provider'

    def decodeUri(self, uri):
        if self._k in ('ogr', 'gdal'):
            path, *rest = uri.split('|')
            d = {'path': path, 'layerName': None, 'layerId': None}
            for r in rest:
                k, _, v = r.partition('=')
                d[{'layername': 'layerName', 'layerid': 'layerId', 'subset': 'subset'}.get(k.lower(), k)] = int(v) if k.lower() == 'layerid' else v
            return d
        if self._k == 'delimitedtext':
            return {'path': QUrl(uri).toLocalFile() or uri.split('?')[0]}
        from urllib.parse import parse_qsl

        return dict(parse_qsl(uri))

    def encodeUri(self, parts):
        if self._k in ('ogr', 'gdal'):
            return parts.get('path', '') + (f"|layername={parts['layerName']}" if parts.get('layerName') else '')
        from urllib.parse import urlencode

        return urlencode(parts)

    def querySublayers(self, uri, *_):
        out = []
        path = str(uri).split('|')[0]
        if path.lower().endswith('.gpkg') and os.path.exists(path):
            from ._files import sublayers

            for s in sublayers(path):
                d = QgsProviderSublayerDetails()
                d._v.update(s, providerKey=self._k)
                out.append(d)
            return out
        read = getattr(_host.bridge, 'sublayers', None) if _host.bridge is not None else None
        if read:
            for s in json.loads(_host.wait_for(read(uri)) if hasattr(read, 'then') else read(uri)):
                d = QgsProviderSublayerDetails()
                d._v.update(s, providerKey=self._k)
                out.append(d)
        return out

    def connections(self, *_):
        return {}

    def createConnection(self, *_):
        _host.absent(f'A database connection ({self._k})', 'a browser cannot open database connections')

    def saveConnection(self, *_):
        _host.absent(f'A database connection ({self._k})', 'a browser cannot open database connections')

    findConnection = connections


class QgsProviderRegistry(QObject):
    _one = None

    @staticmethod
    def instance(*_):
        QgsProviderRegistry._one = QgsProviderRegistry._one or QgsProviderRegistry()
        return QgsProviderRegistry._one

    def providerList(self):
        return ['delimitedtext', 'gdal', 'memory', 'ogr', 'WFS', 'wms', 'xyz']

    def providerMetadata(self, key):
        return _Provider(key) if key in self.providerList() or key in ('postgres', 'spatialite', 'mssql', 'oracle') else None

    def decodeUri(self, key, uri):
        return _Provider(key).decodeUri(uri)

    def encodeUri(self, key, parts):
        return _Provider(key).encodeUri(parts)

    def querySublayers(self, uri, *_):
        return _Provider('ogr').querySublayers(uri)

    def fileVectorFilters(self):
        return 'All files (*);;GeoPackage (*.gpkg *.GPKG);;GeoJSON (*.geojson *.json);;ESRI Shapefiles (*.shp *.SHP);;CSV (*.csv)'

    def fileRasterFilters(self):
        return 'All files (*);;GeoTIFF (*.tif *.tiff *.TIF *.TIFF);;Arc/Info ASCII Grid (*.asc)'

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        return _host.absent(f'QgsProviderRegistry.{name}')


class QgsProviderConnectionException(Exception):
    pass


class QgsReadWriteContext(Checked):
    def pathResolver(self):
        return QgsPathResolver()

    def setPathResolver(self, *_):
        pass


class QgsPathResolver(Checked):
    def __init__(self, base='', *_):
        self._b = base

    def readPath(self, p):
        return p if not self._b or os.path.isabs(p) else os.path.normpath(os.path.join(os.path.dirname(self._b), p))

    writePath = readPath


# Numbers


class QgsStatisticalSummary(Checked):
    def __init__(self, stats=0x7fff):
        self._v, self._gone = [], 0

    def reset(self):
        self._v, self._gone = [], 0

    def setStatistics(self, *_):
        pass

    def calculate(self, values):
        self.reset()
        for v in values:
            self.addVariant(v)

    def addValue(self, v):
        self._v.append(float(v))

    def addVariant(self, v):
        try:
            v = float(v)
        except (TypeError, ValueError):
            self._gone += 1
            return
        self._v.append(v)

    def finalize(self):
        pass

    def _or(self, f, least=1):
        return f(self._v) if len(self._v) >= least else math.nan

    def count(self):
        return len(self._v)

    def countMissing(self):
        return self._gone

    def sum(self):
        return sum(self._v)

    def mean(self):
        return self._or(lambda v: sum(v) / len(v))

    def median(self):
        return self._or(statistics.median)

    def stDev(self):
        return self._or(lambda v: math.sqrt(sum((x - self.mean()) ** 2 for x in v) / len(v)))

    def sampleStDev(self):
        return self._or(lambda v: math.sqrt(sum((x - self.mean()) ** 2 for x in v) / (len(v) - 1)), 2)

    def min(self):
        return self._or(min)

    def max(self):
        return self._or(max)

    def range(self):
        return self._or(lambda v: max(v) - min(v))

    def first(self):
        return self._or(lambda v: v[0])

    def last(self):
        return self._or(lambda v: v[-1])

    def variety(self):
        return len(set(self._v))

    def _voted(self, pick):
        counts = {}
        for x in sorted(self._v):
            counts[x] = counts.get(x, 0) + 1
        best = pick(counts.values())
        return next(k for k, n in counts.items() if n == best)

    def minority(self):
        return self._or(lambda v: self._voted(min))

    def majority(self):
        return self._or(lambda v: self._voted(max))

    def _half(self, top):
        v = sorted(self._v)
        half = (len(v) + 1) // 2
        return statistics.median(v[-half:] if top else v[:half])

    def firstQuartile(self):
        return self._or(lambda v: self._half(False))

    def thirdQuartile(self):
        return self._or(lambda v: self._half(True))

    def interQuartileRange(self):
        return self._or(lambda v: self._half(True) - self._half(False))

    def statistic(self, s):
        names = {1: 'count', 2: 'sum', 4: 'mean', 8: 'median', 16: 'stDev', 32: 'sampleStDev', 64: 'min', 128: 'max', 256: 'range', 512: 'minority',
                 1024: 'majority', 2048: 'variety', 4096: 'firstQuartile', 8192: 'thirdQuartile', 16384: 'interQuartileRange', 32768: 'countMissing'}
        return float(getattr(self, names[int(s)])())


scoped(QgsStatisticalSummary, 'Statistic', Count=1, CountMissing=32768, Sum=2, Mean=4, Median=8, StDev=16, StDevSample=32, Min=64, Max=128,
       Range=256, Minority=512, Majority=1024, Variety=2048, FirstQuartile=4096, ThirdQuartile=8192, InterQuartileRange=16384, First=65536,
       Last=131072, All=0x3ffff, flag=True)


class QgsAggregateCalculator(Checked):
    def __init__(self, layer):
        self._l, self._f, self._sep = layer, '', ''

    def layer(self):
        return self._l

    def setFilter(self, x):
        self._f = x

    def setDelimiter(self, d):
        self._sep = d

    def calculate(self, aggregate, expression, context=None, *_):
        from ._expression import _total

        names = 'count count_distinct count_missing min max sum mean median stdev stdevsample range minority majority q1 q3 iqr'.split()
        from ._layers import QgsVectorLayerUtils

        got, ok = QgsVectorLayerUtils.getValues(self._l, expression)
        return _total(names[int(aggregate)], got, self._sep), ok


def cells_in(provider, band, box):
    """(column, row, value) of the cells whose middle lies in a box; None where there is no data."""
    e, w, h = provider.extent(), provider.xSize(), provider.ySize()
    dx, dy = e.width() / w, e.height() / h
    c0, c1 = max(0, math.ceil((box.xMinimum() - e.xMinimum()) / dx - 0.5)), min(w - 1, math.floor((box.xMaximum() - e.xMinimum()) / dx - 0.5))
    r0, r1 = max(0, math.ceil((e.yMaximum() - box.yMaximum()) / dy - 0.5)), min(h - 1, math.floor((e.yMaximum() - box.yMinimum()) / dy - 0.5))
    if c1 < c0 or r1 < r0:
        return
    none = provider._i['bands'][band - 1].get('nodata') if provider.useSourceNoDataValue(band) else None
    by, more = provider.bandScale(band), provider.bandOffset(band)
    for top in range(r0, r1 + 1, 256):
        high = min(256, r1 + 1 - top)
        values = provider._read(band, c0, top, c1 - c0 + 1, high)
        for k, v in enumerate(values):
            yield c0 + k % (c1 - c0 + 1), top + k // (c1 - c0 + 1), None if v is None or v != v or v == none else v * by + more


def spans(rings, y):
    """Where a horizontal line is inside: pairs of x."""
    xs = []
    for ring in rings:
        for (ax, ay, *_), (bx, by, *_) in zip(ring, ring[1:]):
            if (ay > y) != (by > y):
                xs.append(ax + (y - ay) * (bx - ax) / (by - ay))
    return sorted(xs)


def middles_in(geometry, provider, band):
    """The values of the cells whose middle is inside a polygon; one exactly on its outline is outside."""
    e, dx, dy = provider.extent(), provider.extent().width() / provider.xSize(), provider.extent().height() / provider.ySize()
    rings, line, at, flat = geometry._lines(), None, (), ()
    for c, r, v in cells_in(provider, band, geometry.boundingBox()):
        if r != line:
            line, y = r, e.yMaximum() - (r + 0.5) * dy
            at = spans(rings, y)
            flat = [sorted((p[0], q[0])) for ring in rings for p, q in zip(ring, ring[1:]) if p[1] == q[1] == y]
        x = e.xMinimum() + (c + 0.5) * dx
        i = bisect_left(at, x)
        if i % 2 and at[i] != x and not any(a <= x <= b for a, b in flat):
            yield v


def zone(geometry, provider, band):
    """The cells a polygon covers: (value, share). By their middles; a zone too small to hold any counts the shares it covers."""
    e, dx = provider.extent(), provider.extent().width() / provider.xSize()
    dy = e.height() / provider.ySize()
    box = geometry.boundingBox()
    out = [(v, 1.0) for v in middles_in(geometry, provider, band) if v is not None]
    if len(out) > 1:
        return out
    out = []
    wide = QgsRectangle(box.xMinimum() - dx / 2, box.yMinimum() - dy / 2, box.xMaximum() + dx / 2, box.yMaximum() + dy / 2)
    for c, r, v in cells_in(provider, band, wide):
        if v is None:
            continue
        x, y = e.xMinimum() + c * dx, e.yMaximum() - r * dy
        both = geometry.intersection(QgsGeometry.fromRect(QgsRectangle(x, y - dy, x + dx, y)))
        share = both.area() / (dx * dy) if not both.isEmpty() else 0
        if share > 0:
            out.append((v, share))
    return out


class QgsZonalStatistics(Checked):
    """Statistics of a raster's cells in each polygon of a layer (the cells whose middle is inside)."""

    def __init__(self, layer, raster, *rest):
        rest = list(rest)
        if rest and isinstance(rest[0], QgsCoordinateReferenceSystem):
            rest = rest[3:]
        self._l, self._r = layer, raster
        self._prefix = rest[0] if rest else ''
        self._band = rest[1] if len(rest) > 1 else 1
        self._stats = int(rest[2]) if len(rest) > 2 else 7

    _names = {1: ('count', 'count'), 2: ('sum', 'sum'), 4: ('mean', 'mean'), 8: ('median', 'median'), 16: ('stdev', 'stDev'), 32: ('min', 'min'),
              64: ('max', 'max'), 128: ('range', 'range'), 256: ('minority', 'minority'), 512: ('majority', 'majority'), 1024: ('variety', 'variety'),
              2048: ('variance', None)}

    def calculateStatistics(self, feedback=None, *_):
        from ._data import QgsField

        p = self._r.dataProvider() if hasattr(self._r, 'dataProvider') else self._r
        lay, wanted = self._l, [(b, n) for b, n in self._names.items() if self._stats & b]
        lay.dataProvider().addAttributes([QgsField(self._prefix + n[0], DOUBLE, 'double precision', 0, 0) for _, n in wanted])
        lay.updateFields()
        at = [lay.fields().lookupField(self._prefix + n[0]) for _, n in wanted]
        ct = QgsCoordinateTransform(lay.crs(), self._r.crs())
        n, total = {}, max(lay.featureCount(), 1)
        for k, f in enumerate(lay.getFeatures()):
            if feedback and feedback.isCanceled():
                return QgsZonalStatistics.Result(9)
            g = QgsGeometry(f.geometry())
            if g.isNull():
                continue
            g.transform(ct)
            cells = zone(g, p, self._band)
            s = QgsStatisticalSummary()
            s.calculate([v for v, _ in cells])
            count, total_v = sum(w for _, w in cells), sum(v * w for v, w in cells)
            row = {}
            for (b, (name, m)), i in zip(wanted, at):
                if b == 1:
                    row[i] = count
                elif not cells:
                    continue
                else:
                    row[i] = float(total_v if b == 2 else total_v / count if b == 4 else s.stDev() ** 2 if m is None else getattr(s, m)())
            n[f.id()] = row
            if feedback:
                feedback.setProgress(100 * (k + 1) / total)
        lay.dataProvider().changeAttributeValues(n)
        return QgsZonalStatistics.Result(0)


scoped(QgsZonalStatistics, 'Statistic', Count=1, Sum=2, Mean=4, Median=8, StDev=16, Min=32, Max=64, Range=128, Minority=256, Majority=512,
       Variety=1024, Variance=2048, All=4095, Default=7, flag=True)
scoped(QgsZonalStatistics, 'Result', Success=0, LayerTypeWrong=1, LayerInvalid=2, RasterInvalid=3, RasterBandInvalid=4, FailedToCreateField=8,
       Canceled=9)


class QgsJsonUtils:
    @staticmethod
    def stringToFeatureList(text, fields=None, *_):
        return [QgsFeature(f) for f in _geojson(text).rows.values()]

    @staticmethod
    def stringToFields(text, *_):
        return QgsFields(_geojson(text).fields)

    @staticmethod
    def geometryFromGeoJson(text):
        return QgsGeometry(_from_json(json.loads(text)))

    @staticmethod
    def encodeValue(v):
        return 'null' if v is None or v == NULL else json.dumps(v)

    @staticmethod
    def exportAttributes(f, *_):
        return '{' + ',\n'.join(f'"{n}":{QgsJsonUtils.encodeValue(v)}' for n, v in f.attributeMap().items()) + '}'

    @staticmethod
    def parseArray(text, *_):
        return json.loads(text)


class QgsJsonExporter(Checked):
    def __init__(self, layer=None, precision=17):
        self._l, self._p = layer, precision

    def setSourceCrs(self, c):
        self._crs = c

    def _obj(self, f):
        g = QgsGeometry(f.geometry())
        crs = self.__dict__.get('_crs') or (self._l.crs() if self._l else None)
        if crs is not None and crs.isValid():
            g.transform(QgsCoordinateTransform(crs, QgsCoordinateReferenceSystem(4326)))
        return {'type': 'Feature', 'geometry': json.loads(g.asJson(self._p)) if not g.isNull() else None, 'id': f.id(), 'properties': {
            n: None if v == NULL else v for n, v in f.attributeMap().items()}}

    def exportFeature(self, f, *_):
        return json.dumps(self._obj(f))

    def exportFeatures(self, fs, *_):
        return json.dumps({'type': 'FeatureCollection', 'features': [self._obj(f) for f in fs]})


class QgsMemoryProviderUtils:
    @staticmethod
    def createMemoryLayer(name, fields, geometryType=100, crs=None, *_):
        from ._project import _held

        lay = _held(name, fields, geometryType, crs)
        lay.setName(name)
        return lay


class QgsFileUtils:
    @staticmethod
    def ensureFileNameHasExtension(name, exts):
        return name if not name or any(name.lower().endswith('.' + e.lower().lstrip('.')) for e in exts) else name + '.' + exts[0].lstrip('.')

    @staticmethod
    def addExtensionFromFilter(name, filt):
        import re

        return QgsFileUtils.ensureFileNameHasExtension(name, re.findall(r'\*\.(\w+)', filt) or ['']) if filt else name

    @staticmethod
    def stringToSafeFilename(t):
        import re

        return re.sub(r'[/\\?%*:|"<>]', '_', t)

    @staticmethod
    def representFileSize(n):
        for u in ('B', 'KB', 'MB', 'GB', 'TB'):
            if n < 1024 or u == 'TB':
                return f'{n:.0f} {u}' if u == 'B' else f'{n:.2f} {u}'
            n /= 1024

    @staticmethod
    def uniquePath(p):
        a, b = os.path.splitext(p)
        i = 2
        while os.path.exists(p):
            p, i = f'{a}_{i}{b}', i + 1
        return p


class QgsStringUtils:
    @staticmethod
    def capitalize(t, *_):
        return t.title()

    @staticmethod
    def levenshteinDistance(a, b, *_):
        row = list(range(len(b) + 1))
        for i, x in enumerate(a, 1):
            last, row[0] = row[0], i
            for j, y in enumerate(b, 1):
                last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
        return row[-1]


class QgsIconUtils:
    @staticmethod
    def iconForLayer(layer):
        return QgsMapLayerModel._icon(layer)

    @staticmethod
    def iconForGeometryType(t):
        return _Themes.icon({0: 'mIconPointLayer.svg', 1: 'mIconLineLayer.svg', 2: 'mIconPolygonLayer.svg'}.get(int(t), 'mIconTableLayer.svg'))

    @staticmethod
    def iconForWkbType(t):
        return QgsIconUtils.iconForGeometryType(QgsWkbTypes.geometryType(t))

    @staticmethod
    def _by(name):
        return lambda *_: _Themes.icon(name)

    iconRaster, iconPoint, iconLine = _by('mIconRaster.svg'), _by('mIconPointLayer.svg'), _by('mIconLineLayer.svg')
    iconPolygon, iconTable, iconDefaultLayer = _by('mIconPolygonLayer.svg'), _by('mIconTableLayer.svg'), _by('mIconPolygonLayer.svg')


class QgsDateTimeRange(Checked):
    def __init__(self, begin=None, end=None, *_):
        self._a, self._b = begin, end

    def begin(self):
        return self._a

    def end(self):
        return self._b

    def isInfinite(self):
        return self._a is None and self._b is None

    isEmpty = isInfinite

    def contains(self, d):
        return (self._a is None or self._a <= d) and (self._b is None or d <= self._b)


class QgsPropertyDefinition(Checked):
    def __init__(self, *a):
        self._a = a

    def name(self):
        return self._a[0] if self._a else ''

    def description(self):
        return next((v for v in self._a[1:] if isinstance(v, str)), '')


class QgsRasterMinMaxOrigin(Named):
    _start = dict(limits=0, extent=0, statAccuracy=1, cumulativeCutLower=0.02, cumulativeCutUpper=0.98, stdDevFactor=2.0)


class QgsRasterTransparency(Named):
    _start = dict(transparentSingleValuePixelList=[], transparentThreeValuePixelList=[])


class QgsSnappingConfig(Named):
    _start = dict(enabled=False, mode=1, type=1, typeFlag=1, tolerance=12.0, units=1, intersectionSnapping=False, selfSnapping=False,
                  individualLayerSettings={}, scaleDependencyMode=0)

    def __init__(self, *_):
        super().__init__()

    def setIndividualLayerSettings(self, layer, s):
        self._v['individualLayerSettings'] = {**self._v['individualLayerSettings'], layer.id(): s}


# The map's view


class QgsMapToPixel(Checked):
    def __init__(self, mapUnitsPerPixel=1.0, xc=0.0, yc=0.0, width=0, height=0, rotation=0.0):
        self._u, self._x, self._y, self._w, self._h, self._r = mapUnitsPerPixel, xc, yc, width, height, rotation

    def mapUnitsPerPixel(self):
        return self._u

    def mapRotation(self):
        return self._r

    def mapWidth(self):
        return self._w

    def mapHeight(self):
        return self._h

    def xCenter(self):
        return self._x

    def yCenter(self):
        return self._y

    def _turn(self):
        a = math.radians(self._r)
        return math.cos(a), math.sin(a)

    def transform(self, *p):
        x, y = (p[0].x(), p[0].y()) if len(p) == 1 else p
        c, s = self._turn()
        dx, dy = (x - self._x) / self._u, -(y - self._y) / self._u
        return QgsPointXY(self._w / 2 + dx * c - dy * s, self._h / 2 + dx * s + dy * c)

    def toMapCoordinates(self, *p):
        x, y = (p[0].x(), p[0].y()) if len(p) == 1 else p
        c, s = self._turn()
        dx, dy = x - self._w / 2, y - self._h / 2
        return QgsPointXY(self._x + (dx * c + dy * s) * self._u, self._y - (-dx * s + dy * c) * self._u)

    toMapCoordinatesF = toMapPoint = toMapCoordinates

    def transformInPlace(self, x, y):
        p = self.transform(x, y)
        return p.x(), p.y()

    def qTransform(self):
        t = QTransform()
        t.translate(self._w / 2, self._h / 2)
        t.rotate(self._r)
        t.scale(1 / self._u, -1 / self._u)
        t.translate(-self._x, -self._y)
        return t

    def isValid(self):
        return True


class QgsMapSettings(Checked):
    def __init__(self):
        self._layers, self._extent, self._crs, self._size, self._dpi = [], QgsRectangle(), QgsCoordinateReferenceSystem(), QSize(0, 0), 96.0
        self._r, self._bg, self._flags, self._context = 0.0, QColor(255, 255, 255), 0, QgsExpressionContext()

    def layers(self, *_):
        return list(self._layers)

    def layerIds(self, *_):
        return [x.id() for x in self._layers]

    def setLayers(self, layers):
        self._layers = list(layers)

    def extent(self):
        return QgsRectangle(self._extent)

    def setExtent(self, r, *_):
        self._extent = QgsRectangle(r)

    def visibleExtent(self):
        r, w, h = self._extent, self._size.width(), self._size.height()
        if not w or not h or r.isEmpty():
            return QgsRectangle(r)
        u = self.mapUnitsPerPixel()
        c = r.center()
        return QgsRectangle(c.x() - u * w / 2, c.y() - u * h / 2, c.x() + u * w / 2, c.y() + u * h / 2)

    def fullExtent(self):
        r = QgsRectangle()
        for x in self._layers:
            r.combineExtentWith(self.layerExtentToOutputExtent(x, x.extent()))
        return r

    def destinationCrs(self):
        return self._crs

    def setDestinationCrs(self, c):
        self._crs = QgsCoordinateReferenceSystem(c)

    def mapUnits(self):
        return self._crs.mapUnits()

    def outputSize(self):
        return self._size

    def setOutputSize(self, s):
        self._size = s

    def outputDpi(self):
        return self._dpi

    def setOutputDpi(self, v):
        self._dpi = v

    def rotation(self):
        return self._r

    def setRotation(self, v):
        self._r = v

    def mapUnitsPerPixel(self):
        r, w, h = self._extent, self._size.width(), self._size.height()
        return max(r.width() / w, r.height() / h) if w and h else 1.0

    def scale(self):
        u = self._crs.mapUnits() if self._crs.isValid() else 0
        per = self.mapUnitsPerPixel()
        if int(u) == 6:  # degrees: along the middle parallel
            per *= 111319.49079327358 * math.cos(math.radians(self._extent.center().y()))
        else:
            per *= QgsUnitTypes.fromUnitToUnitFactor(u, 0)
        return per * self._dpi / 0.0254

    def mapToPixel(self):
        c = self._extent.center()
        return QgsMapToPixel(self.mapUnitsPerPixel(), c.x(), c.y(), self._size.width(), self._size.height(), self._r)

    def transformContext(self):
        return QgsCoordinateTransformContext()

    def layerTransform(self, layer):
        return QgsCoordinateTransform(layer.crs(), self._crs)

    def layerExtentToOutputExtent(self, layer, r):
        return self.layerTransform(layer).transformBoundingBox(r)

    def outputExtentToLayerExtent(self, layer, r):
        return self.layerTransform(layer).transformBoundingBox(r, QgsCoordinateTransform.ReverseTransform)

    def layerToMapCoordinates(self, layer, p):
        return self.layerTransform(layer).transform(p) if isinstance(p, QgsPointXY) else self.layerExtentToOutputExtent(layer, p)

    def mapToLayerCoordinates(self, layer, p):
        return self.layerTransform(layer).transform(p, QgsCoordinateTransform.ReverseTransform)

    def backgroundColor(self):
        return self._bg

    def setBackgroundColor(self, c):
        self._bg = QColor(c)

    def flags(self):
        return self._flags

    def testFlag(self, f):
        return bool(int(self._flags) & int(f))

    def expressionContext(self):
        return self._context

    def setExpressionContext(self, c):
        self._context = c

    def ellipsoid(self):
        from ._project import QgsProject

        return QgsProject.instance().ellipsoid()

    def hasValidSettings(self):
        return bool(self._size.width() and self._size.height()) and not self._extent.isEmpty()

    def isTemporal(self):
        return False

    def _quiet(self, *_):
        pass

    setFlag = setFlags = setTransformContext = setEllipsoid = setTextRenderFormat = setSelectionColor = setDevicePixelRatio = _quiet
    setLabelingEngineSettings = setPathResolver = setExtentBuffer = setOutputImageFormat = setLabelBoundaryGeometry = _quiet


for _n, _v in dict(Antialiasing=1, DrawEditingInfo=2, ForceVectorOutput=4, UseAdvancedEffects=8, DrawLabeling=16, UseRenderingOptimization=32,
                   DrawSelection=64, DrawSymbolBounds=128, RenderMapTile=256).items():
    setattr(QgsMapSettings, _n, _v)


class QgsRenderContext(Checked):
    def __init__(self, *_):
        self._m, self._e, self._crs, self._x, self._p, self._f = QgsMapToPixel(), QgsRectangle(), QgsCoordinateTransform(), QgsExpressionContext(), None, 1.0

    @staticmethod
    def fromMapSettings(m):
        c = QgsRenderContext()
        c._m, c._e, c._x = m.mapToPixel(), m.extent(), m.expressionContext()
        return c

    @staticmethod
    def fromQPainter(p):
        c = QgsRenderContext()
        c._p = p
        return c

    def mapToPixel(self):
        return self._m

    def setMapToPixel(self, m):
        self._m = m

    def extent(self):
        return self._e

    def setExtent(self, e):
        self._e = e

    def painter(self):
        return self._p

    def setPainter(self, p):
        self._p = p

    def coordinateTransform(self):
        return self._crs

    def setCoordinateTransform(self, c):
        self._crs = c

    def expressionContext(self):
        return self._x

    def setExpressionContext(self, x):
        self._x = x

    def scaleFactor(self):
        return 96 / 25.4

    def setScaleFactor(self, *_):
        pass

    setFlag = setRendererScale = setForceVectorOutput = setTransformContext = setScaleFactor

    def renderingStopped(self):
        return False

    def convertToPainterUnits(self, size, unit, *_):
        u = int(unit)
        return size * 96 / 25.4 if u == 0 else size / self._m._u if u == 1 else size * 96 / 72 if u == 4 else size

    def convertToMapUnits(self, size, unit, *_):
        return self.convertToPainterUnits(size, unit) * self._m._u


# Layers and fields as item models, for combo boxes


class _Rows(QAbstractItemModel):
    """A flat list; `_said(row, role)` gives what is shown."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._rows, self._empty = [], None

    def rowCount(self, parent=None):
        return 0 if parent is not None and parent.isValid() else len(self._rows)

    def columnCount(self, parent=None):
        return 1

    def index(self, r, c=0, parent=None):
        return self.createIndex(r, c) if 0 <= r < self.rowCount() and c == 0 else QModelIndex()

    def parent(self, *a):
        return QModelIndex() if a else QObject.parent(self)

    def flags(self, i):
        return Qt.ItemFlag.ItemIsEnabled | Qt.ItemFlag.ItemIsSelectable

    def data(self, i, role=0):
        return self._said(self._rows[i.row()], int(role)) if i.isValid() and i.row() < len(self._rows) else None

    def _put(self, rows):
        if rows != self._rows:
            self.beginResetModel()
            self._rows = rows
            self.endResetModel()


class QgsMapLayerModel(_Rows):
    """The project's layers by name."""

    LayerIdRole, LayerRole, EmptyRole, AdditionalRole = 257, 258, 259, 260

    def __init__(self, *a):
        super().__init__(a[-1] if a and isinstance(a[-1], QObject) else None)
        from ._project import QgsProject

        self._more, self._none_text, self._except = [], '', []
        p = self._project = QgsProject.instance()
        for s in (p.layersAdded, p.layersRemoved):
            s.connect(self._read)
        self._watched = set()
        self._read()

    def _read(self, *_):
        for x in self._project.layers():
            if x.id() not in self._watched:
                self._watched.add(x.id())
                x.nameChanged.connect(self._renamed)
        rows = sorted(self._project.layers(), key=lambda x: x.name().lower())
        self._put(([None] if self._empty else []) + rows + list(self._more))

    def _renamed(self, *_):
        self._rows = []
        self._read()

    def setAllowEmptyLayer(self, v, text='', icon=None):
        self._empty, self._none_text = v, text
        self._read()

    def setAdditionalItems(self, items):
        self._more = list(items)
        self._read()

    def layerFromIndex(self, i):
        x = self._rows[i.row()] if i.isValid() else None
        return None if isinstance(x, str) else x

    @staticmethod
    def _icon(x):
        if x is None or isinstance(x, str):
            return QIcon()
        return QgsIconUtils.iconForGeometryType(x.geometryType()) if hasattr(x, 'geometryType') else _Themes.icon('mIconRaster.svg')

    def _said(self, x, role):
        if role in (0, 2):
            return self._none_text if x is None else x if isinstance(x, str) else x.name()
        if role == 1:
            return self._icon(x)
        if role == 3 and x is not None and not isinstance(x, str):
            return x.name() + (f' ({x.crs().authid()})' if x.crs().isValid() else '')
        if role == 256:
            return '' if x is None or isinstance(x, str) else x.id()
        if role == 257:
            return None if isinstance(x, str) else x
        return None


class QgsMapLayerProxyModel(QSortFilterProxyModel):
    def __init__(self, parent=None):
        super().__init__(parent)
        self._filters, self._except, self._only, self._text = 0xffff, [], None, ''
        self.setSourceModel(QgsMapLayerModel(self))

    def sourceLayerModel(self):
        return self.sourceModel()

    def filters(self):
        return QgsMapLayerProxyModel.Filter(self._filters)

    def setFilters(self, f):
        self._filters = int(f)
        self.invalidateFilter()

    def setExceptedLayerList(self, layers):
        self._except = list(layers)
        self.invalidateFilter()

    def exceptedLayerList(self):
        return self._except

    def setLayerAllowlist(self, layers):
        self._only = list(layers) or None
        self.invalidateFilter()

    def setExcludedProviders(self, *_):
        pass

    def acceptsLayer(self, x):
        f = self._filters
        if x in self._except or self._only is not None and x not in self._only:
            return False
        if f & 32 and x.readOnly():
            return False
        if int(x.type()) == 1:
            return bool(f & 1)
        if int(x.type()) == 0:
            g = int(x.geometryType())
            return bool(f & {0: 4, 1: 8, 2: 16}.get(g, 2))
        return bool(f & {2: 64, 3: 128}.get(int(x.type()), 0x7fc0))

    def filterAcceptsRow(self, r, parent=None):
        x = self.sourceModel()._rows[r]
        return True if x is None or isinstance(x, str) else self.acceptsLayer(x)


QgsMapLayerProxyModel.Filter = QgsMapLayerProxyModel.Filters = Qgis.LayerFilters = Qgis.LayerFilter
for _k, _v in Qgis.LayerFilter.__members__.items():
    setattr(QgsMapLayerProxyModel, _k, _v)


class QgsFieldModel(_Rows):
    FieldNameRole, FieldIndexRole, ExpressionRole, IsExpressionRole = 257, 258, 259, 260

    def __init__(self, parent=None):
        super().__init__(parent)
        self._l, self._fixed, self._extra = None, None, []

    def setLayer(self, layer):
        if self._l is not None:
            for s in (self._l.updatedFields, self._l.willBeDeleted):
                try:
                    s.disconnect(self._read)
                except TypeError:
                    pass
        self._l = layer if layer is not None and hasattr(layer, 'fields') else None
        if self._l is not None:
            self._l.updatedFields.connect(self._read)
        self._read()

    def layer(self):
        return self._l

    def setFields(self, fields):
        self._l, self._fixed = None, QgsFields(fields)
        self._read()

    def fields(self):
        return self._l.fields() if self._l is not None else self._fixed or QgsFields()

    def setAllowEmptyFieldName(self, v):
        self._empty = v
        self._read()

    def setExpression(self, x):
        self._extra = [x] if x and self.fields().lookupField(x) < 0 else []
        self._read()

    def _read(self, *_):
        f = self.fields()
        rows = ([None] if self._empty else []) + [(i, f.at(i)) for i in range(f.count())] + self._extra
        self.beginResetModel()
        self._rows = rows
        self.endResetModel()

    def indexFromName(self, name):
        for r, x in enumerate(self._rows):
            if (x is None and not name) or (isinstance(x, str) and x == name) or (isinstance(x, tuple) and x[1].name().lower() == name.lower()):
                return self.index(r, 0)
        return QModelIndex()

    def _said(self, x, role):
        name = '' if x is None else x if isinstance(x, str) else x[1].name()
        if role in (0, 2):
            return name if not isinstance(x, tuple) else x[1].displayName()
        if role == 3 and isinstance(x, tuple):
            return f'{name} ({x[1].displayType()})'
        return {256: name if isinstance(x, tuple) or x is None else '', 257: x[0] if isinstance(x, tuple) else -1, 258: name,
                259: isinstance(x, str)}.get(role)


class QgsFieldProxyModel(QSortFilterProxyModel):
    def __init__(self, parent=None):
        super().__init__(parent)
        self._filters = 0xffff
        self.setSourceModel(QgsFieldModel(self))

    def sourceFieldModel(self):
        return self.sourceModel()

    def filters(self):
        return QgsFieldProxyModel.Filter(self._filters)

    def setFilters(self, f):
        self._filters = int(f)
        self.invalidateFilter()

    def filterAcceptsRow(self, r, parent=None):
        x = self.sourceModel()._rows[r]
        if not isinstance(x, tuple) or self._filters & 0xfff == 0xfff:
            return True
        kind = {STRING: 1, INT: 2, LONG: 4, DOUBLE: 8, DATE: 32, TIME: 64, DATETIME: 256, 12: 128, 1: 512}.get(int(x[1].type()), 0)
        return bool(self._filters & kind)


scoped(QgsFieldProxyModel, 'Filter', String=1, Int=2, LongLong=4, Double=8, Numeric=14, Date=32, Time=64, Binary=128, DateTime=256, Boolean=512,
       HideReadOnly=65536, AllTypes=0xffff, flag=True)
QgsFieldProxyModel.Filters = QgsFieldProxyModel.Filter


class QgsVariantUtils(Checked):
    @staticmethod
    def isNull(v, *_):
        return v is None or v == NULL or bool(getattr(v, 'isNull', None) and v.isNull())

    @staticmethod
    def typeToDisplayString(t, sub=0):
        return {STRING: 'Text (string)', INT: 'Integer (32 bit)', LONG: 'Integer (64 bit)', DOUBLE: 'Decimal (double)', BOOL: 'Boolean', DATE: 'Date',
                TIME: 'Time', DATETIME: 'Date & Time', BYTES: 'Binary Object (BLOB)', MAP: 'Map', LIST: 'List'}.get(int(t), '')



class QgsZipUtils:
    @staticmethod
    def isZipFile(name):
        return str(name).lower().endswith(('.zip', '.qgz'))

    @staticmethod
    def files(path):
        with zipfile.ZipFile(path) as z:
            return z.namelist()

    @staticmethod
    def unzip(path, folder, checkConsistency=True):
        """(worked, the files it wrote)"""
        try:
            with zipfile.ZipFile(path) as z:
                z.extractall(folder)
                return True, [os.path.join(folder, n) for n in z.namelist() if not n.endswith('/')]
        except (OSError, zipfile.BadZipFile) as e:
            QgsMessageLog.logMessage(f'{path}: {e}', 'Zip', Qgis.MessageLevel.Warning)
            return False, []

    @staticmethod
    def zip(path, files, overwrite=False):
        if not files or os.path.exists(path) and not overwrite:
            return False
        with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
            for f in files:
                z.write(f, os.path.basename(f))
        return True


class QgsProjectStorage(Checked):
    """The base of plugins' own places for projects."""

    class Metadata:
        def __init__(self):
            self.name, self.lastModified = '', None

    def type(self):  # noqa: A003
        return ''

    def visibleName(self):
        return ''

    def isSupportedUri(self, uri):
        return uri.startswith(self.type() + ':')

    def filePath(self, uri):
        return ''


class QgsProjectStorageRegistry(Checked):
    def __init__(self):
        self._all = []

    def registerProjectStorage(self, storage):
        self._all.append(storage)

    def unregisterProjectStorage(self, storage):
        self._all.remove(storage)

    def projectStorages(self):
        return list(self._all)

    def projectStorageFromType(self, name):
        return next((s for s in self._all if s.type() == name), None)

    def projectStorageFromUri(self, uri):
        return next((s for s in self._all if s.isSupportedUri(uri)), None)


class QgsPluginLayerRegistry(Checked):
    def __init__(self):
        self._all = {}

    def addPluginLayerType(self, kind):
        fresh = kind.name() not in self._all
        self._all.setdefault(kind.name(), kind)
        return fresh

    def removePluginLayerType(self, name):
        return self._all.pop(name, None) is not None

    def pluginLayerType(self, name):
        return self._all.get(name)

    def pluginLayerTypes(self):
        return list(self._all)

    def createLayer(self, name, uri=''):
        kind = self._all.get(name)
        return kind and (kind.createLayer(uri) if uri else kind.createLayer())


class QgsLayoutItemRegistry(_Registry):
    """The kinds of parts a print layout has. There are no layouts here yet: plugins' own kinds are kept."""

    def __init__(self):
        super().__init__('QgsLayoutItemRegistry')


scoped(QgsLayoutItemRegistry, 'ItemType', LayoutItem=65636, LayoutGroup=65637, LayoutPage=65638, LayoutMap=65639, LayoutPicture=65640, LayoutLabel=65641,
       LayoutLegend=65642, LayoutShape=65643, LayoutPolygon=65644, LayoutPolyline=65645, LayoutScaleBar=65646, LayoutFrame=65647, LayoutHtml=65648,
       LayoutAttributeTable=65649, LayoutTextTable=65650, Layout3DMap=65651, LayoutManualTable=65652, LayoutMarker=65653, LayoutElevationProfile=65654,
       PluginItem=75650)


class QgsLayoutItemAbstractMetadata(Checked):
    """The base of plugins' own parts for print layouts: what they are called. There is no layout window to add them in."""

    def __init__(self, type, visibleName, visiblePluralName=''):  # noqa: A002,N803
        self._type, self._shown, self._many = type, visibleName, visiblePluralName

    def type(self):  # noqa: A003
        return self._type

    def visibleName(self):
        return self._shown

    def visiblePluralName(self):
        return self._many or self._shown


class QgsSettingsTreeNode(Checked):
    def __init__(self, key='', parent=None):
        self._key, self._up, self._kids = key, parent, []

    def key(self):
        return self._key

    def parent(self):
        return self._up

    def completeKey(self):
        return (self._up.completeKey() if self._up else '/') + (self._key + '/' if self._key else '')

    def createChildNode(self, key):
        node = next((n for n in self._kids if isinstance(n, QgsSettingsTreeNode) and n._key == key), None)
        if node is None:
            self._kids.append(node := QgsSettingsTreeNode(key, self))
        return node

    def createNamedListNode(self, key, options=0):
        node = self.createChildNode(key)
        node._listed = True
        return node

    def childrenNodes(self):
        return [n for n in self._kids if isinstance(n, QgsSettingsTreeNode)]

    def childrenSettings(self):
        return [n for n in self._kids if not isinstance(n, QgsSettingsTreeNode)]

    def childNode(self, key):
        return next((n for n in self.childrenNodes() if n._key == key), None)

    def childSetting(self, key):
        return next((n for n in self.childrenSettings() if n.name() == key), None)


class QgsSettingsTree(Checked):
    _root = QgsSettingsTreeNode()

    @staticmethod
    def treeRoot():
        return QgsSettingsTree._root

    @staticmethod
    def node(key):
        return QgsSettingsTree._root.childNode(key)

    @staticmethod
    def createPluginTreeNode(pluginName):  # noqa: N803
        return QgsSettingsTree._root.createChildNode('plugins').createChildNode(pluginName)

    @staticmethod
    def unregisterPluginTreeNode(pluginName):  # noqa: N803
        up = QgsSettingsTree._root.createChildNode('plugins')
        up._kids = [k for k in up._kids if k._key != pluginName]


class QgsSettingsEntryBase(Checked):
    """One stored setting with its place, kind and default."""

    _as = None

    def __init__(self, name, parent=None, defaultValue=None, description='', options=0, *_):  # noqa: N803
        self._name, self._up, self._start, self._about = name, parent, defaultValue, description
        if isinstance(parent, QgsSettingsTreeNode):
            parent._kids = [k for k in parent._kids if getattr(k, '_name', None) != name] + [self]

    def name(self):
        return self._name

    def parent(self):
        return self._up

    def description(self):
        return self._about

    def key(self, dynamicKeyPartList=()):  # noqa: N803
        up = self._up.completeKey() if isinstance(self._up, QgsSettingsTreeNode) else f'/plugins/{self._up}/' if self._up else '/'
        text = up + self._name
        parts = [dynamicKeyPartList] if isinstance(dynamicKeyPartList, str) else list(dynamicKeyPartList or ())
        for i, p in enumerate(parts, 1):
            text = text.replace(f'%{i}', str(p)) if f'%{i}' in text else text
        return text

    def value(self, dynamicKeyPartList=(), *_):  # noqa: N803
        got = QgsSettings().value(self.key(dynamicKeyPartList), self._start)
        if self._as is bool and isinstance(got, str):
            return got.lower() in ('true', '1')
        return got if self._as is None or got is None else self._as(got)

    def valueWithDefaultOverride(self, default, dynamicKeyPartList=()):  # noqa: N803
        return self.value(dynamicKeyPartList) if self.exists(dynamicKeyPartList) else default

    def setValue(self, value, dynamicKeyPartList=()):  # noqa: N803
        QgsSettings().setValue(self.key(dynamicKeyPartList), value)
        return True

    def defaultValue(self):
        return self._start

    def exists(self, dynamicKeyPartList=()):  # noqa: N803
        return QgsSettings().contains(self.key(dynamicKeyPartList))

    def remove(self, dynamicKeyPartList=()):  # noqa: N803
        QgsSettings().remove(self.key(dynamicKeyPartList))


class QgsSettingsEntryString(QgsSettingsEntryBase):
    _as = str


class QgsSettingsEntryBool(QgsSettingsEntryBase):
    _as = bool


class QgsSettingsEntryInteger(QgsSettingsEntryBase):
    _as = int


class QgsSettingsEntryDouble(QgsSettingsEntryBase):
    _as = float


class QgsSettingsEntryStringList(QgsSettingsEntryBase):
    _as = list


class QgsPdfRenderer(Checked):
    @staticmethod
    def isAvailable():
        return False


class QgsDataItemProvider(Checked):
    """The base of plugins' own branches in QGIS's Browser panel. The page has no such panel, so they are kept and not shown."""

    def name(self):
        return ''

    def dataProviderKey(self):
        return ''

    def capabilities(self):
        return 0

    def createDataItem(self, path, parentItem):
        return None

    def createDataItems(self, path, parentItem):
        return []

    def handlesDirectoryPath(self, path):
        return False


class QgsDataItemProviderRegistry(QObject):
    providerAdded, providerWillBeRemoved = pyqtSignal(object), pyqtSignal(object)

    def __init__(self):
        super().__init__(None)
        self._all = []

    def addProvider(self, p):
        self._all.append(p)
        self.providerAdded.emit(p)

    def removeProvider(self, p):
        if p in self._all:
            self.providerWillBeRemoved.emit(p)
            self._all.remove(p)

    def providers(self):
        return list(self._all)

    def provider(self, name):
        return next((p for p in self._all if p.name() == name), None)


class QgsDataItem(QObject):
    """One line of the Browser panel."""

    connectionsChanged, stateChanged = pyqtSignal(str), pyqtSignal(object, object)

    def __init__(self, kind=0, parent=None, name='', path='', providerKey=''):  # noqa: N803
        super().__init__(parent)
        self._v = dict(name=name, path=path, providerKey=providerKey, icon=QIcon(), toolTip='', sortKey=None, state=0)
        self._sort, self._kids, self._can = kind, None, 0

    def type(self):  # noqa: A003
        return self._sort

    def children(self):
        return list(self._kids or [])

    def createChildren(self):
        return []

    def populate(self, *_):
        self._kids = list(self.createChildren()) if self._kids is None else self._kids

    def depopulate(self):
        self._kids = None

    def refresh(self, *_):
        self.depopulate()
        self.populate()

    def addChildItem(self, item, refresh=False):
        self._kids = [*(self._kids or []), item]

    def deleteChildItem(self, item):
        self._kids = [k for k in self._kids or [] if k is not item]

    def hasChildren(self):
        return True

    def rowCount(self):
        return len(self._kids or [])

    def setCapabilities(self, v):
        self._can = v

    setCapabilitiesV2 = setCapabilities

    def capabilities2(self):
        return self._can

    def setIconName(self, name):
        self._v['icon'] = QgsApplication.getThemeIcon(name)

    def actions(self, parent):
        return []

    def menus(self, parent):
        return []

    def handleDoubleClick(self):
        return False

    def equal(self, other):
        return type(self) is type(other) and self.path() == other.path()


for _n in ('name', 'path', 'providerKey', 'icon', 'toolTip', 'sortKey', 'state'):
    setattr(QgsDataItem, _n, lambda self, n=_n: self._v[n])
    setattr(QgsDataItem, 'set' + _n[0].upper() + _n[1:], lambda self, v, *_, n=_n: self._v.__setitem__(n, v))
scoped(QgsDataItem, 'Type', Collection=0, Directory=1, Layer=2, Error=3, Favorites=4, Project=5, Custom=6, Fields=7, Field=8)
scoped(QgsDataItem, 'State', NotPopulated=0, Populating=1, Populated=2)


class QgsDataCollectionItem(QgsDataItem):
    def __init__(self, parent=None, name='', path='', providerKey=''):  # noqa: N803
        super().__init__(0, parent, name, path, providerKey)

    def addChild(self, item):
        self.addChildItem(item)

    @staticmethod
    def iconDir():
        return QIcon()

    iconDataCollection = openDirIcon = homeDirIcon = iconDir


class QgsLayerItem(QgsDataItem):
    def __init__(self, parent=None, name='', path='', uri='', layerType=0, providerKey=''):  # noqa: N803
        super().__init__(2, parent, name, path, providerKey)
        self._uri, self._layer_kind = uri, layerType

    def uri(self):
        return self._uri

    def layerName(self):
        return self.name()

    def hasChildren(self):
        return False


scoped(QgsLayerItem, 'LayerType', NoType=0, Vector=1, Raster=2, Point=3, Line=4, Polygon=5, TableLayer=6, Database=7, Table=8, Plugin=9, Mesh=10,
       VectorTile=11, PointCloud=12, TiledScene=13)


class QgsProjectBadLayerHandler(Checked):
    """The base of plugins' own answers to layers that don't open. Project files aren't read here, so it is never asked."""

    def handleBadLayers(self, layers):
        pass


class QgsGeocoderContext(Checked):
    def __init__(self, transformContext=None):
        from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransformContext
        from ._geometry import QgsGeometry

        self._c, self._area, self._crs = transformContext or QgsCoordinateTransformContext(), QgsGeometry(), QgsCoordinateReferenceSystem()

    def transformContext(self):
        return self._c

    def setTransformContext(self, v):
        self._c = v

    def areaOfInterest(self):
        return self._area

    def setAreaOfInterest(self, v):
        self._area = v

    def areaOfInterestCrs(self):
        return self._crs

    def setAreaOfInterestCrs(self, v):
        self._crs = v


class QgsGeocoderResult(Checked):
    def __init__(self, identifier='', geometry=None, crs=None):
        from ._crs import QgsCoordinateReferenceSystem
        from ._geometry import QgsGeometry, QgsRectangle

        self._v = dict(identifier=identifier, geometry=geometry or QgsGeometry(), crs=crs or QgsCoordinateReferenceSystem(), viewport=QgsRectangle(), description='',
                       group='', additionalAttributes={}, error='')

    @staticmethod
    def errorResult(text):
        r = QgsGeocoderResult()
        r._v['error'] = text
        return r

    def isValid(self):
        return not self._v['error'] and not self._v['geometry'].isNull()


for _n in ('identifier', 'geometry', 'crs', 'viewport', 'description', 'group', 'additionalAttributes', 'error'):
    setattr(QgsGeocoderResult, _n, lambda self, n=_n: self._v[n])
    if _n not in ('identifier', 'error'):
        setattr(QgsGeocoderResult, 'set' + _n[0].upper() + _n[1:], lambda self, v, n=_n: self._v.__setitem__(n, v))


class QgsGeocoderInterface(Checked):
    """The base of plugins' address searches."""

    def flags(self):
        return QgsGeocoderInterface.Flag(0)

    def geocodeFeature(self, feature, context, feedback=None):
        return []

    def geocodeString(self, text, context, feedback=None):
        return []

    def appendedFields(self):
        from ._data import QgsFields

        return QgsFields()

    def wkbType(self):
        from ._enums import Qgis

        return Qgis.WkbType.Unknown


scoped(QgsGeocoderInterface, 'Flag', GeocodesStrings=1, GeocodesFeatures=2, flag=True)


class QgsNewsFeedParser(QObject):
    """QGIS's news and the plugins' own: a list of messages from an address, less the ones closed before."""

    fetched, entryAdded, entryDismissed, entryUpdated, imageFetched = pyqtSignal(object), pyqtSignal(object), pyqtSignal(object), pyqtSignal(object), pyqtSignal(int, object)

    class Entry:
        def __init__(self):
            self.key, self.title, self.imageUrl, self.image, self.content, self.link, self.sticky, self.expiry = 0, '', '', None, '', None, False, None

    def __init__(self, feedUrl, authcfg='', parent=None):  # noqa: N803
        super().__init__(parent)
        self._url, self._auth, self._entries = feedUrl, authcfg, []
        self._shut = 'app/news-feed/closed/' + self.keyForFeed(feedUrl.toString())

    @staticmethod
    def keyForFeed(url):
        return ''.join(c if c.isalnum() else '_' for c in url)

    def authcfg(self):
        return self._auth

    def entries(self):
        return list(self._entries)

    def _closed(self):
        return [int(v) for v in str(QgsSettings().value(self._shut, '') or '').split(',') if v]

    def dismissEntry(self, key):
        gone = next((e for e in self._entries if e.key == key), None)
        if gone is not None:
            self._entries.remove(gone)
            QgsSettings().setValue(self._shut, ','.join(map(str, [*self._closed(), key])))
            self.entryDismissed.emit(gone)

    def dismissAll(self):
        for e in self.entries():
            self.dismissEntry(e.key)

    def fetch(self):
        from ..PyQt.QtNetwork import QNetworkRequest

        self._reply = QgsNetworkAccessManager.instance().get(QNetworkRequest(self._url))
        self._reply.finished.connect(self._came)

    def _came(self):
        import json

        from ..PyQt.QtCore import QUrl

        try:
            rows = json.loads(bytes(self._reply.readAll()).decode() or '[]')
        except ValueError:
            rows = []
        closed, had = self._closed(), {e.key for e in self._entries}
        for r in rows if isinstance(rows, list) else []:
            if r.get('pk') in closed or r.get('pk') in had:
                continue
            e = QgsNewsFeedParser.Entry()
            e.key, e.title, e.content, e.imageUrl, e.link, e.sticky = r.get('pk'), r.get('title') or '', r.get('content') or '', r.get('image') or '', QUrl(r.get('url') or ''), bool(r.get('sticky'))
            self._entries.append(e)
            self.entryAdded.emit(e)
        self.fetched.emit(self.entries())


# Small functions


def qgsDoubleNear(a, b, epsilon=2.220446049250313e-15):
    if math.isnan(a) or math.isnan(b):
        return math.isnan(a) and math.isnan(b)
    return a == b if math.isinf(a) or math.isinf(b) else -epsilon <= a - b <= epsilon


qgsFloatNear = qgsDoubleNear


def qgsDoubleNearSig(a, b, significantDigits=10):
    (ma, ea), (mb, eb) = math.frexp(a), math.frexp(b)
    return ea == eb and round(ma * 10 ** significantDigits) == round(mb * 10 ** significantDigits)


def qgsDoubleToString(a, precision=17):
    text = f'{a:.{precision}f}'
    text = text.rstrip('0').rstrip('.') if '.' in text else text
    return '0' if text == '-0' else text


def qgsRound(number, places=0):
    by = 10.0 ** places
    return math.copysign(math.floor(abs(number) * by + 0.5) / by, number)


__all__ = [n for n in dir() if n.startswith(('Qgs', 'qgs')) and n not in ('QgsUnitTypes', 'QgsWkbTypes', 'QgsFeature')]
