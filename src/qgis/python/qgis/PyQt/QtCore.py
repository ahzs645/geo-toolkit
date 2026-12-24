import datetime as _dt
import fnmatch
import inspect
import json
import os
import re
import struct
import sys
import tempfile
import time
import uuid
import weakref
from enum import IntEnum
from urllib.parse import parse_qsl, quote, unquote, urlencode, urljoin, urlsplit

from .. import _host
from .._enums import complete, scoped
from .._host import Checked, absent, module_getattr

QT_VERSION, QT_VERSION_STR, PYQT_VERSION, PYQT_VERSION_STR = 0x050F0F, '5.15.15', 0x050F0B, '5.15.11'


def qVersion():
    return QT_VERSION_STR


class Qt:
    pass


scoped(Qt, 'AlignmentFlag', flag=True, AlignLeft=1, AlignLeading=1, AlignRight=2, AlignTrailing=2, AlignHCenter=4,
       AlignJustify=8, AlignAbsolute=16, AlignTop=32, AlignBottom=64, AlignVCenter=128, AlignBaseline=256, AlignCenter=132,
       AlignHorizontal_Mask=31, AlignVertical_Mask=480)
scoped(Qt, 'Orientation', flag=True, Horizontal=1, Vertical=2)
scoped(Qt, 'CheckState', Unchecked=0, PartiallyChecked=1, Checked=2)
scoped(Qt, 'ItemDataRole', DisplayRole=0, DecorationRole=1, EditRole=2, ToolTipRole=3, StatusTipRole=4, WhatsThisRole=5,
       FontRole=6, TextAlignmentRole=7, BackgroundRole=8, ForegroundRole=9, CheckStateRole=10, AccessibleTextRole=11,
       AccessibleDescriptionRole=12, SizeHintRole=13, InitialSortOrderRole=14, UserRole=256)
Qt.BackgroundColorRole, Qt.TextColorRole = Qt.BackgroundRole, Qt.ForegroundRole
scoped(Qt, 'ItemFlag', flag=True, NoItemFlags=0, ItemIsSelectable=1, ItemIsEditable=2, ItemIsDragEnabled=4,
       ItemIsDropEnabled=8, ItemIsUserCheckable=16, ItemIsEnabled=32, ItemIsAutoTristate=64, ItemIsTristate=64,
       ItemNeverHasChildren=128, ItemIsUserTristate=256)
Qt.ItemFlags = Qt.ItemFlag
scoped(Qt, 'MouseButton', flag=True, NoButton=0, LeftButton=1, RightButton=2, MiddleButton=4, MidButton=4, BackButton=8,
       ForwardButton=16)
scoped(Qt, 'KeyboardModifier', flag=True, NoModifier=0, ShiftModifier=0x2000000, ControlModifier=0x4000000,
       AltModifier=0x8000000, MetaModifier=0x10000000, KeypadModifier=0x20000000)
scoped(Qt, 'Modifier', flag=True, SHIFT=0x2000000, CTRL=0x4000000, ALT=0x8000000, META=0x10000000)
scoped(Qt, 'Key', {f'Key_{chr(c)}': c for c in (*range(48, 58), *range(65, 91))}, Key_Space=32, Key_Plus=43, Key_Comma=44,
       Key_Minus=45, Key_Period=46, Key_Slash=47, Key_Equal=61, Key_Escape=0x1000000, Key_Tab=0x1000001,
       Key_Backtab=0x1000002, Key_Backspace=0x1000003, Key_Return=0x1000004, Key_Enter=0x1000005, Key_Insert=0x1000006,
       Key_Delete=0x1000007, Key_Home=0x1000010, Key_End=0x1000011, Key_Left=0x1000012, Key_Up=0x1000013,
       Key_Right=0x1000014, Key_Down=0x1000015, Key_PageUp=0x1000016, Key_PageDown=0x1000017, Key_Shift=0x1000020,
       Key_Control=0x1000021, Key_Meta=0x1000022, Key_Alt=0x1000023, Key_AltGr=0x1001103,
       **{f'Key_F{i}': 0x1000030 + i - 1 for i in range(1, 13)})
scoped(Qt, 'PenStyle', NoPen=0, SolidLine=1, DashLine=2, DotLine=3, DashDotLine=4, DashDotDotLine=5, CustomDashLine=6)
scoped(Qt, 'PenCapStyle', FlatCap=0, SquareCap=16, RoundCap=32)
scoped(Qt, 'PenJoinStyle', MiterJoin=0, BevelJoin=64, RoundJoin=128)
scoped(Qt, 'BrushStyle', NoBrush=0, SolidPattern=1, Dense1Pattern=2, Dense2Pattern=3, Dense3Pattern=4, Dense4Pattern=5,
       Dense5Pattern=6, Dense6Pattern=7, Dense7Pattern=8, HorPattern=9, VerPattern=10, CrossPattern=11, BDiagPattern=12,
       FDiagPattern=13, DiagCrossPattern=14, LinearGradientPattern=15, RadialGradientPattern=16, TexturePattern=24)
scoped(Qt, 'GlobalColor', color0=0, color1=1, black=2, white=3, darkGray=4, gray=5, lightGray=6, red=7, green=8, blue=9,
       cyan=10, magenta=11, yellow=12, darkRed=13, darkGreen=14, darkBlue=15, darkCyan=16, darkMagenta=17, darkYellow=18,
       transparent=19)
scoped(Qt, 'CursorShape', _='ArrowCursor UpArrowCursor CrossCursor WaitCursor IBeamCursor SizeVerCursor SizeHorCursor '
       'SizeBDiagCursor SizeFDiagCursor SizeAllCursor BlankCursor SplitVCursor SplitHCursor PointingHandCursor '
       'ForbiddenCursor WhatsThisCursor BusyCursor OpenHandCursor ClosedHandCursor')
scoped(Qt, 'DockWidgetArea', flag=True, NoDockWidgetArea=0, LeftDockWidgetArea=1, RightDockWidgetArea=2, TopDockWidgetArea=4,
       BottomDockWidgetArea=8, AllDockWidgetAreas=15)
scoped(Qt, 'ToolBarArea', flag=True, NoToolBarArea=0, LeftToolBarArea=1, RightToolBarArea=2, TopToolBarArea=4,
       BottomToolBarArea=8, AllToolBarAreas=15)
scoped(Qt, 'WindowType', flag=True, Widget=0, Window=1, Dialog=3, Sheet=5, Popup=9, Tool=11, ToolTip=13, SplashScreen=15,
       CustomizeWindowHint=0x2000000, FramelessWindowHint=0x800, WindowTitleHint=0x1000, WindowSystemMenuHint=0x2000,
       WindowMinimizeButtonHint=0x4000, WindowMaximizeButtonHint=0x8000, WindowMinMaxButtonsHint=0xC000,
       WindowContextHelpButtonHint=0x10000, WindowStaysOnTopHint=0x40000, WindowCloseButtonHint=0x8000000)
Qt.WindowFlags = Qt.WindowType
scoped(Qt, 'WindowModality', NonModal=0, WindowModal=1, ApplicationModal=2)
scoped(Qt, 'WindowState', flag=True, WindowNoState=0, WindowMinimized=1, WindowMaximized=2, WindowFullScreen=4,
       WindowActive=8)
scoped(Qt, 'WidgetAttribute', WA_DeleteOnClose=55, WA_TransparentForMouseEvents=51, WA_TranslucentBackground=120,
       WA_NoSystemBackground=9, WA_StyledBackground=93, WA_ShowWithoutActivating=98, WA_Hover=74, WA_QuitOnClose=76,
       WA_OpaquePaintEvent=4, WA_MacAlwaysShowToolWindow=96, WA_AlwaysShowToolTips=84)
scoped(Qt, 'FocusPolicy', NoFocus=0, TabFocus=1, ClickFocus=2, StrongFocus=11, WheelFocus=15)
scoped(Qt, 'FocusReason', _='MouseFocusReason TabFocusReason BacktabFocusReason ActiveWindowFocusReason PopupFocusReason '
       'ShortcutFocusReason MenuBarFocusReason OtherFocusReason')
scoped(Qt, 'ScrollBarPolicy', _='ScrollBarAsNeeded ScrollBarAlwaysOff ScrollBarAlwaysOn')
scoped(Qt, 'SortOrder', AscendingOrder=0, DescendingOrder=1)
scoped(Qt, 'CaseSensitivity', CaseInsensitive=0, CaseSensitive=1)
scoped(Qt, 'TextFormat', PlainText=0, RichText=1, AutoText=2, MarkdownText=3)
scoped(Qt, 'TextElideMode', _='ElideLeft ElideRight ElideMiddle ElideNone')
scoped(Qt, 'TextFlag', flag=True, TextSingleLine=256, TextDontClip=512, TextExpandTabs=1024, TextShowMnemonic=2048,
       TextWordWrap=4096, TextWrapAnywhere=8192)
scoped(Qt, 'TextInteractionFlag', flag=True, NoTextInteraction=0, TextSelectableByMouse=1, TextSelectableByKeyboard=2,
       LinksAccessibleByMouse=4, LinksAccessibleByKeyboard=8, TextEditable=16, TextEditorInteraction=19,
       TextBrowserInteraction=13)
scoped(Qt, 'ToolButtonStyle', _='ToolButtonIconOnly ToolButtonTextOnly ToolButtonTextBesideIcon ToolButtonTextUnderIcon '
       'ToolButtonFollowStyle')
scoped(Qt, 'ContextMenuPolicy', _='NoContextMenu DefaultContextMenu ActionsContextMenu CustomContextMenu PreventContextMenu')
scoped(Qt, 'AspectRatioMode', _='IgnoreAspectRatio KeepAspectRatio KeepAspectRatioByExpanding')
scoped(Qt, 'TransformationMode', FastTransformation=0, SmoothTransformation=1)
scoped(Qt, 'LayoutDirection', LeftToRight=0, RightToLeft=1, LayoutDirectionAuto=2)
scoped(Qt, 'MatchFlag', flag=True, MatchExactly=0, MatchContains=1, MatchStartsWith=2, MatchEndsWith=3, MatchRegExp=4,
       MatchWildcard=5, MatchFixedString=8, MatchCaseSensitive=16, MatchWrap=32, MatchRecursive=64)
scoped(Qt, 'DateFormat', TextDate=0, ISODate=1, RFC2822Date=8, ISODateWithMs=9)
scoped(Qt, 'TimeSpec', _='LocalTime UTC OffsetFromUTC TimeZone')
scoped(Qt, 'DropAction', flag=True, IgnoreAction=0, CopyAction=1, MoveAction=2, LinkAction=4)
scoped(Qt, 'ConnectionType', AutoConnection=0, DirectConnection=1, QueuedConnection=2, BlockingQueuedConnection=3,
       UniqueConnection=0x80)
scoped(Qt, 'ArrowType', _='NoArrow UpArrow DownArrow LeftArrow RightArrow')
scoped(Qt, 'FillRule', OddEvenFill=0, WindingFill=1)
scoped(Qt, 'SizeHint', _='MinimumSize PreferredSize MaximumSize MinimumDescent')
scoped(Qt, 'ItemSelectionMode', _='ContainsItemShape IntersectsItemShape ContainsItemBoundingRect IntersectsItemBoundingRect')


# Values


class _Null:
    """QGIS's NULL: equal to None, false, and printed as NULL."""

    def __eq__(self, other):
        return other is None or isinstance(other, _Null)

    def __ne__(self, other):
        return not self == other

    def __bool__(self):
        return False

    def __hash__(self):
        return hash(None)

    def __repr__(self):
        return 'NULL'

    def __reduce__(self):
        return _null, ()

    def isNull(self):
        return True

    def isValid(self):
        return True

    def value(self):
        return None


NULL = _Null()


def _null():
    return NULL


class QMetaType(int):
    class Type(IntEnum):
        UnknownType, Bool, Int, UInt, LongLong, ULongLong, Double, QChar = 0, 1, 2, 3, 4, 5, 6, 7
        QVariantMap, QVariantList, QString, QStringList, QByteArray = 8, 9, 10, 11, 12
        QDate, QTime, QDateTime, QUrl, QColor, Float, QUuid = 14, 15, 16, 17, 67, 38, 30


for _k, _v in QMetaType.Type.__members__.items():
    setattr(QMetaType, _k, _v)


class QVariant:
    """PyQt turns variants into plain Python values: `QVariant(5)` is 5 and `QVariant()` is NULL."""

    Type = QMetaType.Type
    Invalid, Bool, Int, UInt, LongLong, ULongLong, Double, Char = (QMetaType.Type(i) for i in range(8))
    Map, List, String, StringList, ByteArray = (QMetaType.Type(i) for i in (8, 9, 10, 11, 12))
    Date, Time, DateTime, Url = (QMetaType.Type(i) for i in (14, 15, 16, 17))

    def __new__(cls, value=NULL):
        return NULL if value is None or value in tuple(QMetaType.Type) and isinstance(value, QMetaType.Type) else value

    @staticmethod
    def typeToName(kind):
        return {1: 'bool', 2: 'int', 4: 'qlonglong', 6: 'double', 10: 'QString', 14: 'QDate', 15: 'QTime',
                16: 'QDateTime'}.get(int(kind), QMetaType.Type(kind).name)


