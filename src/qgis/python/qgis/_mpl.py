"""Matplotlib's Qt canvas and toolbar over the widgets here: its own needs PyQt's compiled parts. The drawing is Matplotlib's Agg."""
from matplotlib.backend_bases import FigureManagerBase, KeyEvent, LocationEvent, MouseEvent, NavigationToolbar2, _Backend
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure

from . import _dom, _host
from .PyQt import QtCore, QtGui, QtWidgets  # noqa: F401  (plugins take them from here)
from .PyQt.QtCore import QSize, Qt
from .PyQt.QtWidgets import QFileDialog, QLabel, QSizePolicy, QToolBar, QWidget

_BUTTONS = {1: 1, 4: 2, 2: 3, 8: 8, 16: 9}


class FigureCanvasQT(FigureCanvasAgg, QWidget):
    required_interactive_framework = 'qt'

    def __init__(self, figure=None, *_):
        self.__dict__['<starting>'] = True  # Matplotlib's own start comes back to QWidget's
        QWidget.__init__(self)
        FigureCanvasAgg.__init__(self, figure or Figure())
        self._sheet_el = _dom.make('canvas')
        _dom.style(self._sheet_el, display='block', width='100%', height='100%', position='absolute', inset='0')
        _dom.style(self.el, position='relative', overflow='hidden')
        self.el.append(self._sheet_el)
        self._waiting, self._band = False, None
        w, h = self.get_width_height()
        _dom.style(self.el, min_width='80px', min_height='60px', width=f'{w}px', height=f'{h}px')
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Expanding)
        self.setMouseTracking(True)

    def sizeHint(self):
        return QSize(*self.get_width_height())

    minimumSizeHint = sizeHint

    def resizeEvent(self, event):
        w, h = event.size().width(), event.size().height()
        if w > 0 and h > 0:
            self.figure.set_size_inches(w / self.figure.dpi, h / self.figure.dpi, forward=False)
            self.draw_idle()

    def showEvent(self, event):
        self.draw_idle()

    def draw(self):
        FigureCanvasAgg.draw(self)
        self._put()

    def _put(self):
        if not _dom.real():
            return
        from js import ImageData, Uint8ClampedArray

        w, h = self.get_width_height()
        c = self._sheet_el
        c.width, c.height = w, h
        pixels = Uint8ClampedArray.new(w * h * 4)
        pixels.assign(memoryview(self.buffer_rgba()).cast('B'))
        c.getContext('2d').putImageData(ImageData.new(pixels, w, h), 0, 0)
        if self._band:
            x0, y0, x1, y1 = self._band
            g = c.getContext('2d')
            g.strokeStyle = '#000'
            g.strokeRect(min(x0, x1) + 0.5, h - max(y0, y1) + 0.5, abs(x1 - x0), abs(y1 - y0))

    def draw_idle(self):
        if not self._waiting:
            self._waiting = True

            def go():
                self._waiting = False
                self.draw()

            _host.later(0, go)

    def blit(self, bbox=None):
        self._put()

    def flush_events(self):
        _host.breathe()

    def start_event_loop(self, timeout=0):
        self._loop = QtCore.QEventLoop()
        if timeout > 0:
            _host.later(timeout * 1000, self._loop.quit)
        self._loop.exec()

    def stop_event_loop(self):
        if getattr(self, '_loop', None):
            self._loop.quit()

    def _spot(self, event):
        p = event.pos()
        return p.x(), self.get_width_height()[1] - p.y()

    def _tell(self, name, event, **more):
        x, y = self._spot(event)
        MouseEvent(name, self, x, y, more.pop('button', None), guiEvent=event, **more)._process()

    def enterEvent(self, event):
        LocationEvent('figure_enter_event', self, 0, 0, guiEvent=event)._process()

    def leaveEvent(self, event):
        LocationEvent('figure_leave_event', self, 0, 0, guiEvent=event)._process()

    def mousePressEvent(self, event):
        self._tell('button_press_event', event, button=_BUTTONS.get(int(event.button())))

    def mouseDoubleClickEvent(self, event):
        self._tell('button_press_event', event, button=_BUTTONS.get(int(event.button())), dblclick=True)

    def mouseMoveEvent(self, event):
        self._tell('motion_notify_event', event)

    def mouseReleaseEvent(self, event):
        self._tell('button_release_event', event, button=_BUTTONS.get(int(event.button())))

    def wheelEvent(self, event):
        self._tell('scroll_event', event, step=event.angleDelta().y() / 120)

    def _key_name(self, event):
        special = {int(getattr(Qt.Key, 'Key_' + k)): v for k, v in dict(
            Escape='escape', Return='enter', Backspace='backspace', Delete='delete', Left='left', Right='right', Up='up', Down='down', Shift='shift',
            Control='control', Alt='alt', Home='home', End='end', PageUp='pageup', PageDown='pagedown', Tab='tab').items()}
        return special.get(int(event.key())) or event.text() or None

    def keyPressEvent(self, event):
        KeyEvent('key_press_event', self, self._key_name(event), guiEvent=event)._process()

    def keyReleaseEvent(self, event):
        KeyEvent('key_release_event', self, self._key_name(event), guiEvent=event)._process()


