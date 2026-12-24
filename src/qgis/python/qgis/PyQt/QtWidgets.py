"""Widgets as page elements. Layouts become CSS boxes and grids; the page's stylesheet (qt.css) draws them."""
import os
import re

from .. import _dom, _host
from .._enums import complete, scoped
from .._host import Checked, module_getattr
from .QtCore import (QAbstractItemModel, QAbstractListModel, QCoreApplication, QDate, QDateTime, QEvent, QItemSelectionModel,
                     QMimeData, QModelIndex, QObject, QPoint, QPointF, QRect, QRectF, QSize, QSizeF, QStringListModel, Qt, QTime, QUrl,
                     _skipped, pyqtSignal)
from .QtGui import (QBrush, QClipboard, QCloseEvent, QColor, QContextMenuEvent, QCursor, QDragEnterEvent,
                    QDragLeaveEvent, QDragMoveEvent, QDropEvent, QFont, QFontMetrics, QHideEvent, QIcon, QKeyEvent, QKeySequence, QMouseEvent, QPainter, QPainterPath, QPaintEvent, QPalette, QPen, QPixmap,
                    QResizeEvent, QShowEvent, QStandardItem, QStandardItemModel, QTextCursor, QTransform, QValidator, QWheelEvent)

MAX = 16777215


class QSizePolicy(Checked):
    def __init__(self, h=5, v=5, *_):
        self._h, self._v, self._hs, self._vs, self._hfw = h, v, 0, 0, False

    def horizontalPolicy(self):
        return self._h

    def verticalPolicy(self):
        return self._v

    def setHorizontalPolicy(self, p):
        self._h = p

    def setVerticalPolicy(self, p):
        self._v = p

    def setHorizontalStretch(self, n):
        self._hs = n

    def setVerticalStretch(self, n):
        self._vs = n

    def horizontalStretch(self):
        return self._hs

    def verticalStretch(self):
        return self._vs

    def setHeightForWidth(self, on):
        self._hfw = on

    def hasHeightForWidth(self):
        return self._hfw

    def setRetainSizeWhenHidden(self, *_):
        pass


scoped(QSizePolicy, 'Policy', Fixed=0, Minimum=1, Maximum=4, Preferred=5, MinimumExpanding=3, Expanding=7, Ignored=13)

# Layouts


class QLayoutItem(Checked):
    def __init__(self, widget=None):
        self._w = widget

    def widget(self):
        return self._w if isinstance(self._w, QWidget) else None

    def layout(self):
        return self._w if isinstance(self._w, QLayout) else None

    def spacerItem(self):
        return self._w if isinstance(self._w, QSpacerItem) else None


class QSpacerItem(Checked):
    def __init__(self, w=0, h=0, hp=QSizePolicy.Minimum, vp=QSizePolicy.Minimum):
        self.el, self._policy = _dom.make('div', 'qt-spacer'), QSizePolicy(hp, vp)
        _dom.style(self.el, min_width=f'{0 if int(hp) & 2 else w}px', min_height=f'{0 if int(vp) & 2 else h}px')

    def _grows(self, vertical):
        return bool(int(self._policy._v if vertical else self._policy._h) & 2)

    _gives = _grows

    def changeSize(self, *_):
        pass

    def widget(self):
        return None

    def layout(self):
        return None

    def spacerItem(self):
        return self


class QLayout(QObject):
    _class = 'qt-v'

    def __init__(self, parent=None, *a, **kw):
        self.el, self._items, self._owner = _dom.make('div', f'qt-layout {self._class}'), [], None
        super().__init__(parent if isinstance(parent, QLayout) else None, **kw)
        if isinstance(parent, QWidget):
            parent.setLayout(self)

    def layout(self):
        return self

    def _adopt(self, thing):
        owner = self._widget()
        if isinstance(thing, QWidget):
            if owner is not None and thing._parent is not owner:
                QObject.setParent(thing, owner)
            thing._in_layout = True
            thing._embed()
        elif isinstance(thing, QLayout):
            thing._outer = self
            for i in thing._items:
                self_owner = i._w
                if isinstance(self_owner, (QWidget, QLayout)):
                    thing._adopt(self_owner)

    def _widget(self):
        at = self
        while at is not None and at._owner is None:
            at = at.__dict__.get('_outer')
        return at._owner if at else None

    def parentWidget(self):
        return self._widget()

    def count(self):
        return len(self._items)

    def itemAt(self, i):
        return self._items[i] if 0 <= i < len(self._items) else None

    def takeAt(self, i):
        if not 0 <= i < len(self._items):
            return None
        item = self._items.pop(i)
        self._drop(item)
        return item

    def _drop(self, item):
        item._w.el.remove()

    def indexOf(self, thing):
        return next((n for n, i in enumerate(self._items) if i._w is thing), -1)

    def removeWidget(self, widget):
        self.takeAt(self.indexOf(widget))

    def removeItem(self, item):
        self.takeAt(self._items.index(item) if item in self._items else self.indexOf(item))

    def addItem(self, item):
        thing = item._w if isinstance(item, QLayoutItem) else item
        self.addWidget(thing)

    def replaceWidget(self, old, new, *_):
        item = self._items[self.indexOf(old)]
        self._adopt(new)
        old.el.parentNode.insertBefore(new.el, old.el)
        old.el.remove()
        item._w = new

    def setContentsMargins(self, *a):
        if len(a) == 4:
            _dom.style(self.el, padding=' '.join(f'{a[i]}px' for i in (1, 2, 3, 0)))

    def setMargin(self, n):
        self.setContentsMargins(n, n, n, n)

    def setSpacing(self, n):
        self._gap = n
        _dom.style(self.el, gap=f'{max(n, 0)}px')

    def spacing(self):
        return self.__dict__.get('_gap', 6)

    def setSizeConstraint(self, *_):
        pass

    def setAlignment(self, *a):
        flags = int(a[-1])
        if len(a) == 1:
            _dom.style(self.el, align_content='start' if flags & Qt.AlignTop else 'normal')
        else:
            _align(a[0].el, flags)

    def update(self):
        pass

    activate = invalidate = update

    def setEnabled(self, on):
        for i in self._items:
            if isinstance(i._w, (QWidget, QLayout)):
                i._w.setEnabled(on)

    def _grows(self, vertical):
        return any(_grows(i._w, vertical) for i in self._items)

    def _gives(self, vertical):
        """Whether it may get bigger than it asks for when nothing beside it wants the space: a row of buttons may not get higher."""
        across = isinstance(self, QBoxLayout) and self._vertical != vertical
        here = [i._w for i in self._items if not (across and isinstance(i._w, QSpacerItem))]
        return self._grows(vertical) or bool(here) and (all if across else any)(_gives(w, vertical) for w in here)

    def _settle(self):
        for i in self._items:
            if isinstance(i._w, (QLayout, QWidget)):
                i._w._settle()

    def isEmpty(self):
        return not self._items

    def minimumSize(self):
        return QSize(0, 0)


scoped(QLayout, 'SizeConstraint', _='SetDefaultConstraint SetNoConstraint SetMinimumSize SetFixedSize SetMaximumSize '
       'SetMinAndMaxSize')


def _grows(thing, vertical):
    return thing._grows(vertical) if thing is not None else False


def _gives(thing, vertical):
    return thing._gives(vertical) if thing is not None else False


def _align(el, flags):
    flags = int(flags)
    if flags:
        _dom.style(el, justify_self='end' if flags & 2 else 'center' if flags & 4 else 'start',
                   align_self='end' if flags & (64 | 2) else 'center' if flags & (128 | 4) else 'start')


class QBoxLayout(QLayout):
    _vertical = True

    def __init__(self, direction=None, parent=None, **kw):
        if isinstance(direction, QBoxLayout.Direction):
            self._vertical = int(direction) >= 2
            self._class = 'qt-v' if self._vertical else 'qt-h'
        else:
            parent = direction if direction is not None else parent
        super().__init__(parent, **kw)

    def _insert(self, at, thing, stretch=0, align=0):
        item = QLayoutItem(thing)
        item._stretch = stretch
        self._adopt(thing)
        before = self._items[at]._w.el if 0 <= at < len(self._items) else None
        if before is not None:
            self.el.insertBefore(thing.el, before)
            self._items.insert(at, item)
        else:
            self.el.append(thing.el)
            self._items.append(item)
        _align(thing.el, align)
        self._flex(item)
        _later_settle(self)

    def _flex(self, item):
        thing, vertical = item._w, self._vertical
        own = item._stretch or (_policy(thing, vertical) if isinstance(thing, QWidget) else 0)
        grow = own or (1 if _grows(thing, vertical) else 0)
        if not grow and not any(i._stretch or _grows(i._w, vertical) for i in self._items):
            grow = 1 if _gives(thing, vertical) else 0
        _dom.style(thing.el, flex_grow=str(grow), flex_shrink='1' if grow or not vertical else '0')

    def _settle(self):
        super()._settle()
        for i in self._items:
            self._flex(i)

    def addWidget(self, widget, stretch=0, alignment=0):
        self._insert(-1, widget, stretch, alignment)

    def addLayout(self, layout, stretch=0):
        self._insert(-1, layout, stretch)

    def insertWidget(self, at, widget, stretch=0, alignment=0):
        self._insert(at, widget, stretch, alignment)

    def insertLayout(self, at, layout, stretch=0):
        self._insert(at, layout, stretch)

    def addSpacing(self, n):
        self._insert(-1, QSpacerItem(n, n, QSizePolicy.Fixed, QSizePolicy.Fixed))

    def insertSpacing(self, at, n):
        self._insert(at, QSpacerItem(n, n, QSizePolicy.Fixed, QSizePolicy.Fixed))

    def addStretch(self, stretch=0):
        self._insert(-1, self._spring(), stretch)

    def _spring(self):
        return QSpacerItem(0, 0, *(QSizePolicy.Minimum, QSizePolicy.Expanding)[::1 if self._vertical else -1])

    def insertStretch(self, at, stretch=0):
        self._insert(at, self._spring(), stretch)

    def addSpacerItem(self, item):
        self._insert(-1, item)

    def insertItem(self, at, item):
        self._insert(at, item._w if isinstance(item, QLayoutItem) else item)

    def setStretch(self, at, n):
        self._items[at]._stretch = n
        self._flex(self._items[at])

    def setStretchFactor(self, thing, n):
        at = self.indexOf(thing)
        if at >= 0:
            self.setStretch(at, n)
        return at >= 0


scoped(QBoxLayout, 'Direction', _='LeftToRight RightToLeft TopToBottom BottomToTop')


def _policy(widget, vertical):
    p = widget._policy
    stretch = p._vs if vertical else p._hs
    return stretch or (1 if int(p._v if vertical else p._h) & 2 else 0)


class QVBoxLayout(QBoxLayout):
    pass


class QHBoxLayout(QBoxLayout):
    _vertical, _class = False, 'qt-h'


class QGridLayout(QLayout):
    _class = 'qt-grid'

    def __init__(self, parent=None, **kw):
        self._cols, self._rows = {}, {}
        super().__init__(parent, **kw)

    def _put(self, thing, *a):
        nums = [int(v) for v in a if not isinstance(v, Qt.AlignmentFlag)]
        align = next((v for v in a if isinstance(v, Qt.AlignmentFlag)), nums.pop() if len(nums) in (3, 5) else 0)
        if not nums:
            nums = [self.rowCount(), 0]
        r, c, rs, cs = (*nums, 1, 1)[:4] if len(nums) == 2 else nums
        item = QLayoutItem(thing)
        item._at = r, c, rs, cs
        self._items.append(item)
        self._adopt(thing)
        _dom.style(thing.el, grid_row=f'{r + 1} / {"-1" if rs < 0 else f"span {rs}"}',
                   grid_column=f'{c + 1} / {"-1" if cs < 0 else f"span {cs}"}')
        self.el.append(thing.el)
        _align(thing.el, align)
        self._tracks()
        _later_settle(self)

    addWidget = addLayout = addItem = _put

    def _tracks(self):
        def sizes(axis, count, given, vertical):
            out = []
            wants = any(given.values()) or any(_grows(i._w, vertical) for i in self._items)
            for n in range(count):
                here = [i._w for i in self._items if i._at[axis] == n and i._at[axis + 2] == 1]
                if not vertical and not here:
                    here = [i._w for i in self._items if i._at[axis] <= n < i._at[axis] + i._at[axis + 2]]
                grow = given.get(n) or (0 if any(given.values()) else any(_grows(w, vertical) for w in here))
                if not grow and vertical and not wants:
                    grow = bool(here) and all(_gives(w, vertical) for w in here)
                out.append(f'minmax(0, {int(grow)}fr)' if grow and not vertical else f'{int(grow)}fr' if grow else 'auto')
            return ' '.join(out)

        _dom.style(self.el, grid_template_columns=sizes(1, self.columnCount(), self._cols, False),
                   grid_template_rows=sizes(0, self.rowCount(), self._rows, True))

    def _settle(self):
        super()._settle()
        self._tracks()

    def rowCount(self):
        return max((i._at[0] + max(i._at[2], 1) for i in self._items), default=0)

    def columnCount(self):
        return max((i._at[1] + max(i._at[3], 1) for i in self._items), default=0)

    def itemAtPosition(self, r, c):
        return next((i for i in self._items if i._at[0] <= r < i._at[0] + i._at[2] and i._at[1] <= c < i._at[1] + i._at[3]), None)

    def getItemPosition(self, n):
        return self._items[n]._at

    def setColumnStretch(self, c, n):
        self._cols[c] = n
        self._tracks()

    def setRowStretch(self, r, n):
        self._rows[r] = n
        self._tracks()

    def setColumnMinimumWidth(self, *_):
        pass

    setRowMinimumHeight = setColumnMinimumWidth

    def setHorizontalSpacing(self, n):
        _dom.style(self.el, column_gap=f'{n}px')

    def setVerticalSpacing(self, n):
        _dom.style(self.el, row_gap=f'{n}px')


class QFormLayout(QLayout):
    _class = 'qt-form'

    def addRow(self, *a):
        self.insertRow(self.rowCount(), *a)

    def insertRow(self, row, label, field=None):
        if field is None:
            self._put(row, label, 2)
            return
        if isinstance(label, str):
            text = label
            label = QLabel(text)
            if isinstance(field, QWidget):
                label.setBuddy(field)
        if label is not None:
            self._put(row, label, 0)
        self._put(row, field, 1)

    def _put(self, row, thing, role):
        item = QLayoutItem(thing)
        item._row, item._role = row, role
        if any(i._row == row and i._role == role for i in self._items):
            for i in self._items:
                i._row += i._row >= row
        self._items.append(item)
        self._adopt(thing)
        self.el.append(thing.el)
        self._number()
        _later_settle(self)

    def _number(self):
        for i in self._items:
            _dom.style(i._w.el, grid_row=str(i._row + 1), grid_column=['1', '2', '1 / -1'][i._role])

    def setWidget(self, row, role, widget):
        self._put(row, widget, int(role))

    setLayout = setWidget

    def setItem(self, row, role, item):
        self._put(row, item, int(role))

    def rowCount(self):
        return max((i._row + 1 for i in self._items), default=0)

    def labelForField(self, field):
        row = next((i._row for i in self._items if i._w is field), None)
        return next((i._w for i in self._items if i._row == row and i._role == 0), None)

    def itemAt(self, n, role=None):
        if role is None:
            return super().itemAt(n)
        return next((i for i in self._items if i._row == n and i._role == int(role)), None)

    def getWidgetPosition(self, w):
        i = next(i for i in self._items if i._w is w)
        return i._row, i._role

    def removeRow(self, row):
        row = row if isinstance(row, int) else next(i._row for i in self._items if i._w is row)
        for i in [i for i in self._items if i._row == row]:
            self._items.remove(i)
            i._w.el.remove()
        for i in self._items:
            i._row -= i._row > row
        self._number()

    def setRowVisible(self, row, on):
        row = row if isinstance(row, int) else next(i._row for i in self._items if i._w is row)
        for i in self._items:
            if i._row == row:
                i._w.setVisible(on)

    def setFieldGrowthPolicy(self, *_):
        pass

    setRowWrapPolicy = setLabelAlignment = setFormAlignment = setFieldGrowthPolicy

    def setHorizontalSpacing(self, n):
        _dom.style(self.el, column_gap=f'{n}px')

    def setVerticalSpacing(self, n):
        _dom.style(self.el, row_gap=f'{n}px')


scoped(QFormLayout, 'ItemRole', LabelRole=0, FieldRole=1, SpanningRole=2)
scoped(QFormLayout, 'FieldGrowthPolicy', _='FieldsStayAtSizeHint ExpandingFieldsGrow AllNonFixedFieldsGrow')
scoped(QFormLayout, 'RowWrapPolicy', _='DontWrapRows WrapLongRows WrapAllRows')

_settling = set()


def _later_settle(layout):
    """Once what was added is complete, spare space goes to what can grow; many additions, one pass."""
    top = layout
    while top.__dict__.get('_outer') is not None:
        top = top._outer
    owner = top._owner
    if owner is None or not owner.__dict__.get('_shown_once'):
        return
    if top not in _settling:
        _settling.add(top)
        _host.later(0, lambda: (_settling.discard(top), top._settle()))


# QWidget


class _Drag:
    """What is being dragged on this page. The browser carries it; what it is stays here."""

    now = None

    def __init__(self, view, mime, actions, default, cells=()):
        self.view, self.mime, self.actions, self.default, self.cells, self.moved = view, mime, actions, default, cells, False


_DOM_EVENTS = {
    'mousePressEvent': ('pointerdown', QMouseEvent, QEvent.MouseButtonPress),
    'mouseReleaseEvent': ('pointerup', QMouseEvent, QEvent.MouseButtonRelease),
    'mouseMoveEvent': ('pointermove', QMouseEvent, QEvent.MouseMove),
    'mouseDoubleClickEvent': ('dblclick', QMouseEvent, QEvent.MouseButtonDblClick),
    'enterEvent': ('pointerenter', QMouseEvent, QEvent.Enter),
    'leaveEvent': ('pointerleave', QMouseEvent, QEvent.Leave),
    'wheelEvent': ('wheel', QWheelEvent, QEvent.Wheel),
    'keyPressEvent': ('keydown', QKeyEvent, QEvent.KeyPress),
    'keyReleaseEvent': ('keyup', QKeyEvent, QEvent.KeyRelease),
    'contextMenuEvent': ('contextmenu', QContextMenuEvent, QEvent.ContextMenu),
    'focusInEvent': ('focusin', None, QEvent.FocusIn),
    'focusOutEvent': ('focusout', None, QEvent.FocusOut),
}