def _raw(v):
    return v.encode() if isinstance(v, str) else bytes(v)


class QByteArray(bytearray):
    """Bytes that change in place, as Qt's do. One of them alone reads as bytes, not a number."""

    def __init__(self, data=b'', fill=None):
        super().__init__(_raw(fill) * data if fill is not None else _raw(data))

    def __getitem__(self, i):
        return QByteArray(bytes(self)[i]) if isinstance(i, slice) else bytes(self)[i:i + 1 or None]

    def __iter__(self):
        return (bytes((b,)) for b in bytes(self))

    def __eq__(self, other):
        return bytes(self) == _raw(other) if isinstance(other, (str, bytes, bytearray)) else NotImplemented

    def __hash__(self):
        return hash(bytes(self))

    def __add__(self, other):
        return QByteArray(bytes(self) + bytes(other))

    def __str__(self):
        return str(bytes(self))

    def __repr__(self):
        return f'PyQt5.QtCore.QByteArray({bytes(self)})'

    def data(self):
        return bytes(self)

    constData = data

    def size(self):
        return len(self)

    length = size

    def count(self, part=None):
        return len(self) if part is None else bytes(self).count(_raw(part))

    def isEmpty(self):
        return not len(self)

    isNull = isEmpty

    def at(self, i):
        return self[i]

    def append(self, more):
        self.extend(_raw(more))
        return self

    push_back = append

    def prepend(self, more):
        self[0:0] = _raw(more)
        return self

    def insert(self, i, more):
        self[i:i] = _raw(more)
        return self

    def remove(self, i, n):
        del self[i:i + n]
        return self

    def resize(self, n):
        self[:] = bytes(self)[:n].ljust(n, b'\0')

    def chop(self, n):
        del self[len(self) - n:]

    truncate = resize

    def fill(self, c, n=-1):
        self[:] = _raw(c) * (n if n >= 0 else len(self))
        return self

    def replace(self, a, b, *rest):
        self[:] = bytes(self)[:a] + _raw(rest[0]) + bytes(self)[a + b:] if rest else bytes(self).replace(_raw(a), _raw(b))
        return self

    def left(self, n):
        return QByteArray(bytes(self)[:max(n, 0)])

    def right(self, n):
        return QByteArray(bytes(self)[len(self) - n:] if n < len(self) else self)

    def mid(self, i, n=-1):
        return QByteArray(bytes(self)[i:i + n] if n >= 0 else bytes(self)[i:])

    def indexOf(self, part, start=0):
        return bytes(self).find(_raw(part), start)

    def lastIndexOf(self, part, *_):
        return bytes(self).rfind(_raw(part))

    def contains(self, part):
        return _raw(part) in bytes(self)

    def startsWith(self, part):
        return bytes(self).startswith(_raw(part))

    def endsWith(self, part):
        return bytes(self).endswith(_raw(part))

    def split(self, at):
        return [QByteArray(b) for b in bytes(self).split(_raw(at))]

    def toUpper(self):
        return QByteArray(bytes(self).upper())

    def toLower(self):
        return QByteArray(bytes(self).lower())

    def trimmed(self):
        return QByteArray(bytes(self).strip())

    def simplified(self):
        return QByteArray(b' '.join(bytes(self).split()))

    def toInt(self, base=10):
        try:
            return int(bytes(self), base), True
        except ValueError:
            return 0, False

    toLong = toLongLong = toUInt = toInt

    def toDouble(self):
        try:
            return float(bytes(self)), True
        except ValueError:
            return 0.0, False

    toFloat = toDouble

    @staticmethod
    def number(v, *_):
        return QByteArray(str(v))

    def toBase64(self, *_):
        import base64

        return QByteArray(base64.b64encode(bytes(self)))

    def toHex(self, *_):
        return QByteArray(bytes(self).hex())

    def toPercentEncoding(self, *_):
        return QByteArray(quote(bytes(self), safe='~-._'))

    @staticmethod
    def fromPercentEncoding(data, *_):
        from urllib.parse import unquote_to_bytes

        return QByteArray(unquote_to_bytes(bytes(data)))

    @staticmethod
    def fromBase64(data, *_):
        import base64

        return QByteArray(base64.b64decode(bytes(data)))

    @staticmethod
    def fromHex(data):
        return QByteArray(bytes.fromhex(bytes(data).decode()))


class _Pair(Checked):
    __slots__ = ('_a', '_b')
    _whole = False

    def __init__(self, a=0, b=0):
        if isinstance(a, _Pair):
            a, b = a._a, a._b
        self._a, self._b = (int(a), int(b)) if self._whole else (float(a), float(b))

    def _new(self, a, b):
        return type(self)(round(a), round(b)) if self._whole else type(self)(a, b)

    def __eq__(self, o):
        return isinstance(o, _Pair) and (self._a, self._b) == (o._a, o._b)

    def __hash__(self):
        return hash((self._a, self._b))

    def __add__(self, o):
        return self._new(self._a + o._a, self._b + o._b)

    def __sub__(self, o):
        return self._new(self._a - o._a, self._b - o._b)

    def __mul__(self, k):
        return self._new(self._a * k, self._b * k)

    __rmul__ = __mul__

    def __truediv__(self, k):
        return self._new(self._a / k, self._b / k)

    def __neg__(self):
        return self._new(-self._a, -self._b)

    def __bool__(self):
        return bool(self._a or self._b)

    def __repr__(self):
        return f'{type(self).__name__}({self._a}, {self._b})'

    def isNull(self):
        return not self._a and not self._b


class QPointF(_Pair):
    __slots__ = ()

    def x(self):
        return self._a

    def y(self):
        return self._b

    def setX(self, v):
        self._a = v

    def setY(self, v):
        self._b = v

    def toPoint(self):
        return QPoint(round(self._a), round(self._b))

    def toPointF(self):
        return QPointF(self._a, self._b)

    def manhattanLength(self):
        return abs(self._a) + abs(self._b)


class QPoint(QPointF):
    __slots__ = ()
    _whole = True


class QSizeF(_Pair):
    __slots__ = ()

    def width(self):
        return self._a

    def height(self):
        return self._b

    def setWidth(self, v):
        self._a = v

    def setHeight(self, v):
        self._b = v

    def isValid(self):
        return self._a >= 0 and self._b >= 0

    def isEmpty(self):
        return self._a <= 0 or self._b <= 0

    def scaled(self, *a):
        w, h = (a[0]._a, a[0]._b) if isinstance(a[0], _Pair) else a[:2]
        mode = a[-1]
        if mode == Qt.IgnoreAspectRatio or not self._a or not self._b:
            return self._new(w, h)
        k = (min if mode == Qt.KeepAspectRatio else max)(w / self._a, h / self._b)
        return self._new(self._a * k, self._b * k)

    def expandedTo(self, o):
        return self._new(max(self._a, o._a), max(self._b, o._b))

    def boundedTo(self, o):
        return self._new(min(self._a, o._a), min(self._b, o._b))


class QSize(QSizeF):
    __slots__ = ()
    _whole = True

    def __init__(self, a=-1, b=-1):
        super().__init__(a, b)


