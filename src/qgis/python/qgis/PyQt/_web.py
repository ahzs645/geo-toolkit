"""Web pages inside a plugin's window: a frame of the browser's own.

The frame is shut off from the page around it (`sandbox`). What a plugin hands over as text or as a file gets a small helper script, so that
`runJavaScript` and a `QWebChannel` reach it. A page from an address is only shown: the browser lets nothing reach into it, and a site can refuse to
be framed.
"""
import base64
import itertools
import json
import mimetypes
import os
import re

from .. import _dom, _host
from .._enums import scoped
from .._host import Checked
from .QtCore import QObject, QSize, QUrl, pyqtSignal, resource
from .QtWidgets import QWidget

_ids = itertools.count(1)
_ALONE = 'allow-scripts allow-forms allow-popups allow-downloads'
_HELPER = """<script>(() => {
const tell = (m) => parent.postMessage({ ...m, qt: %r }, '*'), waiting = {}; let n = 0
const objects = {}, heard = {}
for (const name of %s) objects[name] = new Proxy({}, { get: (_, key) => {
  if (typeof key !== 'string') return undefined
  const f = (...args) => { const back = typeof args.at(-1) === 'function' ? args.pop() : null
    return new Promise((yes) => { waiting[++n] = (v) => { back && back(v); yes(v) }; tell({ kind: 'call', id: n, object: name, method: key, args }) }) }
  f.connect = (fn) => { (heard[name + '.' + key] ??= []).push(fn); tell({ kind: 'connect', object: name, method: key }) }
  return f } })
window.qt = { webChannelTransport: {} }
for (const name of %s) window[name] = objects[name]
window.QWebChannel = function (_, ready) { this.objects = objects; ready && setTimeout(() => ready(this)) }
for (const kind of ['localStorage', 'sessionStorage']) { const kept = new Map()  // a shut-off frame has none: this one lasts as long as the page
  Object.defineProperty(window, kind, { value: { getItem: (k) => kept.get(String(k)) ?? null, setItem: (k, v) => void kept.set(String(k), String(v)),
    removeItem: (k) => void kept.delete(String(k)), clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size } } }) }
addEventListener('message', (e) => { const m = e.data; if (!m || m.qt !== %r) return
  if (m.kind === 'run') { let v = null; try { v = (0, eval)(m.code) } catch (err) { console.error(err) }
    try { tell({ kind: 'result', id: m.id, value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }) } catch { tell({ kind: 'result', id: m.id, value: null }) } }
  if (m.kind === 'answer') { waiting[m.id]?.(m.value); delete waiting[m.id] }
  if (m.kind === 'signal') for (const fn of heard[m.name] ?? []) fn(...m.args) })
addEventListener('click', (e) => { const a = e.target.closest?.('a[href]'); if (a && !a.getAttribute('href').startsWith('#')) { e.preventDefault(); tell({ kind: 'link', url: a.href }) } })
const log = console.log; console.log = (...a) => { log(...a); tell({ kind: 'log', text: a.join(' ') }) }
{ let status = ''; Object.defineProperty(window, 'status', { get: () => status, set: (v) => { status = String(v); tell({ kind: 'status', text: status }) } }) }
addEventListener('load', () => tell({ kind: 'title', text: document.title }))
})()</script>"""


def _inside(html, folder):
    """The files a page names (beside it, by `file:` or `qrc:`) put into it: a frame has no disk to read them from."""

    def swap(m):
        name = m[3]
        if 'qwebchannel.js' in name:
            return m[1] + m[2] + 'data:text/javascript,' + m[2]
        path = QUrl(name).toLocalFile() if name.startswith('file:') else name if name.startswith('qrc:') else None if re.match(r'[a-z]+:|//|#', name, re.I) else os.path.join(folder, name.split('?')[0])
        data = path and resource(path)
        if data is None or data == '':
            return m[0]
        kind = mimetypes.guess_type(path)[0] or 'application/octet-stream'
        return f'{m[1]}{m[2]}data:{kind};base64,{base64.b64encode(data).decode()}{m[2]}'

    return re.sub(r'(<(?:script|img|link|source|video|audio)\b[^>]*?\s(?:src|href)=)(["\'])(.*?)\2', swap, html, flags=re.I | re.S)