class QWidget(QObject):
    customContextMenuRequested = pyqtSignal(object)
    windowTitleChanged = pyqtSignal(str)
    _tag, _class, _hint = 'div', 'qt-widget', (5, 5)
    _window_by_default = False

    def __new__(cls, *args, **kwargs):
        self = super().__new__(cls)
        self.__dict__.update(el=None, _policy=QSizePolicy(*cls._hint), _layout=None, _flags=Qt.Widget, _in_layout=False,
                             _hidden=None, _enabled=True, _title='', _icon=None, _font=None, _size=None, _wired=set(),
                             _cursor=None, _modal=False, _attrs=set(), _shown_once=False, _win=None, _palette=None,
                             _drops=False, _drop_wired=False, _came=None, _drag_ok=False, _tracking=False, _canvas=None, _ratio=1, _sheet='', _menu_policy=Qt.DefaultContextMenu,
                             _actions=[], _pos=None, _hint_text='', _min=(0, 0), _max=(MAX, MAX))
        return self

    def __init__(self, parent=None, flags=None, **kw):
        if _skipped(self, QWidget.__init__, [v for v in (parent, flags) if v is not None], kw):
            return
        if isinstance(parent, Qt.WindowType):
            parent, flags = None, parent
        if self.el is None:
            self.el = self._make()
        if flags is not None:
            self._flags = Qt.WindowType(int(flags))
        super().__init__(parent, **kw)
        if isinstance(parent, QWidget) and not self.isWindow():
            self._attach(parent)
        self._wire()

    def _make(self):
        return _dom.make(self._tag, self._class)

    def _attach(self, parent):
        parent._body().append(self.el)
        _dom.style(self.el, position='absolute') if parent._layout is None and self._pos else None

    def _body(self):
        """The element children go into."""
        return self.el

    # Events: listened for only where a subclass (or a filter) has something to say

    def _wire(self):
        for method, (kind, event, code) in _DOM_EVENTS.items():
            if getattr(type(self), method) is not getattr(QWidget, method):
                self._listen_for(method)
        if type(self).paintEvent is not QWidget.paintEvent:
            self._make_canvas()
        if type(self).resizeEvent is not QWidget.resizeEvent or self._canvas is not None:
            self._watch_size()

    def _listen_for(self, method):
        if method in self._wired:
            return
        self._wired.add(method)
        kind, event, code = _DOM_EVENTS[method]
        if 'key' in kind:
            self.el.setAttribute('tabindex', '0') if self._tag == 'div' else None

        def run(e):
            if kind == 'pointermove' and not self._tracking and not e.buttons:
                return
            if kind == 'pointerdown' and _dom.real():
                _host.bridge.capture(self.el, e)
            made = event._of(code, e) if event else QEvent(code)
            if kind == 'wheel':
                made._dx, made._dy = -_notches(e.deltaX, e), -_notches(e.deltaY, e)
            if self._filtered(made):
                e.preventDefault()
                return True
            if kind.startswith('key'):
                return False
            getattr(self, method)(made)
            if made.isAccepted() and kind == 'wheel':
                e.preventDefault()

        if kind == 'wheel':
            _dom.listen(self.el, kind, first=run)
        elif kind.startswith('key'):  # a filter can swallow the key, what the widget does with it can wait
            _dom.listen(self.el, kind, lambda e: getattr(self, method)(event._of(code, e)), first=run)
        else:
            _dom.listen(self.el, kind, run, first=_dom.prevent if kind == 'contextmenu' else None)

    def _filtered(self, event):
        return any(f.eventFilter(self, event) for f in list(self._filters))

    # Dropping

    def setAcceptDrops(self, on):
        self._drops = bool(on)
        if on and not self._drop_wired:
            self._drop_wired = True
            for kind, method, event in (('dragenter', 'dragEnterEvent', QDragEnterEvent), ('dragover', 'dragMoveEvent', QDragMoveEvent),
                                        ('dragleave', 'dragLeaveEvent', None), ('drop', 'dropEvent', QDropEvent)):
                act = lambda e, method=method, event=event: self._drag_event(e, method, event)
                if kind == 'drop':
                    _dom.listen(self.el, kind, act, first=self._drop_first)
                else:
                    _dom.listen(self.el, kind, first=act)

    def acceptDrops(self):
        return self._drops

    def _drop_first(self, e):
        if not self._drops:
            return True
        e.preventDefault()
        e.stopPropagation()
        self._came = None if _Drag.now else _host.bridge.dropped(e)

    def _drag_event(self, e, method, event):
        if not self._drops:
            return
        if event is None:
            made = QDragLeaveEvent()
            if not self._filtered(made):
                getattr(self, method)(made)
            return
        drag = _Drag.now
        if drag is None:  # from outside the page: files or text
            mime, came = QMimeData(), self._came if method == 'dropEvent' else _host.bridge.dropped(e)
            if came is None:
                return
            if came.some:
                names = ['/files/dropped']
                if method == 'dropEvent':
                    names = _host.wait_for(_host.bridge.keepFiles(came.files))
                mime.setUrls([QUrl.fromLocalFile(n) for n in names])
            else:
                mime.setText(came.text)
            drag = _Drag(None, mime, Qt.CopyAction, Qt.CopyAction)
        made = event(QPoint(int(e.offsetX), int(e.offsetY)), drag.actions, drag.mime)
        made._from, made._raw, made._act, made._proposed = drag.view, e, drag.default, drag.default
        if method != 'dropEvent':
            made.ignore()
        if not self._filtered(made):
            getattr(self, method)(made)
        ok = made.isAccepted()
        if method == 'dragMoveEvent' and type(self).dragMoveEvent is QWidget.dragMoveEvent:
            ok = self._drag_ok
        if method == 'dragEnterEvent':
            self._drag_ok = ok
        if ok and method != 'dropEvent':
            e.preventDefault()
            e.stopPropagation()
        if method == 'dropEvent':
            _Drag.now = None
            if ok and drag.view is not None:
                drag.view._dragged(drag, made.dropAction())

    def dragEnterEvent(self, event):
        pass

    def dragMoveEvent(self, event):
        pass

    def dragLeaveEvent(self, event):
        pass

    def dropEvent(self, event):
        event.ignore()

    def installEventFilter(self, watcher):
        super().installEventFilter(watcher)
        for method in _DOM_EVENTS:
            self._listen_for(method)

    def _ignore(self, event=None):
        if event is not None:
            event.ignore()

    mousePressEvent = mouseMoveEvent = mouseReleaseEvent = mouseDoubleClickEvent = wheelEvent = keyPressEvent = _ignore
    keyReleaseEvent = contextMenuEvent = enterEvent = leaveEvent = focusInEvent = focusOutEvent = _ignore

    def closeEvent(self, event):
        event.accept()

    def showEvent(self, event):
        pass

    def hideEvent(self, event):
        pass

    def resizeEvent(self, event):
        pass

    def paintEvent(self, event):
        pass

    def moveEvent(self, event):
        pass

    def changeEvent(self, event):
        pass


    # Painting

    def _make_canvas(self):
        self._canvas = _dom.make('canvas', 'qt-canvas')
        self.el.append(self._canvas)
        self.el.className += ' qt-painted'

    def _context(self):
        if self._canvas is None:
            self._make_canvas()
        if not _dom.real():
            from .QtGui import _NoContext

            self.__dict__['_drawn'] = _NoContext()
            return self._drawn
        self._ratio = _host.bridge.fitCanvas(self._canvas, self.el)
        return self._canvas.getContext('2d')

    def _watch_size(self):
        if not _dom.real():
            return
        from pyodide.ffi import create_proxy

        last = [None]

        def changed(w, h):
            try:
                size = QSize(round(w), round(h))
                if size.width() and size.height() and size != last[0]:
                    old, last[0] = last[0], size
                    self.resizeEvent(QResizeEvent(size, old))
                    self.update()
            except Exception:
                _host.report()

        _host.bridge.watchSize(self.el, create_proxy(changed))

    def update(self, *_):
        if self._canvas is not None and not self.__dict__.get('_painting'):
            self._painting = True
            _host.later(0, self.repaint)

    def repaint(self, *_):
        self._painting = False
        if self._canvas is not None and not self._gone:
            self.paintEvent(QPaintEvent(self.rect()))

    # Showing and hiding

    def isWindow(self):
        return bool(int(self._flags) & 1) or self._window_by_default or self._parent is None and not self._in_layout

    def window(self):
        at = self
        while not at.isWindow() and isinstance(at._parent, QWidget):
            at = at._parent
        return at

    topLevelWidget = window

    def parentWidget(self):
        return self._parent if isinstance(self._parent, QWidget) else None

    def nativeParentWidget(self):
        return self.window()

    def show(self):
        self.setVisible(True)

    def hide(self):
        self.setVisible(False)

    def setHidden(self, on):
        self.setVisible(not on)

    def setVisible(self, on):
        on = bool(on)
        was = self.isVisible()
        self._hidden = not on
        if self.isWindow() and not self._in_layout:
            self._open_window() if on else self._close_window()
        else:
            _dom.style(self.el, display='' if on else 'none')
        if on:
            self._first_show()
        if on != was:
            (self.showEvent if on else self.hideEvent)(QShowEvent() if on else QHideEvent())

    def _first_show(self):
        for w in [self, *self._descendants()]:
            if isinstance(w, QWidget):
                w._shown_once = True
        self._settle()

    def _settle(self):
        if self._layout is not None:
            self._layout._settle()
        for c in self._children:
            if isinstance(c, QWidget) and not c._in_layout:
                c._settle()

    def _open_window(self):
        if self._win is None:
            w, h = self._size or self._hint_size()
            if _dom.real():
                from pyodide.ffi import create_proxy

                self._win = _host.bridge.openWindow(self.el, self._title, self._icon.url() if self._icon else '', int(w), int(h),
                                                    self._modal, create_proxy(lambda: self.close()))
            else:
                self._win = object()
        elif _dom.real():
            self._win.raise_()

    def _hint_size(self):
        s = self.sizeHint()
        return max(s.width(), 0), max(s.height(), 0)

    def _close_window(self):
        if self._win is not None and _dom.real():
            self._win.close()
        self._win = None

    def isVisible(self):
        if self._hidden or self._gone:
            return False
        if self.isWindow() and not self._in_layout:
            return self._win is not None
        up = self._parent
        return self._shown_once and (not isinstance(up, QWidget) or up.isVisible())

    def isHidden(self):
        return bool(self._hidden) or self._hidden is None and self.isWindow()

    def isVisibleTo(self, *_):
        return not self._hidden

    def close(self):
        event = QCloseEvent()
        self.closeEvent(event)
        if event.isAccepted():
            self.hide()
            if Qt.WA_DeleteOnClose in self._attrs:
                self.deleteLater()
        return event.isAccepted()

    def _destroy(self):
        self._close_window()
        self.el.remove()
        super()._destroy()

    def raise_(self):
        if self._win is not None and _dom.real():
            self._win.raise_()

    def lower(self):
        pass

    activateWindow = raise_

    def showNormal(self):
        self.show()

    showMaximized = showFullScreen = showNormal

    def showMinimized(self):
        self.hide()

    def isMinimized(self):
        return False

    isMaximized = isFullScreen = isMinimized

    def isActiveWindow(self):
        return self.isVisible()

    def setParent(self, parent, flags=None):
        super().setParent(parent)
        if flags is not None:
            self._flags = flags
        if parent is None:
            self.el.remove()
            self._in_layout = False
        elif not self.isWindow() and not self._in_layout:
            self._attach(parent)

    def _embed(self):
        """Put into a layout: no longer a window of its own."""
        self._flags = Qt.Widget
        if self._win is not None:
            self._close_window()
        if self._hidden is None or self._hidden is False:
            _dom.style(self.el, display='')
        _dom.style(self.el, position='', left='', top='')

    def setLayout(self, layout):
        if self._layout is not None:
            return
        self._layout, layout._owner = layout, self
        QObject.setParent(layout, self)
        layout.el.className += ' qt-main'
        self._body().append(layout.el)
        for i in layout._items:
            if isinstance(i._w, (QWidget, QLayout)):
                layout._adopt(i._w)

    def layout(self):
        return self._layout

    def _grows(self, vertical):
        p = int(self._policy._v if vertical else self._policy._h)
        if self._hidden:
            return False
        limit = self._max[1 if vertical else 0]
        if p & 2:
            return limit >= MAX
        if p in (0, 1, 4) or limit < MAX:
            return False
        inner = self._layout
        return bool(inner is not None and inner._grows(vertical))

    def _gives(self, vertical):
        p = int(self._policy._v if vertical else self._policy._h)
        if self._hidden or not p & 1 or self._max[1 if vertical else 0] < MAX:
            return False
        inner = self._layout
        return inner is None or inner._gives(vertical) or not inner._items

    # Looks and texts

    def _px(self, name, value):
        _dom.style(self.el, **{name: f'{int(value)}px'})

    def setMinimumWidth(self, w):
        self._min = (w, self._min[1])
        _dom.style(self.el, min_width=f'{int(w)}px' if w else '')

    def setMinimumHeight(self, h):
        self._min = (self._min[0], h)
        _dom.style(self.el, min_height=f'{int(h)}px' if h else '')

    def setMaximumWidth(self, w):
        self._max = (w, self._max[1])
        _dom.style(self.el, max_width='none' if w >= MAX else f'{int(w)}px')

    def setMaximumHeight(self, h):
        self._max = (self._max[0], h)
        _dom.style(self.el, max_height='none' if h >= MAX else f'{int(h)}px')

    def setFixedWidth(self, w):
        self.setMinimumWidth(w)
        self.setMaximumWidth(w)

    def setFixedHeight(self, h):
        self.setMinimumHeight(h)
        self.setMaximumHeight(h)

    @staticmethod
    def _wh(a):
        return (a[0].width(), a[0].height()) if len(a) == 1 else a

    def setMinimumSize(self, *a):
        w, h = self._wh(a)
        self.setMinimumWidth(w)
        self.setMinimumHeight(h)

    def setMaximumSize(self, *a):
        w, h = self._wh(a)
        self.setMaximumWidth(w)
        self.setMaximumHeight(h)

    def setFixedSize(self, *a):
        self.setMinimumSize(*a)
        self.setMaximumSize(*a)

    def minimumWidth(self):
        return self._min[0]

    def minimumHeight(self):
        return self._min[1]

    def maximumWidth(self):
        return self._max[0]

    def maximumHeight(self):
        return self._max[1]

    def minimumSize(self):
        return QSize(*self._min)

    def maximumSize(self):
        return QSize(*self._max)

    def resize(self, *a):
        self._size = self._wh(a)
        if self._win is not None and _dom.real():
            self._win.resize(*map(int, self._size))

    def setGeometry(self, *a):
        r = a[0] if len(a) == 1 else QRect(*a)
        self.resize(r.width(), r.height())
        self.move(r.x(), r.y())
        if not self.isWindow() and not self._in_layout:
            _dom.style(self.el, position='absolute', left=f'{r.x()}px', top=f'{r.y()}px', width=f'{r.width()}px',
                       height=f'{r.height()}px')
            box = self.parent()
            if isinstance(box, QGroupBox) and box._layout is None:  # placed by hand: the box is as tall as they need
                # Qt measures from the box's top, a page from under its title.
                _dom.style(self.el, top=f'calc({r.y()}px - {"1.35em" if box._title else "0px"})')
                box._reach = max(box._reach, r.y() + r.height() + 8)
                _dom.style(box.el, min_height=f'{box._reach}px')

    def move(self, *a):
        self._pos = (a[0].x(), a[0].y()) if len(a) == 1 else a
        if self._win is not None and _dom.real():
            self._win.move(*map(int, self._pos))

    def _shape(self):
        w, h = self.el.clientWidth, self.el.clientHeight
        return (w, h) if w and h or self._size is None else self._size

    def width(self):
        return int(self._shape()[0])

    def height(self):
        return int(self._shape()[1])

    def size(self):
        return QSize(*self._shape())

    def rect(self):
        return QRect(0, 0, self.width(), self.height())

    contentsRect = rect

    def geometry(self):
        return QRect(*(self._pos or (0, 0)), self.width(), self.height())

    frameGeometry = geometry

    def x(self):
        return (self._pos or (0, 0))[0]

    def y(self):
        return (self._pos or (0, 0))[1]

    def pos(self):
        return QPoint(self.x(), self.y())

    def sizeHint(self):
        return QSize(-1, -1)

    minimumSizeHint = sizeHint

    def adjustSize(self):
        pass

    updateGeometry = ensurePolished = adjustSize

    def saveGeometry(self):
        from .QtCore import QByteArray

        return QByteArray(f'{self.width()},{self.height()}')

    def restoreGeometry(self, data):
        return bool(data)

    def mapToGlobal(self, p):
        if _dom.real():
            r = self.el.getBoundingClientRect()
            return QPoint(round(r.left + p.x()), round(r.top + p.y()))
        return QPoint(p)

    def mapFromGlobal(self, p):
        zero = self.mapToGlobal(QPoint(0, 0))
        return QPoint(p.x() - zero.x(), p.y() - zero.y())

    def mapTo(self, other, p):
        return other.mapFromGlobal(self.mapToGlobal(p))

    mapFrom = mapTo

    def sizePolicy(self):
        return self._policy

    def setSizePolicy(self, *a):
        if len(a) == 1:
            self._policy = a[0]
        else:
            self._policy._h, self._policy._v = a

    def setEnabled(self, on):
        self._enabled = bool(on)
        self._apply_enabled()

    def setDisabled(self, on):
        self.setEnabled(not on)

    def isEnabled(self):
        return self._enabled and (not isinstance(self._parent, QWidget) or self.isWindow() or self._parent.isEnabled())

    def isEnabledTo(self, *_):
        return self._enabled

    def _apply_enabled(self):
        on = self.isEnabled()
        if self._tag != 'div':
            self.el.disabled = not on
        self.el.setAttribute('aria-disabled', 'false' if on else 'true')
        for c in self._children:
            if isinstance(c, QWidget) and not c.isWindow():
                c._apply_enabled()

    def setWindowTitle(self, text):
        self._title = str(text).replace('[*]', '')
        if self._win is not None and _dom.real():
            self._win.title(self._title)
        self.windowTitleChanged.emit(self._title)

    def windowTitle(self):
        return self._title

    def setWindowIcon(self, icon):
        self._icon = QIcon(icon)

    def windowIcon(self):
        return self._icon or QIcon()

    def setWindowFlags(self, flags):
        self._flags = Qt.WindowType(int(flags) & 0xFFFFFFF)

    def setWindowFlag(self, flag, on=True):
        self._flags = self._flags | flag if on else self._flags & ~flag

    def windowFlags(self):
        return self._flags

    def windowType(self):
        return Qt.WindowType(int(self._flags) & 255)

    def setWindowModality(self, m):
        self._modal = int(m) > 0

    def setWindowState(self, *_):
        pass

    def windowState(self):
        return Qt.WindowNoState

    def setWindowModified(self, *_):
        pass

    setWindowOpacity = setWindowRole = setWindowFilePath = setAutoFillBackground = setWindowModified
    setLocale = setInputMethodHints = setUpdatesEnabled = setLayoutDirection = setBackgroundRole = setWindowState
    setForegroundRole = setMask = grabGesture = setTabletTracking = setSizeIncrement = setWindowState

    def setGraphicsEffect(self, effect):
        self.__dict__['_effect'] = effect
        if effect is not None:
            effect._on = self
            effect._show()
        else:
            _dom.style(self.el, opacity='', filter='')

    def graphicsEffect(self):
        return self.__dict__.get('_effect')

    def windowModality(self):
        return Qt.ApplicationModal if self._modal else Qt.NonModal

    def isModal(self):
        return self._modal

    def setAttribute(self, a, on=True):
        (self._attrs.add if on else self._attrs.discard)(a)

    def testAttribute(self, a):
        return a in self._attrs

    def setToolTip(self, text):
        self._hint_text = text or ''
        self.el.title = re.sub(r'<[^>]+>', '', self._hint_text).strip()

    def toolTip(self):
        return self._hint_text

    def setStatusTip(self, *_):
        pass

    setWhatsThis = setAccessibleDescription = setToolTipDuration = setStatusTip

    def setAccessibleName(self, name):
        self.el.setAttribute('aria-label', name)

    def setObjectName(self, name):
        super().setObjectName(name)
        self.el.setAttribute('data-name', name)

    def setFont(self, font):
        self._font = QFont(font)
        _dom.style(self.el, font=self._font.css(), text_decoration='underline' if self._font.underline() else '')

    def font(self):
        return QFont(self._font) if self._font else QFont()

    def fontMetrics(self):
        return QFontMetrics(self.font())

    def setStyleSheet(self, sheet):
        self._sheet = sheet or ''
        for name, value in _own_style(sheet or '', type(self)):
            self.el.style.setProperty(name, value)

    def styleSheet(self):
        return self._sheet

    def setStyle(self, *_):
        pass

    def style(self):
        return QApplication.style()

    def backgroundRole(self):
        return QPalette.ColorRole.Window

    def foregroundRole(self):
        return QPalette.ColorRole.WindowText

    def palette(self):
        return self._palette or QPalette()

    def setPalette(self, p):
        self._palette = p
        for role, prop in ((0, 'color'), (10, 'background-color'), (9, 'background-color'), (6, 'color')):
            if role in p._c:
                self.el.style.setProperty(prop, p._c[role].css())

    def setCursor(self, cursor):
        self._cursor = QCursor(cursor)
        _dom.style(self.el, cursor=self._cursor.css())

    def cursor(self):
        return self._cursor or QCursor()

    def unsetCursor(self):
        self._cursor = None
        _dom.style(self.el, cursor='')

    def setMouseTracking(self, on):
        self._tracking = bool(on)

    def hasMouseTracking(self):
        return self._tracking

    def underMouse(self):
        return bool(_dom.real() and self.el.matches(':hover'))

    def setFocus(self, *_):
        self.el.focus()

    def clearFocus(self):
        self.el.blur()

    def hasFocus(self):
        return bool(_dom.real() and self.el.contains(_host.bridge.document.activeElement))

    def setFocusPolicy(self, p):
        if self._tag == 'div' and int(p):
            self.el.setAttribute('tabindex', '0')

    def setFocusProxy(self, *_):
        pass

    def focusWidget(self):
        return None

    @staticmethod
    def setTabOrder(*_):
        pass

    def setContentsMargins(self, *a):
        if self._layout is not None and len(a) == 4:
            _dom.style(self.el, padding=' '.join(f'{a[i]}px' for i in (1, 2, 3, 0)))

    def contentsMargins(self):
        return QRect()

    def setContextMenuPolicy(self, p):
        self._menu_policy = p
        if p in (Qt.CustomContextMenu, Qt.ActionsContextMenu) and 'ctx' not in self._wired:
            self._wired.add('ctx')

            def run(e):
                at = QPoint(round(e.offsetX), round(e.offsetY))
                if self._menu_policy == Qt.CustomContextMenu:
                    self.customContextMenuRequested.emit(at)
                elif self._actions:
                    m = QMenu(self)
                    m.addActions(self._actions)
                    m.popup(QPoint(round(e.clientX), round(e.clientY)))

            _dom.listen(self.el, 'contextmenu', run, first=_dom.prevent)

    def addAction(self, action):
        self._actions.append(action)

    def addActions(self, actions):
        for a in actions:
            self.addAction(a)

    def removeAction(self, action):
        if action in self._actions:
            self._actions.remove(action)

    def actions(self):
        return list(self._actions)

    def insertAction(self, before, action):
        self._actions.insert(self._actions.index(before) if before in self._actions else len(self._actions), action)

    def isWidgetType(self):
        return True

    def childAt(self, *_):
        return None

    def grab(self, *_):
        return QPixmap()

    def winId(self):
        return id(self)

    def devicePixelRatio(self):
        return self._ratio

    devicePixelRatioF = devicePixelRatio

    def logicalDpiX(self):
        return 96

    logicalDpiY = physicalDpiX = physicalDpiY = logicalDpiX

    def grabMouse(self, *_):
        pass

    releaseMouse = grabKeyboard = releaseKeyboard = grabMouse

    def screen(self):
        return QApplication.primaryScreen()


def _notches(delta, e):
    """A wheel step is 120 in Qt; pages report about 100 px, or 3 lines."""
    return delta * (40 if getattr(e, 'deltaMode', 0) == 1 else 1.2)


