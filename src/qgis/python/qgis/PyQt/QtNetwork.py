"""Requests through the page's fetch: the service has to allow the page's address (CORS)."""
from .. import _host
from .._enums import complete, scoped
from .._host import Checked, module_getattr
from .QtCore import QByteArray, QIODevice, QObject, QUrl, pyqtSignal


class QNetworkRequest(Checked):
    def __init__(self, url=None):
        self._url = QUrl(url) if url is not None else QUrl()
        self._headers, self._attrs, self._time = {}, {}, 0

    def setUrl(self, url):
        self._url = QUrl(url)

    def url(self):
        return self._url

    def setHeader(self, which, value):
        name = {0: 'Content-Type', 1: 'Content-Length', 7: 'User-Agent'}.get(int(which))
        if name:
            self._headers[name] = str(value)

    def setRawHeader(self, name, value):
        self._headers[bytes(name).decode()] = bytes(value).decode('latin1')

    def rawHeader(self, name):
        return QByteArray(self._headers.get(bytes(name).decode(), '').encode())

    def hasRawHeader(self, name):
        return bytes(name).decode() in self._headers

    def setAttribute(self, which, value):
        self._attrs[which] = value

    def attribute(self, which, default=None):
        return self._attrs.get(which, default)

    def setTransferTimeout(self, ms=30000):
        self._time = ms

    def setSslConfiguration(self, *_):
        pass

    setPriority = setMaximumRedirectsAllowed = setSslConfiguration


scoped(QNetworkRequest, 'KnownHeaders', ContentTypeHeader=0, ContentLengthHeader=1, LocationHeader=2, LastModifiedHeader=3,
       CookieHeader=4, SetCookieHeader=5, ContentDispositionHeader=6, UserAgentHeader=7, ServerHeader=8)
scoped(QNetworkRequest, 'Attribute', HttpStatusCodeAttribute=0, HttpReasonPhraseAttribute=1, RedirectionTargetAttribute=2,
       ConnectionEncryptedAttribute=3, CacheLoadControlAttribute=4, CacheSaveControlAttribute=5, SourceIsFromCacheAttribute=6,
       FollowRedirectsAttribute=21, RedirectPolicyAttribute=23, Http2AllowedAttribute=22)
scoped(QNetworkRequest, 'CacheLoadControl', AlwaysNetwork=0, PreferNetwork=1, PreferCache=2, AlwaysCache=3)
scoped(QNetworkRequest, 'RedirectPolicy', _='ManualRedirectPolicy NoLessSafeRedirectPolicy SameOriginRedirectPolicy '
       'UserVerifiedRedirectPolicy')


class QNetworkReply(QIODevice):
    finished, readyRead, aboutToClose = pyqtSignal(), pyqtSignal(), pyqtSignal()
    downloadProgress, uploadProgress = pyqtSignal(int, int), pyqtSignal(int, int)
    errorOccurred, sslErrors, redirected = pyqtSignal(object), pyqtSignal(object), pyqtSignal(object)

    def __init__(self, request=None, parent=None):
        super().__init__(parent)
        self._ask, self._data, self._at, self._status, self._fault, self._done = request, b'', 0, None, (0, ''), False
        self._heads, self._stopped = {}, False

    def _answer(self, status, headers, data, fault=None):
        if self._stopped:
            return
        self._status, self._heads, self._data, self._done = status, headers, data, True
        if fault:
            self._fault = (99, fault)
        elif status >= 400:
            code = {401: 204, 403: 201, 404: 203}.get(status, 299 if status < 500 else 499)
            self._fault = (code, f'Error transferring {self.url().toString()} - server replied: {status}')
        self.downloadProgress.emit(len(data), len(data))
        self.readyRead.emit()
        if self._fault[0]:
            self.errorOccurred.emit(self.error())
        self.finished.emit()

    def error(self):
        return QNetworkReply.NetworkError(self._fault[0]) if self._fault[0] in QNetworkReply.NetworkError._value2member_map_ else (
            QNetworkReply.UnknownNetworkError)

    def errorString(self):
        return self._fault[1] or 'Unknown error'

    def attribute(self, which):
        return {0: self._status, 1: ''}.get(int(which))

    def rawHeader(self, name):
        return QByteArray(self._heads.get(bytes(name).decode().lower(), '').encode())

    def hasRawHeader(self, name):
        return bytes(name).decode().lower() in self._heads

    def rawHeaderPairs(self):
        return [(QByteArray(k.encode()), QByteArray(v.encode())) for k, v in self._heads.items()]

    def rawHeaderList(self):
        return [QByteArray(k.encode()) for k in self._heads]

    def header(self, which):
        return self._heads.get({0: 'content-type', 1: 'content-length'}.get(int(which), ''))

    def url(self):
        return self._ask.url()

    def request(self):
        return self._ask

    def readAll(self):
        out, self._at = self._data[self._at:], len(self._data)
        return QByteArray(out)

    def content(self):
        return QByteArray(self._data)

    def bytesAvailable(self):
        return len(self._data) - self._at

    def isFinished(self):
        return self._done

    def isRunning(self):
        return not self._done

    def abort(self):
        if not self._done:
            self._stopped, self._done, self._fault = True, True, (5, 'Operation canceled')
            self.finished.emit()

    def close(self):
        pass

    ignoreSslErrors = setReadBufferSize = lambda self, *_: None  # noqa: E731


