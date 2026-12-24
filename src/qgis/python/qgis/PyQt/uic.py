"""Builds forms from Qt Designer's .ui files."""
import importlib
import os
import sys
from xml.etree import ElementTree

from . import QtCore, QtGui, QtWidgets
from .QtCore import QMetaObject, QObject, Qt

_LAYOUTS = {'QVBoxLayout', 'QHBoxLayout', 'QGridLayout', 'QFormLayout', 'QStackedLayout'}
# Written by Designer, of no use here
_SKIP = {'styleSheet_', 'palette', 'locale', 'windowIconText', 'whatsThis_', 'currentIndex_', 'sizeGripEnabled'}


def _enum(text, owner=None):
    """`Qt::AlignLeft|Qt::AlignVCenter`, `QFrame::Shape::HLine` or a bare `WrapLongRows` as its value."""
    out = None
    for part in text.split('|'):
        names = part.strip().replace('::', '.').split('.')
        value = None
        for start in ([owner] if len(names) == 1 else []) + [Qt, *(getattr(m, names[0], None) for m in (
                QtWidgets, QtGui, QtCore))]:
            if start is not None and names[-1] in dir(start):
                value = getattr(start, names[-1])
                break
        if value is None:
            from .. import gui

            value = getattr(getattr(gui, names[0]), names[-1])
        out = value if out is None else out | value
    return out