_QSS = {'color', 'background', 'background-color', 'font', 'font-size', 'font-weight', 'font-style', 'font-family', 'border',
        'border-radius', 'border-color', 'border-width', 'border-style', 'padding', 'margin', 'text-align', 'min-width',
        'min-height', 'max-width', 'max-height', 'border-bottom', 'border-top', 'border-left', 'border-right',
        'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'margin-top', 'margin-bottom', 'text-decoration'}


def _own_style(sheet, cls):
    """The plain declarations of a Qt style sheet that apply to this widget itself."""
    blocks = re.findall(r'([^{}]*)\{([^{}]*)\}', sheet)
    names = {c.__name__ for c in cls.__mro__} | {'*', ''}
    texts = [body for head, body in blocks if any(re.sub(r'[#.].*', '', s.strip()) in names and ':' not in s
                                                 for s in head.split(','))] if blocks else [sheet]
    for text in texts:
        for part in text.split(';'):
            name, _, value = part.partition(':')
            name, value = name.strip().lower(), value.strip()
            if name in _QSS and value and 'url(' not in value and 'qlineargradient' not in value and 'palette(' not in value:
                yield name, re.sub(r'(\d)pt\b', r'\1pt', value)


# Plain widgets


class QFrame(QWidget):
    _class = 'qt-widget qt-frame'

    def setFrameShape(self, shape):
        self._frame = shape
        n = int(shape)
        self.el.setAttribute('data-frame', {0: 'none', 4: 'hline', 5: 'vline'}.get(n, 'box'))

    def frameShape(self):
        return self.__dict__.get('_frame', QFrame.NoFrame)

    def setFrameShadow(self, *_):
        pass

    def setFrameStyle(self, n):
        self.setFrameShape(QFrame.Shape(int(n) & 15))

    def setLineWidth(self, *_):
        pass

    setMidLineWidth = setLineWidth

    def frameWidth(self):
        return 1


scoped(QFrame, 'Shape', NoFrame=0, Box=1, Panel=2, WinPanel=3, HLine=4, VLine=5, StyledPanel=6)
scoped(QFrame, 'Shadow', Plain=16, Raised=32, Sunken=48)


class QLabel(QFrame):
    linkActivated = pyqtSignal(str)
    linkHovered = pyqtSignal(str)
    _class = 'qt-widget qt-label'

    def __init__(self, *a, **kw):
        text = next((v for v in a if isinstance(v, str)), '')
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._text, self._map, self._format, self._open, self._buddy = '', None, Qt.AutoText, False, None
        if text:
            self.setText(text)

    def heightForWidth(self, w):
        if not _dom.real():
            return -1
        old = self.el.style.width
        self.el.style.width = f'{int(w)}px'
        h = self.el.scrollHeight
        self.el.style.width = old
        return h

    def hasHeightForWidth(self):
        return self.wordWrap()

    def setText(self, text):
        self._text = '' if text is None else str(text)
        self._map = None
        rich = self._format == Qt.RichText or self._format == Qt.AutoText and re.search(r'<[a-zA-Z/!][^>]*>', self._text)
        if rich:
            _dom.rich(self.el, self._text)
            if 'links' not in self._wired:
                self._wired.add('links')
                _dom.listen(self.el, 'click', self._link, first=lambda e: _dom.prevent(e) if e and e.target.closest('a') else None)
        else:
            self.el.textContent = _amp(self._text) if self._buddy else self._text

    def _link(self, e):
        link = e.target.closest('a') if e else None
        if link:
            url = link.getAttribute('href') or ''
            if self._open:
                from .QtGui import QDesktopServices

                QDesktopServices.openUrl(QUrl(url))
            self.linkActivated.emit(url)

    def text(self):
        return self._text

    def setNum(self, n):
        self.setText(str(n))

    def clear(self):
        self.setText('')

    def setTextFormat(self, f):
        self._format = f
        self.setText(self._text) if self._text else None

    def setOpenExternalLinks(self, on):
        self._open = on

    def setTextInteractionFlags(self, flags):
        _dom.style(self.el, user_select='text' if int(flags) & 1 else 'none')

    def setWordWrap(self, on):
        _dom.style(self.el, white_space='normal' if on else '')
        self._wrap = on

    def setAlignment(self, a):
        a = int(a)
        _dom.style(self.el, text_align='right' if a & 2 else 'center' if a & 4 else 'left', display='',
                   align_content='start' if a & 32 else 'end' if a & 64 else 'center')

    def setBuddy(self, w):
        self._buddy = w
        self.el.textContent = _amp(self._text)
        w.el.setAttribute('aria-label', _amp(self._text).rstrip(': '))
        _dom.listen(self.el, 'click', lambda e: w.setFocus())

    def setIndent(self, *_):
        pass

    setMargin = setScaledContents = setIndent

    def setPixmap(self, pixmap):
        self._map = pixmap
        self.el.replaceChildren()
        if pixmap is not None and not pixmap.isNull():
            self.el.append(_picture(pixmap.url(), pixmap.width(), pixmap.height()))

    def pixmap(self, *_):
        return self._map

    def setMovie(self, movie):
        self._film = movie
        if movie is not None:
            movie._shown.append(self)
            self._play(movie)

    def movie(self):
        return self.__dict__.get('_film')

    def _play(self, movie):
        p, size = movie.currentPixmap(), movie._size
        self.el.replaceChildren()
        if movie._on and not p.isNull():
            self.el.append(_picture(p.url(), *((size.width(), size.height()) if size else (p.width(), p.height()))))


def _picture(url, w=16, h=16):
    img = _dom.make('img', 'qt-picture', alt='')
    img.src = url
    img.width, img.height = w, h
    return img


def _amp(text):
    """Qt marks a letter for the keyboard with &; && is a real one."""
    return re.sub(r'&(&?)', r'\1', str(text))


# Actions and menus


class QAction(QObject):
    triggered = pyqtSignal(bool)
    toggled = pyqtSignal(bool)
    changed = pyqtSignal()
    hovered = pyqtSignal()

    def __init__(self, *a, **kw):
        self._text = self._tip = self._about = self._keys = ''
        parent = kw.pop('parent', None)
        self._icon, self._checkable, self._checked, self._enabled, self._visible = QIcon(), False, False, True, True
        self._data = self._menu = self._group = self._widget = None
        self._sep, self._users = False, []
        for v in a:
            if isinstance(v, QIcon):
                self._icon = v
            elif isinstance(v, str):
                self._text = v
        super().__init__(next((v for v in a if isinstance(v, QObject)), parent), **kw)
        if isinstance(self._parent, QActionGroup):
            self._parent.addAction(self)

    def _say(self):
        self.changed.emit()

    def trigger(self):
        self.activate()

    def activate(self, *_):
        if not self._enabled:
            return
        if self._checkable and not (self._checked and self._group and self._group._one):
            self.setChecked(not self._checked)
        self.triggered.emit(self._checked)
        if self._group:
            self._group.triggered.emit(self)

    def toggle(self):
        self.setChecked(not self._checked)

    def setText(self, t):
        self._text = t
        self._say()

    setIconText = setText

    def text(self):
        return self._text

    iconText = text

    def setIcon(self, i):
        self._icon = QIcon(i)
        self._say()

    def icon(self):
        return self._icon

    def setCheckable(self, on):
        self._checkable = on
        self._say()

    def isCheckable(self):
        return self._checkable

    def setChecked(self, on):
        on = bool(on)
        if not self._checkable or on == self._checked:
            return
        self._checked = on
        if on and self._group and self._group._one:
            for a in self._group._actions:
                if a is not self:
                    a.setChecked(False)
        self._say()
        self.toggled.emit(on)

    def isChecked(self):
        return self._checked

    def setEnabled(self, on):
        self._enabled = bool(on)
        self._say()

    def setDisabled(self, on):
        self.setEnabled(not on)

    def isEnabled(self):
        return self._enabled

    def setVisible(self, on):
        self._visible = bool(on)
        self._say()

    def isVisible(self):
        return self._visible

    def setToolTip(self, t):
        self._tip = t
        self._say()

    def toolTip(self):
        return self._tip or _amp(self._text).rstrip('.…')

    def setStatusTip(self, *_):
        pass

    setIconVisibleInMenu = setMenuRole = setShortcutContext = setPriority = setAutoRepeat = setFont = setStatusTip

    def setWhatsThis(self, t):
        self._about = t

    def whatsThis(self):
        return self._about

    def setShortcut(self, k):
        self._keys = QKeySequence(k).toString()
        _shortcut(self._keys, self.activate)

    def setShortcuts(self, k):
        self.setShortcut(k[0] if isinstance(k, (list, tuple)) and k else k)

    def shortcut(self):
        return QKeySequence(self._keys)

    def setData(self, d):
        self._data = d

    def data(self):
        return self._data

    def setMenu(self, m):
        self._menu = m
        self._say()

    def menu(self):
        return self._menu

    def setSeparator(self, on):
        self._sep = on

    def isSeparator(self):
        return self._sep

    def setActionGroup(self, g):
        g.addAction(self)

    def actionGroup(self):
        return self._group

    def parentWidget(self):
        return self._parent if isinstance(self._parent, QWidget) else None

    def associatedWidgets(self):
        return []


class QWidgetAction(QAction):
    def setDefaultWidget(self, w):
        self._widget = w

    def defaultWidget(self):
        return self._widget


class QActionGroup(QObject):
    triggered = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._actions, self._one = [], True

    def addAction(self, a, *more):
        if not isinstance(a, QAction):
            a = QAction(a, *more, self) if more else QAction(a, None)
        if a not in self._actions:
            self._actions.append(a)
            a._group = self
        return a

    def removeAction(self, a):
        if a in self._actions:
            self._actions.remove(a)
            a._group = None

    def actions(self):
        return list(self._actions)

    def checkedAction(self):
        return next((a for a in self._actions if a._checked), None)

    def setExclusive(self, on):
        self._one = bool(on)

    def setEnabled(self, on):
        for a in self._actions:
            a.setEnabled(on)


def _shortcut(keys, run):
    if keys and _dom.real():
        from pyodide.ffi import create_proxy

        _host.bridge.shortcut(keys, create_proxy(run))


class QShortcut(QObject):
    activated = pyqtSignal()

    def __init__(self, keys=None, parent=None, member=None, *_, **kw):
        super().__init__(parent if isinstance(parent, QObject) else None)
        if keys is not None and not isinstance(keys, QObject):
            _shortcut(QKeySequence(keys).toString(), self.activated.emit)
        for slot in (member, kw.get('activated')):
            if slot:
                self.activated.connect(slot)

    def setContext(self, *_):
        pass

    def setKey(self, keys):
        _shortcut(QKeySequence(keys).toString(), self.activated.emit)

    def setEnabled(self, on):
        self.blockSignals(not on)


class QMenu(QWidget):
    aboutToShow, aboutToHide = pyqtSignal(), pyqtSignal()
    triggered = pyqtSignal(object)
    _class = 'qt-menu'
    _window_by_default = True

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._title = next((v for v in a if isinstance(v, str)), '')
        self._me = QAction(self._title, None)
        self._me._menu = self
        self._gate = self._chosen = self._default = None
        self.el.setAttribute('role', 'menu')

    def title(self):
        return self._title

    def setTitle(self, t):
        self._title = t
        self._me.setText(t)

    def setIcon(self, i):
        self._me.setIcon(i)

    def icon(self):
        return self._me.icon()

    def menuAction(self):
        return self._me

    def addAction(self, *a, **kw):
        if a and isinstance(a[0], QAction):
            action = a[0]
        else:
            slot = next((v for v in a if callable(v) and not isinstance(v, (str, QIcon, QObject))), None)
            action = QAction(*[v for v in a if isinstance(v, (QIcon, str))][:2], self)
            if slot:
                action.triggered.connect(slot)
        self._actions.append(action)
        return action

    def addMenu(self, *a):
        menu = a[0] if isinstance(a[0], QMenu) else QMenu(next(v for v in a if isinstance(v, str)), self)
        if isinstance(a[0], QIcon):
            menu.setIcon(a[0])
        self._actions.append(menu._me)
        return menu if menu is not a[0] else menu._me

    def insertMenu(self, before, menu):
        self.insertAction(before, menu._me)
        return menu._me

    def addSeparator(self):
        a = QAction(self)
        a._sep = True
        self._actions.append(a)
        return a

    def insertSeparator(self, before):
        a = QAction(self)
        a._sep = True
        self.insertAction(before, a)
        return a

    addSection = lambda self, *_: self.addSeparator()  # noqa: E731

    def clear(self):
        self._actions.clear()

    def isEmpty(self):
        return not self._actions

    def setDefaultAction(self, a):
        self._default = a

    def defaultAction(self):
        return self._default

    def activeAction(self):
        return None

    def setToolTipsVisible(self, *_):
        pass

    setTearOffEnabled = setSeparatorsCollapsible = setToolTipsVisible

    def _fill(self):
        self.el.replaceChildren()
        for a in self._actions:
            if not a._visible:
                continue
            if a._sep:
                self.el.append(_dom.make('hr'))
                continue
            if a._widget is not None:
                self.el.append(a._widget.el)
                a._widget._first_show()
                continue
            row = _dom.make('button', 'qt-menu-item', type='button', role='menuitemcheckbox' if a._checkable else 'menuitem')
            row.disabled = not a._enabled
            row.setAttribute('aria-checked', 'true' if a._checked else 'false') if a._checkable else None
            mark = _dom.make('span', 'qt-menu-mark', '✓' if a._checked else '')
            if not a._icon.isNull() and not a._checked:
                mark.append(_picture(a._icon.url()))
            row.append(mark, _dom.make('span', 'qt-menu-text', _amp(a._text)), _dom.make('kbd', '', a._keys))
            if a._menu is not None:
                row.append(_dom.make('span', 'qt-menu-more', '›'))
                _dom.listen(row, 'click', lambda e, a=a, row=row: a._menu._popup_beside(row, self))
            else:
                _dom.listen(row, 'click', lambda e, a=a: self._pick(a))
            a._row = row
            self.el.append(row)

    def _popup_beside(self, row, opener):
        self._opener = opener
        r = row.getBoundingClientRect() if _dom.real() else None
        self.popup(QPoint(round(r.right), round(r.top)) if r else QPoint())

    def _pick(self, action):
        self._chosen = action
        at = self
        while at is not None:
            at._shut()
            at.triggered.emit(action)
            up = at.__dict__.get('_opener')
            if up is not None:
                up._chosen = action
            at._opener = None
            at = up
        action.activate()

    def popup(self, at=None, *_):
        self._chosen = None
        self.aboutToShow.emit()
        self._fill()
        at = at or QCursor.pos()
        self._win = object()
        if _dom.real():
            from pyodide.ffi import create_proxy

            self._win = _host.bridge.popup(self.el, at.x(), at.y(), create_proxy(self._shut))

    def _shut(self):
        if self._win is None:
            return
        win, self._win = self._win, None
        if _dom.real():
            win.close()
        self.aboutToHide.emit()
        if self._gate:
            self._gate.open()

    def exec(self, *a):
        self._gate = _host.Gate()
        self.popup(next((v for v in a if isinstance(v, QPointF)), None))
        self._gate.wait()
        self._gate = None
        return self._chosen

    exec_ = exec

    def isVisible(self):
        return self._win is not None

    def hide(self):
        self._shut()

    def close(self):
        self._shut()
        return True


class _Bar(QWidget):
    """What a menu bar and a toolbar share: a row of buttons for actions."""

    actionTriggered = pyqtSignal(object)
    _hint = (7, 0)

    def addAction(self, *a):
        if isinstance(a[0], QAction):
            action = a[0]
        else:
            action = QAction(*[v for v in a if isinstance(v, (str, QIcon))], self)
            slot = next((v for v in a if callable(v) and not isinstance(v, (str, QIcon, QObject))), None)
            if slot:
                action.triggered.connect(slot)
        self._actions.append(action)
        self._button(action)
        return action

    def _button(self, action):
        b = action._widget if action._widget is not None else QToolButton(self)
        if action._widget is None:
            b.setDefaultAction(action)
            b.setToolButtonStyle(Qt.ToolButtonTextOnly if isinstance(self, QMenuBar) else self.__dict__.get('_look', 0))
            b.setAutoRaise(True)
            b.setPopupMode(QToolButton.InstantPopup if action._menu else QToolButton.DelayedPopup)
        action._shown_as = b
        self.el.append(b.el)
        return b

    def removeAction(self, action):
        super().removeAction(action)
        b = action.__dict__.get('_shown_as')
        if b is not None:
            b.el.remove()

    def addSeparator(self):
        a = QAction(self)
        a._sep = True
        self.el.append(_dom.make('span', 'qt-separator'))
        return a

    def _before(self, before, action):
        """Moves the action just added at the end to where it was asked for."""
        if before in self._actions[:-1] and before.__dict__.get('_shown_as') is not None:
            self._actions.insert(self._actions.index(before), self._actions.pop())
            before._shown_as.el.before(action._shown_as.el)
        return action

    def insertAction(self, before, action):
        return self._before(before, self.addAction(action))

    def insertSeparator(self, before):
        return self.addSeparator()

    def widgetForAction(self, a):
        return a.__dict__.get('_shown_as')

    def clear(self):
        for a in list(self._actions):
            self.removeAction(a)
        self.el.replaceChildren()


class QMenuBar(_Bar):
    _class = 'qt-widget qt-menubar'

    def addMenu(self, *a):
        menu = a[0] if isinstance(a[0], QMenu) else QMenu(next(v for v in a if isinstance(v, str)), self)
        self._actions.append(menu._me)
        self._button(menu._me)
        return menu

    def insertMenu(self, before, menu):
        self.addMenu(menu)
        return self._before(before, menu._me)


class QToolBar(_Bar):
    visibilityChanged = pyqtSignal(bool)
    _class = 'qt-widget qt-toolbar'

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._title = next((v for v in a if isinstance(v, str)), '')
        self._in_layout = True

    def addWidget(self, w):
        a = QWidgetAction(self)
        a._widget = a._shown_as = w
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        self._actions.append(a)
        self.el.append(w.el)
        return a

    def insertWidget(self, before, w):
        return self._before(before, self.addWidget(w))

    def setIconSize(self, *_):
        pass

    setMovable = setFloatable = setAllowedAreas = setOrientation = setIconSize

    def setToolButtonStyle(self, s):
        self._look = s

    def toggleViewAction(self):
        a = QAction(self._title, None)
        a.setCheckable(True)
        a.toggled.connect(self.setVisible)
        return a

    def iconSize(self):
        return QSize(16, 16)


# Buttons


class QAbstractButton(QWidget):
    clicked = pyqtSignal(bool)
    toggled = pyqtSignal(bool)
    pressed, released = pyqtSignal(), pyqtSignal()
    _tag, _class = 'button', 'qt-button'

    def __init__(self, *a, **kw):
        self._text, self._ic, self._checkable, self._on, self._exclusive, self._group = '', QIcon(), False, False, False, None
        super().__init__(next((v for v in a if isinstance(v, QObject) and not isinstance(v, QIcon)), None), **kw)
        self._setup()
        for v in a:
            if isinstance(v, QIcon):
                self.setIcon(v)
            elif isinstance(v, str):
                self.setText(v)

    def _setup(self):
        self.el.setAttribute('type', 'button')
        _dom.listen(self.el, 'click', lambda e: self._click())
        _dom.listen(self.el, 'pointerdown', lambda e: self.pressed.emit())
        _dom.listen(self.el, 'pointerup', lambda e: self.released.emit())

    def _click(self):
        if self._checkable and not (self._on and self._one_of()):
            self.setChecked(not self._on)
        self.clicked.emit(self._on)
        if self._group:
            self._group._clicked(self)

    def _one_of(self):
        return self._group._one if self._group else self._exclusive

    def click(self):
        if self.isEnabled():
            self._click()

    def animateClick(self, *_):
        self.click()

    def _draw(self):
        self.el.replaceChildren()
        if not self._ic.isNull():
            self.el.append(_picture(self._ic.url(), *self.__dict__.get('_ic_size', (16, 16))))
        if self._text:
            self.el.append(_dom.make('span', '', _amp(self._text)))

    def setText(self, t):
        self._text = '' if t is None else str(t)
        self._draw()

    def text(self):
        return self._text

    def setIcon(self, i):
        self._ic = QIcon(i)
        self._draw()

    def icon(self):
        return self._ic

    def setIconSize(self, s):
        self._ic_size = (s.width(), s.height())
        self._draw()

    def iconSize(self):
        return QSize(*self.__dict__.get('_ic_size', (16, 16)))

    def setCheckable(self, on):
        self._checkable = bool(on)

    def isCheckable(self):
        return self._checkable

    def setChecked(self, on):
        on = bool(on)
        if not self._checkable or on == self._on:
            return
        self._on = on
        self._show_checked()
        if on and self._one_of():
            peers = self._group._buttons.values() if self._group else [
                c for c in (self._parent._children if self._parent else ()) if type(c) is type(self) and c._group is None]
            for b in list(peers):
                if b is not self:
                    b.setChecked(False)
        self.toggled.emit(on)
        if self._group:
            self._group._toggled(self, on)

    def _show_checked(self):
        self.el.setAttribute('aria-pressed', 'true' if self._on else 'false')

    def isChecked(self):
        return self._on

    def toggle(self):
        self.setChecked(not self._on)

    def setAutoExclusive(self, on):
        self._exclusive = on

    def setShortcut(self, k):
        _shortcut(QKeySequence(k).toString(), self.click)

    def isDown(self):
        return False

    def setDown(self, *_):
        pass

    setAutoRepeat = setAutoRepeatDelay = setAutoRepeatInterval = setDown

    def group(self):
        return self._group


class QPushButton(QAbstractButton):
    _hint = (1, 0)

    def setDefault(self, on):
        self._default = on
        self.el.setAttribute('data-default', 'true' if on else 'false')

    def isDefault(self):
        return self.__dict__.get('_default', False)

    def setAutoDefault(self, *_):
        pass

    def autoDefault(self):
        return False

    def setFlat(self, on):
        self.el.setAttribute('data-flat', 'true' if on else 'false')

    def setMenu(self, m):
        self._menu = m
        self.clicked.connect(lambda: m.popup(self.mapToGlobal(QPoint(0, self.height()))))

    def menu(self):
        return self.__dict__.get('_menu')


class QCommandLinkButton(QPushButton):
    def __init__(self, *a, **kw):
        words = [v for v in a if isinstance(v, str)]
        super().__init__(*words[:1], *(v for v in a if not isinstance(v, str)), **kw)
        self.setDescription(words[1] if len(words) > 1 else '')

    def setDescription(self, text):
        self._more = text
        self.setToolTip(text)

    def description(self):
        return self._more


class QToolButton(QAbstractButton):
    triggered = pyqtSignal(object)
    _class, _hint = 'qt-button qt-tool', (0, 0)

    def _setup(self):
        super()._setup()
        self._act = self._menu = None
        self._style, self._mode = 0, 0

    def _draw(self):
        self.el.replaceChildren()
        plain = self._ic.isNull()
        if not plain and int(self._style) != 1:
            self.el.append(_picture(self._ic.url(), *self.__dict__.get('_ic_size', (16, 16))))
        if self._text and (plain or int(self._style) in (1, 2, 3)):
            self.el.append(_dom.make('span', '', _amp(self._text)))
        elif self._text:
            self.el.setAttribute('aria-label', _amp(self._text))
        if self._menu is not None:
            more = _dom.make('span', 'qt-menu-arrow', '▾')
            more.setAttribute('aria-hidden', 'true')
            self.el.append(more)
            if int(self._mode) == 1:
                _dom.listen(more, 'click', lambda e: self.showMenu(), first=_dom.stop)

    def _click(self):
        if self._act is not None and int(self._mode) != 2:
            self._act.activate()
            self.triggered.emit(self._act)
            self.clicked.emit(self._act._checked)
        elif self._menu is not None and (int(self._mode) == 2 or self._act is None and not self.clicked._slots):
            self.showMenu()
        else:
            super()._click()

    def setDefaultAction(self, a):
        self._act = a
        a.changed.connect(self._from_action)
        self._from_action()

    def _from_action(self):
        a = self._act
        self._text, self._ic, self._checkable, self._on = a._text, a._icon, a._checkable, a._checked
        self._menu = a._menu or self._menu
        self.setToolTip(a.toolTip())
        self._enabled = a._enabled
        self.el.disabled = not a._enabled
        _dom.style(self.el, display='' if a._visible else 'none')
        self._draw()
        if a._checkable:
            self._show_checked()

    def defaultAction(self):
        return self._act

    def setMenu(self, m):
        self._menu = m
        self._draw()

    def menu(self):
        return self._menu

    def showMenu(self):
        self._menu.popup(self.mapToGlobal(QPoint(0, self.height())))

    def setPopupMode(self, m):
        self._mode = m
        self._draw()

    def setToolButtonStyle(self, s):
        self._style = s
        self._draw()

    def setAutoRaise(self, on):
        self.el.setAttribute('data-flat', 'true' if on else 'false')

    def setArrowType(self, t):
        self._text = {1: '▴', 2: '▾', 3: '◂', 4: '▸'}.get(int(t), '')
        self._draw()


scoped(QToolButton, 'ToolButtonPopupMode', _='DelayedPopup MenuButtonPopup InstantPopup')


class QCheckBox(QAbstractButton):
    stateChanged = pyqtSignal(int)
    checkStateChanged = pyqtSignal(object)
    _tag, _class, _kind, _hint = 'label', 'qt-check', 'checkbox', (1, 0)

    def _setup(self):
        self._checkable, self._tri, self._part = True, False, False
        self._box = _dom.make('input', type=self._kind)
        self._words = _dom.make('span')
        self.el.append(self._box, self._words)
        _dom.listen(self._box, 'change', lambda e: self._changed())

    def _changed(self):
        self._part = False
        if self._on and self._one_of():
            self._box.checked = True
        else:
            self.setChecked(not self._on)
        self.clicked.emit(self._on)
        if self._group:
            self._group._clicked(self)

    def _click(self):
        self._changed()

    def _draw(self):
        self._words.textContent = _amp(self._text)

    def _apply_enabled(self):
        super()._apply_enabled()
        self._box.disabled = not self.isEnabled()

    def _show_checked(self):
        self._box.checked = self._on
        if self._kind == 'checkbox':
            self.stateChanged.emit(2 if self._on else 0)
            self.checkStateChanged.emit(self.checkState())

    def checkState(self):
        return Qt.PartiallyChecked if self._part else Qt.Checked if self._on else Qt.Unchecked

    def setCheckState(self, s):
        self._part = int(s) == 1
        self._box.indeterminate = self._part
        self.setChecked(int(s) == 2)

    def setTristate(self, on=True):
        self._tri = on

    def setFocus(self, *_):
        self._box.focus()


class QRadioButton(QCheckBox):
    _kind = 'radio'

    def _setup(self):
        super()._setup()
        self._exclusive = True


class QButtonGroup(QObject):
    buttonClicked = pyqtSignal(object)
    buttonToggled = pyqtSignal(object, bool)
    idClicked = pyqtSignal(int)
    idToggled = pyqtSignal(int, bool)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._buttons, self._one = {}, True

    def addButton(self, b, n=-1):
        if n == -1:
            n = min([0, *self._buttons]) - 2 if self._buttons else -2
        self._buttons[n] = b
        b._group = self

    def removeButton(self, b):
        self._buttons = {k: v for k, v in self._buttons.items() if v is not b}
        b._group = None

    def buttons(self):
        return list(self._buttons.values())

    def button(self, n):
        return self._buttons.get(n)

    def id(self, b):
        return next((k for k, v in self._buttons.items() if v is b), -1)

    def setId(self, b, n):
        self.removeButton(b)
        self.addButton(b, n)

    def checkedButton(self):
        return next((b for b in self._buttons.values() if b._on), None)

    def checkedId(self):
        b = self.checkedButton()
        return self.id(b) if b else -1

    def setExclusive(self, on):
        self._one = bool(on)

    def _clicked(self, b):
        self.buttonClicked.emit(b)
        self.idClicked.emit(self.id(b))

    def _toggled(self, b, on):
        self.buttonToggled.emit(b, on)
        self.idToggled.emit(self.id(b), on)


# Typing


class QLineEdit(QWidget):
    textChanged, textEdited = pyqtSignal(str), pyqtSignal(str)
    returnPressed, editingFinished, selectionChanged = pyqtSignal(), pyqtSignal(), pyqtSignal()
    cursorPositionChanged = pyqtSignal(int, int)
    _tag, _class, _hint = 'input', 'qt-field', (7, 0)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._last, self._check, self._ro, self._settled = '', None, False, ''
        self.el.setAttribute('type', 'text')
        self.el.setAttribute('spellcheck', 'false')
        _dom.listen(self.el, 'input', lambda e: self._typed())
        _dom.listen(self.el, 'change', lambda e: self._finish())
        _dom.listen(self.el, 'keydown', self._key, first=lambda e: _dom.stop(e) if e and e.key == 'Enter' and self.returnPressed._slots else None)
        text = next((v for v in a if isinstance(v, str)), '')
        if text:
            self.setText(text)

    def _typed(self):
        text = self.el.value
        if self._check is not None and self._check.validate(text, len(text))[0] == QValidator.Invalid:
            self.el.value = self._last
            return
        if text != self._last:
            self._last = text
            self.textEdited.emit(text)
            self.textChanged.emit(text)

    def _finish(self):
        if self._last != self._settled:
            self._settled = self._last
            self.editingFinished.emit()

    def _key(self, e):
        if e is not None and e.key == 'Enter':
            self.returnPressed.emit()
            self._settled = None
            self._finish()

    def setText(self, t):
        t = '' if t is None else str(t)
        self.el.value = t
        self._settled = t
        if t != self._last:
            self._last = t
            self.textChanged.emit(t)

    def text(self):
        return self._last

    displayText = text

    def clear(self):
        self.setText('')

    def insert(self, t):
        self.setText(self._last + t)

    def setPlaceholderText(self, t):
        self.el.placeholder = t

    def placeholderText(self):
        return self.el.placeholder

    def setReadOnly(self, on):
        self._ro = bool(on)
        self.el.readOnly = self._ro

    def isReadOnly(self):
        return self._ro

    def setEchoMode(self, m):
        self._echo = m
        self.el.setAttribute('type', 'text' if int(m) == 0 else 'password')

    def echoMode(self):
        return self.__dict__.get('_echo', QLineEdit.Normal)

    def setMaxLength(self, n):
        self.el.removeAttribute('maxlength') if n < 0 else self.el.setAttribute('maxlength', str(n))

    def setValidator(self, v):
        self._check = v

    def validator(self):
        return self._check

    def hasAcceptableInput(self):
        return self._check is None or self._check.validate(self._last, 0)[0] == QValidator.Acceptable

    def setAlignment(self, a):
        _dom.style(self.el, text_align='right' if int(a) & 2 else 'center' if int(a) & 4 else 'left')

    def selectAll(self):
        self.el.select()

    def setCompleter(self, c):
        self._completer = c
        if c is not None:
            c._offer(self.el)

    def completer(self):
        return self.__dict__.get('_completer')

    def setClearButtonEnabled(self, *_):
        self.el.setAttribute('type', 'search') if self.echoMode() == QLineEdit.Normal else None

    def setCursorPosition(self, *_):
        pass

    setInputMask = setFrame = setDragEnabled = setTextMargins = setModified = setCursorPosition

    def cursorPosition(self):
        return len(self._last)

    def isModified(self):
        return False

    def addAction(self, *a):
        return a[0] if isinstance(a[0], QAction) else QAction(self)

    def selectedText(self):
        return ''


scoped(QLineEdit, 'EchoMode', _='Normal NoEcho Password PasswordEchoOnEdit')
scoped(QLineEdit, 'ActionPosition', LeadingPosition=0, TrailingPosition=1)


class QCompleter(QObject):
    activated = pyqtSignal(object)
    highlighted = pyqtSignal(object)

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject) and not isinstance(v, QAbstractItemModel)), None))
        self._words, self._els = [], []
        self._model = None
        for v in a:
            if isinstance(v, (list, tuple)):
                self._words = list(v)
            elif isinstance(v, QAbstractItemModel):
                self.setModel(v)

    def setModel(self, m):
        self._model = m
        m.modelReset.connect(self._fill)
        self._fill()

    def model(self):
        return self._model or QStringListModel(self._words)

    def _offer(self, el):
        self._els.append(el)
        self._fill()

    def _fill(self, *_):
        words = self._words if self._model is None else [
            str(self._model.data(self._model.index(r, 0, QModelIndex()), Qt.DisplayRole)) for r in
            range(min(self._model.rowCount(QModelIndex()), 200))]
        for el in self._els:
            if _dom.real():
                from pyodide.ffi import to_js

                _host.bridge.offer(el, to_js(words))

    def popup(self):
        """The browser draws the list of suggestions; this one takes a plugin's settings for it."""
        self.__dict__.setdefault('_list', QListView())
        return self._list

    def widget(self):
        return None

    def completionPrefix(self):
        return ''

    def setCaseSensitivity(self, *_):
        pass

    setFilterMode = setCompletionMode = setMaxVisibleItems = setCompletionRole = setCompletionColumn = setCaseSensitivity
    setModelSorting = setPopup = setWidget = setCompletionPrefix = complete = setCaseSensitivity


scoped(QCompleter, 'CompletionMode', PopupCompletion=0, UnfilteredPopupCompletion=1, InlineCompletion=2)


class QTextEdit(QFrame):
    textChanged, cursorPositionChanged, selectionChanged = pyqtSignal(), pyqtSignal(), pyqtSignal()
    _class, _hint = 'qt-widget qt-text', (7, 7)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._html, self._ro = None, False
        self._area = _dom.make('textarea', 'qt-field', spellcheck='false')
        self._view = _dom.make('div', 'qt-rich')
        self.el.append(self._area, self._view)
        _dom.listen(self._area, 'input', lambda e: self.textChanged.emit())
        _dom.listen(self._view, 'click', self._link, first=lambda e: _dom.prevent(e) if e and e.target.closest('a') else None)
        self._show(None)
        text = next((v for v in a if isinstance(v, str)), '')
        if text:
            self.setText(text)

    def _show(self, html):
        self._html = html
        _dom.style(self._area, display='none' if html is not None else '')
        _dom.style(self._view, display='' if html is not None else 'none')
        if html is not None:
            _dom.rich(self._view, html)

    def _link(self, e):
        link = e.target.closest('a') if e else None
        if link:
            self._open_link(link.getAttribute('href') or '')

    def _open_link(self, url):
        from .QtGui import QDesktopServices

        QDesktopServices.openUrl(QUrl(url))

    def setPlainText(self, t):
        self._show(None)
        self._area.value = str(t)
        self.textChanged.emit()

    def toPlainText(self):
        if self._html is not None:
            return re.sub(r'<[^>]+>', '', re.sub(r'<br\s*/?>|</p>|</div>|</tr>|</li>', '\n', self._html)).strip('\n')
        return self._area.value

    def setHtml(self, t):
        self._show(str(t))
        self.textChanged.emit()

    def toHtml(self):
        return self._html if self._html is not None else self._area.value

    def setText(self, t):
        (self.setHtml if re.search(r'<[a-zA-Z/!][^>]*>', str(t)) else self.setPlainText)(t)

    def append(self, t):
        if self._html is not None or re.search(r'<[a-zA-Z/!][^>]*>', str(t)):
            self.setHtml((self._html if self._html is not None else self._area.value.replace('\n', '<br>')) + f'<div>{t}</div>')
        else:
            self._area.value = f'{self._area.value}\n{t}' if self._area.value else str(t)
            self.textChanged.emit()
        self._area.scrollTop = self._area.scrollHeight
        self._view.scrollTop = self._view.scrollHeight

    appendPlainText = append

    def appendHtml(self, t):
        self.append(f'<span>{t}</span>')

    def insertPlainText(self, t):
        self._area.value = self._area.value + t
        self.textChanged.emit()

    def insertHtml(self, t):
        self.appendHtml(t)

    def clear(self):
        self._show(None)
        self._area.value = ''
        self.textChanged.emit()

    def setReadOnly(self, on):
        self._ro = bool(on)
        self._area.readOnly = self._ro

    def isReadOnly(self):
        return self._ro

    def _apply_enabled(self):
        super()._apply_enabled()
        self._area.disabled = not self.isEnabled()

    def setPlaceholderText(self, t):
        self._area.placeholder = t

    def setFocus(self, *_):
        self._area.focus()

    def setLineWrapMode(self, m):
        self._area.setAttribute('wrap', 'off' if int(m) == 0 else 'soft')

    def setAcceptRichText(self, *_):
        pass

    setTabChangesFocus = setTextInteractionFlags = setWordWrapMode = setHorizontalScrollBarPolicy = setAcceptRichText
    setVerticalScrollBarPolicy = setTabStopWidth = setTabStopDistance = setUndoRedoEnabled = setOverwriteMode = setAcceptRichText
    setMaximumBlockCount = setCenterOnScroll = setSizeAdjustPolicy = setCursorWidth = setAcceptRichText
    ensureCursorVisible = setBackgroundVisible = setCurrentCharFormat = setFontPointSize = setTextColor = setTextBackgroundColor = setAcceptRichText

    def textCursor(self):
        c = QTextCursor(self)
        if self._html is None and _dom.real():
            c._from, c._at = self._area.selectionStart or 0, self._area.selectionEnd or 0
        return c

    def setTextCursor(self, c):
        if self._html is None and _dom.real():
            self._area.setSelectionRange(c.selectionStart(), c.selectionEnd())
        if c.atEnd():
            for area in (self._area, self._view):
                area.scrollTop = area.scrollHeight

    def moveCursor(self, how, mode=0):
        c = self.textCursor()
        c.movePosition(how, mode)
        self.setTextCursor(c)

    def setAlignment(self, *_):
        pass

    def verticalScrollBar(self):
        return _ScrollOf(self._view if self._html is not None else self._area)

    horizontalScrollBar = verticalScrollBar

    def selectAll(self):
        self._area.select()

    def viewport(self):
        return self

    def document(self):
        return _Document(self)

    def copy(self):
        QApplication.clipboard().setText(self.toPlainText())


scoped(QTextEdit, 'LineWrapMode', _='NoWrap WidgetWidth FixedPixelWidth FixedColumnWidth')


class QPlainTextEdit(QTextEdit):
    blockCountChanged = pyqtSignal(int)


class QTextBrowser(QTextEdit):
    anchorClicked = pyqtSignal(object)

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.setReadOnly(True)
        self._external = False

    def setOpenExternalLinks(self, on):
        self._external = on

    def setOpenLinks(self, *_):
        pass

    def _open_link(self, url):
        self.anchorClicked.emit(QUrl(url))
        if self._external:
            super()._open_link(url)

    def setSource(self, url, *_):
        from .QtCore import resource

        data = resource(QUrl(url).toLocalFile() or QUrl(url).toString())
        self.setHtml(data.decode('utf8', 'replace') if data else '')

    def setSearchPaths(self, *_):
        pass


class _Document(Checked):
    def __init__(self, edit):
        self._e = edit

    def toPlainText(self):
        return self._e.toPlainText()

    def setPlainText(self, t):
        self._e.setPlainText(t)

    def setHtml(self, t):
        self._e.setHtml(t)

    def isEmpty(self):
        return not self.toPlainText()

    def setDefaultStyleSheet(self, *_):
        pass

    setDocumentMargin = setModified = setMaximumBlockCount = setDefaultFont = setDefaultTextOption = setTextWidth = setIndentWidth = setDefaultStyleSheet
    setPageSize = setUndoRedoEnabled = addResource = setDefaultStyleSheet

    def toHtml(self, *_):
        return self._e.toHtml()

    def clear(self):
        self._e.clear()

    def size(self):
        el = self._e._view if self._e._html is not None else self._e._area
        return QSizeF(el.scrollWidth, el.scrollHeight) if _dom.real() else QSizeF(200, 20 * self.blockCount())

    def blockCount(self):
        return self.toPlainText().count('\n') + 1


class _ScrollOf(Checked):
    def __init__(self, el):
        self._e = el

    def setValue(self, v):
        self._e.scrollTop = v

    def value(self):
        return self._e.scrollTop

    def maximum(self):
        return self._e.scrollHeight

    def minimum(self):
        return 0

    @property
    def valueChanged(self):
        return QObject().objectNameChanged

    rangeChanged = valueChanged

    def isVisible(self):
        return False

    def setSingleStep(self, *_):
        pass

    def width(self):
        return 12


# Numbers and dates


class QAbstractSpinBox(QWidget):
    editingFinished = pyqtSignal()
    _tag, _class, _hint = 'span', 'qt-spin', (1, 0)

    def __init__(self, parent=None, **kw):
        super().__init__(parent)
        self._input = _dom.make('input', 'qt-field', type='text', inputmode='decimal', autocomplete='off')
        self._after = _dom.make('span', 'qt-suffix')
        up, down = _dom.make('button', '', '▴', type='button', tabindex='-1', aria_label='Increase'), _dom.make(
            'button', '', '▾', type='button', tabindex='-1', aria_label='Decrease')
        steps = _dom.make('span', 'qt-steps')
        steps.append(up, down)
        self._step_buttons = steps
        self.el.append(self._input, self._after, steps)
        _dom.listen(up, 'click', lambda e: self._bump(1))
        _dom.listen(down, 'click', lambda e: self._bump(-1))
        _dom.listen(self._input, 'change', lambda e: self._typed(True))
        _dom.listen(self._input, 'input', lambda e: self._typed(False))
        _dom.listen(self._input, 'keydown', self._arrow, first=lambda e: _dom.prevent(e) if e and e.key in ('ArrowUp', 'ArrowDown') else None)
        self._ro = False
        for k, v in kw.items():
            getattr(self, k).connect(v) if isinstance(getattr(type(self), k, None), pyqtSignal) else getattr(
                self, f'set{k[0].upper()}{k[1:]}')(v)

    def _arrow(self, e):
        if e is not None and e.key in ('ArrowUp', 'ArrowDown'):
            self._bump(1 if e.key == 'ArrowUp' else -1)

    def _bump(self, n):
        if self.isEnabled() and not self._ro:
            self.stepBy(n)
            self.editingFinished.emit()

    def _apply_enabled(self):
        super()._apply_enabled()
        for el in (self._input, *self._step_buttons.childNodes):
            el.disabled = not self.isEnabled()

    def setButtonSymbols(self, s):
        _dom.style(self._step_buttons, display='none' if int(s) == 2 else '')

    def setReadOnly(self, on):
        self._ro = on
        self._input.readOnly = on

    def isReadOnly(self):
        return self._ro

    def setAlignment(self, a):
        _dom.style(self._input, text_align='right' if int(a) & 2 else 'center' if int(a) & 4 else 'left')

    def setKeyboardTracking(self, on):
        self._track = on

    def setAccelerated(self, *_):
        pass

    setCorrectionMode = setFrame = setWrapping = setGroupSeparatorShown = setStepType = setAccelerated

    def setAccessibleName(self, name):
        self._input.setAttribute('aria-label', name)

    def setFocus(self, *_):
        self._input.focus()

    def selectAll(self):
        self._input.select()

    def lineEdit(self):
        return self

    def text(self):
        return self._input.value + self._after.textContent


scoped(QAbstractSpinBox, 'ButtonSymbols', _='UpDownArrows PlusMinus NoButtons')
scoped(QAbstractSpinBox, 'StepType', DefaultStepType=0, AdaptiveDecimalStepType=1)


class QSpinBox(QAbstractSpinBox):
    valueChanged = pyqtSignal(int)
    textChanged = pyqtSignal(str)
    _cast, _decimals = int, 0

    def __init__(self, parent=None, **kw):
        self._v, self._lo, self._hi, self._step, self._pre, self._suf, self._special = 0, 0, 99, 1, '', '', ''
        super().__init__(parent, **kw)
        self._write()

    def _round(self, v):
        return int(round(v)) if self._cast is int else round(float(v), self._decimals)

    def _write(self):
        shown = self._special if self._special and self._v == self._lo else self.textFromValue(self._v)
        self._input.value = shown if shown == self._special and self._special else self._pre + shown
        self._after.textContent = '' if shown == self._special and self._special else self._suf

    def textFromValue(self, v):
        return str(v) if self._cast is int else f'{v:.{self._decimals}f}'

    def _typed(self, done):
        text = self._input.value.strip()
        if self._pre and text.startswith(self._pre.strip()):
            text = text[len(self._pre.strip()):].strip()
        text = text.removesuffix(self._suf.strip()).replace(',', '') if self._suf.strip() else text.replace(',', '')
        try:
            v = self._round(float(text))
        except ValueError:
            v = self._lo if self._special and text in ('', self._special) else None
        if v is not None and (done or self._lo <= v <= self._hi) and (done or self.__dict__.get('_track', True)):
            self._set(v, write=done)
        if done:
            self._write()
            self.editingFinished.emit()

    def _set(self, v, write=True):
        v = min(max(self._round(v), self._lo), self._hi)
        changed, self._v = v != self._v, v
        if write:
            self._write()
        if changed:
            self.valueChanged.emit(v)
            self.valueChanged[str].emit(str(v))
            self.textChanged.emit(self.text())

    def value(self):
        return self._v

    def setValue(self, v):
        self._set(v)

    def cleanText(self):
        return self.textFromValue(self._v)

    def setRange(self, lo, hi):
        self._lo, self._hi = self._round(lo), max(self._round(hi), self._round(lo))
        self._set(self._v)

    def setMinimum(self, v):
        self.setRange(v, max(v, self._hi))

    def setMaximum(self, v):
        self.setRange(min(v, self._lo), v)

    def minimum(self):
        return self._lo

    def maximum(self):
        return self._hi

    def setSingleStep(self, v):
        self._step = v

    def singleStep(self):
        return self._step

    def stepBy(self, n):
        self._set(self._v + n * self._step)

    stepUp = lambda self: self.stepBy(1)  # noqa: E731
    stepDown = lambda self: self.stepBy(-1)  # noqa: E731

    def setSuffix(self, t):
        self._suf = t
        self._write()

    def suffix(self):
        return self._suf

    def setPrefix(self, t):
        self._pre = t
        self._write()

    def prefix(self):
        return self._pre

    def setSpecialValueText(self, t):
        self._special = t
        self._write()

    def specialValueText(self):
        return self._special

    def clear(self):
        self._input.value = ''


