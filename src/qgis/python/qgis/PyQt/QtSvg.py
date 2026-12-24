"""SVG pictures: the browser draws them."""
import re

from .. import _host
from .._host import Checked
from .QtCore import QByteArray, QObject, QRectF, QSize, pyqtSignal, resource
from .QtGui import QPixmap
from .QtWidgets import QWidget


class QSvgRenderer(QObject):
    repaintNeeded = pyqtSignal()

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._data, self._box = b'', QRectF()
        if a and isinstance(a[0], (str, bytes, bytearray, QByteArray)):
            self.load(a[0])

    def load(self, source):
        self._data = (resource(source) or b'') if isinstance(source, str) else bytes(source)
        tag = re.search(rb'<svg\b[^>]*>', self._data, re.S)
        if not tag:
            self._data = b''
            return False
        get = lambda k: re.search(rb'\s' + k + rb'\s*=\s*["\']([^"\']*)', tag[0])  # noqa: E731
        box, w, h = get(b'viewBox'), get(b'width'), get(b'height')
        n = [float(v) for v in re.split(rb'[\s,]+', box[1].strip())] if box else None
        size = [float(re.match(rb'[\d.]+', v[1])[0]) if v and re.fullmatch(rb'[\d.]+(px|pt|mm|cm|in)?', v[1]) else None for v in (w, h)]
        self._size = [size[0] or (n[2] if n else 100), size[1] or (n[3] if n else 100)]
        self._box = QRectF(*n) if n else QRectF(0, 0, *self._size)
        return True

    def isValid(self):
        return bool(self._data)

    def defaultSize(self):
        return QSize(round(self._size[0]), round(self._size[1])) if self._data else QSize(0, 0)

    def viewBox(self):
        return self._box

    viewBoxF = viewBox

    def setViewBox(self, box):
        self._box = QRectF(box)

    def setAspectRatioMode(self, mode):
        self._keep = int(mode) == 1

    def render(self, painter, *a):
        if not self._data:
            return
        if a and isinstance(a[0], str):
            _host.absent('QSvgRenderer.render', 'one part of an SVG picture by its name')
        r = a[0] if a else QRectF(painter.viewport())
        picture = QPixmap()
        picture.loadFromData(self._data)
        w, h = r.width(), r.height()
        if self.__dict__.get('_keep') and self._box.width() and self._box.height():
            by = min(w / self._box.width(), h / self._box.height())
            r = QRectF(r.x() + (w - by * self._box.width()) / 2, r.y() + (h - by * self._box.height()) / 2, by * self._box.width(), by * self._box.height())
        painter.drawPixmap(r, picture, QRectF(0, 0, picture.width(), picture.height()))


class QSvgWidget(QWidget):
    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._svg = QSvgRenderer()
        if a and isinstance(a[0], str):
            self.load(a[0])

    def load(self, source):
        self._svg.load(source)
        self.update()

    def renderer(self):
        return self._svg

    def sizeHint(self):
        return self._svg.defaultSize()

    def paintEvent(self, event):
        from .QtGui import QPainter

        p = QPainter(self)
        self._svg.render(p, QRectF(self.rect()))
        p.end()


class QSvgGenerator(Checked):
    def __init__(self, *_):
        _host.absent('QSvgGenerator', 'drawings are not written as SVG')