scoped(QNetworkReply, 'NetworkError', NoError=0, ConnectionRefusedError=1, RemoteHostClosedError=2, HostNotFoundError=3,
       TimeoutError=4, OperationCanceledError=5, SslHandshakeFailedError=6, TemporaryNetworkFailureError=7,
       UnknownNetworkError=99, ContentAccessDenied=201, ContentOperationNotPermittedError=202, ContentNotFoundError=203,
       AuthenticationRequiredError=204, UnknownContentError=299, ProtocolUnknownError=301, InternalServerError=401,
       ServiceUnavailableError=403, UnknownServerError=499)


def _send(verb, request, data=None):
    """Starts a request: a promise of [status, headers as JSON, bytes, what went wrong]."""
    if _host.bridge is None:
        _host.absent('A network request', 'there is no page to send it')
    import json

    body = None
    if data is not None:
        from pyodide.ffi import to_js

        raw = data.readAll() if hasattr(data, 'readAll') else data._body(request) if isinstance(data, QHttpMultiPart) else data
        body = to_js(raw.encode() if isinstance(raw, str) else bytes(raw))
    return _host.bridge.fetch(verb, request.url().toString(), json.dumps(request._headers), body, request._time)


def _taken(found):
    import json

    return found[0], json.loads(found[1]), found[2].to_bytes() if found[2] is not None else b'', found[3] or None


class QNetworkAccessManager(QObject):
    finished = pyqtSignal(object)
    authenticationRequired, sslErrors = pyqtSignal(object, object), pyqtSignal(object, object)

    def __init__(self, parent=None):
        super().__init__(parent)

    def _start(self, verb, request, data=None):
        request = request if isinstance(request, QNetworkRequest) else QNetworkRequest(request)
        reply = QNetworkReply(request, self)
        from pyodide.ffi import create_once_callable

        def done(found):
            try:
                reply._answer(*_taken(found))
                self.finished.emit(reply)
            except Exception:
                _host.report()

        _send(verb, request, data).then(create_once_callable(done))
        return reply

    def get(self, request, *_):
        return self._start('GET', request)

    def head(self, request):
        return self._start('HEAD', request)

    def post(self, request, data):
        return self._start('POST', request, data)

    def put(self, request, data):
        return self._start('PUT', request, data)

    def deleteResource(self, request):
        return self._start('DELETE', request)

    def sendCustomRequest(self, request, verb, data=None):
        return self._start(bytes(verb).decode() if not isinstance(verb, str) else verb, request, data)

    def setProxy(self, *_):
        pass

    setCookieJar = setCache = setRedirectPolicy = setTransferTimeout = setProxy

    def proxy(self):
        return QNetworkProxy()


scoped(QNetworkAccessManager, 'Operation', HeadOperation=1, GetOperation=2, PutOperation=3, PostOperation=4, DeleteOperation=5,
       CustomOperation=6)


class QNetworkProxy(Checked):
    """The browser uses its own proxy settings; a plugin's are kept and have no effect."""

    _app = None

    def __init__(self, kind=None, host='', port=0, user='', password=''):
        self._v = [kind if kind is not None else QNetworkProxy.ProxyType.DefaultProxy, host, port, user, password]

    @staticmethod
    def applicationProxy():
        return QNetworkProxy._app or QNetworkProxy(QNetworkProxy.ProxyType.NoProxy)

    @staticmethod
    def setApplicationProxy(p):
        QNetworkProxy._app = p


def _fields():
    for i, n in enumerate(('type', 'hostName', 'port', 'user', 'password')):
        setattr(QNetworkProxy, n, lambda self, i=i: self._v[i])
        setattr(QNetworkProxy, 'set' + n[0].upper() + n[1:], lambda self, v, i=i: self._v.__setitem__(i, v))


scoped(QNetworkProxy, 'ProxyType', DefaultProxy=0, Socks5Proxy=1, NoProxy=2, HttpProxy=3, HttpCachingProxy=4, FtpCachingProxy=5)
_fields()


class QHttpPart(Checked):
    def __init__(self):
        self._h, self._b = {}, b''

    def setHeader(self, which, value):
        self._h[{0: 'Content-Type', 6: 'Content-Disposition'}.get(int(which), 'X')] = str(value)

    def setRawHeader(self, name, value):
        self._h[bytes(name).decode()] = bytes(value).decode()

    def setBody(self, data):
        self._b = data.encode() if isinstance(data, str) else bytes(data)

    def setBodyDevice(self, device):
        self._b = bytes(device.readAll())


class QHttpMultiPart(QObject):
    def __init__(self, *_):
        super().__init__(None)
        self._parts, self._edge = [], '----qgis-form-7f31'

    def append(self, part):
        self._parts.append(part)

    def boundary(self):
        return QByteArray(self._edge.encode())

    def setBoundary(self, b):
        self._edge = bytes(b).decode()

    def _body(self, request):
        request._headers['Content-Type'] = f'multipart/form-data; boundary={self._edge}'
        out = b''
        for p in self._parts:
            head = ''.join(f'{k}: {v}\r\n' for k, v in p._h.items())
            out += f'--{self._edge}\r\n{head}\r\n'.encode() + p._b + b'\r\n'
        return out + f'--{self._edge}--\r\n'.encode()


scoped(QHttpMultiPart, 'ContentType', _='MixedType RelatedType FormDataType AlternativeType')

__getattr__ = module_getattr(__name__)

complete(globals())