class QDoubleSpinBox(QSpinBox):
    valueChanged = pyqtSignal(float)
    _cast = float

    def __init__(self, parent=None, **kw):
        self._decimals = 2
        super().__init__(parent, **kw)

    def __new__(cls, *a, **k):
        self = super().__new__(cls)
        self.__dict__['_decimals'] = 2
        return self

    def setDecimals(self, n):
        self._decimals = n
        self._set(self._v)

    def decimals(self):
        return self._decimals


class _DateField(QWidget):
    _tag, _class, _hint = 'input', 'qt-field qt-date', (1, 0)
    editingFinished = pyqtSignal()
    dateChanged, timeChanged, dateTimeChanged = pyqtSignal(object), pyqtSignal(object), pyqtSignal(object)
    _type = 'datetime-local'

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self.el.setAttribute('type', self._type)
        self._when = QDateTime(2000, 1, 1, 0, 0)
        _dom.listen(self.el, 'change', lambda e: self._typed())
        for v in a:
            if isinstance(v, (QDate, QTime, QDateTime)):
                {QDate: self.setDate, QTime: self.setTime, QDateTime: self.setDateTime}[type(v)](v)
        self._write()

    def _typed(self):
        text = self.el.value
        if text:
            text = f'{text}T00:00' if self._type == 'date' else f'2000-01-01T{text}' if self._type == 'time' else text
            self.setDateTime(QDateTime.fromString(text))
            self.editingFinished.emit()

    def _write(self):
        self.el.value = self._when.toString({'date': 'yyyy-MM-dd', 'time': 'HH:mm:ss'}.get(self._type, "yyyy-MM-dd'T'HH:mm:ss"))

    def dateTime(self):
        return self._when

    def date(self):
        return self._when.date()

    def time(self):
        return self._when.time()

    def setDateTime(self, v):
        changed, self._when = v != self._when, QDateTime(v)
        self._write()
        if changed:
            self.dateTimeChanged.emit(v)
            self.dateChanged.emit(v.date())
            self.timeChanged.emit(v.time())

    def setDate(self, d):
        self.setDateTime(QDateTime(QDate(d), self._when.time()))

    def setTime(self, t):
        self.setDateTime(QDateTime(self._when.date(), t))

    def setDisplayFormat(self, *_):
        pass

    setCalendarPopup = setCalendarWidget = setCurrentSection = setTimeSpec = setDisplayFormat

    def setMinimumDate(self, d):
        self.el.min = d.toString('yyyy-MM-dd')

    def setMaximumDate(self, d):
        self.el.max = d.toString('yyyy-MM-dd')

    def setDateRange(self, a, b):
        self.setMinimumDate(a)
        self.setMaximumDate(b)

    def setReadOnly(self, on):
        self.el.readOnly = on


class QDateTimeEdit(_DateField):
    pass


class QDateEdit(_DateField):
    _type = 'date'


class QTimeEdit(_DateField):
    _type = 'time'


class QCalendarWidget(QDateEdit):
    selectionChanged = pyqtSignal()
    clicked = pyqtSignal(object)

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.dateChanged.connect(lambda d: (self.selectionChanged.emit(), self.clicked.emit(d)))
        self.selectedDate, self.setSelectedDate = self.date, self.setDate


class QAbstractSlider(QWidget):
    valueChanged, sliderMoved = pyqtSignal(int), pyqtSignal(int)
    sliderPressed, sliderReleased = pyqtSignal(), pyqtSignal()
    rangeChanged = pyqtSignal(int, int)
    actionTriggered = pyqtSignal(int)
    _tag, _class = 'input', 'qt-slider'

    def __init__(self, *a, **kw):
        self._v, self._lo, self._hi, self._page, self._step = 0, 0, 99, 10, 1
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self.el.setAttribute('type', 'range')
        self._policy = QSizePolicy(7, 0)
        self._sync()
        _dom.listen(self.el, 'input', lambda e: self._moved())
        _dom.listen(self.el, 'pointerdown', lambda e: self.sliderPressed.emit())
        _dom.listen(self.el, 'change', lambda e: self.sliderReleased.emit())
        way = next((v for v in a if isinstance(v, Qt.Orientation)), None)
        if way:
            self.setOrientation(way)

    def _moved(self):
        v = int(float(self.el.value))
        self.sliderMoved.emit(v)
        self.setValue(v)

    def _sync(self):
        self.el.min, self.el.max, self.el.step, self.el.value = str(self._lo), str(self._hi), str(self._step), str(self._v)

    def value(self):
        return self._v

    sliderPosition = value

    def setValue(self, v):
        v = min(max(int(v), self._lo), self._hi)
        changed, self._v = v != self._v, v
        self._sync()
        if changed:
            self.valueChanged.emit(v)

    setSliderPosition = setValue

    def setRange(self, lo, hi):
        lo, hi = int(lo), max(int(hi), int(lo))
        changed, (self._lo, self._hi) = (lo, hi) != (self._lo, self._hi), (lo, hi)
        if changed:
            self.rangeChanged.emit(lo, hi)
        self.setValue(self._v)

    def setMinimum(self, v):
        self.setRange(v, max(v, self._hi))

    def setMaximum(self, v):
        self.setRange(min(v, self._lo), v)

    def minimum(self):
        return self._lo

    def maximum(self):
        return self._hi

    def setSingleStep(self, n):
        self._step = max(1, int(n))
        self._sync()

    def singleStep(self):
        return self._step

    def setPageStep(self, n):
        self._page = n
        self._sync()

    def pageStep(self):
        return self._page

    def setOrientation(self, o):
        self._way = o
        self.el.setAttribute('data-way', 'v' if o == Qt.Vertical else 'h')
        self._policy = QSizePolicy(0, 7) if o == Qt.Vertical else QSizePolicy(7, 0)

    def orientation(self):
        return self.__dict__.get('_way', Qt.Horizontal)

    def setTickPosition(self, *_):
        pass

    setTickInterval = setTracking = setInvertedAppearance = setTickPosition

    def isSliderDown(self):
        return False


class QSlider(QAbstractSlider):
    pass


scoped(QSlider, 'TickPosition', NoTicks=0, TicksAbove=1, TicksLeft=1, TicksBelow=2, TicksRight=2, TicksBothSides=3)


class QDial(QAbstractSlider):
    pass


class QScrollBar(QAbstractSlider):
    """A real scroll bar: a strip that scrolls over an inner strip as long as range and page say."""

    _tag, _class = 'div', 'qt-scrollbar'

    def __init__(self, *a, **kw):
        self._inner = None
        super().__init__(*a, **kw)
        self._inner = _dom.make('div')
        self.el.append(self._inner)
        _dom.listen(self.el, 'scroll', lambda e: self._moved())
        self._sync()

    def _long(self):
        return self.el.clientHeight if self.orientation() == Qt.Vertical else self.el.clientWidth

    def _scale(self):
        return self._long() / max(self._page, 1)

    def _moved(self):
        at = self.el.scrollTop if self.orientation() == Qt.Vertical else self.el.scrollLeft
        v = self._lo + round(at / max(self._scale(), 1e-9))
        if abs(v - self._v) * self._scale() >= 1:
            self._from_page = True
            self.sliderMoved.emit(v)
            self.setValue(v)
            self._from_page = False

    def _sync(self):
        if self._inner is None:
            return
        size = f'{100 * (self._hi - self._lo + self._page) / max(self._page, 1)}%'
        vertical = self.orientation() == Qt.Vertical
        _dom.style(self._inner, **{'height' if vertical else 'width': size, 'width' if vertical else 'height': '1px'})
        if not self.__dict__.get('_from_page'):
            setattr(self.el, 'scrollTop' if vertical else 'scrollLeft', (self._v - self._lo) * self._scale())


class QProgressBar(QWidget):
    valueChanged = pyqtSignal(int)
    _class, _hint = 'qt-progress', (7, 0)

    def __init__(self, parent=None, **kw):
        super().__init__(parent, **kw)
        self._v, self._lo, self._hi, self._form, self._say = -1, 0, 100, '%p%', True
        self._bar, self._label = _dom.make('div'), _dom.make('span')
        self.el.append(self._bar, self._label)
        self.el.setAttribute('role', 'progressbar')
        self._draw()

    def _draw(self):
        span = self._hi - self._lo
        share = (self._v - self._lo) / span if span and self._v >= self._lo else 0
        self.el.setAttribute('data-busy', 'true' if not span else 'false')
        self.el.setAttribute('aria-valuenow', str(round(share * 100)))
        _dom.style(self._bar, width=f'{share * 100:.1f}%')
        self._label.textContent = self._form.replace('%p', str(round(share * 100))).replace('%v', str(self._v)).replace(
            '%m', str(self._hi)) if self._say and span and self._v >= self._lo else ''

    def setValue(self, v):
        v = int(v)
        if v != self._v:
            self._v = v
            self._draw()
            self.valueChanged.emit(v)

    def value(self):
        return self._v

    def setRange(self, lo, hi):
        self._lo, self._hi = int(lo), int(hi)
        self._draw()

    def setMinimum(self, v):
        self.setRange(v, self._hi)

    def setMaximum(self, v):
        self.setRange(self._lo, v)

    def minimum(self):
        return self._lo

    def maximum(self):
        return self._hi

    def reset(self):
        self._v = self._lo - 1
        self._draw()

    def setFormat(self, t):
        self._form = t
        self._draw()

    def format(self):
        return self._form

    def text(self):
        return self._label.textContent

    def setTextVisible(self, on):
        self._say = on
        self._draw()

    def setAlignment(self, *_):
        pass

    setOrientation = setInvertedAppearance = setTextDirection = setAlignment


# Choosing from a list


class QComboBox(QWidget):
    currentIndexChanged = pyqtSignal(int)
    currentTextChanged = pyqtSignal(str)
    activated = pyqtSignal(int)
    textActivated, editTextChanged, highlighted = pyqtSignal(str), pyqtSignal(str), pyqtSignal(int)
    _tag, _class, _hint = 'select', 'qt-field qt-combo', (5, 0)

    def __init__(self, parent=None, **kw):
        self._list, self._at, self._edit, self._model, self._blank = [], -1, None, None, ''
        super().__init__(parent)
        _dom.listen(self.el, 'change', lambda e: self._chosen(self.el.selectedIndex))
        for k, v in kw.items():
            getattr(self, k).connect(v) if isinstance(getattr(type(self), k, None), pyqtSignal) else getattr(
                self, f'set{k[0].upper()}{k[1:]}')(v)

    def _chosen(self, i):
        i -= bool(self._blank)
        self._go(i)
        self.activated.emit(i)
        self.activated[str].emit(self.currentText())
        self.textActivated.emit(self.currentText())

    def _go(self, i):
        i = i if 0 <= i < len(self._list) else -1
        if self._edit is not None and i >= 0:
            self._edit.setText(self._list[i][0])
        changed, self._at = i != self._at, i
        self.el.selectedIndex = i + bool(self._blank)
        if changed:
            self.currentIndexChanged.emit(i)
            self.currentIndexChanged[str].emit(self.itemText(i))
            self.currentTextChanged.emit(self.itemText(i))

    def _option(self, text, at=None):
        o = _dom.make('option', '', text)
        nodes = self.el.childNodes
        n = len(self._list) if at is None else at
        n += bool(self._blank)
        nodes = list(nodes) if at is not None else None
        self.el.insertBefore(o, nodes[n]) if nodes and n < len(nodes) else self.el.append(o)

    def insertItem(self, at, *a):
        icon = a[0] if isinstance(a[0], QIcon) else None
        a = a[1:] if icon is not None else a
        at = min(max(at, 0), len(self._list))
        self._option(str(a[0]), at if at < len(self._list) else None)
        self._list.insert(at, [str(a[0]), icon, {Qt.UserRole: a[1] if len(a) > 1 else None}])
        if self._at < 0 and len(self._list) == 1 and not self._blank and not self.__dict__.get('_unset'):
            self._go(0)
        elif 0 <= at <= self._at:
            self._at += 1
            self.el.selectedIndex = self._at + bool(self._blank)
        elif self._at < 0:
            self.el.selectedIndex = -1 + bool(self._blank)

    def addItem(self, *a):
        self.insertItem(len(self._list), *a)

    def addItems(self, texts):
        for t in texts:
            self.addItem(t)

    def insertItems(self, at, texts):
        for n, t in enumerate(texts):
            self.insertItem(at + n, t)

    def insertSeparator(self, *_):
        pass

    def removeItem(self, i):
        if not 0 <= i < len(self._list):
            return
        del self._list[i]
        self.el.childNodes[i + bool(self._blank)].remove()
        if i == self._at:
            self._at = -2
            self._go(min(i, len(self._list) - 1))
        elif i < self._at:
            self._go(self._at - 1)

    def clear(self):
        self._list.clear()
        self.el.replaceChildren()
        self._first_blank()
        if self._edit is not None:
            self._edit.setText('')
        self._go(-1)

    def _first_blank(self):
        if self._blank:
            self.el.append(_dom.make('option', '', self._blank))

    def count(self):
        return len(self._list)

    def __len__(self):
        return len(self._list)

    def __bool__(self):
        return True

    def currentIndex(self):
        return self._at

    def setCurrentIndex(self, i):
        if i == -1:
            self._unset = True
        self._go(i)

    def currentText(self):
        return self._edit.text() if self._edit is not None else self.itemText(self._at)

    def setCurrentText(self, t):
        i = self.findText(t)
        if i >= 0:
            self._go(i)
        elif self._edit is not None:
            self._edit.setText(t)

    def currentData(self, role=Qt.UserRole):
        return self.itemData(self._at, role)

    def itemText(self, i):
        return self._list[i][0] if 0 <= i < len(self._list) else ''

    def itemData(self, i, role=Qt.UserRole):
        if not 0 <= i < len(self._list):
            return None
        return self._list[i][0] if role in (0, 2) else self._list[i][1] if role == 1 else self._list[i][2].get(role)

    def itemIcon(self, i):
        return self._list[i][1] or QIcon()

    def setItemText(self, i, t):
        self._list[i][0] = t
        self.el.childNodes[i + bool(self._blank)].textContent = t

    def setItemData(self, i, value, role=Qt.UserRole):
        if role in (0, 2):
            self.setItemText(i, value)
        else:
            self._list[i][2][role] = value
        if role == Qt.ToolTipRole:
            self.el.childNodes[i + bool(self._blank)].title = str(value)

    def setItemIcon(self, i, icon):
        self._list[i][1] = icon

    def findText(self, t, flags=16):
        f = int(flags) & 15
        low = [x[0].lower() for x in self._list]
        if f == 1:
            return next((i for i, x in enumerate(low) if t.lower() in x), -1)
        if int(flags) & 16 or f == 0:
            return next((i for i, x in enumerate(self._list) if x[0] == t), -1)
        return low.index(t.lower()) if t.lower() in low else -1

    def findData(self, d, role=Qt.UserRole, *_):
        return next((i for i in range(len(self._list)) if self.itemData(i, role) == d), -1)

    def setEditable(self, on):
        if on and self._edit is None:
            self._edit = QLineEdit(self)
            self._edit.el.className += ' qt-combo-edit'
            self._edit.textChanged.connect(self.editTextChanged.emit)
            self._edit.textEdited.connect(self._typed)
            wrap = _dom.make('span', 'qt-combo-wrap')
            if self.el.parentNode:  # JavaScript's null isn't None
                self.el.parentNode.insertBefore(wrap, self.el)
            wrap.append(self.el, self._edit.el)
            self._select, self.el = self.el, wrap
            self._edit.setText(self.itemText(self._at))
        elif not on and self._edit is not None:
            self._edit.el.remove()
            self._edit = None

    def _typed(self, text):
        self.currentTextChanged.emit(text)

    def __setattr__(self, name, value):
        self.__dict__[name] = value

    def isEditable(self):
        return self._edit is not None

    def lineEdit(self):
        return self._edit

    def setEditText(self, t):
        self._edit.setText(t)

    def clearEditText(self):
        self._edit.setText('')

    def setPlaceholderText(self, t):
        self._blank = t
        if not self._list:
            self.el.replaceChildren()
            self._first_blank()

    def setSizeAdjustPolicy(self, *_):
        pass

    setMinimumContentsLength = setInsertPolicy = setMaxVisibleItems = setMaxCount = setDuplicatesEnabled = setSizeAdjustPolicy
    setIconSize = setFrame = setItemDelegate = setView = setValidator = setSizeAdjustPolicy
    setAutoCompletion = showPopup = hidePopup = setSizeAdjustPolicy

    def setCompleter(self, c):
        if self._edit is not None:
            self._edit.setCompleter(c)

    def completer(self):
        if self._edit is not None and self._edit.completer() is None:
            self._edit.setCompleter(QCompleter(self.model(), self))
        return self._edit.completer() if self._edit is not None else None

    def model(self):
        if self._model is None:
            self._model = _ComboModel(self)
        return self._model

    def setModel(self, m):
        self._model = m

        def fill(*_):
            keep = self.currentText()
            self.blockSignals(True)
            self.clear()
            for r in range(m.rowCount(QModelIndex())):
                i = m.index(r, self.__dict__.get('_col', 0), QModelIndex())
                self.addItem(str(m.data(i, Qt.DisplayRole)), m.data(i, Qt.UserRole))
            if keep and self.findText(keep) >= 0:
                self.setCurrentIndex(self.findText(keep))
            self.blockSignals(False)

        for s in (m.modelReset, m.rowsInserted, m.rowsRemoved, m.dataChanged, m.layoutChanged):
            s.connect(fill)
        fill()

    def setModelColumn(self, c):
        self._col = c

    def view(self):
        return _ComboView()


scoped(QComboBox, 'SizeAdjustPolicy', _='AdjustToContents AdjustToContentsOnFirstShow AdjustToMinimumContentsLengthWithIcon')
scoped(QComboBox, 'InsertPolicy', _='NoInsert InsertAtTop InsertAtCurrent InsertAtBottom InsertAfterCurrent InsertBeforeCurrent '
       'InsertAlphabetically')


class _ComboView(Checked):
    def setMinimumWidth(self, *_):
        pass

    setTextElideMode = setSizePolicy = setSpacing = setVerticalScrollBarPolicy = setStyleSheet = setMinimumWidth


class _ComboModel(QAbstractListModel):
    def __init__(self, box):
        super().__init__(box)
        self._box = box

    def rowCount(self, parent=None):
        return self._box.count()

    def data(self, index, role=Qt.DisplayRole):
        return self._box.itemData(index.row(), role)

    def item(self, r, c=0):
        option = self._box.el.childNodes[r + bool(self._box._blank)]

        class Item:
            def setEnabled(_, on):
                option.disabled = not on

            def setFlags(_, f):
                option.disabled = not int(f) & 32

            def flags(_):
                return Qt.ItemIsEnabled | Qt.ItemIsSelectable

            def setToolTip(_, t):
                option.title = t

            def setCheckable(_, on):
                _host.absent('QComboBox.model().item().setCheckable')

        return Item()

    def sort(self, column=0, order=Qt.AscendingOrder):
        b = self._box
        rows, now = sorted(b._list, key=lambda r: r[0], reverse=order == Qt.DescendingOrder), b._list[b._at] if b._at >= 0 else None
        b.el.replaceChildren()
        b._first_blank()
        b._list = []
        for r in rows:
            b._option(r[0])
            b._list.append(r)
        b._at = rows.index(now) if now in rows else -1
        b.el.selectedIndex = b._at + bool(b._blank)


# Containers


class QGroupBox(QWidget):
    toggled, clicked = pyqtSignal(bool), pyqtSignal(bool)
    _tag, _class = 'fieldset', 'qt-group'
    _reach = 0

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._box = _dom.make('input', type='checkbox')
        self._words = _dom.make('span')
        self._legend = _dom.make('legend')
        label = _dom.make('label')
        label.append(self._box, self._words)
        self._legend.append(label)
        self.el.append(self._legend)
        self._checkable, self._on = False, True
        _dom.style(self._box, display='none')
        _dom.listen(self._box, 'change', lambda e: (self.setChecked(self._box.checked), self.clicked.emit(self._on)))
        self.setTitle(next((v for v in a if isinstance(v, str)), ''))

    def setTitle(self, t):
        self._title = t
        self._words.textContent = _amp(t)
        _dom.style(self._legend, display='' if t or self._checkable else 'none')

    def title(self):
        return self._title

    def setCheckable(self, on):
        self._checkable = bool(on)
        _dom.style(self._box, display='' if on else 'none')
        self._box.checked = self._on
        self.setTitle(self._title)

    def isCheckable(self):
        return self._checkable

    def setChecked(self, on):
        on = bool(on)
        if on != self._on:
            self._on = on
            self._box.checked = on
            for c in self._children:
                if isinstance(c, QWidget):
                    c._apply_enabled()
            self.toggled.emit(on)

    def isChecked(self):
        return self._on

    def isEnabled(self):
        return super().isEnabled()

    def _apply_enabled(self):
        self.el.setAttribute('aria-disabled', 'false' if self.isEnabled() else 'true')
        self._box.disabled = not self.isEnabled()
        for c in self._children:
            if isinstance(c, QWidget):
                c._apply_enabled()

    def setFlat(self, *_):
        pass

    def setAlignment(self, *_):
        pass


def _child_enabled(self):
    up = self._parent
    if not self._enabled or self.isWindow() or not isinstance(up, QWidget):
        return self._enabled
    return up.isEnabled() and not (isinstance(up, QGroupBox) and up._checkable and not up._on)


QWidget.isEnabled = _child_enabled


class QTabWidget(QWidget):
    currentChanged, tabCloseRequested, tabBarClicked = pyqtSignal(int), pyqtSignal(int), pyqtSignal(int)
    _class, _hint = 'qt-tabs', (7, 7)

    def __init__(self, parent=None, **kw):
        super().__init__(parent, **kw)
        self._strip, self._pages = _dom.make('div', 'qt-tab-strip', role='tablist'), _dom.make('div', 'qt-tab-pages')
        self.el.append(self._strip, self._pages)
        self._tabs, self._at = [], -1

    def addTab(self, w, *a):
        return self.insertTab(len(self._tabs), w, *a)

    def insertTab(self, at, w, *a):
        icon = a[0] if isinstance(a[0], QIcon) else QIcon()
        b = _dom.make('button', 'qt-tab', type='button', role='tab')
        _dom.listen(b, 'click', lambda e: self.setCurrentWidget(w))
        tab = {'w': w, 'b': b, 'text': a[-1], 'icon': icon}
        at = min(max(at, 0), len(self._tabs))
        before = self._tabs[at]['b'] if at < len(self._tabs) else None
        self._strip.insertBefore(b, before) if before is not None else self._strip.append(b)
        self._tabs.insert(at, tab)
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        w.el.className += ' qt-fill'
        self._pages.append(w.el)
        self._label(tab)
        if self._at < 0:
            self.setCurrentIndex(at)
        else:
            self._at += at <= self._at
            self._show()
        return at

    def _label(self, t):
        t['b'].replaceChildren()
        if not t['icon'].isNull():
            t['b'].append(_picture(t['icon'].url()))
        t['b'].append(_dom.make('span', '', _amp(t['text'])))

    def _show(self):
        for n, t in enumerate(self._tabs):
            t['b'].setAttribute('aria-selected', 'true' if n == self._at else 'false')
            t['w']._hidden = n != self._at
            _dom.style(t['w'].el, display='' if n == self._at else 'none')

    def setCurrentIndex(self, i):
        if not 0 <= i < len(self._tabs) or i == self._at:
            return
        self._at = i
        self._show()
        if self._shown_once:
            self._tabs[i]['w']._first_show()
        self.currentChanged.emit(i)

    def currentIndex(self):
        return self._at

    def currentWidget(self):
        return self._tabs[self._at]['w'] if self._at >= 0 else None

    def setCurrentWidget(self, w):
        self.setCurrentIndex(self.indexOf(w))

    def widget(self, i):
        return self._tabs[i]['w'] if 0 <= i < len(self._tabs) else None

    def indexOf(self, w):
        return next((n for n, t in enumerate(self._tabs) if t['w'] is w), -1)

    def count(self):
        return len(self._tabs)

    def tabText(self, i):
        return self._tabs[i]['text']

    def setTabText(self, i, text):
        self._tabs[i]['text'] = text
        self._label(self._tabs[i])

    def setTabIcon(self, i, icon):
        self._tabs[i]['icon'] = icon
        self._label(self._tabs[i])

    def setTabToolTip(self, i, t):
        self._tabs[i]['b'].title = t

    def setTabEnabled(self, i, on):
        self._tabs[i]['b'].disabled = not on

    def isTabEnabled(self, i):
        return not self._tabs[i]['b'].disabled

    def setTabVisible(self, i, on):
        _dom.style(self._tabs[i]['b'], display='' if on else 'none')

    def removeTab(self, i):
        t = self._tabs.pop(i)
        t['b'].remove()
        t['w'].el.remove()
        now = min(self._at, len(self._tabs) - 1) if i >= self._at else self._at - 1
        self._at = -1
        self.setCurrentIndex(now)

    def clear(self):
        while self._tabs:
            self.removeTab(0)

    def setTabsClosable(self, *_):
        pass

    setTabPosition = setTabShape = setMovable = setDocumentMode = setElideMode = setUsesScrollButtons = setTabsClosable
    setCornerWidget = setTabBarAutoHide = setIconSize = setTabsClosable

    def tabBar(self):
        return self

    def _settle(self):
        for t in self._tabs:
            t['w']._settle()


scoped(QTabWidget, 'TabPosition', _='North South West East')
scoped(QTabWidget, 'TabShape', Rounded=0, Triangular=1)


# Undo


class QUndoCommand(Checked):
    def __init__(self, text='', parent=None):
        text, parent = ('', text) if isinstance(text, QUndoCommand) else (text, parent)
        self._text, self._kids, self._gone = text, [], False
        if parent is not None:
            parent._kids.append(self)

    def text(self):
        return self._text

    actionText = text

    def setText(self, text):
        self._text = text

    def id(self):
        return -1

    def mergeWith(self, other):
        return False

    def redo(self):
        for k in self._kids:
            k.redo()

    def undo(self):
        for k in reversed(self._kids):
            k.undo()

    def childCount(self):
        return len(self._kids)

    def child(self, i):
        return self._kids[i] if 0 <= i < len(self._kids) else None

    def isObsolete(self):
        return self._gone

    def setObsolete(self, on):
        self._gone = on


class QUndoStack(QObject):
    indexChanged = pyqtSignal(int)
    cleanChanged = pyqtSignal(bool)
    canUndoChanged = pyqtSignal(bool)
    canRedoChanged = pyqtSignal(bool)
    undoTextChanged = pyqtSignal(str)
    redoTextChanged = pyqtSignal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._all, self._at, self._clean, self._open, self._limit = [], 0, 0, [], 0

    def _tell(self, clean, index=True):
        if index:
            self.indexChanged.emit(self._at)
            self._show()
        if clean != self.isClean():
            self.cleanChanged.emit(not clean)

    def _show(self):
        self.canUndoChanged.emit(self.canUndo())
        self.undoTextChanged.emit(self.undoText())
        self.canRedoChanged.emit(self.canRedo())
        self.redoTextChanged.emit(self.redoText())

    def push(self, command):
        command.redo()
        self._add(command)

    def _add(self, command):
        """Takes in a command whose work is done."""
        if self._open:
            self._open[-1]._kids.append(command)
            return
        was = self.isClean()
        del self._all[self._at:]
        if self._clean > self._at:
            self._clean = -1
        last = self._all[-1] if self._all else None
        if last is not None and command.id() != -1 and last.id() == command.id() and self._clean != self._at and last.mergeWith(command):
            if last.isObsolete():
                self._all.pop()
        elif not command.isObsolete():
            self._all.append(command)
            if self._limit and len(self._all) > self._limit:
                del self._all[0]
                self._clean -= self._clean >= 0
        self._at = len(self._all)
        self._tell(was)

    def beginMacro(self, text):
        self._open.append(QUndoCommand(text))
        if len(self._open) == 1:
            self._show()

    def endMacro(self):
        if self._open:
            command = self._open.pop()
            self._add(command)

    def undo(self):
        if not self.canUndo():
            return
        was = self.isClean()
        self._at -= 1
        self._all[self._at].undo()
        self._drop()
        self._tell(was)

    def redo(self):
        if not self.canRedo():
            return
        was = self.isClean()
        self._all[self._at].redo()
        self._at += 1
        self._tell(was)

    def _drop(self):
        if self._all[self._at].isObsolete():
            del self._all[self._at]

    def setIndex(self, i):
        while self._at > max(i, 0):
            self.undo()
        while self._at < min(i, len(self._all)):
            self.redo()

    def clear(self):
        was = self.isClean()
        self._all, self._at, self._clean, self._open = [], 0, 0, []
        self._tell(was)

    def count(self):
        return len(self._all) + bool(self._open)

    __len__ = count

    def __bool__(self):
        return True

    def index(self):
        return self._at

    def canUndo(self):
        return not self._open and self._at > 0

    def canRedo(self):
        return not self._open and self._at < len(self._all)

    def text(self, i):
        return self._all[i].text() if 0 <= i < len(self._all) else ''

    def undoText(self):
        return self.text(self._at - 1) if self.canUndo() else ''

    def redoText(self):
        return self.text(self._at) if self.canRedo() else ''

    def command(self, i):
        return self._all[i] if 0 <= i < len(self._all) else None

    def isClean(self):
        return not self._open and self._clean == self._at

    def setClean(self):
        was = self.isClean()
        self._clean = self._at
        self._tell(was, False)

    def resetClean(self):
        was = self.isClean()
        self._clean = -1
        self._tell(was, False)

    def cleanIndex(self):
        return self._clean

    def undoLimit(self):
        return self._limit

    def setUndoLimit(self, n):
        if not self._all:
            self._limit = n

    def isActive(self):
        return True

    def setActive(self, on=True):
        pass

    def _action(self, parent, word, prefix, do, can, may, text, renamed):
        a = QAction(f'{prefix or word} {text()}'.strip(), parent)
        a.setEnabled(can())
        a.triggered.connect(lambda *_: do())
        may.connect(a.setEnabled)
        renamed.connect(lambda t: a.setText(f'{prefix or word} {t}'.strip()))
        return a

    def createUndoAction(self, parent, prefix=''):
        return self._action(parent, 'Undo', prefix, self.undo, self.canUndo, self.canUndoChanged, self.undoText, self.undoTextChanged)

    def createRedoAction(self, parent, prefix=''):
        return self._action(parent, 'Redo', prefix, self.redo, self.canRedo, self.canRedoChanged, self.redoText, self.redoTextChanged)