class _Settings(Checked):
    def __init__(self):
        self._on = {}

    def setAttribute(self, a, on):
        self._on[a] = on

    def testAttribute(self, a):
        return self._on.get(a, False)

    def _taken(self, *_):
        pass

    setFontFamily = setFontSize = setDefaultTextEncoding = setUserStyleSheetUrl = setUnknownUrlSchemePolicy = _taken

    @staticmethod
    def globalSettings():
        return _shared


scoped(_Settings, 'WebAttribute', AutoLoadImages=0, JavascriptEnabled=1, JavascriptCanOpenWindows=2, JavascriptCanAccessClipboard=3, LinksIncludedInFocusChain=4,
       LocalStorageEnabled=5, LocalContentCanAccessRemoteUrls=6, XSSAuditingEnabled=7, SpatialNavigationEnabled=8, LocalContentCanAccessFileUrls=9,
       HyperlinkAuditingEnabled=10, ScrollAnimatorEnabled=11, ErrorPageEnabled=12, PluginsEnabled=13, FullScreenSupportEnabled=14, ScreenCaptureEnabled=15,
       WebGLEnabled=16, Accelerated2dCanvasEnabled=17, AutoLoadIconsForPage=18, TouchIconsEnabled=19, FocusOnNavigationEnabled=20, PrintElementBackgrounds=21,
       AllowRunningInsecureContent=22, DeveloperExtrasEnabled=100, PrivateBrowsingEnabled=101, DnsPrefetchEnabled=102)
_shared = _Settings()


class QWebEngineSettings(_Settings):
    pass


class QWebSettings(_Settings):
    pass


class QWebEngineProfile(QObject):
    downloadRequested = pyqtSignal(object)

    @staticmethod
    def defaultProfile():
        return _profile

    def _taken(self, *_):
        pass

    clearHttpCache = setHttpCacheType = setHttpUserAgent = setCachePath = setPersistentStoragePath = setPersistentCookiesPolicy = setUrlRequestInterceptor = _taken


_profile = QWebEngineProfile()