class _Reader:
    def __init__(self, source, folder='', translate=None, package=''):
        if isinstance(source, (str, os.PathLike)) and not os.path.exists(source):  # Windows and macOS find a name whatever its capitals
            near = os.path.dirname(source) or '.'
            source = next((os.path.join(near, n) for n in (os.listdir(near) if os.path.isdir(near) else ()) if n.lower() == os.path.basename(source).lower()), source)
        self.root = ElementTree.parse(source).getroot()
        self.folder, self.package, self.context = folder, package, self.root.findtext('class') or ''
        self.custom = {c.findtext('class'): (c.findtext('extends') or 'QWidget', c.findtext('header') or '')
                       for c in self.root.iter('customwidget')}
        self.top, self.named, self.later = None, {}, []

    # Classes

    def cls(self, name):
        found = None
        for m in (QtWidgets, QtGui, QtCore):
            found = m.__dict__.get(name)
            if found:
                return found
        from .. import gui, utils

        if name in ('QWebEngineView', 'QWebView'):
            from . import _web

            return getattr(_web, name)
        if name in self.custom:
            header = self.custom[name][1]
            module = header.removesuffix('.h').replace('/', '.')
            found = gui.__dict__.get(name)
            if found:
                return found
            top = module.split('.')[0]
            if top in utils.plugins_metadata_parser or top in sys.modules and top != 'qgis':  # the plugin's own
                return getattr(importlib.import_module(module), name)
            tries = [module, *([f'{self.package}.{module}'] if self.package else [])]
            if self.folder and self.folder not in sys.path:
                sys.path.append(self.folder)
            for t in tries:
                if t.startswith('qgis'):
                    t = 'qgis.gui'
                try:
                    return getattr(importlib.import_module(t), name)
                except (ImportError, AttributeError):
                    continue
        return getattr(gui if name.startswith('Qgs') else QtWidgets, name)

    # Values

    def text(self, el):
        t = el.text or ''
        return t if el.get('notr') == 'true' or not t else QtCore.QCoreApplication.translate(self.context, t)

    def path(self, name):
        return name if name.startswith((':', '/')) else os.path.normpath(os.path.join(self.folder, name))

    def value(self, prop, owner):
        el = next(iter(prop), None)
        if el is None:
            return None
        tag, t = el.tag, (el.text or '').strip()
        n = lambda k: int(float(el.findtext(k) or 0))  # noqa: E731
        if tag == 'string':
            return self.text(el)
        if tag == 'cstring':
            return el.text or ''
        if tag == 'bool':
            return t == 'true'
        if tag in ('number', 'longlong', 'uint', 'ulonglong'):
            return int(t)
        if tag in ('double', 'float'):
            return float(t)
        if tag in ('enum', 'set'):
            return _enum(t, owner)
        if tag == 'size':
            return QtCore.QSize(n('width'), n('height'))
        if tag == 'rect':
            return QtCore.QRect(n('x'), n('y'), n('width'), n('height'))
        if tag == 'point':
            return QtCore.QPoint(n('x'), n('y'))
        if tag == 'stringlist':
            return [self.text(s) for s in el.findall('string')]
        if tag == 'color':
            return QtGui.QColor(n('red'), n('green'), n('blue'), int(el.get('alpha') or 255))
        if tag == 'font':
            f = QtGui.QFont()
            for c in el:
                v = c.text or ''
                if c.tag == 'family':
                    f.setFamily(v)
                elif c.tag == 'pointsize':
                    f.setPointSize(int(v))
                elif c.tag in ('bold', 'italic', 'underline', 'strikeout'):
                    getattr(f, {'strikeout': 'setStrikeOut'}.get(c.tag, f'set{c.tag.capitalize()}'))(v == 'true')
            return f
        if tag == 'sizepolicy':
            P = QtWidgets.QSizePolicy
            p = P(getattr(P, el.get('hsizetype') or 'Preferred'), getattr(P, el.get('vsizetype') or 'Preferred'))
            p.setHorizontalStretch(n('horstretch'))
            p.setVerticalStretch(n('verstretch'))
            return p
        if tag in ('iconset', 'pixmap'):
            name = (el.findtext('normaloff') or t or '').strip()
            made = QtGui.QIcon if tag == 'iconset' else QtGui.QPixmap
            return made(self.path(name)) if name else made()
        if tag == 'date':
            return QtCore.QDate(n('year'), n('month'), n('day'))
        if tag == 'time':
            return QtCore.QTime(n('hour'), n('minute'), n('second'))
        if tag == 'datetime':
            return QtCore.QDateTime(n('year'), n('month'), n('day'), n('hour'), n('minute'), n('second'))
        if tag == 'url':
            return QtCore.QUrl(el.findtext('string') or '')
        if tag == 'cursorShape':
            return QtGui.QCursor(getattr(Qt, t))
        return None

    def properties(self, el, thing, skip=()):
        props = [(p.get('name'), p) for p in el.findall('property')]
        # A range before the value that has to fit in it
        props.sort(key=lambda p: {'value': 2, 'checked': 2, 'currentIndex': 3}.get(p[0], 0))
        for name, prop in props:
            if name in skip or name in _SKIP:
                continue
            v = self.value(prop, type(thing))
            if v is None:
                continue
            if name == 'buddy':
                self.later.append(lambda t=thing, v=v: v in self.named and t.setBuddy(self.named[v]))
            elif name == 'currentIndex':
                self.later.append(lambda t=thing, v=v: t.setCurrentIndex(v))
            elif name == 'orientation' and isinstance(thing, QtWidgets.QFrame) and not hasattr(type(thing), 'setOrientation'):
                thing.setFrameShape(QtWidgets.QFrame.HLine if v == Qt.Horizontal else QtWidgets.QFrame.VLine)
            else:
                setter = getattr(type(thing), f'set{name[0].upper()}{name[1:]}', None)
                if setter is not None:
                    setter(thing, v)
                else:
                    thing.setProperty(name, v)

    # Things

    def keep(self, name, thing):
        if name:
            thing.setObjectName(name)
            self.named[name] = thing
            if self.top is not None and thing is not self.top:
                setattr(self.top, name, thing)

    def widget(self, el, parent, made=None):
        kind, name = el.get('class'), el.get('name')
        if made is None:
            if kind == 'Line':
                w = QtWidgets.QFrame(parent)
                way = el.find("property[@name='orientation']/enum")
                w.setFrameShape(QtWidgets.QFrame.VLine if way is not None and 'Vertical' in way.text else QtWidgets.QFrame.HLine)
            else:
                w = self.cls(kind)(parent)
        else:
            w = made
        self.keep(name, w)
        self.properties(el, w, ('orientation',) if kind == 'Line' else () if made is None else ('geometry',))
        if made is not None:
            size = el.find("property[@name='geometry']/rect")
            if size is not None:
                w.resize(int(size.findtext('width')), int(size.findtext('height')))
        attributes = {a.get('name'): a for a in el.findall('attribute')}
        group = attributes.get('buttonGroup')
        if group is not None:
            g = self.value(group, None)
            if g not in self.named:
                self.keep(g, QtWidgets.QButtonGroup(self.top))
            self.named[g].addButton(w)
        self.items(el, w)
        for child in el:
            if child.tag == 'widget':
                self.place(child, self.widget(child, w), w)
            elif child.tag == 'layout':
                self.layout(child, w)
            elif child.tag == 'action':
                self.keep(child.get('name'), a := QtWidgets.QAction(self.top))
                self.properties(child, a)
            elif child.tag == 'actiongroup':
                self.keep(child.get('name'), QtWidgets.QActionGroup(self.top))
        if el.find('addaction') is not None:
            self.later.append(lambda: self.actions(el, w))  # a form's actions come after its widgets
        self.headers(attributes, w)
        return w

    def actions(self, el, w):
        for a in el.findall('addaction'):
            n = a.get('name')
            if n == 'separator':
                w.addSeparator()
            elif n in self.named:
                t = self.named[n]
                w.addAction(t.menuAction() if isinstance(t, QtWidgets.QMenu) else t)

    def headers(self, attributes, w):
        for name, a in attributes.items():
            for start, get in (('horizontalHeader', 'horizontalHeader'), ('verticalHeader', 'verticalHeader'),
                               ('header', 'header')):
                if name.startswith(start) and hasattr(type(w), get):
                    setter = getattr(type(getattr(w, get)()), 'set' + name[len(start):], None)
                    if setter:
                        setter(getattr(w, get)(), self.value(a, None))
                    break

    def place(self, el, w, parent):
        """Pages, panes and bars go where their container wants them."""
        attributes = {a.get('name'): self.value(a, None) for a in el.findall('attribute')}
        if isinstance(parent, QtWidgets.QToolBox):
            parent.addItem(w, attributes.get('label') or '')
        elif isinstance(parent, QtWidgets.QTabWidget):
            i = parent.addTab(w, attributes.get('icon') or QtGui.QIcon(), attributes.get('title') or '')
            if attributes.get('toolTip'):
                parent.setTabToolTip(i, attributes['toolTip'])
        elif isinstance(parent, (QtWidgets.QStackedWidget, QtWidgets.QSplitter)):
            parent.addWidget(w)
        elif isinstance(parent, (QtWidgets.QScrollArea, QtWidgets.QDockWidget)):
            parent.setWidget(w)
        elif isinstance(parent, QtWidgets.QMainWindow):
            if isinstance(w, QtWidgets.QMenuBar):
                parent.setMenuBar(w)
            elif isinstance(w, QtWidgets.QStatusBar):
                parent.setStatusBar(w)
            elif isinstance(w, QtWidgets.QToolBar):
                parent.addToolBar(w)
            elif isinstance(w, QtWidgets.QDockWidget):
                parent.addDockWidget(Qt.RightDockWidgetArea, w)
            else:
                parent.setCentralWidget(w)
        elif hasattr(type(parent), 'setWidget') and not isinstance(parent, QtWidgets.QFormLayout):
            parent.setWidget(w)

    def layout(self, el, parent):
        made = self.cls(el.get('class'))()
        self.keep(el.get('name'), made)
        margins, spacing = {}, None
        for p in el.findall('property'):
            name = p.get('name')
            v = self.value(p, type(made))
            if name.endswith('Margin'):
                margins[name[:-6]] = v
            elif name == 'margin':
                margins = dict.fromkeys(('left', 'top', 'right', 'bottom'), v)
            elif name == 'spacing':
                made.setSpacing(v)
            else:
                setter = getattr(type(made), f'set{name[0].upper()}{name[1:]}', None)
                if setter:
                    setter(made, v)
        if not margins and type(parent) is QtWidgets.QWidget and parent._pos and not parent._in_layout and not parent.isWindow():
            margins = dict.fromkeys(('left', 'top', 'right', 'bottom'), 0)  # a layout placed by hand on a form has none
        if margins:
            made.setContentsMargins(*(margins.get(k, 9) for k in ('left', 'top', 'right', 'bottom')))
        owner = parent
        while isinstance(owner, tuple):
            owner = owner[0]
        for item in el.findall('item'):
            child = next((c for c in item if c.tag in ('widget', 'layout', 'spacer')), None)
            if child is None:
                continue
            if child.tag == 'widget':
                thing = self.widget(child, owner)
            elif child.tag == 'layout':
                thing = self.layout(child, (owner,))
            else:
                thing = self.spacer(child)
            align = _enum(item.get('alignment')) if item.get('alignment') else 0
            if isinstance(made, QtWidgets.QGridLayout):
                made._put(thing, int(item.get('row') or 0), int(item.get('column') or 0), int(item.get('rowspan') or 1),
                          int(item.get('colspan') or 1), Qt.AlignmentFlag(int(align)))
            elif isinstance(made, QtWidgets.QFormLayout):
                role = 2 if int(item.get('colspan') or 1) > 1 else int(item.get('column') or 0)
                made._put(int(item.get('row') or 0), thing, role)
            else:
                made._insert(-1, thing, 0, align)
        for key, setter in (('stretch', 'setStretch'), ('columnstretch', 'setColumnStretch'), ('rowstretch', 'setRowStretch')):
            for n, v in enumerate((el.get(key) or '').split(',')):
                if v.strip() and int(v) and hasattr(type(made), setter) and (key != 'stretch' or n < made.count()):
                    getattr(made, setter)(n, int(v))
        if not isinstance(parent, tuple):
            parent.setLayout(made)
        return made

    def spacer(self, el):
        P = QtWidgets.QSizePolicy
        size = el.find("property[@name='sizeHint']/size")
        w, h = (int(size.findtext('width')), int(size.findtext('height'))) if size is not None else (0, 0)
        vertical = 'Vertical' in (el.findtext("property[@name='orientation']/enum") or '')
        kind = (el.findtext("property[@name='sizeType']/enum") or 'QSizePolicy::Expanding').split('::')[-1]
        policy = getattr(P, kind)
        made = QtWidgets.QSpacerItem(w, h, *((P.Minimum, policy) if vertical else (policy, P.Minimum)))
        if el.get('name') and self.top is not None:
            setattr(self.top, el.get('name'), made)
        return made

    def items(self, el, w):
        def props(i):
            return {p.get('name'): self.value(p, None) for p in i.findall('property')}

        if isinstance(w, QtWidgets.QComboBox):
            for i in el.findall('item'):
                p = props(i)
                w.addItem(p.get('icon') or QtGui.QIcon(), p.get('text') or '')
        elif isinstance(w, QtWidgets.QListWidget):
            for i in el.findall('item'):
                p = props(i)
                made = QtWidgets.QListWidgetItem(p.get('text') or '')
                if p.get('checkState') is not None:
                    made.setCheckState(p['checkState'])
                w.addItem(made)
        elif isinstance(w, QtWidgets.QTableWidget):
            columns, rows = el.findall('column'), el.findall('row')
            if columns:
                w.setColumnCount(len(columns))
                w.setHorizontalHeaderLabels([props(c).get('text') or '' for c in columns])
            if rows:
                w.setRowCount(len(rows))
                w.setVerticalHeaderLabels([props(r).get('text') or '' for r in rows])
            for i in el.findall('item'):
                w.setItem(int(i.get('row')), int(i.get('column')), QtWidgets.QTableWidgetItem(props(i).get('text') or ''))
        elif isinstance(w, QtWidgets.QTreeWidget):
            columns = el.findall('column')
            if columns:
                w.setHeaderLabels([props(c).get('text') or '' for c in columns])

            def walk(node, parent):
                for i in node.findall('item'):
                    texts = [self.value(p, None) for p in i.findall("property[@name='text']")]
                    walk(i, QtWidgets.QTreeWidgetItem(parent, [t or '' for t in texts]))

            walk(el, w)

    def build(self, made=None, holder=None):
        el = self.root.find('widget')
        self.top = holder if holder is not None else made
        if self.top is None:
            self.top = made = self.cls(el.get('class'))()
        w = self.widget(el, None, made)
        for run in self.later:
            run()
        for c in self.root.iter('connection'):
            a, b = self.named.get(c.findtext('sender')), self.named.get(c.findtext('receiver'))
            signal, slot = ((c.findtext(k) or '').split('(')[0] for k in ('signal', 'slot'))
            if a is not None and b is not None and hasattr(type(b), slot) and hasattr(type(a), signal):
                getattr(a, signal).connect(getattr(b, slot))
        QMetaObject.connectSlotsByName(self.top if isinstance(self.top, QObject) else w)
        return w