class QStackedWidget(QFrame):
    currentChanged = pyqtSignal(int)
    _class = 'qt-widget qt-stack'

    def __init__(self, parent=None, **kw):
        super().__init__(parent, **kw)
        self._pages, self._at = [], -1

    def addWidget(self, w):
        return self.insertWidget(len(self._pages), w)

    def insertWidget(self, at, w):
        self._pages.insert(at, w)
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        w.el.className += ' qt-fill'
        self.el.append(w.el)
        self._at = max(self._at, 0)
        self._show()
        return at

    def _show(self):
        for n, w in enumerate(self._pages):
            w._hidden = n != self._at
            _dom.style(w.el, display='' if n == self._at else 'none')

    def setCurrentIndex(self, i):
        if 0 <= i < len(self._pages) and i != self._at:
            self._at = i
            self._show()
            if self._shown_once:
                self._pages[i]._first_show()
            self.currentChanged.emit(i)

    def setCurrentWidget(self, w):
        self.setCurrentIndex(self._pages.index(w))

    def currentIndex(self):
        return self._at

    def currentWidget(self):
        return self._pages[self._at] if self._pages else None

    def widget(self, i):
        return self._pages[i] if 0 <= i < len(self._pages) else None

    def indexOf(self, w):
        return self._pages.index(w) if w in self._pages else -1

    def count(self):
        return len(self._pages)

    def removeWidget(self, w):
        self._pages.remove(w)
        w.el.remove()
        self._at = min(self._at, len(self._pages) - 1)
        self._show()

    def _grows(self, vertical):
        return super()._grows(vertical) or any(w._grows(vertical) for w in self._pages)


class QToolBox(QTabWidget):
    def addItem(self, w, *a):
        return self.addTab(w, *a)

    setItemText = QTabWidget.setTabText

    def setFrameShape(self, *_):
        pass

    setFrameShadow = setFrameStyle = setLineWidth = setFrameShape


class QScrollArea(QFrame):
    _class, _hint = 'qt-widget qt-scroll', (7, 7)

    def setWidget(self, w):
        self._inner = w
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        self.el.replaceChildren(w.el)

    def widget(self):
        return self.__dict__.get('_inner')

    def takeWidget(self):
        w, self._inner = self._inner, None
        w.el.remove()
        return w

    def setWidgetResizable(self, *_):
        pass

    setHorizontalScrollBarPolicy = setVerticalScrollBarPolicy = setAlignment = setSizeAdjustPolicy = setWidgetResizable

    def viewport(self):
        return self

    def ensureWidgetVisible(self, w, *_):
        w.el.scrollIntoView()

    def verticalScrollBar(self):
        return _ScrollOf(self.el)

    horizontalScrollBar = verticalScrollBar


QAbstractScrollArea = QScrollArea
scoped(QAbstractScrollArea, 'SizeAdjustPolicy', _='AdjustIgnored AdjustToContentsOnFirstShow AdjustToContents')


class QSplitter(QFrame):
    splitterMoved = pyqtSignal(int, int)
    _class, _hint = 'qt-widget qt-splitter', (7, 7)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._panes = []
        self.setOrientation(next((v for v in a if isinstance(v, Qt.Orientation)), Qt.Horizontal))

    def setOrientation(self, o):
        self._way = o
        self.el.setAttribute('data-way', 'v' if o == Qt.Vertical else 'h')

    def orientation(self):
        return self._way

    def addWidget(self, w):
        self.insertWidget(len(self._panes), w)

    def insertWidget(self, at, w):
        self._panes.insert(at, w)
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        if len(self._panes) > 1:
            bar = _dom.make('div', 'qt-splitter-bar')
            self.el.append(bar)
            if _dom.real():
                _host.bridge.splitter(bar)
        self.el.append(w.el)
        _dom.style(w.el, flex='1 1 0', min_width='0', min_height='0')

    def _attach_child(self, w):
        self.addWidget(w)

    def widget(self, i):
        return self._panes[i]

    def count(self):
        return len(self._panes)

    def indexOf(self, w):
        return self._panes.index(w) if w in self._panes else -1

    def setSizes(self, sizes):
        for w, n in zip(self._panes, sizes):
            _dom.style(w.el, flex=f'{max(n, 0)} 1 0')

    def sizes(self):
        side = 'clientHeight' if self._way == Qt.Vertical else 'clientWidth'
        return [getattr(w.el, side) for w in self._panes]

    def setStretchFactor(self, i, n):
        _dom.style(self._panes[i].el, flex=f'{max(n, 0.2)} 1 0')

    def setCollapsible(self, *_):
        pass

    setChildrenCollapsible = setHandleWidth = setOpaqueResize = setCollapsible

    def saveState(self):
        from .QtCore import QByteArray

        return QByteArray(','.join(map(str, self.sizes())))

    def restoreState(self, data):
        try:
            self.setSizes([int(n) for n in bytes(data).decode().split(',')])
            return True
        except (ValueError, TypeError):
            return False


# Windows


class QFontComboBox(QComboBox):
    """The lettering a browser can count on: a page isn't told what else the computer has."""

    currentFontChanged = pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self.addItems(['Sans Serif', 'Serif', 'Monospace', 'Arial', 'Courier New', 'Georgia', 'Times New Roman', 'Trebuchet MS', 'Verdana'])
        self.currentTextChanged.connect(lambda *_: self.currentFontChanged.emit(self.currentFont()))

    def currentFont(self):
        return QFont(self.currentText())

    def setCurrentFont(self, font):
        name = QFont(font).family()
        if self.findText(name) < 0:
            self.addItem(name)
        self.setCurrentIndex(self.findText(name))


class QGraphicsEffect(QObject):
    """A change to how a widget is drawn."""

    enabledChanged = pyqtSignal(bool)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._on, self._active = None, True

    def setEnabled(self, on):
        self._active = on
        self._show()

    def isEnabled(self):
        return self._active

    def _show(self):
        if self._on is not None:
            _dom.style(self._on.el, **(self._look() if self._active else {'opacity': '', 'filter': ''}))


class QGraphicsOpacityEffect(QGraphicsEffect):
    opacityChanged = pyqtSignal(float)
    _opacity = 0.7

    def setOpacity(self, v):
        self._opacity = v
        self._show()
        self.opacityChanged.emit(v)

    def opacity(self):
        return self._opacity

    def _look(self):
        return {'opacity': str(self._opacity)}


class QGraphicsBlurEffect(QGraphicsEffect):
    _radius = 5.0

    def setBlurRadius(self, v):
        self._radius = v
        self._show()

    def blurRadius(self):
        return self._radius

    def _look(self):
        return {'filter': f'blur({self._radius / 2}px)'}


class QGraphicsDropShadowEffect(QGraphicsBlurEffect):
    _radius, _by = 1.0, (8.0, 8.0)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._colour = QColor(63, 63, 63, 180)

    def setOffset(self, *a):
        self._by = (a[0].x(), a[0].y()) if not isinstance(a[0], (int, float)) else (a[0], a[-1])
        self._show()

    def setXOffset(self, v):
        self.setOffset(v, self._by[1])

    def setYOffset(self, v):
        self.setOffset(self._by[0], v)

    def xOffset(self):
        return self._by[0]

    def yOffset(self):
        return self._by[1]

    def setColor(self, c):
        self._colour = QColor(c)
        self._show()

    def color(self):
        return self._colour

    def _look(self):
        c = self._colour
        return {'filter': f'drop-shadow({self._by[0]}px {self._by[1]}px {self._radius / 2}px rgba({c.red()}, {c.green()}, {c.blue()}, {c.alphaF()}))'}


class QSizeGrip(QWidget):
    """The corner a window is resized by: the page's windows have their own."""


class QDialog(QWidget):
    accepted, rejected, finished = pyqtSignal(), pyqtSignal(), pyqtSignal(int)
    _class = 'qt-widget qt-dialog'
    _window_by_default = True

    def __init__(self, parent=None, flags=None, **kw):
        if not isinstance(self, QDialog):  # a plugin's dock started as a dialog: Qt goes by what it is
            next(k for k in type(self).__mro__ if k.__module__.startswith('qgis.')).__init__(self, *(() if parent is None else (parent,)), **kw)
            return
        self._result, self._gate = 0, None
        super().__init__(parent, flags, **kw)
        _dom.listen(self.el, 'keydown', self._dialog_key, first=self._dialog_first)

    def _default_button(self):
        return next((b for b in self.findChildren(QPushButton) if b.isDefault() and b.isEnabled()), None)

    def _dialog_first(self, e):
        """True unless Escape or Enter is this dialog's to act on."""
        if e is None:
            return None
        if e.defaultPrevented or e.key not in ('Escape', 'Enter'):
            return True
        if e.key == 'Escape':
            e.stopPropagation()
        elif e.target.tagName not in ('INPUT', 'SELECT', 'DIV') or self._default_button() is None:
            return True
        else:
            e.preventDefault()

    def _dialog_key(self, e):
        if e is not None and e.key == 'Escape':
            self.reject()
        elif e is not None and e.key == 'Enter' and self._default_button() is not None:
            self._default_button().click()

    def exec(self):
        self._modal = True
        self._gate = _host.Gate()
        self.show()
        self._gate.wait()
        self._gate = None
        return self._result

    exec_ = exec

    def open(self):
        self._modal = True
        self.show()

    def done(self, result):
        self._result = int(result)
        self.hide()
        if self._gate:
            self._gate.open()
        self.finished.emit(self._result)
        if self._result == 1:
            self.accepted.emit()
        elif self._result == 0:
            self.rejected.emit()

    def accept(self):
        self.done(1)

    def reject(self):
        self.done(0)

    def closeEvent(self, event):
        if self.isVisible():
            self.reject()

    def hideEvent(self, event):
        if self._gate and not self._gate.is_open:
            self._gate.open()

    def result(self):
        return self._result

    def setResult(self, r):
        self._result = r

    def setModal(self, on):
        self._modal = bool(on)

    def setSizeGripEnabled(self, *_):
        pass


scoped(QDialog, 'DialogCode', Rejected=0, Accepted=1)

_BUTTONS = {'Ok': (0x400, 'OK', 0), 'Open': (0x2000, 'Open', 0), 'Save': (0x800, 'Save', 0), 'Cancel': (0x400000, 'Cancel', 1),
            'Close': (0x200000, 'Close', 1), 'Discard': (0x800000, 'Discard', 2), 'Apply': (0x2000000, 'Apply', 8),
            'Reset': (0x4000000, 'Reset', 7), 'RestoreDefaults': (0x8000000, 'Restore Defaults', 7),
            'Help': (0x1000000, 'Help', 4), 'SaveAll': (0x1000, 'Save All', 0), 'Yes': (0x4000, 'Yes', 5),
            'YesToAll': (0x8000, 'Yes to All', 5), 'No': (0x10000, 'No', 6), 'NoToAll': (0x20000, 'No to All', 6),
            'Abort': (0x40000, 'Abort', 1), 'Retry': (0x80000, 'Retry', 0), 'Ignore': (0x100000, 'Ignore', 0)}
_ROLES = dict(InvalidRole=-1, AcceptRole=0, RejectRole=1, DestructiveRole=2, ActionRole=3, HelpRole=4, YesRole=5, NoRole=6,
              ResetRole=7, ApplyRole=8)


class QDialogButtonBox(QWidget):
    accepted, rejected, helpRequested = pyqtSignal(), pyqtSignal(), pyqtSignal()
    clicked = pyqtSignal(object)
    _class, _hint = 'qt-buttons', (7, 0)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._made = []
        for v in a:
            if isinstance(v, QDialogButtonBox.StandardButton):
                self.setStandardButtons(v)
        for k, v in kw.items():
            getattr(self, k).connect(v)

    def setStandardButtons(self, wanted):
        for b, _, standard in list(self._made):
            if standard:
                self.removeButton(b)
        for name, (bit, text, role) in _BUTTONS.items():
            if int(wanted) & bit:
                self._add(QPushButton(text), role, bit)

    def standardButtons(self):
        return QDialogButtonBox.StandardButton(sum(s for _, _, s in self._made if s))

    def _add(self, b, role, standard=0):
        QObject.setParent(b, self)
        b._in_layout = True
        self._made.append((b, int(role), standard))
        first = not any(x.isDefault() for x, _, _ in self._made)
        if int(role) in (0, 5) and first:
            b.setDefault(True)
        order = {4: 0, 7: 1, 3: 2, 0: 3, 5: 3, 2: 4, 6: 5, 1: 5, 8: 6}
        _dom.style(b.el, order=str(order.get(int(role), 2)), **({'margin_right': 'auto'} if int(role) == 4 else {}))
        self.el.append(b.el)
        b.clicked.connect(lambda: self._pressed(b, int(role)))
        return b

    def _pressed(self, b, role):
        self.clicked.emit(b)
        if role in (0, 5):
            self.accepted.emit()
        elif role in (1, 6):
            self.rejected.emit()
        elif role == 4:
            self.helpRequested.emit()

    def addButton(self, b, role=None):
        if isinstance(b, QDialogButtonBox.StandardButton):
            name = b.name
            return self._add(QPushButton(_BUTTONS[name][1]), _BUTTONS[name][2], int(b))
        return self._add(QPushButton(b) if isinstance(b, str) else b, role)

    def button(self, which):
        return next((b for b, _, s in self._made if s == int(which)), None)

    def buttons(self):
        return [b for b, _, _ in self._made]

    def buttonRole(self, b):
        return QDialogButtonBox.ButtonRole(next((r for x, r, _ in self._made if x is b), -1))

    def standardButton(self, b):
        return QDialogButtonBox.StandardButton(next((s for x, _, s in self._made if x is b), 0))

    def removeButton(self, b):
        self._made = [m for m in self._made if m[0] is not b]
        b.el.remove()

    def clear(self):
        for b in self.buttons():
            self.removeButton(b)

    def setOrientation(self, *_):
        pass

    setCenterButtons = setOrientation


for _c in (QDialogButtonBox,):
    scoped(_c, 'StandardButton', {'NoButton': 0, **{k: v[0] for k, v in _BUTTONS.items()}}, flag=True, alias='StandardButtons')
    scoped(_c, 'ButtonRole', _ROLES)


class QMessageBox(QDialog):
    buttonClicked = pyqtSignal(object)

    def __init__(self, *a, **kw):
        # (parent) or (icon, title, text, buttons, parent)
        icon = a[0] if a and isinstance(a[0], QMessageBox.Icon) else None
        parent = next((v for v in a if isinstance(v, QObject)), None)
        super().__init__(parent)
        self._pic, self._words, self._more = QLabel(), QLabel(), QLabel()
        for w in (self._words, self._more):
            w.setWordWrap(True)
            w.setTextInteractionFlags(Qt.TextSelectableByMouse)
            w.setOpenExternalLinks(True)
        self._more.hide()
        self._box = QDialogButtonBox(self)
        self._box.clicked.connect(self._pressed)
        self._chosen, self._own, self._check = None, {}, None
        grid = QGridLayout(self)
        self._detail = None
        grid.addWidget(self._pic, 0, 0, Qt.AlignTop)
        grid.addWidget(self._words, 0, 1)
        grid.addWidget(self._more, 1, 1)
        grid.addWidget(self._box, 4, 0, 1, 2)
        grid.setColumnStretch(1, 1)
        self._grid = grid
        self.el.className += ' qt-message'
        self.setIcon(icon if icon is not None else QMessageBox.NoIcon)
        texts = [v for v in a if isinstance(v, str)]
        if texts:
            self.setWindowTitle(texts[0])
        if len(texts) > 1:
            self.setText(texts[1])
        buttons = next((v for v in a if isinstance(v, QMessageBox.StandardButton)), None)
        if buttons is not None:
            self.setStandardButtons(buttons)
        for k, v in kw.items():
            getattr(self, f'set{k[0].upper()}{k[1:]}')(v)

    def _hint_size(self):
        return 420, 0

    def setIcon(self, icon):
        self._kind = icon
        self._pic.el.setAttribute('data-icon', icon.name.lower())
        self._pic.setVisible(int(icon) != 0)

    def setText(self, t):
        self._words.setText(t)

    def text(self):
        return self._words.text()

    def setTextFormat(self, f):
        self._words.setTextFormat(f)

    def setInformativeText(self, t):
        self._more.setText(t)
        self._more.setVisible(bool(t))

    def setDetailedText(self, t):
        if self._detail is None:
            self._detail = QPlainTextEdit()
            self._detail.setReadOnly(True)
            self._grid.addWidget(self._detail, 2, 0, 1, 2)
        self._detail.setPlainText(t)

    def setCheckBox(self, c):
        self._check = c
        self._grid.addWidget(c, 3, 1)

    def checkBox(self):
        return self._check

    def setStandardButtons(self, b):
        self._box.setStandardButtons(QDialogButtonBox.StandardButton(int(b)))

    def standardButtons(self):
        return QMessageBox.StandardButton(int(self._box.standardButtons()))

    def addButton(self, b, role=None):
        if isinstance(b, QMessageBox.StandardButton):
            return self._box.addButton(QDialogButtonBox.StandardButton(int(b)))
        return self._box.addButton(b, QDialogButtonBox.ButtonRole(int(role)) if role is not None else QDialogButtonBox.ActionRole)

    def button(self, which):
        return self._box.button(which)

    def buttons(self):
        return self._box.buttons()

    def buttonRole(self, b):
        return self._box.buttonRole(b)

    def setDefaultButton(self, b):
        b = b if isinstance(b, QPushButton) else self.button(b)
        for x in self._box.buttons():
            x.setDefault(x is b)

    def setEscapeButton(self, b):
        self._escape = b if isinstance(b, QPushButton) else self.button(b)

    def setTextInteractionFlags(self, f):
        self._words.setTextInteractionFlags(f)

    def setIconPixmap(self, p):
        self._pic.setPixmap(p)
        self._pic.show()

    def clickedButton(self):
        return self._chosen

    def _pressed(self, b):
        self._chosen = b
        self.buttonClicked.emit(b)
        standard = int(self._box.standardButton(b))
        self.done(standard or 0)

    def reject(self):
        """Escape or the close button: Cancel's answer when there is one, else the only button's."""
        for name in ('Cancel', 'No', 'Close', 'Abort'):
            b = self.button(QMessageBox.StandardButton[name])
            if b:
                return self._pressed(b)
        if len(self.buttons()) == 1:
            return self._pressed(self.buttons()[0])
        super().reject()

    def exec(self):
        if not self._box.buttons():
            self.setStandardButtons(QMessageBox.Ok)
        super().exec()
        return QMessageBox.StandardButton(self._result) if self._result else self._result

    exec_ = exec

    def show(self):
        if not self._box.buttons():
            self.setStandardButtons(QMessageBox.Ok)
        super().show()

    @classmethod
    def _ask(cls, icon, parent, title, text, buttons=None, default=None, *_, **kw):
        buttons = kw.get('buttons', buttons)
        box = QMessageBox(icon, str(title), str(text), buttons if buttons is not None else QMessageBox.Ok if icon !=
                          QMessageBox.Question else QMessageBox.Yes | QMessageBox.No)
        default = kw.get('defaultButton', default)
        if default:
            box.setDefaultButton(default)
        return box.exec()

    @staticmethod
    def information(*a, **kw):
        return QMessageBox._ask(QMessageBox.Information, *a, **kw)

    @staticmethod
    def warning(*a, **kw):
        return QMessageBox._ask(QMessageBox.Warning, *a, **kw)

    @staticmethod
    def critical(*a, **kw):
        return QMessageBox._ask(QMessageBox.Critical, *a, **kw)

    @staticmethod
    def question(*a, **kw):
        return QMessageBox._ask(QMessageBox.Question, *a, **kw)

    @staticmethod
    def about(parent, title, text):
        QMessageBox._ask(QMessageBox.NoIcon, parent, title, text)

    aboutQt = about


scoped(QMessageBox, 'Icon', _='NoIcon Information Warning Critical Question')
scoped(QMessageBox, 'StandardButton', {'NoButton': 0, **{k: v[0] for k, v in _BUTTONS.items()}}, flag=True,
       alias='StandardButtons')
scoped(QMessageBox, 'ButtonRole', _ROLES)


class QErrorMessage(QMessageBox):
    def showMessage(self, text, *_):
        self.setText(text)
        self.show()


class QInputDialog(QDialog):
    def __init__(self, parent=None, *_):
        super().__init__(parent)
        self._label, self._mode, self._field = QLabel(), 0, None
        box = QVBoxLayout(self)
        box.addWidget(self._label)
        self._spot = box
        self._buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        self._buttons.accepted.connect(self.accept)
        self._buttons.rejected.connect(self.reject)
        box.addWidget(self._buttons)
        self._use(QLineEdit())

    def _hint_size(self):
        return 320, 0

    def _use(self, field):
        if self._field is not None:
            self._spot.removeWidget(self._field)
        self._field = field
        self._spot.insertWidget(1, field)
        return field

    def setLabelText(self, t):
        self._label.setText(t)

    def setTextValue(self, t):
        self._field.setText(t)

    def textValue(self):
        return self._field.text() if isinstance(self._field, QLineEdit) else self._field.currentText()

    def setInputMode(self, m):
        if int(m):
            self._use(QSpinBox() if int(m) == 1 else QDoubleSpinBox())

    def setTextEchoMode(self, m):
        self._field.setEchoMode(m)

    def setComboBoxItems(self, items):
        self._use(QComboBox()).addItems(items)

    @classmethod
    def _ask(cls, parent, title, label, field):
        d = cls(parent)
        d.setWindowTitle(title)
        d.setLabelText(label)
        d._use(field)
        return bool(d.exec())

    @staticmethod
    def getText(parent, title, label, echo=0, text='', *_, **kw):
        f = QLineEdit(kw.get('text', text))
        f.setEchoMode(kw.get('echo', echo))
        ok = QInputDialog._ask(parent, title, label, f)
        return f.text() if ok else '', ok

    @staticmethod
    def getMultiLineText(parent, title, label, text='', *_, **kw):
        f = QPlainTextEdit()
        f.setPlainText(text)
        ok = QInputDialog._ask(parent, title, label, f)
        return f.toPlainText() if ok else '', ok

    @staticmethod
    def getInt(parent, title, label, value=0, min=-2147483647, max=2147483647, step=1, *_):
        f = QSpinBox()
        f.setRange(min, max)
        f.setSingleStep(step)
        f.setValue(value)
        ok = QInputDialog._ask(parent, title, label, f)
        return f.value() if ok else value, ok

    @staticmethod
    def getDouble(parent, title, label, value=0, min=-2147483647, max=2147483647, decimals=1, *_):
        f = QDoubleSpinBox()
        f.setDecimals(decimals)
        f.setRange(min, max)
        f.setValue(value)
        ok = QInputDialog._ask(parent, title, label, f)
        return f.value() if ok else value, ok

    @staticmethod
    def getItem(parent, title, label, items, current=0, editable=True, *_):
        f = QComboBox()
        f.addItems([str(i) for i in items])
        f.setCurrentIndex(current)
        f.setEditable(editable)
        ok = QInputDialog._ask(parent, title, label, f)
        return f.currentText() if ok else '', ok


scoped(QInputDialog, 'InputMode', TextInput=0, IntInput=1, DoubleInput=2)


class QFileDialog(QDialog):
    """Opening asks the page for a file and copies it into the page's own file system; saving hands the file over once
    the plugin has written it."""

    fileSelected, filesSelected = pyqtSignal(str), pyqtSignal(list)
    folder = '/home/qgis'

    def __init__(self, parent=None, caption='', directory='', filter=''):
        super().__init__(parent)
        self._cap, self._dir, self._filter, self._files = caption, directory, filter, []
        self._mode, self._saving, self._suffix, self._name = 0, False, '', ''

    def setFileMode(self, m):
        self._mode = int(m)

    def setAcceptMode(self, m):
        self._saving = int(m) == 1

    def setNameFilter(self, f):
        self._filter = f

    def setNameFilters(self, f):
        self._filter = ';;'.join(f)

    def setDirectory(self, d):
        self._dir = getattr(d, '_path', d)

    def directory(self):
        from .QtCore import QDir

        return QDir(self._dir or self.folder)

    def setDefaultSuffix(self, s):
        self._suffix = s

    def selectFile(self, f):
        self._name = f

    def setOption(self, *_):
        pass

    setOptions = setLabelText = setViewMode = setMimeTypeFilters = setHistory = selectNameFilter = setSidebarUrls = setOption

    def selectedNameFilter(self):
        return self._filter.split(';;')[0]

    def selectedFiles(self):
        return self._files

    def exec(self):
        if self._mode in (2, 4):
            found = [QFileDialog.getExistingDirectory(None, self._cap, self._dir)]
        elif self._saving:
            found = [QFileDialog.getSaveFileName(None, self._cap, self._name or self._dir, self._filter)[0]]
        else:
            found = QFileDialog._pick(self._cap, self._filter, self._mode == 3)
        self._files = [f for f in found if f]
        self._result = int(bool(self._files))
        if self._files:
            self.fileSelected.emit(self._files[0])
            self.filesSelected.emit(self._files)
        return self._result

    exec_ = exec

    @staticmethod
    def _pick(title, filter, several):
        if _host.bridge is None:
            return []
        exts = sorted(set(re.findall(r'\*(\.[A-Za-z0-9_.]+)', filter or '')))
        found = _host.wait_for(_host.bridge.openFiles(title or 'Open', ','.join(exts), several))
        return list(found.to_py())

    @staticmethod
    def _first(filter):
        return (filter or '').split(';;')[0]

    @staticmethod
    def getOpenFileName(parent=None, caption='', directory='', filter='', *_, **kw):
        filter = kw.get('filter', filter)
        found = QFileDialog._pick(caption, filter, False)
        return (found[0] if found else ''), QFileDialog._first(filter)

    @staticmethod
    def getOpenFileNames(parent=None, caption='', directory='', filter='', *_, **kw):
        filter = kw.get('filter', filter)
        return QFileDialog._pick(caption, filter, True), QFileDialog._first(filter)

    @staticmethod
    def getSaveFileName(parent=None, caption='', directory='', filter='', *_, **kw):
        filter = kw.get('filter', filter)
        ext = next(iter(re.findall(r'\*(\.[A-Za-z0-9_.]+)', filter or '')), '')
        start = os.path.basename(str(directory or '')) or 'output'
        name, ok = QInputDialog.getText(None, caption or 'Save As', 'File name:', 0, start if '.' in start else start + ext)
        name = re.sub(r'[\\/:*?"<>|]+', '_', name.strip())
        if not ok or not name:
            return '', ''
        name = name if '.' in name else name + ext
        os.makedirs(QFileDialog.folder, exist_ok=True)
        path = f'{QFileDialog.folder}/{name}'
        if _host.bridge is not None:
            _host.bridge.expectFile(path)
        chosen = next((f for f in (filter or '').split(';;') if os.path.splitext(name)[1] and f'*{os.path.splitext(name)[1]}' in f),
                      QFileDialog._first(filter))
        return path, chosen

    @staticmethod
    def getExistingDirectory(parent=None, caption='', directory='', *_, **kw):
        path = f'{QFileDialog.folder}/output'
        os.makedirs(path, exist_ok=True)
        if _host.bridge is not None:
            _host.bridge.expectFile(path)
        return path


scoped(QFileDialog, 'FileMode', _='AnyFile ExistingFile Directory ExistingFiles DirectoryOnly')
scoped(QFileDialog, 'AcceptMode', AcceptOpen=0, AcceptSave=1)
scoped(QFileDialog, 'Option', flag=True, ShowDirsOnly=1, DontResolveSymlinks=2, DontConfirmOverwrite=4, DontUseNativeDialog=16,
       ReadOnly=32, HideNameFilterDetails=64)
QFileDialog.Options = QFileDialog.Option