class _Page(QObject):
    """The document shown: what plugins load, ask and hear from."""

    loadStarted, loadFinished, loadProgress = pyqtSignal(), pyqtSignal(bool), pyqtSignal(int)
    titleChanged, urlChanged, linkClicked, linkHovered = pyqtSignal(str), pyqtSignal(QUrl), pyqtSignal(QUrl), pyqtSignal(str)
    statusBarMessage, javaScriptWindowObjectCleared, selectionChanged = pyqtSignal(str), pyqtSignal(), pyqtSignal()

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject) and not isinstance(v, QWebEngineProfile)), None))
        self._url, self._html, self._key, self._title = QUrl(), '', f'qt-{next(_ids)}', ''
        self._view = self._channel = None
        self._answers, self._handed, self._told, self._ready, self._later = {}, {}, set(), False, []
        self._frame = _dom.make('iframe', 'qt-web', sandbox=_ALONE)
        _dom.style(self._frame, border='0', width='100%', height='100%', display='block', background='#fff', position='absolute', inset='0')
        _dom.listen(self._frame, 'load', self._loaded)
        if _dom.real():
            from pyodide.ffi import create_proxy

            _host.bridge.hear(self._key, self._frame, create_proxy(self._heard))

    def settings(self):
        return self.__dict__.setdefault('_set', _Settings())

    def profile(self):
        return _profile

    def view(self):
        return self._view

    def mainFrame(self):
        return self

    currentFrame = mainFrame

    # Showing something

    def setHtml(self, html, base=None):
        if isinstance(html, (bytes, bytearray)):
            html = bytes(html).decode('utf-8', 'replace')
        self._html, self._url = html, QUrl(base) if base else QUrl('about:blank')
        self._show(self._url.toLocalFile() or '/')

    setContent = setHtml

    def load(self, url):
        url = QUrl(url) if not hasattr(url, 'url') else QUrl(url.url())
        self._url, path = url, url.toLocalFile() or ('' if url.scheme() not in ('qrc', '') else url.toString())
        if path:
            data = resource(path)
            self._html = (data or b'').decode('utf-8', 'replace')
            self._show(path)
        elif url.scheme() in ('http', 'https'):
            self._html, self._ready = '', False
            self.loadStarted.emit()
            if _dom.real():
                _host.bridge.visit(self._frame, url.toString())
        else:
            self._html = ''
            self._show('/')
        self.urlChanged.emit(url)

    setUrl = load

    def _show(self, path):
        self._ready = False
        self.loadStarted.emit()
        self.javaScriptWindowObjectCleared.emit()
        names = json.dumps([*self._handed, *(self._channel._objects if self._channel else ())])
        helper = _HELPER % (self._key, names, json.dumps(list(self._handed)), self._key)
        html = _inside(self._html, os.path.dirname(path))
        at = re.match(r'\s*(<!doctype[^>]*>)?\s*(<html[^>]*>)?\s*(<head[^>]*>)?', html, re.I).end()
        self._frame.setAttribute('sandbox', _ALONE)
        self._frame.srcdoc = html[:at] + helper + html[at:]

    def _loaded(self, event=None):
        self._ready = True
        for m in self._later:
            self._tell(m)
        self._later = []
        self.loadProgress.emit(100)
        self.loadFinished.emit(True)

    def url(self):
        return self._url

    baseUrl = requestedUrl = url

    def title(self):
        return self._title

    def triggerAction(self, *_):
        self.load(self._url) if self._url.toString() not in ('', 'about:blank') else self._show('/')

    # Between Python and the document

    def _tell(self, message):
        if not self._ready and message['kind'] != 'answer':
            self._later.append(message)
        elif _dom.real():
            _host.bridge.tell(self._frame, json.dumps({**message, 'qt': self._key}))

    def _heard(self, text):
        m = json.loads(text)
        kind = m['kind']
        if kind == 'result':
            back = self._answers.pop(m['id'], None)
            if back:
                back(m['value'])
        elif kind == 'call':
            it = self._object(m['object'])
            v = getattr(it, m['method'])(*m['args']) if it is not None and not m['method'].startswith('_') else None
            self._tell({'kind': 'answer', 'id': m['id'], 'value': _plain(v)})
        elif kind == 'connect':
            name = f"{m['object']}.{m['method']}"
            if name not in self._told:
                self._told.add(name)
                getattr(self._object(m['object']), m['method']).connect(lambda *a: self._tell({'kind': 'signal', 'name': name, 'args': [_plain(v) for v in a]}))
        elif kind == 'link':
            url = QUrl(m['url'])
            self.linkClicked.emit(url)
            if self.acceptNavigationRequest(url, 0, True) and not self.__dict__.get('_links'):
                from .QtGui import QDesktopServices

                QDesktopServices.openUrl(url)
        elif kind == 'title':
            self._title = m['text']
            self.titleChanged.emit(self._title)
        elif kind == 'log':
            self.javaScriptConsoleMessage(0, m['text'], 0, '')
        elif kind == 'status':
            self.statusBarMessage.emit(m['text'])

    def _object(self, name):
        return self._handed.get(name) or (self._channel._objects.get(name) if self._channel else None)

    def runJavaScript(self, code, *a):
        back = next((v for v in a if callable(v)), None)
        n = next(_ids)
        self._answers[n] = back
        self._tell({'kind': 'run', 'id': n, 'code': code})

    def evaluateJavaScript(self, code):
        """QtWebKit's, which waits for the answer."""
        if not self._ready:
            self._tell({'kind': 'run', 'id': 0, 'code': code})
            return None
        got = []
        self.runJavaScript(code, got.append)
        for _ in range(200):
            if got:
                return got[0]
            _host.breathe()
        return None

    def toHtml(self, back=None):
        if back is None:
            return self._html
        back(self._html)

    def setWebChannel(self, channel, *_):
        self._channel = channel

    def webChannel(self):
        return self._channel

    def addToJavaScriptWindowObject(self, name, thing, *_):
        self._handed[name] = thing

    def acceptNavigationRequest(self, url, kind, main):
        return True

    def javaScriptConsoleMessage(self, level, text, line, source):
        pass

    def setLinkDelegationPolicy(self, how):
        self._links = int(how)

    def _taken(self, *_):
        pass

    setNetworkAccessManager = setDevToolsPage = setBackgroundColor = setScrollBarPolicy = setForwardUnsupportedContent = setZoomFactor = _taken
    setAudioMuted = setFeaturePermission = setViewportSize = setPalette = _taken


