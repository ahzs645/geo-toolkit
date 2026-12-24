"""The locator: search sources plugins add to QGIS's search box."""
import re

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import QObject, pyqtSignal
from ..PyQt.QtGui import QIcon
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransformContext
from ._geometry import QgsGeometry, QgsRectangle
from ._misc import QgsFeedback


class QgsLocatorContext(Checked):
    def __init__(self, other=None):
        self.targetExtent, self.targetExtentCrs = QgsRectangle(), QgsCoordinateReferenceSystem()
        self.usingPrefix, self.transformContext = False, QgsCoordinateTransformContext()
        if other is not None:
            self.__dict__.update(other.__dict__)


class QgsLocatorResult(Checked):
    class ResultAction:
        def __init__(self, id=-1, text='', iconPath=''):  # noqa: A002
            self.id, self.text, self.iconPath = id, text, iconPath

    def __init__(self, filter=None, displayString='', userData=None):  # noqa: A002
        self.filter, self.displayString, self.userData = filter, displayString, userData
        self.description, self.icon, self.score, self.group, self.groupScore, self.actions = '', QIcon(), 0.5, '', 0, []

    def setUserData(self, v):
        self.userData = v


class QgsLocatorFilter(QObject):
    finished = pyqtSignal()
    resultFetched = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._enabled, self._plain, self._delay, self._prefix = True, True, 0, ''

    def clone(self):
        _host.absent(f'{type(self).__name__}.clone')

    def name(self):
        return type(self).__name__

    def displayName(self):
        return self.name()

    def description(self):
        return ''

    def flags(self):
        return QgsLocatorFilter.Flag(0)

    def priority(self):
        return QgsLocatorFilter.Priority.Medium

    def prefix(self):
        return ''

    def activePrefix(self):
        p = self._prefix or self.prefix()
        return '' if p is None else p

    def setActivePrefix(self, p):
        self._prefix = p

    def prepare(self, string, context):
        return []

    def fetchResults(self, string, context, feedback):
        pass

    def triggerResult(self, result):
        pass

    def triggerResultFromAction(self, result, actionId):
        self.triggerResult(result)

    def resultSelected(self, result):
        pass

    def resultDeselected(self, result):
        pass

    def clearPreviousResults(self):
        pass

    def useWithoutPrefix(self):
        return self._plain

    def setUseWithoutPrefix(self, on):
        self._plain = bool(on)

    def enabled(self):
        return self._enabled

    def setEnabled(self, on):
        self._enabled = bool(on)

    def fetchResultsDelay(self):
        return self._delay

    def setFetchResultsDelay(self, ms):
        self._delay = ms

    def hasConfigWidget(self):
        return False

    def openConfigWidget(self, parent=None):
        pass

    def logMessage(self, message, level=0):
        from ._misc import QgsMessageLog

        QgsMessageLog.logMessage(message, self.name(), level)

    @staticmethod
    def stringMatches(candidate, search):
        return bool(search) and search.lower() in candidate.lower()

    @staticmethod
    def fuzzyScore(candidate, search):
        """How well a text fits, 0 to 1: the whole text, words' starts, letters in order."""
        a, b = candidate.lower(), search.lower()
        if not a or not b:
            return 0.0
        if a == b:
            return 1.0
        if b in a:
            return (0.9 if re.search(r'(^|\W)' + re.escape(b), a) else 0.6) * (0.5 + 0.5 * len(b) / len(a))
        at, run = -1, 0
        for ch in b:
            i = a.find(ch, at + 1)
            if i < 0:
                return 0.0
            run += i == at + 1
            at = i
        return 0.4 * (run + 1) / (len(a) + 1)


class QgsAbstractGeocoderLocatorFilter(QgsLocatorFilter):
    """An address search as a source of the search box."""

    def __init__(self, name='', displayName='', prefix='', geocoder=None, boundingBox=None):  # noqa: N803
        super().__init__(None)
        self._called, self._shown, self._short, self._coder, self._box = name, displayName, prefix, geocoder, boundingBox

    def name(self):
        return self._called

    def displayName(self):
        return self._shown

    def prefix(self):
        return self._short

    def geocoder(self):
        return self._coder

    def boundingBox(self):
        return self._box

    def fetchResults(self, string, context, feedback):
        from ._misc import QgsGeocoderContext

        if not string.strip():
            return
        c = QgsGeocoderContext(context.transformContext)
        c.setAreaOfInterest(QgsGeometry.fromRect(context.targetExtent))
        c.setAreaOfInterestCrs(context.targetExtentCrs)
        for g in self._coder.geocodeString(string, c, feedback):
            if g.isValid():
                r = QgsLocatorResult(self, g.identifier(), g)
                r.group, r.description = g.group(), g.description()
                self.resultFetched.emit(r)

    def triggerResult(self, result):
        self.handleGeocodeResult(result.userData)

    def handleGeocodeResult(self, result):
        pass


scoped(QgsLocatorFilter, 'Priority', _='Highest High Medium Low Lowest')
scoped(QgsLocatorFilter, 'Flag', flag=True, FlagFast=2)


class QgsLocator(QObject):
    foundResult = pyqtSignal(object)
    searchPrepared = pyqtSignal()
    finished = pyqtSignal()
    CORE_FILTERS = []

    def __init__(self, parent=None):
        super().__init__(parent)
        self._filters, self._now, self._hints = [], None, []

    def registerFilter(self, f):
        if f not in self._filters:
            self._filters.append(f)

    def deregisterFilter(self, f):
        self.cancel()
        if f in self._filters:
            self._filters.remove(f)

    def filters(self, prefix=''):
        return [f for f in self._filters if f.enabled() and (f.activePrefix() == prefix if prefix else True)]

    def prefixedFilters(self):
        return {f.activePrefix(): f for f in self._filters if f.activePrefix() and f.enabled()}

    def completionList(self):
        return self._hints

    def isRunning(self):
        return self._now is not None

    def cancel(self):
        if self._now:
            self._now.cancel()
            self._now = None

    cancelWithoutBlocking = cancel

    def clearPreviousResults(self):
        for f in self._filters:
            f.clearPreviousResults()

    def fetchResults(self, string, context, feedback=None):
        self.cancel()
        text, context = string.strip(), QgsLocatorContext(context)
        first, _, rest = text.partition(' ')
        use = [f for f in self.filters() if f.activePrefix() and f.activePrefix().lower() == first.lower()] if ' ' in string else []
        if use:
            text, context.usingPrefix = rest, True
        else:
            use = [f for f in self.filters() if f.useWithoutPrefix()] if text else []
        now = self._now = feedback or QgsFeedback()
        work, self._hints = [], []
        for f in sorted(use, key=lambda f: int(f.priority())):
            c = f.clone() or f
            hints = c.prepare(text, context)
            self._hints += hints or []
            c.resultFetched.connect(lambda r, f=f: self._got(now, f, r))
            work.append(c)
        self.searchPrepared.emit()

        def go():
            for c in work:
                if now._stop:
                    return
                try:
                    c.fetchResults(text, context, now)
                    c.finished.emit()
                except Exception:
                    _host.report()
            if self._now is now:
                self._now = None
                self.finished.emit()

        _host.later(max((f.fetchResultsDelay() for f in use), default=0), go)

    def _got(self, now, f, result):
        if not now._stop:
            result.filter = f
            self.foundResult.emit(result)


__all__ = ['QgsAbstractGeocoderLocatorFilter', 'QgsLocator', 'QgsLocatorContext', 'QgsLocatorFilter', 'QgsLocatorResult']