class QProgressDialog(QDialog):
    canceled = pyqtSignal()

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._words, self._bar, self._stop = QLabel(), QProgressBar(), QPushButton('Cancel')
        box = QVBoxLayout(self)
        for w in (self._words, self._bar):
            box.addWidget(w)
        box.addWidget(self._stop, 0, Qt.AlignRight)
        self._stop.clicked.connect(self.cancel)
        self._was, self._close, self._reset = False, True, True
        texts, nums = [v for v in a if isinstance(v, str)], [v for v in a if type(v) is int]
        self._words.setText(texts[0] if texts else '')
        if len(texts) > 1:
            self._stop.setText(texts[1])
        elif len(a) > 1 and a[1] is None:
            self._stop.hide()
        self._bar.setRange(*(nums[:2] if len(nums) >= 2 else (0, 100)))

    def _hint_size(self):
        return 360, 0

    def setValue(self, v):
        if self._was:
            return
        if not self.isVisible() and v < self._bar.maximum():
            self.show()
        self._bar.setValue(v)
        if v >= self._bar.maximum() > 0 and self._reset:
            self.reset()
        _host.breathe()

    def value(self):
        return self._bar.value()

    def reset(self):
        self._was = False
        if self._close:
            self.hide()

    def cancel(self):
        self._was = True
        self.hide()
        self.canceled.emit()

    reject = cancel

    def wasCanceled(self):
        _host.breathe()
        return self._was

    def setLabelText(self, t):
        self._words.setText(t)

    def labelText(self):
        return self._words.text()

    def setCancelButtonText(self, t):
        self._stop.setText(t) if t else self._stop.hide()

    def setCancelButton(self, b):
        if b is None:
            self._stop.hide()

    def setBar(self, bar):
        self.layout().replaceWidget(self._bar, bar)
        self._bar = bar

    def setRange(self, a, b):
        self._bar.setRange(a, b)

    def setMinimum(self, v):
        self._bar.setMinimum(v)

    def setMaximum(self, v):
        self._bar.setMaximum(v)

    def maximum(self):
        return self._bar.maximum()

    def setAutoClose(self, on):
        self._close = on

    def setAutoReset(self, on):
        self._reset = on

    def setMinimumDuration(self, *_):
        pass


class QColorDialog(QDialog):
    colorSelected, currentColorChanged = pyqtSignal(object), pyqtSignal(object)

    @staticmethod
    def getColor(initial=None, parent=None, title='', *_, **kw):
        d = QDialog(parent if isinstance(parent, QWidget) else None)
        d.setWindowTitle(title or 'Select Color')
        box, field = QVBoxLayout(d), QWidget()
        field.el.append(pick := _dom.make('input', 'qt-colour', type='color'))
        pick.value = QColor(initial).name() if initial is not None else '#ffffff'
        box.addWidget(field)
        buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        buttons.accepted.connect(d.accept)
        buttons.rejected.connect(d.reject)
        box.addWidget(buttons)
        return QColor(pick.value) if d.exec() else QColor()


scoped(QColorDialog, 'ColorDialogOption', flag=True, ShowAlphaChannel=1, NoButtons=2, DontUseNativeDialog=4)


class QDockWidget(QWidget):
    visibilityChanged, topLevelChanged = pyqtSignal(bool), pyqtSignal(bool)
    dockLocationChanged, featuresChanged = pyqtSignal(object), pyqtSignal(object)
    _class, _hint = 'qt-widget qt-dock', (5, 7)

    def __init__(self, *a, **kw):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._title = next((v for v in a if isinstance(v, str)), '')
        self._dock = self._inner = None
        self._area = Qt.RightDockWidgetArea
        self._toggle = None

    def _attach(self, parent):
        """The page places a dock when `iface.addDockWidget` is called."""

    def setWidget(self, w):
        self._inner = w
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        w.el.className += ' qt-fill'
        self.el.replaceChildren(w.el)

    def widget(self):
        return self._inner

    def _place(self, area):
        self._area, self._in_layout = area, True
        if self._dock is None and _dom.real():
            from pyodide.ffi import create_proxy

            window = self._parent
            within = window._dock_side(int(area)) if isinstance(window, QMainWindow) and not window._in_layout else None
            self._dock = _host.bridge.addDock(self.el, self._title, int(area), create_proxy(lambda: self.close()), within)
        self._dock = self._dock or True
        self.show()

    def _unplace(self):
        if self._dock is not None:
            if _dom.real():
                self._dock.remove()
            self._dock = None
            self._hidden = True

    def setVisible(self, on):
        was = self.isVisible()
        self._hidden = not on
        if self._dock is None and on and self._parent is None:
            self._place(self._area)
        elif self._dock is not None and _dom.real():
            self._dock.show(bool(on))
        if on:
            self._first_show()
        if bool(on) != was:
            (self.showEvent if on else self.hideEvent)(QShowEvent() if on else QHideEvent())
            self.visibilityChanged.emit(bool(on))
            if self._toggle:
                self._toggle.setChecked(bool(on))

    def isVisible(self):
        return self._dock is not None and not self._hidden and not self._gone

    def setWindowTitle(self, t):
        super().setWindowTitle(t)
        if self._dock is not None and _dom.real():
            self._dock.title(self._title)

    def raise_(self):
        if self._dock is not None and _dom.real():
            self._dock.show(True)

    activateWindow = raise_

    def toggleViewAction(self):
        if self._toggle is None:
            self._toggle = QAction(self._title, self)
            self._toggle.setCheckable(True)
            self._toggle.setChecked(self.isVisible())
            self._toggle.toggled.connect(lambda on: self.setVisible(on) if on != self.isVisible() else None)
        return self._toggle

    def setFloating(self, *_):
        pass

    setFeatures = setAllowedAreas = setTitleBarWidget = setFloating

    def features(self):
        return QDockWidget.DockWidgetClosable

    def isFloating(self):
        return False

    def _destroy(self):
        self._unplace()
        super()._destroy()

    def _settle(self):
        if self._inner is not None:
            self._inner._settle()


scoped(QDockWidget, 'DockWidgetFeature', flag=True, NoDockWidgetFeatures=0, DockWidgetClosable=1, DockWidgetMovable=2,
       DockWidgetFloatable=4, DockWidgetVerticalTitleBar=8, AllDockWidgetFeatures=7)
QDockWidget.DockWidgetFeatures = QDockWidget.DockWidgetFeature


class QStatusBar(QWidget):
    messageChanged = pyqtSignal(str)
    _class, _hint = 'qt-widget qt-statusbar', (7, 0)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._words = _dom.make('span')
        self.el.append(self._words)

    def showMessage(self, text, ms=0):
        self._words.textContent = text
        if ms:
            _host.later(ms, self.clearMessage)

    def clearMessage(self):
        self._words.textContent = ''

    def currentMessage(self):
        return self._words.textContent

    def addWidget(self, w, *_):
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        self.el.append(w.el)

    addPermanentWidget = addWidget

    def removeWidget(self, w):
        w.el.remove()

    def setSizeGripEnabled(self, *_):
        pass


class QMainWindow(QWidget):
    iconSizeChanged = pyqtSignal(object)
    _class = 'qt-widget qt-mainwindow'
    _window_by_default = True

    def __init__(self, parent=None, flags=None):
        super().__init__(parent, flags)
        self._bars, self._middle, self._status = _dom.make('div', 'qt-bars'), None, None
        self._room, self._sides = _dom.make('div', 'qt-room'), {}
        self.el.append(self._bars, self._room)
        self._menubar = None

    def setCentralWidget(self, w):
        if self._middle is not None:
            self._middle.el.remove()
        self._middle = w
        QObject.setParent(w, self)
        w._in_layout = True
        w._embed()
        w.el.className += ' qt-fill'
        self._room.append(w.el)

    def _dock_side(self, area):
        """Where this window's own docks go. QGIS's window leaves that to the page."""
        if area not in self._sides:
            self._sides[area] = _dom.make('div', f'qt-side qt-side-{area}')
            self._room.append(self._sides[area])
        return self._sides[area]

    def centralWidget(self):
        return self._middle

    def menuBar(self):
        if self._menubar is None:
            self.setMenuBar(QMenuBar(self))
        return self._menubar

    def setMenuBar(self, b):
        self._menubar = b
        b._in_layout = True
        b._embed()
        _dom.style(b.el, width='', height='')
        self._bars.prepend(b.el)

    def addToolBar(self, *a):
        bar = next((v for v in a if isinstance(v, QToolBar)), None) or QToolBar(next(v for v in a if isinstance(v, str)), self)
        QObject.setParent(bar, self)
        bar._embed()
        _dom.style(bar.el, width='', height='')
        self._bars.append(bar.el)
        return bar

    def removeToolBar(self, b):
        b.el.remove()

    def statusBar(self):
        if self._status is None:
            self.setStatusBar(QStatusBar(self))
        return self._status

    def setStatusBar(self, b):
        self._status = b
        b._embed()
        _dom.style(b.el, width='', height='')
        self.el.append(b.el)

    def addDockWidget(self, area, dock, *_):
        QObject.setParent(dock, self)
        dock._place(area)

    def removeDockWidget(self, dock):
        dock._unplace()

    def tabifyDockWidget(self, a, b):
        pass

    def dockWidgetArea(self, dock):
        return dock._area

    def setDockNestingEnabled(self, *_):
        pass

    setDockOptions = setCorner = setIconSize = setTabPosition = setUnifiedTitleAndToolBarOnMac = setDockNestingEnabled

    def saveState(self, *_):
        from .QtCore import QByteArray

        return QByteArray(b'state')

    def restoreState(self, *_):
        return True

    def _settle(self):
        if self._middle is not None:
            self._middle._settle()


# Lists, tables and trees


class QStyledItemDelegate(QObject):
    """Cells are drawn by the page; editors a delegate makes are used when a cell is edited."""

    closeEditor, commitData = pyqtSignal(object), pyqtSignal(object)

    def createEditor(self, parent, option, index):
        return None

    def setEditorData(self, editor, index):
        pass

    def setModelData(self, editor, model, index):
        pass

    def updateEditorGeometry(self, *_):
        pass

    def displayText(self, value, locale):
        return _cell_text(value)

    def paint(self, *_):
        pass

    def sizeHint(self, *_):
        return QSize()

    def initStyleOption(self, *_):
        pass


QItemDelegate = QAbstractItemDelegate = QStyledItemDelegate


class QStyleOptionViewItem:
    pass


def _cell_text(v):
    if v == None:  # noqa: E711 (NULL equals None)
        return '' if v is None else 'NULL'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, float):
        return f'{v:.6g}' if abs(v) >= 1e6 or v and abs(v) < 1e-4 else repr(round(v, 6)).removesuffix('.0')
    return v.toString() if hasattr(type(v), 'toString') else str(v)


class QHeaderView(QWidget):
    sectionClicked, sectionDoubleClicked = pyqtSignal(int), pyqtSignal(int)
    sectionResized, sectionMoved = pyqtSignal(int, int, int), pyqtSignal(int, int, int)
    sortIndicatorChanged = pyqtSignal(int, object)
    geometriesChanged, sectionCountChanged = pyqtSignal(), pyqtSignal(int, int)
    sectionPressed, sectionEntered, sectionHandleDoubleClicked = pyqtSignal(int), pyqtSignal(int), pyqtSignal(int)

    def __init__(self, way=Qt.Horizontal, parent=None):
        super().__init__(None)
        self._way, self._modes, self._last, self._sort, self._view = way, {}, False, (-1, Qt.AscendingOrder), None

    def _redo(self):
        if self._view:
            self._view._stale()

    def setSectionResizeMode(self, *a):
        self._modes[a[0] if len(a) == 2 else None] = a[-1]
        self._redo()

    setResizeMode = setSectionResizeMode

    def setStretchLastSection(self, on):
        self._last = on
        self._redo()

    def setVisible(self, on):
        self._hidden = not on
        self._redo()

    def isVisible(self):
        return not self._hidden

    def isHidden(self):
        return bool(self._hidden)

    def setDefaultSectionSize(self, *_):
        pass

    setMinimumSectionSize = setMaximumSectionSize = setHighlightSections = setSectionsMovable = setDefaultAlignment = setDefaultSectionSize
    setSectionsClickable = setCascadingSectionResizes = setSortIndicatorShown = setMovable = setClickable = setDefaultSectionSize
    resizeSections = setOffsetToSectionPosition = setDefaultSectionSize

    def resizeSection(self, i, w):
        self._view.setColumnWidth(i, w)

    def sectionSize(self, i):
        return self._view.columnWidth(i) if self._way == Qt.Horizontal else 24

    def length(self):
        return self.count() * 24

    def defaultSectionSize(self):
        return 24

    def setSortIndicator(self, c, order):
        self._sort = (c, order)
        self._redo()

    def sortIndicatorSection(self):
        return self._sort[0]

    def sortIndicatorOrder(self):
        return self._sort[1]

    def count(self):
        m = self._view._model
        return (m.columnCount if self._way == Qt.Horizontal else m.rowCount)(QModelIndex()) if m else 0

    def logicalIndex(self, i):
        return i

    visualIndex = logicalIndex

    def logicalIndexAt(self, *a):
        return self._view._last_head

    def hideSection(self, i):
        self._view.setColumnHidden(i, True)

    def showSection(self, i):
        self._view.setColumnHidden(i, False)

    def setSectionHidden(self, i, on):
        self._view.setColumnHidden(i, on)

    def isSectionHidden(self, i):
        return i in self._view._hidden_cols

    def saveState(self):
        from .QtCore import QByteArray

        return QByteArray(b'')

    def restoreState(self, *_):
        return False


scoped(QHeaderView, 'ResizeMode', _='Interactive Stretch Fixed ResizeToContents')
QHeaderView.Custom = QHeaderView.Fixed


class QAbstractItemView(QFrame):
    """Draws a model as an HTML table: the first rows at once, the rest as they are scrolled to."""

    clicked, doubleClicked, activated, pressed, entered = (pyqtSignal(object) for _ in range(5))
    _class, _hint = 'qt-widget qt-items', (7, 7)
    _head, _side, _tree, _all_columns = True, True, False, True
    CHUNK = 200

    def __init__(self, parent=None, **kw):
        self._model = self._sel = None
        self._mode, self._by, self._edits = 3, 0, 2 | 8
        self._hidden_cols, self._hidden_rows, self._widths, self._spans, self._widgets = set(), set(), {}, {}, {}
        self._sorting, self._anchor, self._last_head, self._delegates, self._open = False, None, -1, {}, set()
        self._heads = {Qt.Horizontal: QHeaderView(Qt.Horizontal), Qt.Vertical: QHeaderView(Qt.Vertical)}
        for h in self._heads.values():
            h._view = self
        self._heads[Qt.Horizontal]._hidden = not self._head
        self._heads[Qt.Vertical]._hidden = not self._side
        self._due, self._rows, self._shown = False, [], 0
        self._drags, self._within, self._drop_act = False, False, Qt.IgnoreAction
        super().__init__(parent)
        self._table = _dom.make('table', '', role='treegrid' if self._tree else 'grid')
        self._thead, self._tbody = _dom.make('thead'), _dom.make('tbody')
        self._table.append(self._thead, self._tbody)
        self.el.append(self._table)
        self.el.setAttribute('tabindex', '0')
        _dom.listen(self.el, 'scroll', lambda e: self._more())
        _dom.listen(self.el, 'keydown', self._move, first=self._move_first)
        _dom.listen(self.el, 'dragstart', first=self._drag_start)
        for k, v in kw.items():
            getattr(self, f'set{k[0].upper()}{k[1:]}')(v)

    # The model

    def setModel(self, m):
        self._model = m
        if m is None:
            return self._stale()
        for s in (m.modelReset, m.layoutChanged, m.rowsInserted, m.rowsRemoved, m.dataChanged, m.columnsInserted,
                  m.columnsRemoved, m.headerDataChanged):
            s.connect(self._stale)
        m.modelReset.connect(lambda: self._sel._choose([]) if self._sel._sel else None)
        self._watch(QItemSelectionModel(m, self))
        self._stale()

    def model(self):
        return self._model

    def _watch(self, s):
        self._sel = s
        s.selectionChanged.connect(lambda a, b: (self._mark(), self.selectionChanged(a, b)))
        s.currentChanged.connect(lambda a, b: (self._mark(), self.currentChanged(a, b)))

    def selectionChanged(self, new, old):
        pass

    def currentChanged(self, new, old):
        pass

    def setSelectionModel(self, s):
        self._watch(s)

    def selectionModel(self):
        return self._sel

    # Drawing

    def _stale(self, *_):
        if not self._due:
            self._due = True
            _host.later(0, self._draw)

    def _columns(self):
        n = self._model.columnCount(QModelIndex()) if self._model else 0
        return [c for c in range(n if self._all_columns else min(n, 1)) if c not in self._hidden_cols]

    def _flat(self):
        """The rows to show: (first cell's index, depth, has children)."""
        m, out = self._model, []

        def walk(parent, depth):
            for r in range(m.rowCount(parent)):
                i = m.index(r, 0, parent)
                if self._key(i) in self._hidden_rows:
                    continue
                kids = self._tree and m.rowCount(i) > 0
                out.append((i, depth, kids))
                if kids and self._key(i) in self._open:
                    walk(i, depth + 1)

        if m is not None:
            walk(QModelIndex(), 0)
        return out

    def _key(self, i):
        inner = i.internalPointer()
        return id(inner) if inner is not None else i.row()

    def _draw(self):
        self._due = False
        if self._gone:
            return
        top = self.el.scrollTop
        self._rows, self._shown = self._flat(), 0
        self._thead.replaceChildren()
        self._tbody.replaceChildren()
        columns, head, side = self._columns(), self._heads[Qt.Horizontal], self._heads[Qt.Vertical]
        if self._model is not None and not head._hidden:
            row = _dom.make('tr')
            if not side._hidden:
                row.append(_dom.make('th', 'qt-corner'))
            for c in columns:
                th = _dom.make('th', '', _cell_text(self._model.headerData(c, Qt.Horizontal, Qt.DisplayRole)), scope='col')
                tip = self._model.headerData(c, Qt.Horizontal, Qt.ToolTipRole)
                if tip:
                    th.title = str(tip)
                if self._sorting and head._sort[0] == c:
                    th.setAttribute('aria-sort', 'descending' if head._sort[1] == Qt.DescendingOrder else 'ascending')
                _dom.listen(th, 'click', lambda e, c=c: self._head_clicked(c))
                self._size_column(th, c, columns)
                row.append(th)
            self._thead.append(row)
        self._more(max(self.CHUNK, 0))
        while _dom.real() and self._shown < len(self._rows) and self.el.scrollHeight < top + self.el.clientHeight:
            self._more(self.CHUNK)
        self.el.scrollTop = top
        self._mark()

    def _size_column(self, th, c, columns):
        head = self._heads[Qt.Horizontal]
        mode = int(head._modes.get(c, head._modes.get(None, 0)))
        if mode == 1 or head._last and c == columns[-1]:
            _dom.style(th, width='100%' if mode != 1 else f'{100 / len(columns):.0f}%')
        elif c in self._widths:
            _dom.style(th, width=f'{self._widths[c]}px', min_width=f'{self._widths[c]}px')

    def _more(self, count=None):
        """Adds rows when the end of what is drawn comes near."""
        if count is None:
            if self._shown >= len(self._rows) or self.el.scrollTop + self.el.clientHeight * 2 < self.el.scrollHeight:
                return
            count = self.CHUNK
        side, columns = self._heads[Qt.Vertical], self._columns()
        stop = min(self._shown + count, len(self._rows))
        for n in range(self._shown, stop):
            first, depth, kids = self._rows[n]
            row = _dom.make('tr')
            if not side._hidden:
                row.append(_dom.make('th', '', _cell_text(self._model.headerData(first.row(), Qt.Vertical, Qt.DisplayRole)),
                                     scope='row'))
            skip = 0
            for c in columns:
                if skip:
                    skip -= 1
                    continue
                i = first if c == 0 else self._model.index(first.row(), c, first.parent() if self._tree else QModelIndex())
                td = self._cell(i, n)
                span = self._spans.get((first.row(), c)) if not self._tree else None
                if span:
                    td.colSpan, td.rowSpan = span[1], span[0]
                    skip = span[1] - 1
                if self._tree and c == columns[0]:
                    self._branch(td, first, depth, kids)
                row.append(td)
            self._tbody.append(row)
        self._shown = stop
        self._mark()

    def _cell(self, i, n):
        td = _dom.make('td', role='gridcell')
        m = self._model
        w = self._widgets.get((self._key(i) if self._tree else i.row(), i.column()))
        if w is not None:
            td.append(w.el)
            w._first_show() if self._shown_once else None
            td.className = 'qt-has-widget'
            return td
        flags = int(m.flags(i))
        check = m.data(i, Qt.CheckStateRole)
        if check is not None and flags & Qt.ItemIsUserCheckable:
            box = _dom.make('input', type='checkbox')
            box.checked, box.indeterminate, box.disabled = int(check) == 2, int(check) == 1, not flags & 32
            _dom.listen(box, 'click', first=_dom.stop)
            _dom.listen(box, 'change', lambda e: m.setData(i, Qt.Checked if box.checked else Qt.Unchecked, Qt.CheckStateRole))
            td.append(box)
        icon = m.data(i, Qt.DecorationRole)
        if isinstance(icon, QIcon) and not icon.isNull():
            td.append(_picture(icon.url()))
        elif isinstance(icon, QColor):
            chip = _dom.make('i', 'qt-chip')
            _dom.style(chip, background=icon.css())
            td.append(chip)
        value = m.data(i, Qt.DisplayRole)
        delegate = self._delegates.get(i.column()) or self._delegates.get(None)
        text = delegate.displayText(value, None) if delegate and type(delegate).displayText is not (
            QStyledItemDelegate.displayText) else _cell_text(value)
        td.append(_dom.make('span', '', text))
        align = m.data(i, Qt.TextAlignmentRole)
        if align is None and isinstance(value, (int, float)) and not isinstance(value, bool):
            align = 2
        if align:
            _dom.style(td, text_align='right' if int(align) & 2 else 'center' if int(align) & 4 else 'left')
        for role, name in ((Qt.BackgroundRole, 'background'), (Qt.ForegroundRole, 'color')):
            v = m.data(i, role)
            if v is not None and not (isinstance(v, QBrush) and v.style() == Qt.NoBrush):
                _dom.style(td, **{name: (v.color() if isinstance(v, QBrush) else QColor(v)).css()})
        font = m.data(i, Qt.FontRole)
        if isinstance(font, QFont):
            _dom.style(td, font=font.css())
        tip = m.data(i, Qt.ToolTipRole)
        if tip:
            td.title = re.sub(r'<[^>]+>', '', str(tip))
        if not flags & 32:
            td.setAttribute('aria-disabled', 'true')
        if self._drags and flags & 4:
            td.draggable = True
        _dom.listen(td, 'pointerdown', lambda e: self._press(i, n, e))
        _dom.listen(td, 'click', lambda e: self._clicked(i))
        _dom.listen(td, 'dblclick', lambda e: self._twice(i, td))
        return td

    def _branch(self, td, i, depth, kids):
        is_open = self._key(i) in self._open
        b = _dom.make('button', 'qt-branch', ('▾' if is_open else '▸') if kids else '', type='button', tabindex='-1')
        b.setAttribute('aria-label', 'Collapse' if is_open else 'Expand')
        _dom.style(b, margin_left=f'{depth * 16}px')
        if kids:
            _dom.listen(b, 'click', lambda e: self.setExpanded(i, not is_open), first=_dom.stop)
        td.insertBefore(b, td.childNodes[0]) if len(td.childNodes) else td.append(b)

    def _mark(self):
        """Shows the selection on what is drawn."""
        chosen = {(self._key(i) if self._tree else i.row(), i.column()) for i in self._sel._sel} if self._sel else set()
        columns, rows = self._columns(), list(self._tbody.childNodes)
        lead = 0 if self._heads[Qt.Vertical]._hidden else 1
        for n, row in enumerate(rows):
            first = self._rows[n][0]
            k = self._key(first) if self._tree else first.row()
            on = [(self._key(self._model.index(first.row(), c, first.parent())) if self._tree and c else k, c) in chosen
                  for c in columns] if chosen else [False] * len(columns)
            row.setAttribute('aria-selected', 'true' if on and all(on) else 'false')
            for td, yes in zip(list(row.childNodes)[lead:], on):
                td.setAttribute('aria-selected', 'true' if yes else 'false')

    # Clicking and choosing

    def _whole(self, i):
        if self._by == 1:
            return [i.sibling(i.row(), c) for c in range(self._model.columnCount(QModelIndex()))]
        if self._by == 2:
            return [i.sibling(r, i.column()) for r in range(self._model.rowCount(QModelIndex()))]
        return [i]

    def _press(self, i, n, e=None):
        flags = int(self._model.flags(i))
        if e is not None and i in self._sel._sel and (e.button == 2 or self._drags and not (e.ctrlKey or e.metaKey or e.shiftKey)):
            return
        self.pressed.emit(i)
        if self._mode == 0 or not flags & 1 or not flags & 32:
            self._sel._choose([] if self._mode else self._sel._sel, i)
            return
        ctrl, shift = bool(e and (e.ctrlKey or e.metaKey)), bool(e and e.shiftKey)
        whole = self._whole(i)
        if self._mode == 2 or self._mode == 3 and ctrl:
            was = i in self._sel._sel
            now = [x for x in self._sel._sel if x not in whole] if was else self._sel._sel + whole
        elif self._mode in (3, 4) and shift and self._anchor is not None:
            a, b = sorted((self._anchor, n))
            now = [x for k in range(a, b + 1) for x in self._whole(self._rows[k][0].sibling(self._rows[k][0].row(), i.column()))]
        else:
            now = whole
        if not shift:
            self._anchor = n
        self._sel._choose(now, i)

    def _clicked(self, i):
        self.clicked.emit(i)

    def _twice(self, i, td):
        self.doubleClicked.emit(i)
        self.activated.emit(i)
        if self._tree and self._model.rowCount(i.sibling(i.row(), 0)):
            self.setExpanded(i.sibling(i.row(), 0), self._key(i.sibling(i.row(), 0)) not in self._open)
        elif self._edits & 2:
            self._edit(i, td)

    def _edit(self, i, td):
        m = self._model
        if int(m.flags(i)) & 34 != 34:
            return
        delegate = self._delegates.get(i.column()) or self._delegates.get(None)
        editor = delegate.createEditor(self, QStyleOptionViewItem(), i) if delegate else None
        if editor is not None:
            editor.el.remove()
            delegate.setEditorData(editor, i)
            td.replaceChildren(editor.el)
            editor._in_layout = True
            editor.setFocus()

            def store(e):
                if not (e and e.relatedTarget and td.contains(e.relatedTarget)):
                    delegate.setModelData(editor, m, i)
                    self._stale()

            _dom.listen(editor.el, 'focusout', store)
            return
        value = m.data(i, Qt.EditRole)
        box = _dom.make('input', 'qt-field')
        box.value = '' if value == None else str(value)  # noqa: E711 (NULL equals None)
        td.replaceChildren(box)
        box.focus()
        box.select()
        done = [False]

        def finish(save):
            if done[0]:
                return
            done[0] = True
            if save and box.value != ('' if value == None else str(value)):  # noqa: E711
                new = box.value
                try:
                    new = type(value)(new) if isinstance(value, (int, float)) and not isinstance(value, bool) else new
                except ValueError:
                    pass
                m.setData(i, new, Qt.EditRole)
            self._stale()

        def key(e):
            if e.key in ('Enter', 'Escape'):
                finish(e.key == 'Enter')

        _dom.listen(box, 'keydown', key, first=_dom.stop)
        _dom.listen(box, 'blur', lambda e: finish(True))

    def edit(self, i, *_):
        for n, (first, _, _) in enumerate(self._rows[:self._shown]):
            if first.row() == i.row():
                lead = 0 if self._heads[Qt.Vertical]._hidden else 1
                self._edit(i, self._tbody.childNodes[n].childNodes[lead + self._columns().index(i.column())])

    def _move_first(self, e):
        if e:
            if e.key not in ('ArrowDown', 'ArrowUp') or not self._rows or e.target.tagName in ('INPUT', 'SELECT', 'TEXTAREA'):
                return True
            e.preventDefault()

    def _move(self, e):
        step = {'ArrowDown': 1, 'ArrowUp': -1}.get(e.key) if e else None
        if step is None:
            return
        now = self._sel._cur
        at = next((n for n, (i, _, _) in enumerate(self._rows) if now.isValid() and self._key(i) == self._key(
            now.sibling(now.row(), 0) if self._tree else now) and i.row() == now.row()), -1 if step > 0 else 0)
        n = min(max(at + step, 0), len(self._rows) - 1)
        first = self._rows[n][0]
        column = now.column() if now.isValid() else (self._columns() or [0])[0]
        self._press(first.sibling(first.row(), column) if column else first, n)
        self._reach(n)

    def _reach(self, n):
        while n >= self._shown and self._shown < len(self._rows):
            self._more(self.CHUNK)
        if n < len(self._tbody.childNodes) and _dom.real():
            _host.bridge.reveal(self._tbody.childNodes[n])

    def _head_clicked(self, c):
        self._last_head = c
        self._heads[Qt.Horizontal].sectionClicked.emit(c)
        if self._sorting:
            was, order = self._heads[Qt.Horizontal]._sort
            self.sortByColumn(c, Qt.DescendingOrder if was == c and order == Qt.AscendingOrder else Qt.AscendingOrder)
        elif self._mode and self._by != 1 and not self._tree and self._model:
            self._sel._choose([self._model.index(r, c, QModelIndex()) for r in range(self._model.rowCount(QModelIndex()))])

    def sortByColumn(self, c, order=None):
        order = order if order is not None else self._heads[Qt.Horizontal]._sort[1]
        self._heads[Qt.Horizontal]._sort = (c, order)
        self._model.sort(c, order)
        self._heads[Qt.Horizontal].sortIndicatorChanged.emit(c, order)
        self._stale()

    # Settings

    def setSortingEnabled(self, on):
        self._sorting = bool(on)

    def isSortingEnabled(self):
        return self._sorting

    def setSelectionMode(self, m):
        self._mode = int(m)

    def selectionMode(self):
        return QAbstractItemView.SelectionMode(self._mode)

    def setSelectionBehavior(self, b):
        self._by = int(b)

    def selectionBehavior(self):
        return QAbstractItemView.SelectionBehavior(self._by)

    def setEditTriggers(self, t):
        self._edits = int(t)

    def editTriggers(self):
        return QAbstractItemView.EditTrigger(self._edits)

    def setAlternatingRowColors(self, on):
        self.el.setAttribute('data-stripes', 'true' if on else 'false')

    def setShowGrid(self, on):
        self.el.setAttribute('data-grid', 'true' if on else 'false')

    def setItemDelegate(self, d):
        self._delegates[None] = d

    def setItemDelegateForColumn(self, c, d):
        self._delegates[c] = d

    def itemDelegateForColumn(self, c):
        return self._delegates.get(c)

    def itemDelegate(self, *_):
        return self._delegates.get(None)

    def setIconSize(self, size):
        self.__dict__['_icons'] = size

    def iconSize(self):
        return self.__dict__.get('_icons') or QSize(16, 16)

    def setDropIndicatorShown(self, *_):
        pass

    setDragDropOverwriteMode = setDropIndicatorShown

    # Dragging and dropping

    def setDragEnabled(self, on):
        if bool(on) != self._drags:
            self._drags = bool(on)
            self._stale()

    def dragEnabled(self):
        return self._drags

    def setDragDropMode(self, mode):
        mode = int(mode)
        self._within = mode == 4
        self.setDragEnabled(mode in (1, 3, 4))
        self.setAcceptDrops(mode in (2, 3, 4))

    def dragDropMode(self):
        drops = self.acceptDrops()
        return QAbstractItemView.DragDropMode(4 if self._within and self._drags and drops else self._drags + 2 * drops)

    def setDefaultDropAction(self, action):
        self._drop_act = action

    def defaultDropAction(self):
        return self._drop_act

    def startDrag(self, actions):
        """What the pointer picked up; None when the model gives nothing to drag."""
        m, cells = self._model, [i for i in self._sel._sel if int(self._model.flags(i)) & 4]
        mime = m.mimeData(cells) if cells else None
        if mime is None:
            return None
        act = self._drop_act if int(self._drop_act) & int(actions) else Qt.CopyAction if int(actions) & 1 else Qt.MoveAction
        return _Drag(self, mime, actions, act, cells)

    def _drag_start(self, e):
        _Drag.now = self.startDrag(self._model.supportedDragActions()) if self._drags and self._model else None
        if _Drag.now is None:
            e.preventDefault()

    def _dragged(self, drag, action):
        """What was dragged away with a move is taken out here, whole rows at a time."""
        if int(action) != 2 or drag.moved:
            return
        wide, rows = self._model.columnCount(QModelIndex()), {}
        for i in drag.cells:
            rows.setdefault((i.row(), self._key(i.parent()) if self._tree and i.parent().isValid() else None), []).append(i)
        for (r, _), cells in sorted(rows.items(), key=lambda kv: -kv[0][0]):
            if len(cells) >= wide:
                self._model.removeRows(r, 1, cells[0].parent() if self._tree else QModelIndex())
        self._sel._choose([])

    def _spot(self, pos, event=None):
        """Where a drop lands: (row, column, parent), before or after a row, on it, or at the end."""
        hit = event and _dom.real() and _host.bridge.cellAt(self._tbody, event)
        if not hit:
            return -1, -1, QModelIndex()
        n, share = int(hit[0]), hit[1]
        i = self._rows[n][0]
        onto = int(self._model.flags(i)) & 8 and not (self._within and not self._tree)
        if onto and 0.25 <= share <= 0.75:
            return -1, -1, i
        return i.row() + (share > 0.5), i.column(), i.parent() if self._tree else QModelIndex()

    def dragEnterEvent(self, event):
        if self._model is not None and (not self._within or event.source() is self) and self._model.canDropMimeData(
                event.mimeData(), Qt.MoveAction if self._within else event.dropAction(), -1, -1, QModelIndex()):
            event.accept()
        else:
            event.ignore()

    dragMoveEvent = dragEnterEvent

    def dropEvent(self, event):
        m, drag = self._model, _Drag.now
        if self._within and event.source() is not self:
            return event.ignore()
        action = Qt.MoveAction if self._within else event.dropAction()
        if m is None or not int(m.supportedDropActions()) & int(action):
            return event.ignore()
        row, column, parent = self._spot(event.pos(), event._raw)
        if drag is not None and drag.view is self and int(action) == 2 and isinstance(m, QStandardItemModel):
            drag.moved = self._shift(drag, row, parent)  # the same items, so a plugin's references stay good
            done = drag.moved
        else:
            done = m.dropMimeData(event.mimeData(), action, row, column, parent)
        if done:
            event.setDropAction(action)
            event.accept()
        else:
            event.ignore()

    def _shift(self, drag, row, parent):
        m = self._model
        items = [m.itemFromIndex(i) for i in drag.cells if i.column() == 0]
        into = m._node(parent)
        up = into
        while up is not None:
            if up in items:
                return False
            up = up._up
        row = len(into._kids) if row < 0 else row
        for item in items:
            home, r = item._up, item.row()
            cells = home.takeRow(r)
            row -= home is into and r < row
            into.insertRow(row, cells)
            row += 1
        self._sel._choose([i.index() for i in items])
        return True

    def dragLeaveEvent(self, event):
        pass
    setHorizontalScrollMode = setVerticalScrollMode = setAutoScroll = setTextElideMode = setWordWrap = setIconSize
    setHorizontalScrollBarPolicy = setVerticalScrollBarPolicy = setSizeAdjustPolicy = setTabKeyNavigation = setIconSize
    setCornerButtonEnabled = setGridStyle = setRowHeight = resizeRowsToContents = resizeRowToContents = setIconSize
    setUniformRowHeights = setRootIsDecorated = setAnimated = setItemsExpandable = setExpandsOnDoubleClick = setIconSize
    setAllColumnsShowFocus = setIndentation = setAutoExpandDelay = setAutoScrollMargin = setIconSize

    def viewport(self):
        return self

    def visualRect(self, i):
        return QRect(0, 0, 80, 22)

    def currentIndex(self):
        return self._sel._cur if self._sel else QModelIndex()

    def setCurrentIndex(self, i):
        self._sel._choose(self._whole(i) if self._mode and i.isValid() else [], i)
        n = next((n for n, (f, _, _) in enumerate(self._rows) if f.row() == i.row()), None)
        if n is not None:
            self._reach(n)

    def selectedIndexes(self):
        return self._sel.selectedIndexes() if self._sel else []

    def clearSelection(self):
        if self._sel:
            self._sel._choose([])

    def selectAll(self):
        if self._mode in (2, 3, 4):
            self._draw() if self._due else None
            self._sel._choose([f.sibling(f.row(), c) if c else f for f, _, _ in self._rows for c in range(
                self._model.columnCount(QModelIndex()))])

    def scrollTo(self, i, *_):
        self._draw() if self._due else None
        n = next((n for n, (f, _, _) in enumerate(self._rows) if f.row() == i.row()), None)
        if n is not None:
            self._reach(n)

    def scrollToTop(self):
        self.el.scrollTop = 0

    def scrollToBottom(self):
        self._draw() if self._due else None
        self._more(len(self._rows))
        self.el.scrollTop = self.el.scrollHeight

    def verticalScrollBar(self):
        return _ScrollOf(self.el)

    horizontalScrollBar = verticalScrollBar

    def indexAt(self, *_):
        return self.currentIndex()

    def setIndexWidget(self, i, w):
        self._place_widget(self._key(i) if self._tree else i.row(), i.column(), w)

    def _place_widget(self, r, c, w):
        if w is None:
            self._widgets.pop((r, c), None)
        else:
            QObject.setParent(w, self)
            w._in_layout = True
            w._embed()
            self._widgets[r, c] = w
        self._stale()

    def indexWidget(self, i):
        return self._widgets.get((self._key(i) if self._tree else i.row(), i.column()))

    # Columns and rows

    def horizontalHeader(self):
        return self._heads[Qt.Horizontal]

    def setHorizontalHeader(self, head):
        self._stale()  # the table keeps drawing its own headings

    setVerticalHeader = setHeader = setHorizontalHeader

    def verticalHeader(self):
        return self._heads[Qt.Vertical]

    def header(self):
        return self._heads[Qt.Horizontal]

    def setHeaderHidden(self, on):
        self._heads[Qt.Horizontal].setVisible(not on)

    def setColumnWidth(self, c, w):
        self._widths[c] = int(w)
        self._stale()

    def columnWidth(self, c):
        return self._widths.get(c, 100)

    def resizeColumnsToContents(self):
        self._widths.clear()
        self._stale()

    def resizeColumnToContents(self, c):
        self._widths.pop(c, None)
        self._stale()

    def setColumnHidden(self, c, on):
        (self._hidden_cols.add if on else self._hidden_cols.discard)(c)
        self._stale()

    def hideColumn(self, c):
        self.setColumnHidden(c, True)

    def showColumn(self, c):
        self.setColumnHidden(c, False)

    def isColumnHidden(self, c):
        return c in self._hidden_cols

    def setRowHidden(self, r, *a):
        m = self._model
        k = self._key(m.index(r, 0, a[0] if len(a) == 2 else QModelIndex()))
        (self._hidden_rows.add if a[-1] else self._hidden_rows.discard)(k)
        self._stale()

    def hideRow(self, r):
        self.setRowHidden(r, True)

    def showRow(self, r):
        self.setRowHidden(r, False)

    def isRowHidden(self, r, *a):
        return self._key(self._model.index(r, 0, a[0] if a else QModelIndex())) in self._hidden_rows

    def setSpan(self, r, c, rows, columns):
        self._spans[r, c] = rows, columns
        self._stale()

    def clearSpans(self):
        self._spans.clear()

    def selectRow(self, r):
        self._draw() if self._due else None
        i = self._model.index(r, 0, QModelIndex())
        self._sel._choose([i.sibling(r, c) for c in range(self._model.columnCount(QModelIndex()))], i)

    def selectColumn(self, c):
        self._sel._choose([self._model.index(r, c, QModelIndex()) for r in range(self._model.rowCount(QModelIndex()))])

    def rowHeight(self, *_):
        return 24

    def rowAt(self, *_):
        return self.currentIndex().row()

    def columnAt(self, *_):
        return self.currentIndex().column()

    def setExpanded(self, i, on):
        pass