scoped(_Page, 'WebAction', Back=0, Forward=1, Stop=2, Reload=3, Cut=4, Copy=5, Paste=6, ReloadAndBypassCache=10, SelectAll=11)
scoped(_Page, 'LinkDelegationPolicy', DontDelegateLinks=0, DelegateExternalLinks=1, DelegateAllLinks=2)
scoped(_Page, 'NavigationType', NavigationTypeLinkClicked=0, NavigationTypeTyped=1, NavigationTypeFormSubmitted=2, NavigationTypeBackForward=3,
       NavigationTypeReload=4, NavigationTypeOther=5)


def _plain(v):
    try:
        json.dumps(v)
        return v
    except TypeError:
        return str(v)


class QWebEnginePage(_Page):
    pass


class QWebPage(_Page):
    pass


class _View(QWidget):
    loadStarted, loadFinished, loadProgress = pyqtSignal(), pyqtSignal(bool), pyqtSignal(int)
    titleChanged, urlChanged, linkClicked, statusBarMessage = pyqtSignal(str), pyqtSignal(QUrl), pyqtSignal(QUrl), pyqtSignal(str)
    _kind, _hint = QWebEnginePage, (7, 7)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QWidget)), None), **kw)
        _dom.style(self.el, min_height='120px', overflow='hidden', position='relative')
        self._sheet = None
        self.setPage(next((v for v in a if isinstance(v, _Page)), None) or self._kind(self))

    def setPage(self, page):
        if self._sheet is not None:
            self._sheet._frame.remove()
        self._sheet, page._view = page, self
        self.el.append(page._frame)
        for name in ('loadStarted', 'loadFinished', 'loadProgress', 'titleChanged', 'urlChanged', 'linkClicked', 'statusBarMessage'):
            getattr(page, name).connect(getattr(self, name).emit)

    def page(self):
        return self._sheet

    def sizeHint(self):
        return QSize(800, 600)

    def setHtml(self, html, base=None):
        self._sheet.setHtml(html, base)

    def load(self, url, *_):
        self._sheet.load(url)

    setUrl = load

    def setContent(self, data, kind='', base=None):
        self._sheet.setHtml(data, base)

    def url(self):
        return self._sheet.url()

    def title(self):
        return self._sheet.title()

    def settings(self):
        return self._sheet.settings()

    def reload(self):
        self._sheet.triggerAction()

    def setZoomFactor(self, v):
        self._zoom = v
        _dom.style(self._sheet._frame, zoom=str(v))

    def zoomFactor(self):
        return self.__dict__.get('_zoom', 1.0)

    def _taken(self, *_):
        pass

    stop = back = forward = setRenderHints = setRenderHint = setTextSizeMultiplier = findText = triggerPageAction = _taken


class QWebEngineView(_View):
    pass


class QWebView(_View):
    _kind = QWebPage


class QWebInspector(QWidget):
    def setPage(self, page):
        pass


class QWebChannel(QObject):
    """Objects of the plugin's that a document can call and listen to."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._objects = {}

    def registerObject(self, name, thing):
        self._objects[name] = thing

    def registerObjects(self, things):
        self._objects.update(things)

    def registeredObjects(self):
        return dict(self._objects)

    def deregisterObject(self, thing):
        self._objects = {k: v for k, v in self._objects.items() if v is not thing}