def _where(source, frame_file=''):
    folder = os.path.dirname(os.path.abspath(source)) if isinstance(source, (str, os.PathLike)) else ''
    # The package a relative custom widget module belongs to
    package = next((m.__name__.rpartition('.')[0] or m.__name__ for m in list(sys.modules.values()) if getattr(
        m, '__file__', None) and os.path.dirname(m.__file__) == folder), '') if folder else ''
    return folder, package


def loadUi(source, baseinstance=None, package='', resource_suffix='_rc'):
    folder, own = _where(source)
    return _Reader(source, folder, package=package or own).build(baseinstance)


def loadUiType(source, from_imports=False, resource_suffix='_rc', import_from='.'):
    """The form as a class with `setupUi`, and the Qt class it is meant for."""
    folder, package = _where(source)
    first = _Reader(source, folder, package=package)
    top = first.root.find('widget')

    class Form:
        def setupUi(self, target):
            _Reader(source, folder, package=package).build(target, self)

        def retranslateUi(self, target):
            pass

    Form.__name__ = Form.__qualname__ = f'Ui_{top.get("name")}'
    kind = top.get('class')
    return Form, first.cls(first.custom[kind][0] if kind in first.custom and kind not in QtWidgets.__dict__ else kind)


def compileUi(*_, **__):
    from .._host import absent

    absent('uic.compileUi')