scoped(QAbstractItemView, 'SelectionMode', _='NoSelection SingleSelection MultiSelection ExtendedSelection ContiguousSelection')
scoped(QAbstractItemView, 'SelectionBehavior', _='SelectItems SelectRows SelectColumns')
scoped(QAbstractItemView, 'EditTrigger', flag=True, NoEditTriggers=0, CurrentChanged=1, DoubleClicked=2, SelectedClicked=4,
       EditKeyPressed=8, AnyKeyPressed=16, AllEditTriggers=31)
scoped(QAbstractItemView, 'ScrollHint', _='EnsureVisible PositionAtTop PositionAtBottom PositionAtCenter')
scoped(QAbstractItemView, 'ScrollMode', ScrollPerItem=0, ScrollPerPixel=1)
scoped(QAbstractItemView, 'DragDropMode', _='NoDragDrop DragOnly DropOnly DragDrop InternalMove')


class QTableView(QAbstractItemView):
    pass


class QListView(QAbstractItemView):
    _head = _side = _all_columns = False

    def setSpacing(self, *_):
        pass

    setViewMode = setFlow = setResizeMode = setMovement = setGridSize = setWrapping = setModelColumn = setLayoutMode = setSpacing
    setUniformItemSizes = setBatchSize = setWordWrap = setSelectionRectVisible = setItemAlignment = setSpacing

    def sizeHintForRow(self, r):
        return 22 if 0 <= r < self.model().rowCount(QModelIndex()) else -1

    def sizeHintForColumn(self, c):
        return 120

    def setRowHidden(self, r, on):
        super().setRowHidden(r, on)


scoped(QListView, 'ViewMode', ListMode=0, IconMode=1)
scoped(QListView, 'Flow', LeftToRight=0, TopToBottom=1)
scoped(QListView, 'ResizeMode', Fixed=0, Adjust=1)
scoped(QListView, 'Movement', _='Static Free Snap')


class QTreeView(QAbstractItemView):
    expanded, collapsed = pyqtSignal(object), pyqtSignal(object)
    _side, _tree = False, True

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self._by = 1
        self._mode = 1

    def setExpanded(self, i, on):
        k = self._key(i)
        if (k in self._open) != bool(on):
            (self._open.add if on else self._open.discard)(k)
            self._stale()
            (self.expanded if on else self.collapsed).emit(i)

    def expand(self, i):
        self.setExpanded(i, True)

    def collapse(self, i):
        self.setExpanded(i, False)

    def isExpanded(self, i):
        return self._key(i) in self._open

    def expandAll(self):
        def walk(parent):
            for r in range(self._model.rowCount(parent)):
                i = self._model.index(r, 0, parent)
                if self._model.rowCount(i):
                    self._open.add(self._key(i))
                    walk(i)

        walk(QModelIndex())
        self._stale()

    def expandToDepth(self, *_):
        self.expandAll()

    def collapseAll(self):
        self._open.clear()
        self._stale()


# Views with their own items


class QTableWidgetItem(QStandardItem):
    Type, UserType = 0, 1000

    def __init__(self, *a):
        super().__init__(*[v for v in a if isinstance(v, (str, QIcon))])
        self._kind = next((v for v in a if type(v) is int), 0)
        self._view = None

    def type(self):
        return self._kind

    def data(self, role=0):
        return super().data(role)

    def setData(self, role, value):
        QStandardItem.setData(self, value, role)

    def setText(self, t):
        QStandardItem.setData(self, t, 0)

    def setIcon(self, i):
        QStandardItem.setData(self, i, 1)

    def setToolTip(self, t):
        QStandardItem.setData(self, t, 3)

    def setCheckState(self, s):
        self._flags |= Qt.ItemIsUserCheckable
        QStandardItem.setData(self, Qt.CheckState(int(s)), 10)

    def setFont(self, v):
        QStandardItem.setData(self, v, 6)

    def setForeground(self, v):
        QStandardItem.setData(self, QBrush(v), 9)

    setTextColor = setForeground

    def setBackground(self, v):
        QStandardItem.setData(self, QBrush(v), 8)

    setBackgroundColor = setBackground

    def background(self):
        return self._d.get(8) or QBrush()

    def foreground(self):
        return self._d.get(9) or QBrush()

    def setTextAlignment(self, v):
        QStandardItem.setData(self, v, 7)

    def setStatusTip(self, *_):
        pass

    setWhatsThis = setSizeHint = setStatusTip

    def tableWidget(self):
        m = self.model()
        return m._parent if m else None

    listWidget = tableWidget

    def isSelected(self):
        v = self.tableWidget()
        return bool(v and v._sel.isSelected(self.index()))

    def setSelected(self, on):
        v = self.tableWidget()
        if v:
            i = self.index()
            v._sel._choose([*v._sel._sel, i] if on else [x for x in v._sel._sel if x != i])

    def setHidden(self, on):
        self.tableWidget().setRowHidden(self.row(), on)

    def isHidden(self):
        return self.tableWidget().isRowHidden(self.row())

    def __lt__(self, o):
        a, b = self.data(0), o.data(0)
        try:
            return a < b
        except TypeError:
            return str(a) < str(b)

    def __eq__(self, o):
        return self is o

    __hash__ = object.__hash__


class _ItemModel(QStandardItemModel):
    _item = QTableWidgetItem

    def setData(self, index, value, role=Qt.EditRole):
        item = self.itemFromIndex(index)
        if item is None:
            item = self._item()
            self.setItem(index.row(), index.column(), item)
        QStandardItem.setData(item, value, role)
        return True

    def index(self, r, c, parent=None):
        i = super().index(r, c, parent)
        # A cell that only filled a gap in its row counts as empty
        if i.isValid() and type(i._i) is QStandardItem:
            i._i = None
        return i

    def itemFromIndex(self, index):
        item = super().itemFromIndex(index)
        return None if type(item) is QStandardItem else item

    def _node(self, index):
        return self._root if index is None or not index.isValid() else self.itemFromIndex(index) or QStandardItem()

    def data(self, index, role=Qt.DisplayRole):
        item = self.itemFromIndex(index)
        return QStandardItem.data(item, role) if item is not None else None

    def sort(self, column, order=Qt.AscendingOrder):
        import functools

        def compare(a, b):
            x, y = (row[column] if column < len(row) and isinstance(row[column], self._item) else None for row in (a, b))
            if x is None or y is None:
                return (x is None) - (y is None)
            return -1 if x < y else 1 if y < x else 0

        def tidy(node):
            node._kids.sort(key=functools.cmp_to_key(compare), reverse=order == Qt.DescendingOrder)
            for row in node._kids:
                if row:
                    tidy(row[0])

        tidy(self._root)
        self.layoutChanged.emit()


class _OwnItems:
    """Shared by the table, list and tree widgets: an inner model of items."""

    def _begin(self):
        m = _ItemModel(self)
        m._item = self._kind
        self.setModel(m)
        m.itemChanged.connect(lambda i: self._item_changed(i))

    def currentItem(self):
        i = self.currentIndex()
        return self._model.itemFromIndex(i) if i.isValid() else None

    def findItems(self, text, flags=Qt.MatchExactly, column=0):
        f = int(flags) & 15
        t = text.lower()
        test = {1: lambda s: t in s.lower(), 2: lambda s: s.lower().startswith(t), 3: lambda s: s.lower().endswith(t),
                4: lambda s: re.search(text, s), 8: lambda s: s.lower() == t}.get(f, lambda s: s == text)
        return [i for i in self._every(column) if test(i.text())]

    def setSortingEnabled(self, on):
        super().setSortingEnabled(on)
        c, order = self.horizontalHeader()._sort
        if on and c >= 0:
            self._model.sort(c, order)

    def setCurrentItem(self, item, *_):
        self.setCurrentIndex(item.index() if item is not None else QModelIndex())

    def indexFromItem(self, item, *_):
        return item.index()

    def itemFromIndex(self, i):
        return self._model.itemFromIndex(i)

    def scrollToItem(self, item, *_):
        self.scrollTo(item.index())

    def isItemSelected(self, item):
        return item.isSelected()

    def visualItemRect(self, item):
        return QRect(0, 0, 80, 22)


class QTableWidget(_OwnItems, QTableView):
    itemClicked, itemDoubleClicked, itemChanged, itemPressed, itemActivated, itemEntered = (pyqtSignal(object) for _ in range(6))
    cellClicked, cellDoubleClicked, cellChanged, cellPressed, cellActivated, cellEntered = (pyqtSignal(int, int) for _ in range(6))
    itemSelectionChanged = pyqtSignal()
    currentCellChanged = pyqtSignal(int, int, int, int)
    currentItemChanged = pyqtSignal(object, object)
    _kind = QTableWidgetItem

    def __init__(self, *a, **kw):
        nums = [v for v in a if type(v) is int]
        super().__init__(next((v for v in a if isinstance(v, QObject)), None), **kw)
        self._begin()
        if nums:
            self.setRowCount(nums[0])
            self.setColumnCount(nums[1])

    def _every(self, column=None):
        return [i for row in self._model._root._kids for i in row if isinstance(i, QTableWidgetItem)]

    def _item_changed(self, i):
        self.itemChanged.emit(i)
        self.cellChanged.emit(i.row(), i.column())

    def _press(self, i, n, e=None):
        super()._press(i, n, e)
        self.cellPressed.emit(i.row(), i.column())

    def _clicked(self, i):
        super()._clicked(i)
        self.cellClicked.emit(i.row(), i.column())
        item = self._model.itemFromIndex(i)
        if item is not None:
            self.itemClicked.emit(item)

    def _twice(self, i, td):
        self.cellDoubleClicked.emit(i.row(), i.column())
        item = self._model.itemFromIndex(i)
        if item is not None:
            self.itemDoubleClicked.emit(item)
        super()._twice(i, td)

    def selectionChanged(self, a, b):
        self.itemSelectionChanged.emit()

    def currentChanged(self, a, b):
        self.currentCellChanged.emit(a.row(), a.column(), b.row(), b.column())
        get = self._model.itemFromIndex
        self.currentItemChanged.emit(get(a) if a.isValid() else None, get(b) if b.isValid() else None)

    def rowCount(self):
        return self._model.rowCount()

    def columnCount(self):
        return self._model.columnCount()

    def setRowCount(self, n):
        self._model.setRowCount(n)
        self._hidden_rows = {r for r in self._hidden_rows if r < n}
        self._widgets = {k: v for k, v in self._widgets.items() if k[0] < n}
        self._sel._choose([i for i in self._sel._sel if i.row() < n], self._sel._cur if self._sel._cur.row() < n else QModelIndex())

    def setColumnCount(self, n):
        self._model.setColumnCount(n)

    def _key(self, i):
        return i.row()

    def item(self, r, c):
        i = self._model._root.child(r, c)
        return i if isinstance(i, QTableWidgetItem) else None

    def setItem(self, r, c, item):
        if 0 <= r < self.rowCount():
            self._model.setItem(r, c, item)
            self._item_changed(item)
            if self._sorting and self._heads[Qt.Horizontal]._sort[0] == c:
                self._model.sort(c, self._heads[Qt.Horizontal]._sort[1])

    def takeItem(self, r, c):
        i = self.item(r, c)
        if i is not None:
            blank = QStandardItem()
            blank._up = self._model._root
            self._model._root._kids[r][c] = blank
            i._up = None
            self._stale()
        return i

    def insertRow(self, r):
        self._model._root._kids.insert(r, [])
        self._widgets = {(k[0] + (k[0] >= r), k[1]): v for k, v in self._widgets.items()}
        self._model.layoutChanged.emit()

    def removeRow(self, r):
        if not 0 <= r < self.rowCount():
            return
        self._model._root.takeRow(r)
        self._widgets = {(k[0] - (k[0] > r), k[1]): v for k, v in self._widgets.items() if k[0] != r}
        self._sel._choose([i for i in self._sel._sel if i.row() < r], QModelIndex())

    def insertColumn(self, c):
        for row in self._model._root._kids:
            if len(row) > c:
                blank = QStandardItem()
                blank._up = self._model._root
                row.insert(c, blank)
        self._model._cols += 1
        self._model._heads = {(o, s + (o == 1 and s >= c), role): v for (o, s, role), v in self._model._heads.items()}
        self._model.layoutChanged.emit()

    def removeColumn(self, c):
        self._model.removeColumns(c, 1)
        self._model._heads = {(o, s - (o == 1 and s > c), role): v for (o, s, role), v in self._model._heads.items() if
                              not (o == 1 and s == c)}

    def clearContents(self):
        n = self.rowCount()
        self._model._root._kids = [[] for _ in range(n)]
        self._widgets.clear()
        self._sel._choose([], QModelIndex())
        self._model.layoutChanged.emit()

    def clear(self):
        self._model._heads.clear()
        self.clearContents()

    def setHorizontalHeaderLabels(self, labels):
        for c, t in enumerate(labels):
            if c < self.columnCount():
                self._model.setHeaderData(c, Qt.Horizontal, t)

    def setVerticalHeaderLabels(self, labels):
        self._model.setVerticalHeaderLabels(labels)

    def setHorizontalHeaderItem(self, c, item):
        self._model.setHeaderData(c, Qt.Horizontal, item.text())
        self.__dict__.setdefault('_head_items', {})[c] = item

    def setVerticalHeaderItem(self, r, item):
        self._model.setHeaderData(r, Qt.Vertical, item.text())

    def horizontalHeaderItem(self, c):
        items = self.__dict__.setdefault('_head_items', {})
        t = self._model._heads.get((1, c, 0))
        if t is None and c not in items:
            return None
        if c not in items or items[c].text() != t:
            items[c] = QTableWidgetItem(str(t))
        return items[c]

    def setCellWidget(self, r, c, w):
        self._place_widget(r, c, w)

    def cellWidget(self, r, c):
        return self._widgets.get((r, c))

    def removeCellWidget(self, r, c):
        self._place_widget(r, c, None)

    def currentRow(self):
        return self.currentIndex().row()

    def currentColumn(self):
        return self.currentIndex().column()

    def setCurrentCell(self, r, c, *_):
        self._draw() if self._due else None
        self.setCurrentIndex(self._model.index(r, c, QModelIndex()))

    def selectedItems(self):
        return [i for i in (self._model.itemFromIndex(x) for x in sorted(self._sel._sel)) if i is not None]

    def selectedRanges(self):
        rows = sorted({i.row() for i in self._sel._sel})
        columns = sorted({i.column() for i in self._sel._sel})
        out = []
        for r in rows:
            if out and out[-1]._b == r - 1:
                out[-1]._b = r
            else:
                out.append(QTableWidgetSelectionRange(r, columns[0], r, columns[-1]))
        return out

    def setRangeSelected(self, span, on):
        cells = [self._model.index(r, c, QModelIndex()) for r in range(span._t, span._b + 1) for c in range(span._l, span._r + 1)]
        self._sel._choose([i for i in self._sel._sel if i not in cells] + (cells if on else []))

    def row(self, item):
        return item.row()

    def column(self, item):
        return item.column()

    def sortItems(self, c, order=Qt.AscendingOrder):
        self._model.sort(c, order)

    def itemAt(self, *_):
        return self.currentItem()


class QTableWidgetSelectionRange:
    def __init__(self, t, l, b, r):
        self._t, self._l, self._b, self._r = t, l, b, r

    def topRow(self):
        return self._t

    def bottomRow(self):
        return self._b

    def leftColumn(self):
        return self._l

    def rightColumn(self):
        return self._r

    def rowCount(self):
        return self._b - self._t + 1


class QListWidgetItem(QTableWidgetItem):
    def __init__(self, *a):
        super().__init__(*a)
        self._flags = Qt.ItemIsEnabled | Qt.ItemIsSelectable | Qt.ItemIsUserCheckable | Qt.ItemIsDragEnabled
        view = next((v for v in a if isinstance(v, QListWidget)), None)
        if view is not None:
            view.addItem(self)


class QListWidget(_OwnItems, QListView):
    itemClicked, itemDoubleClicked, itemChanged, itemPressed, itemActivated, itemEntered = (pyqtSignal(object) for _ in range(6))
    itemSelectionChanged = pyqtSignal()
    currentRowChanged = pyqtSignal(int)
    currentTextChanged = pyqtSignal(str)
    currentItemChanged = pyqtSignal(object, object)
    _kind = QListWidgetItem

    def __init__(self, parent=None, **kw):
        super().__init__(parent, **kw)
        self._mode = 1
        self._begin()

    def _key(self, i):
        return i.row()

    def _every(self, column=0):
        return [row[0] for row in self._model._root._kids]

    def _item_changed(self, i):
        self.itemChanged.emit(i)

    def _clicked(self, i):
        super()._clicked(i)
        self.itemClicked.emit(self._model.itemFromIndex(i))

    def _twice(self, i, td):
        self.itemDoubleClicked.emit(self._model.itemFromIndex(i))
        self.itemActivated.emit(self._model.itemFromIndex(i))
        super()._twice(i, td)

    def selectionChanged(self, a, b):
        self.itemSelectionChanged.emit()

    def currentChanged(self, a, b):
        get = self._model.itemFromIndex
        now = get(a) if a.isValid() else None
        self.currentItemChanged.emit(now, get(b) if b.isValid() else None)
        self.currentRowChanged.emit(a.row())
        self.currentTextChanged.emit(now.text() if now is not None else '')

    def addItem(self, item):
        self.insertItem(self.count(), item)

    def insertItem(self, at, item):
        item = item if isinstance(item, QListWidgetItem) else QListWidgetItem(str(item))
        self._model._root.insertRow(max(at, 0), [item])
        if self._sorting:
            self._model.sort(0)

    def addItems(self, texts):
        for t in texts:
            self.addItem(t)

    def insertItems(self, at, texts):
        for n, t in enumerate(texts):
            self.insertItem(at + n, t)

    def count(self):
        return self._model.rowCount()

    def __len__(self):
        return self.count()

    def __bool__(self):
        return True

    def item(self, r):
        return self._model._root.child(r, 0)

    def takeItem(self, r):
        if not 0 <= r < self.count():
            return None
        item = self._model._root.takeRow(r)[0]
        self._sel._choose([i for i in self._sel._sel if i.row() != r], self._sel._cur if self._sel._cur.row() < self.count() else
                          QModelIndex())
        return item

    def row(self, item):
        return item.row()

    def clear(self):
        self._sel._choose([], QModelIndex())
        self._widgets.clear()
        self._hidden_rows.clear()
        self._model.clear()

    def currentRow(self):
        return self.currentIndex().row()

    def setCurrentRow(self, r, *_):
        self._draw() if self._due else None
        self.setCurrentIndex(self._model.index(r, 0, QModelIndex()) if r >= 0 else QModelIndex())

    def selectedItems(self):
        return [self._model.itemFromIndex(i) for i in sorted(self._sel._sel)]

    def setItemWidget(self, item, w):
        self._place_widget(item.row(), 0, w)

    def itemWidget(self, item):
        return self._widgets.get((item.row(), 0))

    def removeItemWidget(self, item):
        self._place_widget(item.row(), 0, None)

    def sortItems(self, order=Qt.AscendingOrder):
        self._model.sort(0, order)

    def itemAt(self, *_):
        return self.currentItem()

    def editItem(self, item):
        self.edit(item.index())