class NavigationToolbar2QT(NavigationToolbar2, QToolBar):
    toolitems = [t for t in NavigationToolbar2.toolitems if t[0] != 'Subplots']

    def __init__(self, canvas, parent=None, coordinates=True):
        QToolBar.__init__(self, parent)
        self.coordinates, self._words = coordinates, QLabel('')
        for text, tip, _, method in self.toolitems:
            if text is None:
                self.addSeparator()
                continue
            a = self.addAction(text, getattr(self, method))
            a.setToolTip(tip)
            if method in ('pan', 'zoom'):
                a.setCheckable(True)
            self.__dict__.setdefault('_by', {})[method] = a
        self._actions_by_name = self._by
        if coordinates:
            self.addWidget(self._words)
        NavigationToolbar2.__init__(self, canvas)

    def _modes(self):
        self._by['pan'].setChecked(self.mode.name == 'PAN')
        self._by['zoom'].setChecked(self.mode.name == 'ZOOM')

    def pan(self, *args):
        NavigationToolbar2.pan(self, *args)
        self._modes()

    def zoom(self, *args):
        NavigationToolbar2.zoom(self, *args)
        self._modes()

    def set_message(self, s):
        if self.coordinates:
            self._words.setText(s)

    def draw_rubberband(self, event, x0, y0, x1, y1):
        self.canvas._band = x0, y0, x1, y1
        self.canvas._put()

    def remove_rubberband(self):
        self.canvas._band = None
        self.canvas._put()

    def set_history_buttons(self):
        stack = self._nav_stack
        for name, on in (('back', stack._pos > 0), ('forward', stack._pos < len(stack) - 1)):
            if name in self._by:
                self._by[name].setEnabled(on)

    def save_figure(self, *_):
        name, _ = QFileDialog.getSaveFileName(self, 'Save the figure', self.canvas.get_default_filename(), 'PNG (*.png);;SVG (*.svg);;PDF (*.pdf)')
        if name:
            self.canvas.figure.savefig(name)
        return name or None


class FigureManagerQT(FigureManagerBase):
    """A window of its own, for `plt.show()`."""

    def __init__(self, canvas, num):
        self.window = QtWidgets.QMainWindow()
        self.window.setWindowTitle(f'Figure {num}')
        self.window.setCentralWidget(canvas)
        self.toolbar = NavigationToolbar2QT(canvas, self.window)
        self.window.addToolBar(self.toolbar)
        super().__init__(canvas, num)

    def show(self):
        self.window.resize(680, 540)
        self.window.show()

    def set_window_title(self, title):
        self.window.setWindowTitle(title)

    def get_window_title(self):
        return self.window.windowTitle()

    def resize(self, width, height):
        self.window.resize(width, height)

    def destroy(self, *_):
        self.window.close()


FigureCanvasQTAgg = FigureCanvasQT
FigureCanvasQT.manager_class = FigureManagerQT


@_Backend.export
class _BackendQTAgg(_Backend):
    backend_version = QtCore.QT_VERSION_STR
    FigureCanvas = FigureCanvasQT
    FigureManager = FigureManagerQT
    mainloop = staticmethod(lambda: None)


QT_API = 'PyQt5'