class QRectF(Checked):
    """Left, top, width, height. A QRect's right and bottom are one less than the sum, as in Qt."""

    _point, _size, _edge = QPointF, QSizeF, 0

    def __init__(self, *a):
        if len(a) == 1:
            a = (a[0]._x, a[0]._y, a[0]._w, a[0]._h)
        elif len(a) == 2:
            p, q = a
            a = (p.x(), p.y(), q.width(), q.height()) if isinstance(q, QSizeF) else (
                p.x(), p.y(), q.x() - p.x() + self._edge, q.y() - p.y() + self._edge)
        self._x, self._y, self._w, self._h = a or (0, 0, 0, 0)

    def x(self):
        return self._x

    def y(self):
        return self._y

    left, top = x, y

    def width(self):
        return self._w

    def height(self):
        return self._h

    def right(self):
        return self._x + self._w - self._edge

    def bottom(self):
        return self._y + self._h - self._edge

    def size(self):
        return self._size(self._w, self._h)

    def center(self):
        x, y = self._x + (self._w - self._edge) / 2, self._y + (self._h - self._edge) / 2
        return self._point(int(x // 1), int(y // 1)) if self._edge else self._point(x, y)

    def topLeft(self):
        return self._point(self._x, self._y)

    def topRight(self):
        return self._point(self.right(), self._y)

    def bottomLeft(self):
        return self._point(self._x, self.bottom())

    def bottomRight(self):
        return self._point(self.right(), self.bottom())

    def adjusted(self, a, b, c, d):
        return type(self)(self._x + a, self._y + b, self._w + c - a, self._h + d - b)

    def translated(self, *a):
        dx, dy = (a[0].x(), a[0].y()) if len(a) == 1 else a
        return type(self)(self._x + dx, self._y + dy, self._w, self._h)

    def _set(self, l=None, t=None, r=None, b=None):
        l0, t0, r0, b0 = self._x, self._y, self._x + self._w, self._y + self._h
        l, t, r, b = (n if n is not None else o for n, o in zip((l, t, r, b), (l0, t0, r0, b0)))
        self._x, self._y, self._w, self._h = l, t, r - l, b - t

    def setLeft(self, v):
        self._set(l=v)

    def setTop(self, v):
        self._set(t=v)

    def setRight(self, v):
        self._set(r=v + self._edge)

    def setBottom(self, v):
        self._set(b=v + self._edge)

    def setWidth(self, v):
        self._w = v

    def setHeight(self, v):
        self._h = v

    def setX(self, v):
        self._set(l=v)

    def setY(self, v):
        self._set(t=v)

    def setTopLeft(self, p):
        self._set(l=p.x(), t=p.y())

    def setBottomRight(self, p):
        self._set(r=p.x() + self._edge, b=p.y() + self._edge)

    def setRect(self, *a):
        self._x, self._y, self._w, self._h = a

    def moveTo(self, *a):
        self._x, self._y = (a[0].x(), a[0].y()) if len(a) == 1 else a

    def moveCenter(self, p):
        self._x, self._y = p.x() - self._w / 2, p.y() - self._h / 2

    def normalized(self):
        x, y, w, h = self._x, self._y, self._w, self._h
        return type(self)(min(x, x + w), min(y, y + h), abs(w), abs(h))

    def isNull(self):
        return not self._w and not self._h

    def isEmpty(self):
        return self._w <= 0 or self._h <= 0

    def isValid(self):
        return self._w > 0 and self._h > 0

    def contains(self, *a):
        if isinstance(a[0], QRectF):
            o = a[0]
            return self._x <= o._x and self._y <= o._y and self.right() >= o.right() and self.bottom() >= o.bottom()
        x, y = (a[0].x(), a[0].y()) if isinstance(a[0], _Pair) else a[:2]
        return self._x <= x <= self.right() and self._y <= y <= self.bottom()

    def intersected(self, o):
        l, t = max(self._x, o._x), max(self._y, o._y)
        r, b = min(self._x + self._w, o._x + o._w), min(self._y + self._h, o._y + o._h)
        return type(self)(l, t, r - l, b - t) if r > l and b > t else type(self)()

    __and__ = intersected

    def intersects(self, o):
        return not self.intersected(o).isNull()

    def united(self, o):
        if self.isNull():
            return type(self)(o)
        l, t = min(self._x, o._x), min(self._y, o._y)
        return type(self)(l, t, max(self._x + self._w, o._x + o._w) - l, max(self._y + self._h, o._y + o._h) - t)

    __or__ = united

    def getRect(self):
        return self._x, self._y, self._w, self._h

    def getCoords(self):
        return self._x, self._y, self.right(), self.bottom()

    def toRect(self):
        return QRect(round(self._x), round(self._y), round(self._w), round(self._h))

    def __eq__(self, o):
        return isinstance(o, QRectF) and self.getRect() == o.getRect()

    def __repr__(self):
        return f'{type(self).__name__}({self._x}, {self._y}, {self._w}, {self._h})'


class QRect(QRectF):
    _point, _size, _edge = QPoint, QSize, 1


class QLineF(Checked):
    def __init__(self, *a):
        self._p = [QPointF(a[0]), QPointF(a[1])] if len(a) == 2 else [QPointF(*a[:2]), QPointF(*a[2:])] if a else [
            QPointF(), QPointF()]

    def p1(self):
        return self._p[0]

    def p2(self):
        return self._p[1]

    def dx(self):
        return self._p[1].x() - self._p[0].x()

    def dy(self):
        return self._p[1].y() - self._p[0].y()

    def length(self):
        return (self.dx() ** 2 + self.dy() ** 2) ** 0.5


QLine = QLineF

# Objects and signals

_senders = []


def _arity(slot):
    """How many arguments a slot takes: PyQt drops the ones it has no room for."""
    fixed = getattr(slot, '_slot_args', None)
    if fixed is not None:
        return fixed
    try:
        params = inspect.signature(slot).parameters.values()
    except (TypeError, ValueError):
        return None
    if any(p.kind == p.VAR_POSITIONAL for p in params):
        return None
    return sum(p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD) for p in params)


class pyqtSignal:
    def __init__(self, *types, name=None, arguments=None, revision=0):
        overloads = types and all(isinstance(t, (list, tuple)) for t in types)
        self.overloads = [tuple(t) for t in types] if overloads else [tuple(types)]
        self.name = name

    def __set_name__(self, owner, name):
        if self.name and self.name != name and self.name not in owner.__dict__:
            setattr(owner, self.name, self)  # reached by its Qt name too
        self.name = self.name or name

    def __get__(self, obj, owner=None):
        if obj is None:
            return self
        bound = obj.__dict__.setdefault('<signals>', {})
        if self.name not in bound:
            bound[self.name] = pyqtBoundSignal(obj, self)
        return bound[self.name]


class pyqtBoundSignal:
    def __init__(self, obj, signal, key=None):
        self._obj, self._signal, self._key, self._slots, self._keyed = weakref.ref(obj), signal, key, [], {}
        self.signal = f'2{signal.name}({",".join(getattr(t, "__name__", str(t)) for t in signal.overloads[0])})'

    def __getitem__(self, types):
        types = types if isinstance(types, tuple) else (types,)
        first = self._signal.overloads[0]
        if types == first or first and types[0] is not str and first[0] is not str:
            return self
        if types[0] in ('QString', str) and first[:1] not in ((str,), ('QString',)):
            return self._keyed.setdefault('str', pyqtBoundSignal(self._obj(), self._signal, 'str'))
        return self

    def connect(self, slot, type=0, no_receiver_check=False):
        if isinstance(slot, pyqtBoundSignal):
            n = len(slot._signal.overloads[0])
        elif callable(slot):
            n = _arity(slot)
        else:
            raise TypeError(f"argument 1 has unexpected type '{slot.__class__.__name__}'")
        handle = (slot, n, type)
        self._slots.append(handle)
        return handle

    def disconnect(self, slot=None):
        before = len(self._slots)
        if slot is None:
            self._slots.clear()
        else:
            for i, entry in enumerate(self._slots):
                if entry is slot or entry[0] == slot:
                    del self._slots[i]
                    break
        if len(self._slots) == before:
            raise TypeError('disconnect() failed between signal and slot' if slot else "'method' object is not connected")

    def emit(self, *args):
        obj = self._obj()
        if obj is None or getattr(obj, '_blocked', False):
            return
        for slot, n, kind in list(self._slots):
            send = args if n is None else args[:n]
            if int(kind) & 3 == 2:
                _host.later(0, lambda s=slot, a=send: _call(obj, s, a))
            else:
                _call(obj, slot, send)

    __call__ = emit

    def __eq__(self, other):
        return self is other

    __hash__ = object.__hash__


def _call(sender, slot, args):
    _senders.append(sender)
    try:
        slot.emit(*args) if isinstance(slot, pyqtBoundSignal) else slot(*args)
    except Exception:
        _host.report()
    finally:
        _senders.pop()


def pyqtSlot(*types, name=None, result=None, revision=0):
    def mark(fn):
        fn._slot_args = len(types) + ('.' in fn.__qualname__ and not isinstance(fn, staticmethod)) * 0
        return fn

    return mark




class pyqtProperty(property):
    """`@pyqtProperty(float)` before a getter, or `x = pyqtProperty(float, get, set)`."""

    def __new__(cls, kind=None, fget=None, fset=None, freset=None, fdel=None, doc=None, **_):
        if fget is None and not (callable(kind) and not isinstance(kind, type)):
            return lambda f: property(f, None, fdel, doc)
        return property(fget or kind, fset, fdel, doc)

Signal, Slot = pyqtSignal, pyqtSlot


def _skipped(self, own, args, kwargs):
    """A plugin may start a base further up than its own: `QWidget.__init__(self)` in a `QMainWindow`. PyQt then still makes the
    main window, so its own start runs here instead. True when it did."""
    if sys._getframe(2).f_globals.get('__name__', '').startswith('qgis.'):
        return False
    nearest = next(k for k in type(self).__mro__ if k.__module__.startswith('qgis.'))
    if nearest.__init__ is own or self.__dict__.get('<starting>'):
        return False
    nearest.__init__(self, *args, **kwargs)
    return True


class QObject(Checked):
    destroyed = pyqtSignal(object)
    objectNameChanged = pyqtSignal(str)

    def __new__(cls, *args, **kwargs):
        self = object.__new__(cls)
        self.__dict__.update(_children=[], _parent=None, _name='', _props={}, _blocked=False, _filters=[], _gone=False)
        return self

    def __init__(self, parent=None, **kwargs):
        if _skipped(self, QObject.__init__, () if parent is None else (parent,), kwargs):
            return
        if parent is not None and isinstance(parent, QObject):
            QObject.setParent(self, parent)
        rest = {}
        for key, value in kwargs.items():
            if isinstance(getattr(type(self), key, None), pyqtSignal):
                getattr(self, key).connect(value)
            elif callable(put := getattr(type(self), f'set{key[0].upper()}{key[1:]}', None)):
                put(self, value)
            else:
                rest[key] = value
        # What Qt doesn't know goes on to the plugin's own classes beside this one
        after = type(self).__mro__[type(self).__mro__.index(Checked) + 1:]
        if any('__init__' in k.__dict__ for k in after if k is not object):
            super(Checked, self).__init__(**rest)
        elif rest:
            raise TypeError(f"'{next(iter(rest))}' is an unknown keyword argument")

    def parent(self):
        return self._parent

    def setParent(self, parent, *_):
        if self._parent is not None and self in self._parent._children:
            self._parent._children.remove(self)
        self._parent = parent
        if parent is not None:
            parent._children.append(self)

    def children(self):
        return list(self._children)

    def objectName(self):
        return self._name

    def setObjectName(self, name):
        self._name = str(name)

    def _descendants(self):
        for child in self._children:
            yield child
            yield from child._descendants()

    def findChildren(self, kind=None, name=None, options=None):
        kinds = kind if isinstance(kind, tuple) else (kind or QObject,)
        test = (lambda o: True) if name is None or name == '' else (
            (lambda o: name.search(o._name)) if hasattr(name, 'search') else (lambda o: o._name == name))
        return [o for o in self._descendants() if isinstance(o, kinds) and test(o)]

    def findChild(self, kind=None, name=None, options=None):
        return next(iter(self.findChildren(kind, name)), None)

    def property(self, name):
        if name in self._props:
            return self._props[name]
        getter = getattr(type(self), name, None)
        return getter(self) if callable(getter) else None

    def setProperty(self, name, value):
        setter = getattr(type(self), f'set{name[:1].upper()}{name[1:]}', None)
        if setter:
            setter(self, value)
        else:
            self._props[name] = value
        return bool(setter)

    def dynamicPropertyNames(self):
        return [QByteArray(k) for k in self._props]

    def blockSignals(self, on):
        was, self._blocked = self._blocked, bool(on)
        return was

    def signalsBlocked(self):
        return self._blocked

    def sender(self):
        return _senders[-1] if _senders else None

    def tr(self, text, *_):
        return text

    def deleteLater(self):
        _host.later(0, self._destroy)

    def _destroy(self):
        if self._gone:
            return
        self.__dict__['_gone'] = True
        for child in list(self._children):
            child._destroy()
        QObject.setParent(self, None)
        self.destroyed.emit(self)

    def installEventFilter(self, watcher):
        self._filters.insert(0, watcher)

    def removeEventFilter(self, watcher):
        if watcher in self._filters:
            self._filters.remove(watcher)

    def eventFilter(self, obj, event):
        return False

    def event(self, event):
        return False

    def inherits(self, name):
        return any(c.__name__ == name for c in type(self).__mro__)

    def isWidgetType(self):
        return False

    def thread(self):
        return QThread.currentThread()

    def moveToThread(self, thread):
        self.__dict__['_thread'] = thread

    def metaObject(self):
        return _MetaObject(type(self))

    def startTimer(self, ms, *_):
        timer = QTimer(self)
        timer.timeout.connect(lambda: self.timerEvent(QTimerEvent(id(timer))))
        timer.start(ms)
        self.__dict__.setdefault('_timers', {})[id(timer)] = timer
        return id(timer)

    def killTimer(self, n):
        timer = self.__dict__.get('_timers', {}).pop(n, None)
        if timer is not None:
            timer.stop()

    def timerEvent(self, event):
        pass

    def childEvent(self, event):
        pass


class _MetaObject:
    def __init__(self, cls):
        self._cls = cls

    def className(self):
        return self._cls.__name__


class QMetaObject:
    @staticmethod
    def connectSlotsByName(owner):
        """Links `on_button_clicked` to the `clicked` signal of the child called `button`."""
        names = {o._name: o for o in [owner, *owner._descendants()] if o._name}
        for attr in dir(type(owner)):
            m = re.fullmatch(r'on_(.+)_([A-Za-z0-9]+)', attr)
            if m and m[1] in names and isinstance(getattr(type(names[m[1]]), m[2], None), pyqtSignal):
                getattr(names[m[1]], m[2]).connect(getattr(owner, attr))

    @staticmethod
    def invokeMethod(obj, name, *args):
        values = [a for a in args if not isinstance(a, (IntEnum,))]
        _host.later(0, lambda: getattr(obj, name)(*values))
        return True


def Q_ARG(kind, value):
    return value


class QEvent(Checked):
    def __init__(self, kind=0):
        self._kind, self._accepted = kind, True

    def type(self):
        return self._kind

    def accept(self):
        self._accepted = True

    def ignore(self):
        self._accepted = False

    def isAccepted(self):
        return self._accepted

    def setAccepted(self, on):
        self._accepted = on


scoped(QEvent, 'Type', {'None': 0}, Timer=1, MouseButtonPress=2, MouseButtonRelease=3, MouseButtonDblClick=4, MouseMove=5,
       KeyPress=6, KeyRelease=7, FocusIn=8, FocusOut=9, Enter=10, Leave=11, Paint=12, Move=13, Resize=14, Show=17, Hide=18,
       Close=19, Wheel=31, WindowActivate=24, WindowDeactivate=25, ToolTip=110, ContextMenu=82, HoverEnter=127,
       HoverLeave=128, HoverMove=129, DragEnter=60, DragMove=61, DragLeave=62, Drop=63, LanguageChange=89, EnabledChange=98,
       StyleChange=100, Polish=75, PaletteChange=39, WindowStateChange=105, User=1000, ShortcutOverride=51)


class QTimerEvent(QEvent):
    def __init__(self, n):
        super().__init__(QEvent.Timer)
        self._n = n

    def timerId(self):
        return self._n


class QTimer(QObject):
    timeout = pyqtSignal()

    def __init__(self, parent=None, **kwargs):
        self._ms, self._single, self._handle = 0, False, None
        super().__init__(parent, **kwargs)

    def start(self, ms=None):
        self.stop()
        if ms is not None:
            self._ms = int(ms)
        self._handle = _host.later(self._ms, self._fire)

    def _fire(self):
        self._handle = None
        if self._gone:
            return
        if not self._single:
            self._handle = _host.later(max(self._ms, 1), self._fire)
        self.timeout.emit()

    def stop(self):
        if self._handle is not None:
            _host.cancel(self._handle)
            self._handle = None

    def _destroy(self):
        self.stop()
        super()._destroy()

    def isActive(self):
        return self._handle is not None

    def setInterval(self, ms):
        self._ms = int(ms)
        if self.isActive():
            self.start()

    def interval(self):
        return self._ms

    def setSingleShot(self, on):
        self._single = bool(on)

    def isSingleShot(self):
        return self._single

    def setTimerType(self, *_):
        pass

    @staticmethod
    def singleShot(ms, *args):
        slot = args[-1]
        _host.later(ms, slot.emit if isinstance(slot, pyqtBoundSignal) else slot)


class QEventLoop(QObject):
    def exec(self, *_):
        self._gate = _host.Gate()
        return self._gate.wait() or 0

    exec_ = exec

    def quit(self):
        self.exit(0)

    def exit(self, code=0):
        gate = self.__dict__.get('_gate')
        if gate:
            gate.open(code)

    def isRunning(self):
        gate = self.__dict__.get('_gate')
        return bool(gate and not gate.is_open)

    def processEvents(self, *_):
        _host.breathe()


scoped(QEventLoop, 'ProcessEventsFlag', flag=True, AllEvents=0, ExcludeUserInputEvents=1, ExcludeSocketNotifiers=2,
       WaitForMoreEvents=4)


class QThread(QObject):
    """One thread only in a page: the work runs after the current event, in turn, and the signals keep their order."""

    started = pyqtSignal()
    finished = pyqtSignal()
    _current = None

    def start(self, *_):
        if self.isRunning():
            return
        self.__dict__.update(_running=True, _ended=False)
        _host.later(0, self._go)

    def _go(self):
        self.started.emit()
        if type(self).run is not QThread.run:
            previous, QThread._current = QThread._current, self
            try:
                self.run()
            except Exception:
                _host.report()
            finally:
                QThread._current = previous
            self._end()
        elif self.__dict__.get('_quit'):
            self._end()

    def _end(self):
        if self.isRunning():
            self.__dict__.update(_running=False, _ended=True, _quit=False)
            self.finished.emit()

    def run(self):
        pass

    def exec(self):
        return 0

    exec_ = exec

    def quit(self):
        self.__dict__['_quit'] = True
        if type(self).run is QThread.run:
            self._end()

    exit = quit

    def terminate(self):
        self._end()

    def wait(self, *_):
        return True

    def isRunning(self):
        return self.__dict__.get('_running', False)

    def isFinished(self):
        return self.__dict__.get('_ended', False)

    def requestInterruption(self):
        self.__dict__['_interrupt'] = True

    def isInterruptionRequested(self):
        return self.__dict__.get('_interrupt', False)

    def setTerminationEnabled(self, *_):
        pass

    def setPriority(self, *_):
        pass

    @staticmethod
    def currentThread():
        return QThread._current or _main_thread

    @staticmethod
    def msleep(ms):
        time.sleep(ms / 1000)

    @staticmethod
    def sleep(s):
        time.sleep(s)

    @staticmethod
    def idealThreadCount():
        return 1


scoped(QThread, 'Priority', _='IdlePriority LowestPriority LowPriority NormalPriority HighPriority HighestPriority '
       'TimeCriticalPriority InheritPriority')
_main_thread = QThread()


class QRunnable:
    def setAutoDelete(self, *_):
        pass

    def run(self):
        pass


class QThreadPool(QObject):
    @staticmethod
    def globalInstance():
        return _pool

    def start(self, job, *_):
        _host.later(0, job.run if isinstance(job, QRunnable) else job)

    def waitForDone(self, *_):
        _host.breathe()
        return True

    def setMaxThreadCount(self, n):
        pass

    def maxThreadCount(self):
        return 1


_pool = QThreadPool()


class QMutex:
    def __init__(self, *_):
        pass

    def lock(self):
        pass

    unlock = lock

    def tryLock(self, *_):
        return True


class QMutexLocker(QMutex):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


# Text, addresses, files and settings


class QUrl(Checked):
    def __init__(self, text='', *_):
        self._url = text._url if isinstance(text, QUrl) else str(text)

    def setUrl(self, text, *_):
        self._url = str(text)

    def _full(self):
        return quote(self._url, safe="%/:=&?~#+!$,;'@()*[]")

    def toString(self, form=0):
        if int(form) & 0x1F00000 == 0x1F00000:
            return self._full()
        # A space reads as one; an escaped `/` or `#` stays escaped, or the address would mean something else.
        return re.sub(r'%20|(?:%[89A-Fa-f][0-9A-Fa-f])+', lambda m: unquote(m[0], errors='replace') if '\ufffd' not in unquote(m[0]) else m[0],
                      self._url)

    url = toDisplayString = toString

    def toEncoded(self, *_):
        return QByteArray(self._full())

    def isValid(self):
        return bool(self._url)

    def isEmpty(self):
        return not self._url

    def isLocalFile(self):
        return self._url.startswith('file:')

    def toLocalFile(self):
        return unquote(urlsplit(self._url).path) if self.isLocalFile() else ''

    def scheme(self):
        return urlsplit(self._url).scheme

    def host(self):
        return urlsplit(self._url).hostname or ''

    def path(self):
        return unquote(urlsplit(self._url).path)

    def fileName(self):
        return self.path().rsplit('/', 1)[-1]

    def port(self, default=-1):
        return urlsplit(self._url).port or default

    def query(self, *_):
        return urlsplit(self._url).query

    def fragment(self):
        return urlsplit(self._url).fragment

    def setQuery(self, query):
        text = query.toString() if isinstance(query, QUrlQuery) else str(query)
        self._url = urlsplit(self._url)._replace(query=text).geturl()

    def resolved(self, other):
        return QUrl(urljoin(self._url, other._url))

    def __eq__(self, o):
        return isinstance(o, QUrl) and o._url == self._url

    def __hash__(self):
        return hash(self._url)

    @staticmethod
    def fromLocalFile(path):
        return QUrl('file://' + str(path).replace('%', '%25').replace('#', '%23').replace('?', '%3F'))

    @staticmethod
    def fromUserInput(text, *_):
        return QUrl(text if '://' in text else 'http://' + text)

    @staticmethod
    def fromEncoded(data, *_):
        return QUrl(bytes(data).decode())

    @staticmethod
    def toPercentEncoding(text, *_):
        return QByteArray(quote(text, safe=''))


scoped(QUrl, 'ParsingMode', _='TolerantMode StrictMode DecodedMode')


class QUrlQuery(Checked):
    def __init__(self, source=''):
        self._items = parse_qsl(source.query() if isinstance(source, QUrl) else source, keep_blank_values=True)

    def addQueryItem(self, key, value):
        self._items.append((key, str(value)))

    def queryItemValue(self, key, *_):
        return next((v for k, v in self._items if k == key), '')

    def hasQueryItem(self, key):
        return any(k == key for k, _ in self._items)

    def queryItems(self, *_):
        return list(self._items)

    def toString(self, *_):
        return urlencode(self._items, quote_via=quote)

    def isEmpty(self):
        return not self._items


class QIODevice(QObject):
    pass


scoped(QIODevice, 'OpenModeFlag', flag=True, NotOpen=0, ReadOnly=1, WriteOnly=2, ReadWrite=3, Append=4, Truncate=8, Text=16,
       Unbuffered=32)
QIODevice.OpenMode = QIODevice.OpenModeFlag
QIODeviceBase = QIODevice


class QBuffer(QIODevice):
    def __init__(self, data=None, parent=None):
        super().__init__(None)
        self._data, self._at = data if isinstance(data, QByteArray) else QByteArray(), 0

    def setData(self, data):
        self._data, self._at = QByteArray(data), 0

    def setBuffer(self, data):
        self._data, self._at = data, 0

    def read(self, n=-1):
        got = bytes(self._data)[self._at:self._at + n if n >= 0 else None]
        self._at += len(got)
        return got

    def readAll(self):
        return QByteArray(self.read())

    def atEnd(self):
        return self._at >= len(self._data)

    def seek(self, at):
        self._at = at
        return True

    def pos(self):
        return self._at

    def open(self, *_):
        return True

    def close(self):
        pass

    def write(self, data):
        self._data.extend(_raw(data))
        return len(data)

    def data(self):
        return QByteArray(self._data)

    def buffer(self):
        return self._data


class QDataStream(Checked):
    """Qt's binary format, version 19 (Qt 5.15), for the kinds of value Python code reads and writes."""

    def __init__(self, on=None, mode=None):
        self._on = QBuffer(on) if isinstance(on, QByteArray) else on
        self._end, self._status, self._version = '>', 0, 19

    def device(self):
        return self._on

    def setDevice(self, on):
        self._on = on

    def setByteOrder(self, order):
        self._end = '<' if int(order) else '>'

    def byteOrder(self):
        return QDataStream.ByteOrder(self._end == '<')

    def version(self):
        return self._version

    def setVersion(self, v):
        self._version = v

    def status(self):
        return QDataStream.Status(self._status)

    def setStatus(self, s):
        self._status = int(s)

    def resetStatus(self):
        self._status = 0

    def atEnd(self):
        return self._on.atEnd()

    def _put(self, code, v):
        self._on.write(struct.pack(self._end + code, v))
        return self

    def _get(self, code):
        size = struct.calcsize(code)
        got = bytes(self._on.read(size))
        if len(got) < size:
            self._status = 1
            return 0
        return struct.unpack(self._end + code, got)[0]

    def writeRawData(self, data):
        return self._on.write(bytes(data))

    def readRawData(self, n):
        return bytes(self._on.read(n))

    def writeBytes(self, data):
        self._put('I', len(data)).writeRawData(data)
        return self

    def readBytes(self):
        return self.readRawData(self._get('I'))

    def writeString(self, text):
        return self.writeBytes(_raw(text) + b'\0')

    def readString(self):
        return self.readBytes()[:-1]

    def writeQString(self, text):
        if text is None:
            return self._put('I', 0xffffffff)
        return self.writeBytes(text.encode('utf-16-be' if self._end == '>' else 'utf-16-le'))

    def readQString(self):
        n = self._get('I')
        return '' if n == 0xffffffff else self.readRawData(n).decode('utf-16-be' if self._end == '>' else 'utf-16-le')

    def writeQStringList(self, words):
        self._put('I', len(words))
        for w in words:
            self.writeQString(w)

    def readQStringList(self):
        return [self.readQString() for _ in range(self._get('I'))]

    def writeQVariantList(self, values):
        self._put('I', len(values))
        for v in values:
            self.writeQVariant(v)

    def readQVariantList(self):
        return [self.readQVariant() for _ in range(self._get('I'))]

    def writeQVariantMap(self, values):
        self._put('I', len(values))
        for k in sorted(values, reverse=True):
            self.writeQString(k)
            self.writeQVariant(values[k])

    def readQVariantMap(self):
        pairs = [(self.readQString(), self.readQVariant()) for _ in range(self._get('I'))]
        return dict(reversed(pairs))

    def writeQVariant(self, v):
        kinds = ((bool, 1, self.writeBool), (int, 2, self.writeInt32), (float, 6, self.writeDouble), (str, 10, self.writeQString),
                 (QByteArray, 12, lambda b: self.writeBytes(b)), (dict, 8, self.writeQVariantMap), (list, 9, self.writeQVariantList))
        if v == None:  # noqa: E711 (NULL equals None)
            self._put('I', 0)._put('b', 1)
            return
        if type(v) is int and not -2 ** 31 <= v < 2 ** 31:
            self._put('I', 4)._put('b', 0)._put('q', v)
            return
        for kind, code, write in kinds:
            if isinstance(v, kind):
                self._put('I', code)._put('b', 0)
                write(v)
                return
        absent(f'QDataStream.writeQVariant({type(v).__name__})')

    def readQVariant(self):
        kind, null = self._get('I'), self._get('b')
        if kind == 0:
            return None
        read = {1: self.readBool, 2: self.readInt32, 3: self.readUInt32, 4: self.readInt64, 5: self.readUInt64, 6: self.readDouble,
                8: self.readQVariantMap, 9: self.readQVariantList, 10: self.readQString, 11: self.readQStringList,
                12: lambda: QByteArray(self.readBytes())}.get(kind)
        if read is None:
            absent(f'QDataStream.readQVariant(type {kind})')
        value = read()
        return None if null else value

    def __lshift__(self, v):
        if isinstance(v, QByteArray):
            self.writeBytes(v)
        elif isinstance(v, str):
            self.writeQString(v)
        elif isinstance(v, QVariant):
            self.writeQVariant(v.value())
        else:
            absent(f'QDataStream << {type(v).__name__}')
        return self

    def __rshift__(self, v):
        if not isinstance(v, QByteArray):
            absent(f'QDataStream >> {type(v).__name__}')
        v[:] = self.readBytes()
        return self


for _name, _code in dict(Int8='b', UInt8='B', Int16='h', UInt16='H', Int32='i', UInt32='I', Int64='q', UInt64='Q', Int='i', Bool='?',
                         Float='d', Double='d').items():
    setattr(QDataStream, f'write{_name}', lambda self, v, code=_code: self._put(code, v))
    setattr(QDataStream, f'read{_name}', lambda self, code=_code: self._get(code))
scoped(QDataStream, 'Status', _='Ok ReadPastEnd ReadCorruptData WriteFailed')
scoped(QDataStream, 'ByteOrder', BigEndian=0, LittleEndian=1)


class QFile(QIODevice):
    def __init__(self, path='', parent=None):
        super().__init__(None)
        self._path, self._file, self._error = str(path), None, ''

    def fileName(self):
        return self._path

    def setFileName(self, path):
        self._path = path

    def open(self, mode):
        m = int(mode)
        try:
            self._file = open(self._path, 'ab' if m & 4 else 'wb' if m & 2 else 'rb')
        except OSError as e:
            self._error = e.strerror
            return False
        return True

    def isOpen(self):
        return self._file is not None

    def readAll(self):
        return QByteArray(self._file.read())

    def readLine(self, *_):
        return QByteArray(self._file.readline())

    def atEnd(self):
        at = self._file.tell()
        end = not self._file.read(1)
        self._file.seek(at)
        return end

    def write(self, data):
        return self._file.write(data.encode() if isinstance(data, str) else data)

    def flush(self):
        self._file.flush()

    def close(self):
        if self._file:
            self._file.close()
            self._file = None

    def errorString(self):
        return self._error

    def error(self):
        return bool(self._error)

    def size(self):
        return os.path.getsize(self._path)

    def exists(self, path=None):
        return os.path.exists(path or self._path)

    def remove(self, path=None):
        try:
            os.remove(path or self._path)
            return True
        except OSError:
            return False

    def __getattribute__(self, name):
        return object.__getattribute__(self, name)


class _Both:
    """A method Qt has both on the class (with a path) and on an object (without)."""

    def __init__(self, fn):
        self._fn = fn

    def __get__(self, obj, owner):
        return lambda *a: self._fn(a[0] if a else obj._path, *a[1:])


def _try(fn):
    def run(*a):
        try:
            fn(*a)
            return True
        except OSError:
            return False

    return run


QFile.exists, QFile.remove = _Both(os.path.exists), _Both(_try(os.remove))
QFile.copy = _Both(_try(lambda a, b: __import__('shutil').copyfile(a, b)))
QFile.rename = _Both(_try(os.rename))


class QTextStream(Checked):
    def __init__(self, device=None, *_):
        self._d = device

    def setCodec(self, *_):
        pass

    setEncoding = setCodec

    def readAll(self):
        return bytes(self._d.readAll()).decode('utf8', 'replace')

    def readLine(self, *_):
        return bytes(self._d.readLine()).decode('utf8', 'replace').rstrip('\r\n')

    def atEnd(self):
        return self._d.atEnd()

    def __lshift__(self, text):
        self._d.write(str(text))
        return self


class QTemporaryFile(QFile):
    def open(self, *_):
        self._file = tempfile.NamedTemporaryFile(delete=False)
        self._path = self._file.name
        return True


class QTemporaryDir:
    def __init__(self, *_):
        self._path = tempfile.mkdtemp()

    def path(self):
        return self._path

    def isValid(self):
        return True


class QFileInfo(Checked):
    def __init__(self, path='', name=None):
        path = path.fileName() if isinstance(path, QFile) else path._path if isinstance(path, QDir) else str(path)
        self._path = os.path.join(path, name) if name else path

    def fileName(self):
        return os.path.basename(self._path)

    def baseName(self):
        return self.fileName().split('.')[0]

    def completeBaseName(self):
        return self.fileName().rsplit('.', 1)[0]

    def suffix(self):
        return self.fileName().rsplit('.', 1)[1] if '.' in self.fileName() else ''

    def completeSuffix(self):
        return self.fileName().split('.', 1)[1] if '.' in self.fileName() else ''

    def filePath(self):
        return self._path

    def path(self):
        return os.path.dirname(self._path) or '.'

    def absoluteFilePath(self):
        return os.path.abspath(self._path)

    canonicalFilePath = absoluteFilePath

    def absolutePath(self):
        return os.path.dirname(self.absoluteFilePath())

    canonicalPath = absolutePath

    def absoluteDir(self):
        return QDir(self.absolutePath())

    dir = absoluteDir

    def isFile(self):
        return os.path.isfile(self._path)

    def isDir(self):
        return os.path.isdir(self._path)

    def isReadable(self):
        return os.access(self._path, os.R_OK)

    def isWritable(self):
        return os.access(self._path, os.W_OK)

    def size(self):
        return os.path.getsize(self._path) if os.path.exists(self._path) else 0

    def lastModified(self):
        return QDateTime(_dt.datetime.fromtimestamp(os.path.getmtime(self._path)))


QFileInfo.exists = _Both(os.path.exists)


class QDir(Checked):
    def __init__(self, path='.'):
        self._path = path._path if isinstance(path, QDir) else str(path)

    def path(self):
        return self._path

    def absolutePath(self):
        return os.path.abspath(self._path)

    canonicalPath = absolutePath

    def filePath(self, name):
        return os.path.join(self._path, name)

    def absoluteFilePath(self, name):
        return os.path.abspath(self.filePath(name))

    def dirName(self):
        return os.path.basename(self.absolutePath())

    def mkdir(self, name):
        return _try(os.mkdir)(self.filePath(name))

    def mkpath(self, name):
        return _try(lambda p: os.makedirs(p, exist_ok=True))(self.filePath(name))

    def exists(self, name=''):
        return os.path.exists(self.filePath(name) if name else self._path)

    def cd(self, name):
        path = os.path.normpath(self.filePath(name))
        if os.path.isdir(path):
            self._path = path
            return True
        return False

    def cdUp(self):
        return self.cd('..')

    def entryList(self, filters=None, *_):
        names = sorted(os.listdir(self._path)) if os.path.isdir(self._path) else []
        return [n for n in names if any(fnmatch.fnmatch(n.lower(), f.lower()) for f in filters)] if isinstance(
            filters, (list, tuple)) and filters else names

    def entryInfoList(self, *a):
        return [QFileInfo(self._path, n) for n in self.entryList(*a)]

    def relativeFilePath(self, path):
        return os.path.relpath(path, self._path)

    @staticmethod
    def separator():
        return '/'

    _search = {}

    @staticmethod
    def addSearchPath(prefix, path):
        QDir._search.setdefault(prefix, []).append(str(path))

    @staticmethod
    def setSearchPaths(prefix, paths):
        QDir._search[prefix] = [str(p) for p in paths]

    @staticmethod
    def searchPaths(prefix):
        return QDir._search.get(prefix, [])

    @staticmethod
    def homePath():
        return os.path.expanduser('~')

    @staticmethod
    def tempPath():
        return tempfile.gettempdir()

    @staticmethod
    def currentPath():
        return os.getcwd()

    @staticmethod
    def toNativeSeparators(path):
        return path

    fromNativeSeparators = cleanPath = toNativeSeparators

    @staticmethod
    def isAbsolutePath(path):
        return os.path.isabs(path)


scoped(QDir, 'Filter', flag=True, Dirs=1, Files=2, Drives=4, NoSymLinks=8, AllEntries=7, Readable=16, Writable=32, Hidden=256,
       NoDot=0x2000, NoDotDot=0x4000, NoDotAndDotDot=0x6000)
scoped(QDir, 'SortFlag', flag=True, Name=0, Time=1, Size=2, Unsorted=3, IgnoreCase=16)


class QStandardPaths:
    @staticmethod
    def writableLocation(kind):
        return tempfile.gettempdir() if kind == QStandardPaths.TempLocation else os.path.expanduser('~')

    @staticmethod
    def standardLocations(kind):
        return [QStandardPaths.writableLocation(kind)]

    @staticmethod
    def findExecutable(*_):
        return ''


class QSysInfo(Checked):
    @staticmethod
    def prettyProductName():
        return 'Web browser'

    productType = kernelType = staticmethod(lambda: 'browser')
    productVersion = kernelVersion = staticmethod(lambda: '')
    currentCpuArchitecture = buildCpuArchitecture = staticmethod(lambda: 'wasm')
    machineHostName = staticmethod(lambda: '')
    buildAbi = staticmethod(lambda: 'wasm-little_endian-ilp32')


QSysInfo.WordSize = 32


class QOperatingSystemVersion(Checked):
    """The browser, whatever system it is on: plugins treat it as an unknown system."""

    @staticmethod
    def current():
        return QOperatingSystemVersion()

    currentType = type = staticmethod(lambda: 0)

    def name(self):
        return 'browser'

    def majorVersion(self):
        return -1

    minorVersion = microVersion = segmentCount = majorVersion


scoped(QOperatingSystemVersion, 'OSType', Unknown=0, Windows=1, MacOS=2, IOS=3, TvOS=4, WatchOS=5, Android=6)


class QVersionNumber(Checked):
    def __init__(self, *parts):
        self._s = [int(p) for p in (parts[0] if parts and isinstance(parts[0], (list, tuple)) else parts)]

    @staticmethod
    def fromString(text):
        return QVersionNumber([int(p) for p in re.match(r'[\d.]*', text)[0].split('.') if p]), 0

    def segments(self):
        return list(self._s)

    def segmentAt(self, i):
        return self._s[i] if 0 <= i < len(self._s) else 0

    def majorVersion(self):
        return self.segmentAt(0)

    def minorVersion(self):
        return self.segmentAt(1)

    def microVersion(self):
        return self.segmentAt(2)

    def isNull(self):
        return not self._s

    def toString(self):
        return '.'.join(map(str, self._s))

    def __eq__(self, o):
        return self._s == o._s

    def __lt__(self, o):
        return self._s < o._s

    def __le__(self, o):
        return self._s <= o._s

    def __hash__(self):
        return hash(tuple(self._s))


class QLibraryInfo(Checked):
    @staticmethod
    def version():
        return QVersionNumber.fromString(QT_VERSION_STR)[0]

    @staticmethod
    def location(*_):
        return ''

    path = location


scoped(QLibraryInfo, 'LibraryLocation', _='PrefixPath DocumentationPath HeadersPath LibrariesPath LibraryExecutablesPath BinariesPath PluginsPath '
       'ImportsPath Qml2ImportsPath ArchDataPath DataPath TranslationsPath ExamplesPath TestsPath SettingsPath')


class QTimeZone(Checked):
    def __init__(self, name=b'UTC'):
        self._name = bytes(name).decode() if not isinstance(name, str) else name

    @staticmethod
    def availableTimeZoneIds(*_):
        import zoneinfo

        return [QByteArray(n.encode()) for n in sorted(zoneinfo.available_timezones()) or ['UTC']]

    @staticmethod
    def systemTimeZone():
        return QTimeZone(time.tzname[0])

    @staticmethod
    def systemTimeZoneId():
        return QByteArray(time.tzname[0].encode())

    @staticmethod
    def utc():
        return QTimeZone()

    def id(self):
        return QByteArray(self._name.encode())

    def isValid(self):
        return True


class QProcess(QObject):
    """A browser starts no programs: every one fails to start, the way Qt says so when a program isn't installed."""

    started, readyRead, readyReadStandardOutput, readyReadStandardError = pyqtSignal(), pyqtSignal(), pyqtSignal(), pyqtSignal()
    finished, stateChanged, errorOccurred = pyqtSignal([int, object], [int]), pyqtSignal(object), pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._program, self._arguments, self._folder = '', [], ''

    def program(self):
        return self._program

    def setProgram(self, p):
        self._program = p

    def arguments(self):
        return self._arguments

    def setArguments(self, a):
        self._arguments = list(a)

    def workingDirectory(self):
        return self._folder

    def setWorkingDirectory(self, d):
        self._folder = d

    def start(self, *a):
        if a and isinstance(a[0], str):
            self._program = a[0]
            self._arguments = list(a[1]) if len(a) > 1 and isinstance(a[1], (list, tuple)) else []
        key = 'QProcess.start: a browser cannot start programs'
        _host.missing[key] = _host.missing.get(key, 0) + 1
        self.errorOccurred.emit(QProcess.ProcessError.FailedToStart)

    startCommand = start

    def errorString(self):
        return f'A browser cannot start programs ({self._program})'

    def error(self):
        return QProcess.ProcessError.FailedToStart

    def state(self):
        return QProcess.ProcessState.NotRunning

    def exitCode(self):
        return -1

    def exitStatus(self):
        return QProcess.ExitStatus.CrashExit

    def waitForStarted(self, *_):
        return False

    waitForFinished = waitForReadyRead = waitForStarted

    def readAll(self):
        return QByteArray()

    readAllStandardOutput = readAllStandardError = readAll

    def _nothing(self, *_):
        pass

    setProcessChannelMode = setReadChannel = setProcessEnvironment = setEnvironment = kill = terminate = close = write = _nothing
    closeWriteChannel = setStandardInputFile = setStandardOutputFile = setStandardErrorFile = _nothing

    @staticmethod
    def startDetached(*_):
        return False

    @staticmethod
    def execute(*_):
        return -2


scoped(QProcess, 'ProcessError', FailedToStart=0, Crashed=1, Timedout=2, ReadError=3, WriteError=4, UnknownError=5)
scoped(QProcess, 'ProcessState', NotRunning=0, Starting=1, Running=2)
scoped(QProcess, 'ExitStatus', NormalExit=0, CrashExit=1)
scoped(QProcess, 'ProcessChannelMode', SeparateChannels=0, MergedChannels=1, ForwardedChannels=2, ForwardedErrorChannel=4, ForwardedOutputChannel=3)


class QProcessEnvironment(Checked):
    def __init__(self):
        self._v = {}

    @staticmethod
    def systemEnvironment():
        e = QProcessEnvironment()
        e._v = dict(os.environ)
        return e

    def insert(self, k, v):
        self._v[k] = v

    def value(self, k, other=''):
        return self._v.get(k, other)

    def contains(self, k):
        return k in self._v

    def remove(self, k):
        self._v.pop(k, None)

    def keys(self):
        return list(self._v)


class QTextCodec(Checked):
    def __init__(self, name):
        import codecs

        self._c = codecs.lookup(name)

    @staticmethod
    def codecForName(name):
        try:
            return QTextCodec(name if isinstance(name, str) else bytes(name).decode())
        except LookupError:
            return None

    @staticmethod
    def codecForLocale():
        return QTextCodec('utf-8')

    @staticmethod
    def availableMibs():
        return list(range(len(QTextCodec.availableCodecs())))

    @staticmethod
    def codecForMib(mib):
        return QTextCodec.codecForName(QTextCodec.availableCodecs()[mib])

    @staticmethod
    def availableCodecs():
        names = ('UTF-8', 'UTF-16', 'UTF-16BE', 'UTF-16LE', 'UTF-32', 'ISO-8859-1', 'ISO-8859-2', 'ISO-8859-5', 'ISO-8859-7', 'ISO-8859-15', 'windows-1250',
                 'windows-1251', 'windows-1252', 'windows-1253', 'windows-1254', 'IBM850', 'IBM866', 'KOI8-R', 'Big5', 'GB18030', 'Shift_JIS', 'EUC-JP', 'EUC-KR')
        return [QByteArray(n.encode()) for n in names]

    def name(self):
        return QByteArray(self._c.name.upper().encode())

    def toUnicode(self, data, *_):
        return self._c.decode(bytes(data), 'replace')[0]

    def fromUnicode(self, text):
        return QByteArray(self._c.encode(text, 'replace')[0])


class QSignalMapper(QObject):
    mapped = pyqtSignal([int], [str], [object])
    mappedInt, mappedString, mappedObject = pyqtSignal(int), pyqtSignal(str), pyqtSignal(object)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._to = {}

    def setMapping(self, sender, value):
        self._to[id(sender)] = value

    def removeMappings(self, sender):
        self._to.pop(id(sender), None)

    def map(self, sender=None):  # noqa: A003
        v = self._to.get(id(sender if sender is not None else self.sender()))
        if v is not None:
            kind = int if isinstance(v, int) else str if isinstance(v, str) else object
            self.mapped[kind].emit(v)
            {int: self.mappedInt, str: self.mappedString, object: self.mappedObject}[kind].emit(v)


def QT_TRANSLATE_NOOP(context, text):
    return text


QT_TR_NOOP = QT_TR_NOOP_UTF8 = lambda text: text


scoped(QStandardPaths, 'StandardLocation', _='DesktopLocation DocumentsLocation FontsLocation ApplicationsLocation '
       'MusicLocation MoviesLocation PicturesLocation TempLocation HomeLocation DataLocation CacheLocation '
       'GenericDataLocation RuntimeLocation ConfigLocation DownloadLocation GenericCacheLocation GenericConfigLocation '
       'AppDataLocation AppConfigLocation AppLocalDataLocation')


class QSettings(QObject):
    """Kept in memory and handed to the page, which decides whether to store it (`bridge.saveSettings`)."""

    _store = {'locale/userLocale': 'en_US'}

    def __init__(self, *args, **kwargs):
        super().__init__(None)
        self._groups = []

    def _key(self, key):
        return '/'.join([*self._groups, *[p for p in str(key).split('/') if p]])

    def value(self, key, defaultValue=None, type=None, **_):
        found = self._store.get(self._key(key), defaultValue)
        if type is None or found is None:
            return found
        if type is bool:
            return found.lower() not in ('false', '0', '') if isinstance(found, str) else bool(found)
        return type(found) if not isinstance(found, type) else found

    def setValue(self, key, value):
        self._store[self._key(key)] = value
        self.sync()

    def remove(self, key):
        whole = self._key(key)
        for k in [k for k in self._store if k == whole or k.startswith(whole + '/') or not whole]:
            del self._store[k]
        self.sync()

    def contains(self, key):
        return self._key(key) in self._store

    def beginGroup(self, name, *_):
        self._groups.append(str(name).strip('/'))

    def endGroup(self):
        self._groups.pop()

    def _below(self):
        prefix = '/'.join(self._groups)
        return [k[len(prefix):].strip('/') for k in self._store if k.startswith(prefix + '/' if prefix else '')]

    def allKeys(self):
        return self._below()

    def childKeys(self):
        return [k for k in self._below() if '/' not in k]

    def childGroups(self):
        return sorted({k.split('/')[0] for k in self._below() if '/' in k})

    def beginReadArray(self, name):
        self.beginGroup(name)
        return int(self.value('size', 0))

    def beginWriteArray(self, name, *_):
        self.beginGroup(name)
        self._array = 0

    def setArrayIndex(self, i):
        if self._groups and self._groups[-1].isdigit():
            self._groups.pop()
        self._groups.append(str(i + 1))
        self._array = i + 1

    def endArray(self):
        if self._groups and self._groups[-1].isdigit():
            self._groups.pop()
        if self.__dict__.get('_array'):
            self.setValue('size', self._array)
        self._groups.pop()

    def sync(self):
        if _host.bridge is not None and getattr(_host.bridge, 'saveSettings', None):
            keep = {}
            for k, v in self._store.items():
                try:
                    json.dumps(v)
                    keep[k] = v
                except TypeError:
                    pass
            _host.bridge.saveSettings(json.dumps(keep))

    def fileName(self):
        return ''

    def clear(self):
        self._store.clear()


scoped(QSettings, 'Format', NativeFormat=0, IniFormat=1)


def _restore_settings(text):
    """What an earlier visit's `saveSettings` was given."""
    QSettings._store.update(json.loads(text))
scoped(QSettings, 'Scope', UserScope=0, SystemScope=1)


class QCoreApplication(QObject):
    aboutToQuit = pyqtSignal()
    _app = None

    @staticmethod
    def translate(context, text, *_):
        return text

    @staticmethod
    def installTranslator(*_):
        return True

    removeTranslator = installTranslator

    @staticmethod
    def processEvents(*_):
        _host.breathe()

    @staticmethod
    def instance():
        return QCoreApplication._app

    @staticmethod
    def applicationName():
        return 'QGIS3'

    @staticmethod
    def organizationName():
        return 'QGIS'

    @staticmethod
    def applicationVersion():
        return ''

    @staticmethod
    def postEvent(obj, event, *_):
        _host.later(0, lambda: obj.event(event))

    @staticmethod
    def sendEvent(obj, event):
        return obj.event(event)


def found(path):
    """`prefix:name` as a file, by the folders given to `QDir.addSearchPath`."""
    prefix, _, name = str(path).partition(':')
    tries = [os.path.join(p, name) for p in QDir._search.get(prefix, [])] if name else []
    return next((p for p in tries if os.path.exists(p)), str(path))


class QTranslator(QObject):
    def load(self, *_, **__):
        return True

    def isEmpty(self):
        return True


class QLocale(Checked):
    def __init__(self, name='en_US', *_):
        self._name = name if isinstance(name, str) else 'C' if int(name) == 1 else 'en_US'
        self._plain = self._name == 'C'  # no commas between thousands

    def name(self):
        return self._name

    def bcp47Name(self):
        return self._name.replace('_', '-')

    def toString(self, value, fmt='g', precision=6):
        if isinstance(value, (QDate, QDateTime)):
            return value.toString(fmt if isinstance(fmt, str) else 'yyyy-MM-dd')
        comma = '' if self._plain else ','
        return format(value, comma) if isinstance(value, int) else format(value, f'{comma}.{precision}{fmt}')

    def toDouble(self, text):
        try:
            return float(text.replace(',', '')), True
        except ValueError:
            return 0.0, False

    def toInt(self, text):
        value, ok = self.toDouble(text)
        return int(value), ok

    def decimalPoint(self):
        return '.'

    def groupSeparator(self):
        return ','

    def setNumberOptions(self, options):
        self._plain = bool(int(options) & 1)

    def language(self):
        return QLocale.English

    @staticmethod
    def system():
        return QLocale()

    @staticmethod
    def c():
        return QLocale('C')

    @staticmethod
    def setDefault(*_):
        pass


scoped(QLocale, 'Language', C=1, English=31, French=37, German=42, Spanish=111)
scoped(QLocale, 'Country', AnyCountry=0, UnitedStates=225, Canada=38, UnitedKingdom=224)


class QRegularExpression(Checked):
    def __init__(self, pattern='', options=0):
        self._p, self._o = pattern, options

    def pattern(self):
        return self._p

    @property
    def _re(self):
        return re.compile(self._p, re.I if int(self._o) & 1 else 0)

    def isValid(self):
        try:
            return bool(self._re) or True
        except re.error:
            return False

    def match(self, text, *_):
        return _Match(self._re.search(text))

    def globalMatch(self, text, *_):
        found = [_Match(m) for m in self._re.finditer(text)]

        class Walk:
            def hasNext(_):
                return bool(found)

            def next(_):
                return found.pop(0)

        return Walk()

    @staticmethod
    def escape(text):
        return re.escape(text)


scoped(QRegularExpression, 'PatternOption', flag=True, NoPatternOption=0, CaseInsensitiveOption=1, DotMatchesEverythingOption=2,
       MultilineOption=4)


class _Match:
    def __init__(self, m):
        self._m = m

    def hasMatch(self):
        return self._m is not None

    def captured(self, n=0):
        return (self._m[n] or '') if self._m else ''

    def capturedStart(self, n=0):
        return self._m.start(n) if self._m else -1

    def capturedLength(self, n=0):
        return len(self.captured(n))


class QRegExp(Checked):
    def __init__(self, pattern='', case=Qt.CaseSensitive, syntax=0):
        self._p, self._c, self._m = pattern, case, None

    def _re(self):
        return re.compile(self._p, 0 if self._c == Qt.CaseSensitive else re.I)

    def pattern(self):
        return self._p

    def indexIn(self, text, at=0):
        self._m = self._re().search(text, at)
        return self._m.start() if self._m else -1

    def exactMatch(self, text):
        self._m = self._re().fullmatch(text)
        return self._m is not None

    def cap(self, n=0):
        return (self._m[n] or '') if self._m else ''

    def matchedLength(self):
        return len(self._m[0]) if self._m else -1


class QUuid(Checked):
    def __init__(self, text=None):
        self._u = uuid.UUID(text.strip('{}')) if text else uuid.UUID(int=0)

    @staticmethod
    def createUuid():
        return QUuid(str(uuid.uuid4()))

    def toString(self, mode=0):
        return str(self._u) if int(mode) == 1 else '{' + str(self._u) + '}'


# Dates

_DATE = re.compile(r"'[^']*'|yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|zzz|z|AP|A|ap|a|t")


def _format_date(d, fmt):
    half = 'ap' in fmt.lower() or re.search(r'(?<![a-zA-Z])[aA](?![a-zA-Z])', fmt)
    hour = getattr(d, 'hour', 0)
    h12 = (hour % 12 or 12) if half else hour
    known = {'yyyy': '%Y', 'yy': '%y', 'MMMM': '%B', 'MMM': '%b', 'MM': '%m', 'dddd': '%A', 'ddd': '%a', 'dd': '%d',
             'mm': '%M', 'ss': '%S', 'AP': '%p', 'A': '%p'}

    def one(m):
        k = m[0]
        if k[0] == "'":
            return k[1:-1] or "'"
        if k in known:
            return f'{d.year:04}' if k == 'yyyy' else d.strftime(known[k])
        return {'M': lambda: d.month, 'd': lambda: d.day, 'HH': lambda: f'{hour:02}', 'H': lambda: hour,
                'hh': lambda: f'{h12:02}', 'h': lambda: h12, 'm': lambda: d.minute, 's': lambda: d.second,
                'zzz': lambda: f'{d.microsecond // 1000:03}', 'z': lambda: d.microsecond // 1000,
                'ap': lambda: d.strftime('%p').lower(), 'a': lambda: d.strftime('%p').lower(), 't': lambda: ''}[k]().__str__()

    return _DATE.sub(one, fmt)


def _parse_date(text, fmt):
    parts = {'yyyy': '%Y', 'yy': '%y', 'MMMM': '%B', 'MMM': '%b', 'MM': '%m', 'M': '%m', 'dddd': '%A', 'ddd': '%a',
             'dd': '%d', 'd': '%d', 'HH': '%H', 'H': '%H', 'hh': '%H', 'h': '%H', 'mm': '%M', 'm': '%M', 'ss': '%S',
             's': '%S', 'zzz': '%f', 'z': '%f', 'AP': '%p', 'A': '%p', 'ap': '%p', 'a': '%p'}
    try:
        return _dt.datetime.strptime(text, _DATE.sub(lambda m: m[0][1:-1] if m[0][0] == "'" else parts.get(m[0], ''), fmt))
    except ValueError:
        return None


class _When(Checked):
    def isValid(self):
        return self._d is not None

    def isNull(self):
        return self._d is None

    def __eq__(self, o):
        return isinstance(o, _When) and self._d == o._d

    def __lt__(self, o):
        return self._d < o._d

    def __le__(self, o):
        return self._d <= o._d

    def __gt__(self, o):
        return self._d > o._d

    def __ge__(self, o):
        return self._d >= o._d

    def __hash__(self):
        return hash(self._d)

    def __repr__(self):
        return f'{type(self).__name__}({self._d})'

    def toString(self, fmt=Qt.ISODate, *_):
        if self._d is None:
            return ''
        if isinstance(fmt, str):
            return _format_date(self._d, fmt)
        if isinstance(self._d, _dt.datetime):
            return self._d.isoformat(timespec='milliseconds' if fmt == Qt.ISODateWithMs else 'seconds').replace('+00:00', 'Z')
        return self._d.isoformat() if isinstance(self._d, _dt.date) else self._d.isoformat(timespec='seconds')


class QDate(_When):
    def __init__(self, *a):
        a = a[0] if len(a) == 1 else a
        if isinstance(a, QDate):
            self._d = a._d
        elif isinstance(a, _dt.datetime):
            self._d = a.date()
        elif isinstance(a, _dt.date):
            self._d = a
        else:
            try:
                self._d = _dt.date(*a) if a else None
            except ValueError:
                self._d = None

    def year(self):
        return self._d.year if self._d else 0

    def month(self):
        return self._d.month if self._d else 0

    def day(self):
        return self._d.day if self._d else 0

    def dayOfWeek(self):
        return self._d.isoweekday()

    def dayOfYear(self):
        return self._d.timetuple().tm_yday

    def daysInMonth(self):
        return ((self._d.replace(day=28) + _dt.timedelta(4)).replace(day=1) - _dt.timedelta(1)).day

    def addDays(self, n):
        return QDate(self._d + _dt.timedelta(n))

    def addMonths(self, n):
        m = self._d.month - 1 + n
        y, m = self._d.year + m // 12, m % 12 + 1
        return QDate(y, m, min(self._d.day, QDate(y, m, 1).daysInMonth()))

    def addYears(self, n):
        return self.addMonths(12 * n)

    def daysTo(self, o):
        return (o._d - self._d).days

    def toPyDate(self):
        return self._d

    def toJulianDay(self):
        return self._d.toordinal() + 1721425

    @staticmethod
    def currentDate():
        return QDate(_dt.date.today())

    @staticmethod
    def fromString(text, fmt=Qt.ISODate, *_):
        if not isinstance(fmt, str):
            fmt = 'yyyy-MM-dd'
        return QDate(_parse_date(text, fmt) or ())


class QTime(_When):
    def __init__(self, *a):
        if len(a) == 1 and isinstance(a[0], (_dt.time, QTime)):
            self._d = getattr(a[0], '_d', a[0])
        else:
            h, m, s, ms = (*a, 0, 0, 0, 0)[:4]
            try:
                self._d = _dt.time(h, m, s, ms * 1000) if a else None
            except ValueError:
                self._d = None

    def hour(self):
        return self._d.hour if self._d else -1

    def minute(self):
        return self._d.minute if self._d else -1

    def second(self):
        return self._d.second if self._d else -1

    def msec(self):
        return self._d.microsecond // 1000 if self._d else -1

    msecsSinceStartOfDay = lambda self: self._ms() if self._d else 0  # noqa: E731

    def addMSecs(self, n):
        return QTime.fromMSecsSinceStartOfDay((self._ms() + n) % 86_400_000) if self._d else QTime()

    def addSecs(self, n):
        return self.addMSecs(n * 1000)

    def msecsTo(self, o):
        return o._ms() - self._ms()

    def secsTo(self, o):
        return int(self.msecsTo(o) / 1000)

    @staticmethod
    def fromMSecsSinceStartOfDay(n):
        return QTime(n // 3_600_000, n // 60_000 % 60, n // 1000 % 60, n % 1000)

    def toPyTime(self):
        return self._d

    def _ms(self):
        return ((self._d.hour * 60 + self._d.minute) * 60 + self._d.second) * 1000 + self.msec()

    def start(self):
        self._d = _dt.datetime.now().time()

    def elapsed(self):
        return QTime(_dt.datetime.now().time())._ms() - self._ms()

    @staticmethod
    def currentTime():
        return QTime(_dt.datetime.now().time())

    @staticmethod
    def fromString(text, fmt='HH:mm:ss'):
        d = _parse_date(text, fmt if isinstance(fmt, str) else 'HH:mm:ss')
        return QTime(d.time()) if d else QTime()


class QDateTime(_When):
    def __init__(self, *a):
        if not a:
            self._d = None
        elif isinstance(a[0], QDateTime):
            self._d = a[0]._d
        elif isinstance(a[0], _dt.datetime):
            self._d = a[0]
        elif isinstance(a[0], (QDate, _dt.date)):
            t = a[1]._d if len(a) > 1 and isinstance(a[1], QTime) else None
            self._d = _dt.datetime.combine(QDate(a[0])._d, t or _dt.time())
        else:
            y, mo, d, h, mi, s, ms = (*a, 0, 0, 0, 0)[:7]
            self._d = _dt.datetime(y, mo, d, h, mi, s, ms * 1000)

    def date(self):
        return QDate(self._d) if self._d else QDate()

    def time(self):
        return QTime(self._d.time()) if self._d else QTime()

    def toPyDateTime(self):
        return self._d

    def addSecs(self, n):
        return QDateTime(self._d + _dt.timedelta(seconds=n))

    def addMSecs(self, n):
        return QDateTime(self._d + _dt.timedelta(milliseconds=n))

    def addDays(self, n):
        return QDateTime(self._d + _dt.timedelta(n))

    def secsTo(self, o):
        return int((o._d - self._d).total_seconds())

    def msecsTo(self, o):
        return int((o._d - self._d).total_seconds() * 1000)

    def toMSecsSinceEpoch(self):
        return int(self._d.timestamp() * 1000)

    def toSecsSinceEpoch(self):
        return int(self._d.timestamp())

    toTime_t = toSecsSinceEpoch

    def toUTC(self):
        return QDateTime(self._d.astimezone(_dt.timezone.utc))

    def toLocalTime(self):
        return QDateTime(self._d.astimezone().replace(tzinfo=None))

    def setTimeSpec(self, *_):
        pass

    @staticmethod
    def currentDateTime():
        return QDateTime(_dt.datetime.now())

    @staticmethod
    def currentDateTimeUtc():
        return QDateTime(_dt.datetime.now(_dt.timezone.utc))

    @staticmethod
    def currentMSecsSinceEpoch():
        return int(time.time() * 1000)

    @staticmethod
    def fromMSecsSinceEpoch(ms, *_):
        return QDateTime(_dt.datetime.fromtimestamp(ms / 1000))

    @staticmethod
    def fromSecsSinceEpoch(s, *_):
        return QDateTime(_dt.datetime.fromtimestamp(s))

    @staticmethod
    def fromString(text, fmt=Qt.ISODate, *_):
        if isinstance(fmt, str):
            return QDateTime(*filter(None, [_parse_date(text, fmt)]))
        try:
            return QDateTime(_dt.datetime.fromisoformat(text.replace('Z', '+00:00')))
        except ValueError:
            return QDateTime()


class QElapsedTimer:
    def start(self):
        self._t = time.monotonic()

    def elapsed(self):
        return int((time.monotonic() - self._t) * 1000)

    def restart(self):
        ms = self.elapsed()
        self.start()
        return ms


# Resources: what pyrcc wrote into a plugin's resources_rc.py

_resources = {}


def qRegisterResourceData(version, tree, names, data):
    """Unpacks Qt's resource tables into `_resources`: path -> bytes."""
    import zlib

    size = 22 if version >= 2 else 14
    u16, u32 = (lambda b, at: int.from_bytes(b[at:at + 2], 'big')), (lambda b, at: int.from_bytes(b[at:at + 4], 'big'))

    def walk(node, path):
        at = node * size
        offset, flags = u32(tree, at), u16(tree, at + 4)
        name = names[offset + 6:offset + 6 + 2 * u16(names, offset)].decode('utf-16-be') if node else ''
        here = f'{path}/{name}' if name else path
        if flags & 2:
            count, first = u32(tree, at + 6), u32(tree, at + 10)
            for child in range(first, first + count):
                walk(child, here)
        else:
            start = u32(tree, at + 10)
            body = data[start + 4:start + 4 + u32(data, start)]
            _resources[here] = zlib.decompress(body[4:]) if flags & 1 else bytes(body)

    walk(0, '')
    return True


def qUnregisterResourceData(*_):
    return True


def resource(path):
    """The bytes behind `:/plugins/...` or a file, or None."""
    path = str(path)
    if path.startswith(('qrc:', ':')):
        return _resources.get('/' + path.split(':', 1)[1].strip('/'))
    try:
        with open(path, 'rb') as f:
            return f.read()
    except OSError:
        return None


# Models


class QModelIndex:
    __slots__ = ('_r', '_c', '_m', '_i', '_p')

    def __init__(self, r=-1, c=-1, model=None, inner=None, parent=None):
        self._r, self._c, self._m, self._i, self._p = r, c, model, inner, parent

    def row(self):
        return self._r

    def column(self):
        return self._c

    def isValid(self):
        return self._r >= 0 and self._c >= 0 and self._m is not None

    def model(self):
        return self._m

    def data(self, role=Qt.DisplayRole):
        return self._m.data(self, role) if self._m else None

    def internalPointer(self):
        return self._i

    internalId = internalPointer

    def parent(self):
        return self._m.parent(self) if self._m else QModelIndex()

    def sibling(self, r, c):
        return self._m.index(r, c, self.parent())

    def siblingAtColumn(self, c):
        return self.sibling(self._r, c)

    def child(self, r, c):
        return self._m.index(r, c, self)

    def flags(self):
        return self._m.flags(self)

    def __eq__(self, o):
        return isinstance(o, QModelIndex) and (self._r, self._c, self._i) == (o._r, o._c, o._i) and self._m is o._m

    def __lt__(self, o):
        return (self._r, self._c) < (o._r, o._c)

    def __hash__(self):
        return hash((self._r, self._c))


QPersistentModelIndex = QModelIndex


class QAbstractItemModel(QObject):
    dataChanged = pyqtSignal(object, object, list)
    layoutAboutToBeChanged, layoutChanged = pyqtSignal(), pyqtSignal()
    modelAboutToBeReset, modelReset = pyqtSignal(), pyqtSignal()
    rowsAboutToBeInserted, rowsInserted = pyqtSignal(object, int, int), pyqtSignal(object, int, int)
    rowsAboutToBeRemoved, rowsRemoved = pyqtSignal(object, int, int), pyqtSignal(object, int, int)
    columnsInserted, columnsRemoved = pyqtSignal(object, int, int), pyqtSignal(object, int, int)
    headerDataChanged = pyqtSignal(object, int, int)

    def createIndex(self, r, c, inner=None):
        return QModelIndex(r, c, self, inner)

    def index(self, r, c, parent=None):
        return self.createIndex(r, c)

    def parent(self, *index):
        return QModelIndex() if index else self._parent

    def rowCount(self, parent=None):
        return 0

    def columnCount(self, parent=None):
        return 0

    def data(self, index, role=Qt.DisplayRole):
        return None

    def setData(self, index, value, role=Qt.EditRole):
        return False

    def headerData(self, section, orientation, role=Qt.DisplayRole):
        return section + 1 if role == Qt.DisplayRole else None

    def setHeaderData(self, *_):
        return False

    def flags(self, index):
        return Qt.ItemIsEnabled | Qt.ItemIsSelectable if index.isValid() else Qt.NoItemFlags

    def hasIndex(self, r, c, parent=None):
        return 0 <= r < self.rowCount(parent or QModelIndex()) and 0 <= c < self.columnCount(parent or QModelIndex())

    def hasChildren(self, parent=None):
        return self.rowCount(parent or QModelIndex()) > 0

    def canFetchMore(self, *_):
        return False

    def fetchMore(self, *_):
        pass

    def itemData(self, index):
        found = {role: self.data(index, Qt.ItemDataRole(role)) for role in range(15)}
        return {role: v for role, v in found.items() if v is not None}

    def setItemData(self, index, values):
        return all([self.setData(index, v, role) for role, v in values.items()])

    # Dragging and dropping

    def supportedDropActions(self):
        return Qt.CopyAction

    def supportedDragActions(self):
        return self.supportedDropActions()

    def mimeTypes(self):
        return ['application/x-qabstractitemmodeldatalist']

    def mimeData(self, indexes):
        """The cells' values in Qt's own format, and as they are for a drop on this page."""
        if not indexes:
            return None
        made, data = QMimeData(), QByteArray()
        made._cells = [(i.row(), i.column(), self.itemData(i)) for i in indexes]
        out = QDataStream(data)
        for r, c, values in made._cells:
            plain = {k: v for k, v in values.items() if isinstance(v, (str, int, float, bool, QByteArray, list, dict))}
            out.writeInt32(r)
            out.writeInt32(c)
            out.writeInt32(len(plain))
            for k in sorted(plain, reverse=True):
                out.writeInt32(int(k))
                out.writeQVariant(plain[k] + 0 if isinstance(plain[k], int) and not isinstance(plain[k], bool) else plain[k])
        made.setData(QAbstractItemModel.mimeTypes(self)[0], data)
        return made

    def canDropMimeData(self, mime, action, row, column, parent):
        return any(mime.hasFormat(k) for k in self.mimeTypes()) and bool(int(self.supportedDropActions()) & int(action))

    @staticmethod
    def _dropped(mime):
        """The cells of a drop, their rows and columns counted from the first one."""
        cells = mime.__dict__.get('_cells')
        if cells is None:
            cells, stream = [], QDataStream(mime.data('application/x-qabstractitemmodeldatalist'))
            while not stream.atEnd():
                r, c = stream.readInt32(), stream.readInt32()
                cells.append((r, c, {stream.readInt32(): stream.readQVariant() for _ in range(stream.readInt32())}))
        top, left = min((r for r, _, _ in cells), default=0), min((c for _, c, _ in cells), default=0)
        return [(r - top, c - left, v) for r, c, v in cells]

    def dropMimeData(self, mime, action, row, column, parent):
        if mime is None or int(action) not in (1, 2) or not mime.hasFormat(QAbstractItemModel.mimeTypes(self)[0]):
            return False
        cells = self._dropped(mime)
        flat = isinstance(self, (QAbstractListModel, QAbstractTableModel))
        if flat and parent.isValid() and row == -1 and column == -1:  # onto a cell: its value is replaced
            for r, c, values in cells:
                if self.hasIndex(parent.row() + r, parent.column() + c):
                    self.setItemData(self.index(parent.row() + r, parent.column() + c), values)
            return True
        row = self.rowCount(parent) if row < 0 else row
        rows = {r: n for n, r in enumerate(sorted({r for r, _, _ in cells}))}
        if not self.insertRows(row, len(rows), parent):
            return False
        for r, c, values in cells:
            self.setItemData(self.index(row + rows[r], max(column, 0) + c, parent), values)
        return True

    def beginResetModel(self):
        self.modelAboutToBeReset.emit()

    def endResetModel(self):
        self.modelReset.emit()

    def reset(self):
        self.modelReset.emit()

    def beginInsertRows(self, parent, a, b):
        self._span = parent, a, b

    def endInsertRows(self):
        self.rowsInserted.emit(*self._span)

    def beginRemoveRows(self, parent, a, b):
        self._span = parent, a, b

    def endRemoveRows(self):
        self.rowsRemoved.emit(*self._span)

    beginInsertColumns, beginRemoveColumns = beginInsertRows, beginRemoveRows

    def endInsertColumns(self):
        self.columnsInserted.emit(*self._span)

    def endRemoveColumns(self):
        self.columnsRemoved.emit(*self._span)

    def removeRow(self, r, parent=None):
        return self.removeRows(r, 1, parent or QModelIndex())

    def insertRow(self, r, parent=None):
        return self.insertRows(r, 1, parent or QModelIndex())

    def insertRows(self, *_):
        return False

    removeRows = insertColumns = removeColumns = insertRows

    def sort(self, column, order=Qt.AscendingOrder):
        pass

    def match(self, start, role, value, hits=1, flags=Qt.MatchStartsWith):
        found = []
        for r in range(start.row(), self.rowCount(QModelIndex())):
            i = self.index(r, start.column(), QModelIndex())
            text = str(self.data(i, role))
            if (text == str(value)) if int(flags) & 7 == 0 else str(value).lower() in text.lower():
                found.append(i)
                if 0 < hits <= len(found):
                    break
        return found


class QAbstractTableModel(QAbstractItemModel):
    def flags(self, index):
        return super().flags(index) | Qt.ItemNeverHasChildren if index.isValid() else super().flags(index)


class QAbstractListModel(QAbstractItemModel):
    def columnCount(self, parent=None):
        return 1

    def flags(self, index):
        return super().flags(index) | Qt.ItemNeverHasChildren if index.isValid() else super().flags(index)


class QStringListModel(QAbstractListModel):
    def __init__(self, strings=(), parent=None):
        super().__init__(parent)
        self._s = list(strings) if isinstance(strings, (list, tuple)) else []

    def stringList(self):
        return list(self._s)

    def setStringList(self, strings):
        self._s = list(strings)
        self.modelReset.emit()

    def rowCount(self, parent=None):
        return len(self._s)

    def data(self, index, role=Qt.DisplayRole):
        return self._s[index.row()] if role in (Qt.DisplayRole, Qt.EditRole) else None

    def setData(self, index, value, role=Qt.EditRole):
        if role not in (Qt.DisplayRole, Qt.EditRole) or not index.isValid():
            return False
        self._s[index.row()] = str(value)
        self.dataChanged.emit(index, index, [])
        return True

    def flags(self, index):
        return (super().flags(index) | Qt.ItemIsEditable | Qt.ItemIsDragEnabled | Qt.ItemIsDropEnabled if index.isValid() else
                Qt.ItemIsDropEnabled)

    def supportedDropActions(self):
        return Qt.CopyAction | Qt.MoveAction

    def insertRows(self, row, n, parent=None):
        self.beginInsertRows(QModelIndex(), row, row + n - 1)
        self._s[row:row] = [''] * n
        self.endInsertRows()
        return True

    def removeRows(self, row, n, parent=None):
        self.beginRemoveRows(QModelIndex(), row, row + n - 1)
        del self._s[row:row + n]
        self.endRemoveRows()
        return True


class QAbstractProxyModel(QAbstractItemModel):
    pass


class QSortFilterProxyModel(QAbstractProxyModel):
    """Sorts and filters the top rows of a source model."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._src, self._rows, self._text, self._case = None, [], None, Qt.CaseSensitive
        self._col, self._role, self._sort, self._sort_role = 0, Qt.DisplayRole, None, Qt.DisplayRole
        self._sort_case, self._recursive = Qt.CaseSensitive, False

    def setSourceModel(self, model):
        self._src = model
        for s in (model.modelReset, model.layoutChanged, model.rowsInserted, model.rowsRemoved, model.dataChanged):
            s.connect(self.invalidate)
        self.invalidate()

    def sourceModel(self):
        return self._src

    def invalidate(self, *_):
        if self._src is None:
            return
        root = QModelIndex()
        rows = [r for r in range(self._src.rowCount(root)) if self.filterAcceptsRow(r, root)]
        if self._sort:
            import functools

            col, order = self._sort
            at = lambda r: self._src.index(r, col, root)
            rows.sort(key=functools.cmp_to_key(
                lambda a, b: -1 if self.lessThan(at(a), at(b)) else 1 if self.lessThan(at(b), at(a)) else 0),
                reverse=order == Qt.DescendingOrder)
        self._rows = rows
        self.modelReset.emit()

    invalidateFilter = invalidateRowsFilter = invalidate

    def filterAcceptsRow(self, row, parent):
        if not self._text:
            return True
        columns = range(self._src.columnCount(parent)) if self._col < 0 else [self._col]
        return any(self._text.search(str(self._src.data(self._src.index(row, c, parent), self._role) or '')) for c in columns)

    def lessThan(self, a, b):
        x, y = self._src.data(a, self._sort_role), self._src.data(b, self._sort_role)
        if x == None or y == None:  # noqa: E711 (NULL equals None)
            return x == None and y != None  # noqa: E711
        if isinstance(x, str) and isinstance(y, str) and self._sort_case == Qt.CaseInsensitive:
            x, y = x.lower(), y.lower()
        try:
            return x < y
        except TypeError:
            return str(x) < str(y)

    def _filter(self, pattern):
        self._text = re.compile(pattern, 0 if self._case == Qt.CaseSensitive else re.I) if pattern else None
        self.invalidate()

    def setFilterFixedString(self, text):
        self._filter(re.escape(text))

    def setFilterRegExp(self, text):
        self._filter(text.pattern() if hasattr(text, 'pattern') else text)

    setFilterRegularExpression = setFilterRegExp

    def setFilterWildcard(self, text):
        self._filter(fnmatch.translate(f'*{text}*'))

    def setFilterCaseSensitivity(self, case):
        self._case = case
        if self._text:
            self._filter(self._text.pattern)

    def setSortCaseSensitivity(self, case):
        self._sort_case = case

    def setFilterKeyColumn(self, c):
        self._col = c

    def setFilterRole(self, role):
        self._role = role

    def setSortRole(self, role):
        self._sort_role = role

    def setDynamicSortFilter(self, *_):
        pass

    def setRecursiveFilteringEnabled(self, on):
        self._recursive = on

    def sort(self, column, order=Qt.AscendingOrder):
        self._sort = (column, order) if column >= 0 else None
        self.invalidate()

    def mapToSource(self, index):
        return self._src.index(self._rows[index.row()], index.column(), QModelIndex()) if index.isValid() else QModelIndex()

    def mapFromSource(self, index):
        return self.index(self._rows.index(index.row()), index.column()) if index.row() in self._rows else QModelIndex()

    def rowCount(self, parent=None):
        return 0 if parent is not None and parent.isValid() else len(self._rows)

    def columnCount(self, parent=None):
        return self._src.columnCount(QModelIndex()) if self._src else 0

    def data(self, index, role=Qt.DisplayRole):
        return self._src.data(self.mapToSource(index), role)

    def setData(self, index, value, role=Qt.EditRole):
        return self._src.setData(self.mapToSource(index), value, role)

    def flags(self, index):
        return self._src.flags(self.mapToSource(index))

    def headerData(self, section, orientation, role=Qt.DisplayRole):
        if orientation == Qt.Vertical and section < len(self._rows):
            section = self._rows[section]
        return self._src.headerData(section, orientation, role)


class QItemSelectionModel(QObject):
    selectionChanged = pyqtSignal(object, object)
    currentChanged = pyqtSignal(object, object)
    currentRowChanged = pyqtSignal(object, object)

    def __init__(self, model=None, parent=None):
        super().__init__(parent)
        self._model, self._sel, self._cur = model, [], QModelIndex()

    def selectedIndexes(self):
        return list(self._sel)

    def selectedRows(self, column=0):
        rows = {i.row(): i for i in self._sel}
        return [i.sibling(r, column) for r, i in sorted(rows.items())]

    def hasSelection(self):
        return bool(self._sel)

    def isSelected(self, index):
        return index in self._sel

    def isRowSelected(self, row, *_):
        return any(i.row() == row for i in self._sel)

    def currentIndex(self):
        return self._cur

    def _choose(self, indexes, current=None):
        old, self._sel = self._sel, list(indexes)
        before = self._cur
        if current is not None:
            self._cur = current
        if old != self._sel:
            self.selectionChanged.emit(QItemSelection(self._sel), QItemSelection([i for i in old if i not in self._sel]))
        if before != self._cur:
            self.currentChanged.emit(self._cur, before)
            if before.row() != self._cur.row():
                self.currentRowChanged.emit(self._cur, before)

    def select(self, what, flags):
        what = what.indexes() if isinstance(what, QItemSelection) else [what]
        if int(flags) & 32 and what:
            what = [i.sibling(i.row(), c) for i in what for c in range(self._model.columnCount(QModelIndex()))]
        keep = [] if int(flags) & 1 else list(self._sel)
        self._choose([i for i in keep if i not in what] if int(flags) & 4 else keep + [i for i in what if i not in keep])

    def setCurrentIndex(self, index, flags):
        self._choose(self._sel, index)
        if int(flags) & 2:
            self.select(index, flags)

    def clearSelection(self):
        self._choose([])

    clear = reset = clearSelection


scoped(QItemSelectionModel, 'SelectionFlag', flag=True, NoUpdate=0, Clear=1, Select=2, Deselect=4, Toggle=8, Current=16,
       Rows=32, Columns=64, ClearAndSelect=3)


class QItemSelection(list):
    def __init__(self, a=(), b=None):
        super().__init__([a, b] if b is not None else a)

    def indexes(self):
        return list(self)


class QMimeData(QObject):
    def __init__(self):
        super().__init__()
        self._data = {}

    def data(self, kind):
        v = self._data.get(kind, b'')
        return QByteArray('\r\n'.join(u.toString() for u in v) + '\r\n' if isinstance(v, list) else v)

    def setData(self, kind, data):
        self._data[kind] = QByteArray(data)

    def hasFormat(self, kind):
        return kind in self._data

    def formats(self):
        return list(self._data)

    def removeFormat(self, kind):
        self._data.pop(kind, None)

    def clear(self):
        self._data.clear()

    def text(self):
        return bytes(self.data('text/plain')).decode() if 'text/plain' in self._data else '\n'.join(u.toString() for u in self.urls())

    def setText(self, text):
        self.setData('text/plain', text.encode())

    def hasText(self):
        return 'text/plain' in self._data or self.hasUrls()

    def html(self):
        return bytes(self.data('text/html')).decode()

    def setHtml(self, text):
        self.setData('text/html', text.encode())

    def hasHtml(self):
        return 'text/html' in self._data

    def urls(self):
        v = self._data.get('text/uri-list', [])
        return list(v) if isinstance(v, list) else [QUrl(u) for u in bytes(v).decode().split()]

    def setUrls(self, urls):
        self._data['text/uri-list'] = list(urls)

    def hasUrls(self):
        return 'text/uri-list' in self._data

    def hasImage(self):
        return False

    hasColor = hasImage


def qDebug(*a):
    print(*a)


qWarning = qCritical = qDebug
QtMsgType = placeholder = None
del placeholder
__getattr__ = module_getattr(__name__)

complete(globals())