class _TreeCell(QTableWidgetItem):
    """One column of a tree item. The first column's cell carries the item itself."""


class QTreeWidgetItem(QTableWidgetItem):
    ShowIndicator, DontShowIndicator, DontShowIndicatorWhenChildless = 0, 1, 2

    def __init__(self, *a):
        super().__init__()
        self._flags = Qt.ItemIsEnabled | Qt.ItemIsSelectable | Qt.ItemIsUserCheckable | Qt.ItemIsDragEnabled | Qt.ItemIsDropEnabled
        self._cells = [self]
        self._kind = next((v for v in a if type(v) is int), 0)
        for v in a:
            if isinstance(v, (list, tuple)):
                for c, t in enumerate(v):
                    self.setText(c, t)
            elif isinstance(v, QTreeWidget):
                v.addTopLevelItem(self)
            elif isinstance(v, QTreeWidgetItem):
                v.addChild(self)

    def _at(self, c):
        while len(self._cells) <= c:
            cell = _TreeCell()
            cell._flags = self._flags
            cell._owner = self
            cell._up = self._up
            self._cells.append(cell)
        return self._cells[c]

    def _set(self, c, role, v):
        cell = self._at(c)
        cell._d[0 if int(role) == 2 else int(role)] = v
        m = self.model()
        if m:
            m._cols = max(m._cols, len(self._cells))
            m.dataChanged.emit(self.index(), self.index(), [])
            m._parent.itemChanged.emit(self, c)

    def data(self, c=0, role=None):
        if role is None:
            return QStandardItem.data(self, c)
        return QStandardItem.data(self._cells[c], role) if c < len(self._cells) else None

    def setData(self, c, role, v):
        self._set(c, role, v)

    def text(self, c=0):
        return _cell_text(self._cells[c]._d.get(0)) if c < len(self._cells) else ''

    def setText(self, c, t):
        self._set(c, 0, t)

    def setIcon(self, c, i):
        self._set(c, 1, i)

    def icon(self, c=0):
        return self.data(c, 1) or QIcon()

    def setToolTip(self, c, t):
        self._set(c, 3, t)

    def setCheckState(self, c, s):
        self._set(c, 10, Qt.CheckState(int(s)))
        if self._flags & Qt.ItemIsAutoTristate and int(s) != 1:
            for k in self.childs():
                k.setCheckState(c, s)

    def checkState(self, c=0):
        return Qt.CheckState(int(self.data(c, 10) or 0))

    def setFont(self, c, f):
        self._set(c, 6, f)

    def font(self, c=0):
        return self.data(c, 6) or QFont()

    def setForeground(self, c, v):
        self._set(c, 9, QBrush(v))

    def setBackground(self, c, v):
        self._set(c, 8, QBrush(v))

    def setTextAlignment(self, c, v):
        self._set(c, 7, v)

    def setFlags(self, f):
        self._flags = f
        for c in self._cells:
            c._flags = f

    def childs(self):
        return [row[0] for row in self._kids]

    def addChild(self, k):
        self.insertChild(len(self._kids), k)

    def insertChild(self, at, k):
        for c in k._cells:
            c._up = self
        self._kids.insert(at, k._cells)
        m = self.model()
        if m:
            m._cols = max(m._cols, len(k._cells))
            m.rowsInserted.emit(self.index(), at, at)

    def addChildren(self, kids):
        for k in kids:
            self.addChild(k)

    def child(self, r, c=0):
        return self._kids[r][c] if 0 <= r < len(self._kids) and c < len(self._kids[r]) else None

    def childCount(self):
        return len(self._kids)

    def columnCount(self):
        return len(self._cells)

    def indexOfChild(self, k):
        return next((n for n, row in enumerate(self._kids) if row[0] is k), -1)

    def takeChild(self, n):
        return self.takeRow(n)[0]

    def takeChildren(self):
        return [self.takeChild(0) for _ in range(len(self._kids))]

    def removeChild(self, k):
        self.takeRow(self.indexOfChild(k))

    def takeRow(self, r):
        row = self._kids.pop(r)
        for c in row:
            c._up = None
        m = self.model()
        if m:
            m.rowsRemoved.emit(self.index(), r, r)
        return row

    def parent(self):
        return self._up if isinstance(self._up, QTreeWidgetItem) and self._up._own is None else None

    def row(self):
        return next((n for n, row in enumerate(self._up._kids) if row and row[0] is self), -1) if self._up else -1

    def column(self):
        return 0

    def treeWidget(self):
        m = self.model()
        return m._parent if m else None

    def setExpanded(self, on):
        v = self.treeWidget()
        if v:
            v.setExpanded(self.index(), on)

    def isExpanded(self):
        v = self.treeWidget()
        return bool(v and v.isExpanded(self.index()))

    def isSelected(self):
        v = self.treeWidget()
        return bool(v and any(v._owner(i) is self for i in v._sel._sel))

    def setSelected(self, on):
        v = self.treeWidget()
        i = self.index()
        whole = v._whole(i)
        v._sel._choose([*v._sel._sel, *whole] if on else [x for x in v._sel._sel if v._owner(x) is not self], i)

    def setHidden(self, on):
        v = self.treeWidget()
        (v._hidden_rows.add if on else v._hidden_rows.discard)(id(self))
        v._stale()

    def isHidden(self):
        v = self.treeWidget()
        return bool(v and id(self) in v._hidden_rows)

    def setFirstColumnSpanned(self, *_):
        pass

    setChildIndicatorPolicy = setDisabled = setStatusTip = setSizeHint = setFirstColumnSpanned

    def sortChildren(self, c, order):
        self._kids.sort(key=lambda row: row[c].text() if c < len(row) else '', reverse=order == Qt.DescendingOrder)
        self.model().layoutChanged.emit()

    def __lt__(self, o):
        v = self.treeWidget()
        c = max(v.horizontalHeader()._sort[0], 0) if v else 0
        a, b = self.data(c, 0), o.data(c, 0)
        try:
            return a < b
        except TypeError:
            return str(a or '') < str(b or '')

    def clone(self):
        k = type(self)()
        for c in range(len(self._cells)):
            k._at(c)._d = dict(self._cells[c]._d)
        k.setFlags(self._flags)
        for child in self.childs():
            k.addChild(child.clone())
        return k


class _TreeModel(_ItemModel):
    def index(self, r, c, parent=None):
        node = self._node(parent)
        if not 0 <= r < len(node._kids) or c < 0:
            return QModelIndex()
        item = node._kids[r][0]
        return QModelIndex(r, c, self, item._at(c) if c < self.columnCount() else item)

    def itemFromIndex(self, index):
        return index.internalPointer()

    def _node(self, index):
        if index is None or not index.isValid():
            return self._root
        i = index.internalPointer()
        return i.__dict__.get('_owner', i)

    def parent(self, *index):
        if not index:
            return self._parent
        i = index[0].internalPointer()
        if i is None:
            return QModelIndex()
        up = self._node(index[0]).parent()
        return up.index() if up is not None else QModelIndex()

    def data(self, index, role=Qt.DisplayRole):
        return QStandardItem.data(index.internalPointer(), role)

    def setData(self, index, value, role=Qt.EditRole):
        self._node(index)._set(index.column(), role, value)
        return True

    def flags(self, index):
        return index.internalPointer()._flags


class QTreeWidget(_OwnItems, QTreeView):
    itemClicked, itemDoubleClicked, itemChanged, itemPressed, itemActivated = (pyqtSignal(object, int) for _ in range(5))
    itemExpanded, itemCollapsed = pyqtSignal(object), pyqtSignal(object)
    itemSelectionChanged = pyqtSignal()
    currentItemChanged = pyqtSignal(object, object)
    _kind = QTreeWidgetItem

    def __init__(self, parent=None, **kw):
        super().__init__(parent, **kw)
        m = _TreeModel(self)
        m._root = QTreeWidgetItem()
        m._root._own = m
        m._cols = 1
        self.setModel(m)
        self.expanded.connect(lambda i: self.itemExpanded.emit(self._owner(i)))
        self.collapsed.connect(lambda i: self.itemCollapsed.emit(self._owner(i)))

    def _owner(self, i):
        return self._model._node(i) if i.isValid() else None

    def _key(self, i):
        return id(self._owner(i))

    def _every(self, column=0):
        def walk(node):
            for k in node.childs():
                yield k
                yield from walk(k)

        return list(walk(self._model._root))

    def findItems(self, text, flags=Qt.MatchExactly, column=0):
        f, t = int(flags) & 15, text.lower()
        test = (lambda s: t in s.lower()) if f == 1 else (lambda s: s == text)
        found = self._every() if int(flags) & 64 else self._model._root.childs()
        return [i for i in found if test(i.text(column))]

    def _clicked(self, i):
        super()._clicked(i)
        self.itemClicked.emit(self._owner(i), i.column())

    def _twice(self, i, td):
        self.itemDoubleClicked.emit(self._owner(i), i.column())
        super()._twice(i, td)

    def selectionChanged(self, a, b):
        self.itemSelectionChanged.emit()

    def currentChanged(self, a, b):
        self.currentItemChanged.emit(self._owner(a), self._owner(b))

    def currentItem(self):
        return self._owner(self.currentIndex())

    def currentColumn(self):
        return self.currentIndex().column()

    def invisibleRootItem(self):
        return self._model._root

    def addTopLevelItem(self, i):
        self._model._root.addChild(i)

    def insertTopLevelItem(self, at, i):
        self._model._root.insertChild(at, i)

    def addTopLevelItems(self, items):
        for i in items:
            self.addTopLevelItem(i)

    insertTopLevelItems = lambda self, at, items: [self.insertTopLevelItem(at + n, i) for n, i in enumerate(items)]  # noqa: E731

    def topLevelItem(self, n):
        return self._model._root.child(n)

    def topLevelItemCount(self):
        return self._model._root.childCount()

    def takeTopLevelItem(self, n):
        return self._model._root.takeChild(n)

    def indexOfTopLevelItem(self, i):
        return self._model._root.indexOfChild(i)

    def clear(self):
        self._sel._choose([], QModelIndex())
        self._open.clear()
        self._widgets.clear()
        self._hidden_rows.clear()
        self._model._root._kids.clear()
        self._model.modelReset.emit()

    def setColumnCount(self, n):
        self._model._cols = n
        self._model.layoutChanged.emit()

    def columnCount(self):
        return self._model.columnCount()

    def setHeaderLabels(self, labels):
        self._model.setHorizontalHeaderLabels(labels)

    def setHeaderLabel(self, t):
        self.setHeaderLabels([t])

    def setHeaderItem(self, i):
        self.setHeaderLabels([i.text(c) for c in range(i.columnCount())])

    def headerItem(self):
        view = self

        class Head:
            def setText(_, c, t):
                view._model.setHeaderData(c, Qt.Horizontal, t)
                view._model._cols = max(view._model._cols, c + 1)

            def text(_, c):
                return str(view._model.headerData(c, Qt.Horizontal))

            def setToolTip(_, c, t):
                view._model.setHeaderData(c, Qt.Horizontal, t, Qt.ToolTipRole)

            def setTextAlignment(_, *a):
                pass

            setIcon = setFont = setTextAlignment

        return Head()

    def selectedItems(self):
        out = []
        for i in self._sel._sel:
            o = self._owner(i)
            if o not in out:
                out.append(o)
        return out

    def setItemWidget(self, item, c, w):
        self._place_widget(id(item), c, w)

    def itemWidget(self, item, c):
        return self._widgets.get((id(item), c))

    def expandItem(self, i):
        i.setExpanded(True)

    def collapseItem(self, i):
        i.setExpanded(False)

    def itemAbove(self, i):
        rows = [self._owner(r[0]) for r in self._flat()]
        n = rows.index(i)
        return rows[n - 1] if n else None

    def itemAt(self, *_):
        return self.currentItem()

    def editItem(self, item, c=0):
        self.edit(self._model.index(item.row(), c, item.parent().index() if item.parent() else QModelIndex()))

    def sortItems(self, c, order):
        self.horizontalHeader()._sort = (c, order)
        self._model.sort(c, order)


class QTreeWidgetItemIterator:
    All = 0

    def __init__(self, view, *_):
        self._items = view._every() if isinstance(view, QTreeWidget) else [view]
        self._n = 0

    def value(self):
        return self._items[self._n] if self._n < len(self._items) else None

    def __iadd__(self, n):
        self._n += n
        return self


# Application


class _Style(Checked):
    def standardIcon(self, *_):
        return QIcon()

    def standardPixmap(self, *_):
        return QPixmap()

    def pixelMetric(self, *_):
        return 16

    def objectName(self):
        return 'browser'

    def polish(self, *_):
        pass

    unpolish = polish


class QStyle(_Style):
    pass


scoped(QStyle, 'StandardPixmap', _='SP_TitleBarMenuButton SP_TitleBarMinButton SP_TitleBarMaxButton SP_TitleBarCloseButton '
       'SP_TitleBarNormalButton SP_TitleBarShadeButton SP_TitleBarUnshadeButton SP_TitleBarContextHelpButton '
       'SP_DockWidgetCloseButton SP_MessageBoxInformation SP_MessageBoxWarning SP_MessageBoxCritical SP_MessageBoxQuestion '
       'SP_DesktopIcon SP_TrashIcon SP_ComputerIcon SP_DriveFDIcon SP_DriveHDIcon SP_DriveCDIcon SP_DriveDVDIcon '
       'SP_DriveNetIcon SP_DirOpenIcon SP_DirClosedIcon SP_DirLinkIcon SP_DirLinkOpenIcon SP_FileIcon SP_FileLinkIcon '
       'SP_ToolBarHorizontalExtensionButton SP_ToolBarVerticalExtensionButton SP_FileDialogStart SP_FileDialogEnd '
       'SP_FileDialogToParent SP_FileDialogNewFolder SP_FileDialogDetailedView SP_FileDialogInfoView '
       'SP_FileDialogContentsView SP_FileDialogListView SP_FileDialogBack SP_DirIcon SP_DialogOkButton '
       'SP_DialogCancelButton SP_DialogHelpButton SP_DialogOpenButton SP_DialogSaveButton SP_DialogCloseButton '
       'SP_DialogApplyButton SP_DialogResetButton SP_DialogDiscardButton SP_DialogYesButton SP_DialogNoButton SP_ArrowUp '
       'SP_ArrowDown SP_ArrowLeft SP_ArrowRight SP_ArrowBack SP_ArrowForward SP_DirHomeIcon SP_CommandLink '
       'SP_VistaShield SP_BrowserReload SP_BrowserStop SP_MediaPlay SP_MediaStop SP_MediaPause')


class _Screen(Checked):
    def availableGeometry(self):
        if _dom.real():
            w = _host.bridge.document.documentElement
            return QRect(0, 0, w.clientWidth, w.clientHeight)
        return QRect(0, 0, 1280, 800)

    geometry = availableGeometry

    def size(self):
        return self.geometry().size()

    def devicePixelRatio(self):
        return 1.0

    def logicalDotsPerInch(self):
        return 96.0

    logicalDotsPerInchX = physicalDotsPerInch = logicalDotsPerInch


class QDesktopWidget(_Screen):
    def screenGeometry(self, *_):
        return self.geometry()

    availableGeometry = screenGeometry

    def screenNumber(self, *_):
        return 0

    primaryScreen = screenNumber

    def screenCount(self):
        return 1


QWIDGETSIZE_MAX = 16777215


class QApplication(QCoreApplication):
    focusChanged = pyqtSignal(object, object)
    _clip, _look, _screen, _cursors = QClipboard(), _Style(), _Screen(), []

    def __init__(self, *_):
        super().__init__(None)
        QCoreApplication._app = self

    @staticmethod
    def clipboard():
        return QApplication._clip

    @staticmethod
    def style():
        return QApplication._look

    @staticmethod
    def setStyle(*_):
        pass

    setStyleSheet = setFont = setPalette = setQuitOnLastWindowClosed = setAttribute = beep = alert = setStyle

    @staticmethod
    def palette(*_):
        return QPalette()

    @staticmethod
    def font(*_):
        return QFont()

    @staticmethod
    def fontMetrics():
        return QFontMetrics()

    @staticmethod
    def primaryScreen():
        return QApplication._screen

    @staticmethod
    def desktop():
        return QApplication._screen

    @staticmethod
    def screens():
        return [QApplication._screen]

    @staticmethod
    def _busy():
        if _dom.real():
            _host.bridge.cursor(QCursor(QApplication._cursors[-1]).css() if QApplication._cursors else '')

    @staticmethod
    def setOverrideCursor(c):
        QApplication._cursors.append(c)
        QApplication._busy()

    changeOverrideCursor = setOverrideCursor

    @staticmethod
    def restoreOverrideCursor():
        if QApplication._cursors:
            QApplication._cursors.pop()
        QApplication._busy()

    @staticmethod
    def overrideCursor():
        return QCursor(QApplication._cursors[-1]) if QApplication._cursors else None

    @staticmethod
    def activeWindow():
        return None

    activeModalWidget = focusWidget = activePopupWidget = activeWindow

    @staticmethod
    def topLevelWidgets():
        return []

    allWidgets = topLevelWidgets

    @staticmethod
    def keyboardModifiers():
        return Qt.NoModifier

    queryKeyboardModifiers = keyboardModifiers

    @staticmethod
    def mouseButtons():
        return Qt.NoButton

    @staticmethod
    def widgetAt(*_):
        return None

    @staticmethod
    def exec_(*_):
        return 0

    exec = exec_


class QToolTip:
    @staticmethod
    def showText(at, text, *_):
        if _dom.real():
            _host.bridge.tip(at.x(), at.y(), re.sub(r'<[^>]+>', '', text))

    @staticmethod
    def hideText():
        if _dom.real():
            _host.bridge.tip(0, 0, '')

    @staticmethod
    def setFont(*_):
        pass


# Drawn scenes: enough for labels and boxes on a map or in a small view


class QGraphicsItem(Checked):
    def __init__(self, parent=None):
        self._up, self._kids, self._pos, self._z, self._vis = parent, [], QPointF(0, 0), 0, True
        self._scene, self._turn, self._size, self._alpha, self._data = None, 0, 1, 1, {}
        if isinstance(parent, QGraphicsItem):
            parent._kids.append(self)

    def setPos(self, *a):
        self._pos = QPointF(a[0]) if len(a) == 1 else QPointF(*a)
        self.update()

    def pos(self):
        return self._pos

    def scenePos(self):
        return self._pos if self._up is None else self._pos + self._up.scenePos()

    def x(self):
        return self._pos.x()

    def y(self):
        return self._pos.y()

    def moveBy(self, dx, dy):
        self.setPos(self._pos.x() + dx, self._pos.y() + dy)

    def setZValue(self, z):
        self._z = z
        self.update()

    def zValue(self):
        return self._z

    def setVisible(self, on):
        self._vis = bool(on)
        self.update()

    def isVisible(self):
        return self._vis

    def show(self):
        self.setVisible(True)

    def hide(self):
        self.setVisible(False)

    def setRotation(self, d):
        self._turn = d
        self.update()

    def rotation(self):
        return self._turn

    def setScale(self, k):
        self._size = k
        self.update()

    def scale(self):
        return self._size

    def setOpacity(self, a):
        self._alpha = a
        self.update()

    def setFlag(self, *_):
        pass

    setFlags = setCacheMode = setAcceptHoverEvents = setAcceptedMouseButtons = setTransformOriginPoint = setToolTip = setFlag
    setCursor = setTransform = setSelected = prepareGeometryChange = setFlag

    def setData(self, k, v):
        self._data[k] = v

    def data(self, k):
        return self._data.get(k)

    def setParentItem(self, p):
        self._up = p
        if p is not None:
            p._kids.append(self)

    def parentItem(self):
        return self._up

    def childItems(self):
        return list(self._kids)

    def scene(self):
        return self._scene or (self._up.scene() if self._up is not None else None)

    def update(self, *_):
        s = self.scene()
        if s is not None:
            s.update()

    def boundingRect(self):
        return QRectF()

    def sceneBoundingRect(self):
        p = self.scenePos()
        return self.boundingRect().translated(p.x(), p.y())

    def paint(self, painter, option=None, widget=None):
        pass

    def _render(self, painter):
        if not self._vis:
            return
        painter.save()
        painter.translate(self._pos.x(), self._pos.y())
        if self._turn:
            painter.rotate(self._turn)
        if self._size != 1:
            painter.scale(self._size, self._size)
        if self._alpha != 1:
            painter.setOpacity(self._alpha)
        self.paint(painter, None, None)
        for k in sorted(self._kids, key=lambda k: k._z):
            k._render(painter)
        painter.restore()


scoped(QGraphicsItem, 'GraphicsItemFlag', flag=True, ItemIsMovable=1, ItemIsSelectable=2, ItemIsFocusable=4,
       ItemIgnoresTransformations=32, ItemSendsGeometryChanges=2048)


class QAbstractGraphicsShapeItem(QGraphicsItem):
    def __init__(self, parent=None):
        super().__init__(parent)
        self._pen, self._brush = QPen(), QBrush()

    def setPen(self, p):
        self._pen = QPen(p)
        self.update()

    def pen(self):
        return self._pen

    def setBrush(self, b):
        self._brush = QBrush(b)
        self.update()

    def brush(self):
        return self._brush

    def _use(self, painter):
        painter.setPen(self._pen)
        painter.setBrush(self._brush)


class QGraphicsRectItem(QAbstractGraphicsShapeItem):
    _shape = 'drawRect'

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QGraphicsItem)), None))
        nums = [v for v in a if isinstance(v, (int, float))]
        self._r = QRectF(*nums) if nums else next((QRectF(v) for v in a if isinstance(v, QRectF)), QRectF())

    def setRect(self, *a):
        self._r = QRectF(a[0]) if len(a) == 1 else QRectF(*a)
        self.update()

    def rect(self):
        return self._r

    boundingRect = rect

    def paint(self, painter, *_):
        self._use(painter)
        getattr(painter, self._shape)(self._r)


class QGraphicsEllipseItem(QGraphicsRectItem):
    _shape = 'drawEllipse'


class QGraphicsLineItem(QAbstractGraphicsShapeItem):
    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QGraphicsItem)), None))
        nums = [v for v in a if isinstance(v, (int, float))]
        self._l = nums or [0, 0, 0, 0]

    def setLine(self, *a):
        self._l = a if len(a) == 4 else [a[0].p1().x(), a[0].p1().y(), a[0].p2().x(), a[0].p2().y()]
        self.update()

    def boundingRect(self):
        a, b, c, d = self._l
        return QRectF(min(a, c), min(b, d), abs(c - a), abs(d - b))

    def paint(self, painter, *_):
        self._use(painter)
        painter.drawLine(*self._l)


class QGraphicsPathItem(QAbstractGraphicsShapeItem):
    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QGraphicsItem)), None))
        self._path = next((v for v in a if isinstance(v, QPainterPath)), QPainterPath())

    def setPath(self, p):
        self._path = p
        self.update()

    def path(self):
        return self._path

    def boundingRect(self):
        return self._path.boundingRect()

    def paint(self, painter, *_):
        self._use(painter)
        painter.drawPath(self._path)


class QGraphicsPolygonItem(QGraphicsPathItem):
    def setPolygon(self, p):
        path = QPainterPath()
        path.addPolygon(p)
        path.closeSubpath()
        self.setPath(path)


class QGraphicsSimpleTextItem(QAbstractGraphicsShapeItem):
    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QGraphicsItem)), None))
        self._text, self._font = next((v for v in a if isinstance(v, str)), ''), QFont()
        self._pen, self._brush = QPen(Qt.NoPen), QBrush(QColor(0, 0, 0))

    def setText(self, t):
        self._text = t
        self.update()

    setPlainText = setText

    def text(self):
        return self._text

    toPlainText = text

    def setFont(self, f):
        self._font = QFont(f)
        self.update()

    def font(self):
        return self._font

    def setDefaultTextColor(self, c):
        self._brush = QBrush(QColor(c))
        self.update()

    def boundingRect(self):
        from .QtGui import QFontMetricsF

        m, lines = QFontMetricsF(self._font), self._text.split('\n')
        return QRectF(0, 0, max(map(m.horizontalAdvance, lines)), m.height() * len(lines))

    def paint(self, painter, *_):
        painter.setFont(self._font)
        painter.setPen(self._brush.color())
        painter.drawText(self.boundingRect(), 0, self._text)


class QGraphicsTextItem(QGraphicsSimpleTextItem):
    def setHtml(self, t):
        self.setText(re.sub(r'<[^>]+>', '', t))


class QGraphicsPixmapItem(QGraphicsItem):
    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QGraphicsItem)), None))
        self._map = next((v for v in a if isinstance(v, QPixmap)), QPixmap())

    def setPixmap(self, p):
        self._map = p
        self.update()

    def pixmap(self):
        return self._map

    def boundingRect(self):
        return QRectF(0, 0, self._map.width(), self._map.height())

    def paint(self, painter, *_):
        painter.drawPixmap(0, 0, self._map)


class QGraphicsScene(QObject):
    changed, selectionChanged = pyqtSignal(object), pyqtSignal()

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._items, self._views, self._r = [], [], None

    def addItem(self, i):
        i._scene = self
        self._items.append(i)
        self.update()

    def removeItem(self, i):
        if i in self._items:
            self._items.remove(i)
        i._scene = None
        self.update()

    def items(self, *_):
        return list(self._items)

    def clear(self):
        self._items.clear()
        self.update()

    def update(self, *_):
        for v in self._views:
            v.update()

    def setSceneRect(self, *a):
        self._r = QRectF(*a)

    def sceneRect(self):
        return self._r or self.itemsBoundingRect()

    def itemsBoundingRect(self):
        out = QRectF()
        for i in self._items:
            out = out.united(i.sceneBoundingRect())
        return out

    def _add(self, item, pen, brush=None):
        if pen is not None:
            item.setPen(pen)
        if brush is not None:
            item.setBrush(brush)
        self.addItem(item)
        return item

    def addRect(self, *a):
        n = 1 if isinstance(a[0], QRectF) else 4
        return self._add(QGraphicsRectItem(*a[:n]), *(a[n:] or (None,)))

    def addEllipse(self, *a):
        n = 1 if isinstance(a[0], QRectF) else 4
        return self._add(QGraphicsEllipseItem(*a[:n]), *(a[n:] or (None,)))

    def addLine(self, *a):
        return self._add(QGraphicsLineItem(*a[:4]), a[4] if len(a) > 4 else None)

    def addPath(self, path, pen=None, brush=None):
        return self._add(QGraphicsPathItem(path), pen, brush)

    def addText(self, text, font=None):
        i = QGraphicsTextItem(text)
        if font:
            i.setFont(font)
        self.addItem(i)
        return i

    addSimpleText = addText

    def addPixmap(self, p):
        i = QGraphicsPixmapItem(p)
        self.addItem(i)
        return i

    def setBackgroundBrush(self, *_):
        pass


class QGraphicsView(QFrame):
    _class, _hint = 'qt-widget qt-scene', (7, 7)

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject) and not isinstance(v, QGraphicsScene)), None))
        self._scene, self._t = None, QTransform()
        s = next((v for v in a if isinstance(v, QGraphicsScene)), None)
        if s is not None:
            self.setScene(s)

    def setScene(self, s):
        self._scene = s
        s._views.append(self)
        self.update()

    def scene(self):
        return self._scene

    def paintEvent(self, event):
        p = QPainter(self)
        p.fillRect(self.rect(), QColor(255, 255, 255))
        r = self._scene.sceneRect() if self._scene else QRectF()
        k = self._t._m[0]
        p.translate(self.width() / 2 - r.center().x() * k, self.height() / 2 - r.center().y() * k)
        p.scale(k, self._t._m[3])
        for i in sorted(self._scene._items if self._scene else [], key=lambda i: i._z):
            i._render(p)
        p.end()

    def fitInView(self, *a):
        r = a[0] if isinstance(a[0], QRectF) else a[0].sceneBoundingRect() if isinstance(a[0], QGraphicsItem) else QRectF(*a[:4])
        if r.width() and r.height():
            k = min(self.width() / r.width(), self.height() / r.height())
            self._t = QTransform(k, 0, 0, k, 0, 0)
            self.update()

    def scale(self, x, y):
        self._t.scale(x, y)
        self.update()

    def resetTransform(self):
        self._t = QTransform()

    def transform(self):
        return self._t

    def viewport(self):
        return self

    def setRenderHint(self, *_):
        pass

    setDragMode = setTransformationAnchor = setResizeAnchor = setHorizontalScrollBarPolicy = setRenderHint
    setVerticalScrollBarPolicy = setBackgroundBrush = setSceneRect = setAlignment = setViewportUpdateMode = setRenderHint

    def mapToScene(self, *a):
        p = a[0] if len(a) == 1 else QPointF(*a)
        r, k = self._scene.sceneRect(), self._t._m[0]
        return QPointF((p.x() - self.width() / 2) / k + r.center().x(), (p.y() - self.height() / 2) / k + r.center().y())


_missing = module_getattr(__name__)


def __getattr__(name):
    if name == 'qApp':
        return QCoreApplication._app or QApplication([])
    return _missing(name)


complete(globals())
