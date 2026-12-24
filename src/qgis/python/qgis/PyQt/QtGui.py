import colorsys
import copy as _copy
import math

from .. import _dom, _host
from .._enums import complete, scoped
from .._host import Checked, module_getattr
from .QtCore import (QAbstractItemModel, QByteArray, QEvent, QModelIndex, QObject, QPoint, QPointF, QRect, QRectF,
                     QSize, QSizeF, Qt, QUrl, pyqtSignal, resource)

_GLOBAL = {2: '#000000', 3: '#ffffff', 4: '#808080', 5: '#a0a0a4', 6: '#c0c0c0', 7: '#ff0000', 8: '#00ff00', 9: '#0000ff',
           10: '#00ffff', 11: '#ff00ff', 12: '#ffff00', 13: '#800000', 14: '#008000', 15: '#000080', 16: '#008080',
           17: '#800080', 18: '#808000', 19: '#00000000', 0: '#ffffff', 1: '#000000'}
# The SVG colour names, as Qt takes them
_NAMES = {k: v for k, v in (p.split(':') for p in (
    'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 '
    'blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 '
    'chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b '
    'darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b '
    'darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a '
    'darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 '
    'darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 '
    'floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 '
    'gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 '
    'ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 '
    'lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 '
    'lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 '
    'lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 '
    'magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db '
    'mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 '
    'midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 '
    'olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 '
    'paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd '
    'powderblue:b0e0e6 purple:800080 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 '
    'sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd '
    'slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 '
    'thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 '
    'yellowgreen:9acd32').split())}


class QColor(Checked):
    def __init__(self, *a):
        self._c, self._ok = (0, 0, 0, 255), bool(a)
        if not a:
            return
        v = a[0]
        if len(a) >= 3:
            self._c = (*(int(n) for n in a[:3]), int(a[3]) if len(a) > 3 else 255)
        elif isinstance(v, QColor):
            self._c, self._ok = v._c, v._ok
        elif isinstance(v, Qt.GlobalColor):
            self.setNamedColor(_GLOBAL[int(v)])
        elif isinstance(v, str):
            self.setNamedColor(v)
        elif isinstance(v, int):
            self._c = (v >> 16 & 255, v >> 8 & 255, v & 255, 255)

    @staticmethod
    def colorNames():
        return sorted([*_NAMES, 'transparent'])

    def setNamedColor(self, text):
        t = text.strip().lower().replace(' ', '')
        h = {'transparent': '00000000'}.get(t) or _NAMES.get(t) or (t[1:] if t.startswith('#') else '')
        try:
            if len(h) == 3:
                h = ''.join(c * 2 for c in h)
            a, h = (h[:2], h[2:]) if len(h) == 8 else ('ff', h)
            self._c, self._ok = (int(h[:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(a, 16)), len(h) == 6
        except ValueError:
            self._ok = False

    def isValid(self):
        return self._ok

    def name(self, form=0):
        r, g, b, a = self._c
        return f'#{a:02x}{r:02x}{g:02x}{b:02x}' if int(form) == 1 else f'#{r:02x}{g:02x}{b:02x}'

    def css(self):
        r, g, b, a = self._c
        return f'rgba({r},{g},{b},{a / 255:.4g})'

    def red(self):
        return self._c[0]

    def green(self):
        return self._c[1]

    def blue(self):
        return self._c[2]

    def alpha(self):
        return self._c[3]

    def redF(self):
        return self._c[0] / 255

    def greenF(self):
        return self._c[1] / 255

    def blueF(self):
        return self._c[2] / 255

    def alphaF(self):
        return self._c[3] / 255

    def setRed(self, v):
        self._c = (int(v), *self._c[1:])

    def setGreen(self, v):
        self._c = (self._c[0], int(v), *self._c[2:])

    def setBlue(self, v):
        self._c = (*self._c[:2], int(v), self._c[3])

    def setAlpha(self, v):
        self._c = (*self._c[:3], int(v))

    def setAlphaF(self, v):
        self.setAlpha(round(v * 255))

    def setRgb(self, *a):
        self.__init__(*a)

    def setRgbF(self, *a):
        self.__init__(*(round(v * 255) for v in a))

    def getRgb(self):
        return self._c

    def getRgbF(self):
        return tuple(v / 255 for v in self._c)

    def rgb(self):
        r, g, b, _ = self._c
        return 0xFF000000 | r << 16 | g << 8 | b

    def rgba(self):
        r, g, b, a = self._c
        return a << 24 | r << 16 | g << 8 | b

    def getHsv(self):
        h, s, v = colorsys.rgb_to_hsv(*(n / 255 for n in self._c[:3]))
        return (-1 if s == 0 else int(int(h * 36000 + 0.5) % 36000 / 100), round(s * 255), round(v * 255), self._c[3])

    def hue(self):
        return self.getHsv()[0]

    hsvHue = hslHue = hue

    def saturation(self):
        return self.getHsv()[1]

    def value(self):
        return self.getHsv()[2]

    def lightness(self):
        return (max(self._c[:3]) + min(self._c[:3]) + 1) // 2

    def lightnessF(self):
        return self.lightness() / 255

    def setHsv(self, h, s, v, a=255):
        self._c, self._ok = (*(round(n * 255) for n in colorsys.hsv_to_rgb(max(h, 0) / 360, s / 255, v / 255)), a), True

    def _brighter(self, up, down):
        """Qt's own sums, in its 16-bit colours, so that every shade comes out as it does there."""
        r, g, b = (n * 257 / 65535 for n in self._c[:3])
        h, s, v = colorsys.rgb_to_hsv(r, g, b)
        h, s, v = int(h * 36000 + 0.5) % 36000 / 6000, int(s * 65535 + 0.5), int(v * 65535 + 0.5) * up // down
        if v > 65535:
            s, v = max(0, s - (v - 65535)), 65535
        rgb = colorsys.hsv_to_rgb(h / 6, s / 65535, v / 65535)
        return QColor(*((int(n * 65535 + 0.5) + 128) // 257 for n in rgb), self._c[3])

    def lighter(self, f=150):
        return self._brighter(f, 100) if f > 0 else QColor(self)

    def darker(self, f=200):
        return self._brighter(100, f) if f > 0 else QColor(self)

    def __eq__(self, o):
        return isinstance(o, QColor) and self._c == o._c

    def __hash__(self):
        return hash(self._c)

    def __repr__(self):
        return f'QColor{self._c}'

    @staticmethod
    def fromRgb(*a):
        return QColor(*a)

    @staticmethod
    def fromRgbF(*a):
        return QColor(*(round(v * 255) for v in a))

    @staticmethod
    def fromHsv(h, s, v, a=255):
        c = QColor()
        c.setHsv(h, s, v, a)
        return c

    @staticmethod
    def fromHsvF(h, s, v, a=1.0):
        return QColor.fromHsv(h * 360, s * 255, v * 255, round(a * 255))

    @staticmethod
    def fromHslF(h, s, lum, a=1.0):
        return QColor.fromRgbF(*colorsys.hls_to_rgb(h, lum, s), a)

    @staticmethod
    def fromHsl(h, s, lum, a=255):
        return QColor.fromHslF(h / 360, s / 255, lum / 255, a / 255)

    @staticmethod
    def isValidColor(text):
        return QColor(text).isValid()


scoped(QColor, 'NameFormat', HexRgb=0, HexArgb=1)


class QPen(Checked):
    def __init__(self, *a):
        self._color, self._width, self._style = QColor(0, 0, 0), 1, Qt.SolidLine
        self._cap, self._join, self._cosmetic, self._dash = Qt.SquareCap, Qt.BevelJoin, False, None
        if a and isinstance(a[0], QPen):
            self.__dict__.update(a[0].__dict__)
        elif a and isinstance(a[0], Qt.PenStyle):
            self._style = a[0]
        elif a:
            self._color = a[0]._color if isinstance(a[0], QBrush) else QColor(a[0])
            for key, v in zip(('_width', '_style', '_cap', '_join'), a[1:]):
                setattr(self, key, v)

    def color(self):
        return QColor(self._color)

    def setColor(self, c):
        self._color = QColor(c)

    def width(self):
        return self._width

    widthF = width

    def setWidth(self, w):
        self._width = w

    setWidthF = setWidth

    def style(self):
        return self._style

    def setStyle(self, s):
        self._style = s

    def setCapStyle(self, s):
        self._cap = s

    def setJoinStyle(self, s):
        self._join = s

    def setCosmetic(self, on):
        self._cosmetic = on

    def setDashPattern(self, dash):
        self._dash, self._style = list(dash), Qt.CustomDashLine

    def setBrush(self, brush):
        self._color = QColor(brush._color)

    def dash(self):
        w = max(self._width, 1)
        base = self._dash or {2: [4, 2], 3: [1, 2], 4: [4, 2, 1, 2], 5: [4, 2, 1, 2, 1, 2]}.get(int(self._style), [])
        return [d * w for d in base]


class QBrush(Checked):
    def __init__(self, *a):
        self._color, self._style = QColor(0, 0, 0), Qt.NoBrush
        if a and isinstance(a[0], QBrush):
            self.__dict__.update(a[0].__dict__)
        elif a and isinstance(a[0], Qt.BrushStyle):
            self._style = a[0]
        elif a and isinstance(a[0], QGradient):
            self._style, self._gradient = Qt.LinearGradientPattern, a[0]
        elif a:
            self._color, self._style = QColor(a[0]), a[1] if len(a) > 1 else Qt.SolidPattern

    def color(self):
        return QColor(self._color)

    def setColor(self, c):
        self._color = QColor(c)

    def style(self):
        return self._style

    def setStyle(self, s):
        self._style = s

    def __eq__(self, o):
        return isinstance(o, QBrush) and (self._color, self._style) == (o._color, o._style)


class QGradient(Checked):
    def __init__(self):
        self._stops = []

    def setColorAt(self, at, color):
        self._stops.append((at, QColor(color)))

    def setStops(self, stops):
        self._stops = [(a, QColor(c)) for a, c in stops]


class QLinearGradient(QGradient):
    def __init__(self, *a):
        super().__init__()
        self._line = (a[0].x(), a[0].y(), a[1].x(), a[1].y()) if len(a) == 2 else a or (0, 0, 1, 1)


class QFont(Checked):
    def __init__(self, family='', size=-1, weight=-1, italic=False):
        if isinstance(family, QFont):
            self.__dict__.update(family.__dict__)
            return
        self._family, self._pt, self._px = family, size if size > 0 else 9, None
        self._weight, self._italic, self._under, self._strike = (weight if weight > 0 else 400), italic, False, False

    def family(self):
        return self._family or 'Segoe UI'

    def setFamily(self, f):
        self._family = f

    def pointSize(self):
        return round(self._pt)

    def pointSizeF(self):
        return float(self._pt)

    def setPointSize(self, n):
        self._pt, self._px = n, None

    setPointSizeF = setPointSize

    def setPixelSize(self, n):
        self._px = n

    def pixelSize(self):
        return self._px or -1

    def bold(self):
        return int(self._weight) >= 600

    def setBold(self, on):
        self._weight = 700 if on else 400

    def weight(self):
        return self._weight

    def setWeight(self, w):
        w = int(w)
        self._weight = {25: 300, 50: 400, 57: 500, 63: 600, 75: 700, 81: 800, 87: 900}.get(w, w)

    def italic(self):
        return self._italic

    def setItalic(self, on):
        self._italic = on

    def setUnderline(self, on):
        self._under = on

    def underline(self):
        return self._under

    def setStrikeOut(self, on):
        self._strike = on

    def setStyleHint(self, *_):
        pass

    setStyleStrategy = setFixedPitch = setLetterSpacing = setCapitalization = setStyleHint

    def px(self):
        return self._px or self._pt * 96 / 72

    def css(self):
        family = f'"{self._family}", ' if self._family else ''
        return f'{"italic " if self._italic else ""}{int(self._weight)} {self.px():g}px {family}var(--qt-font, "Segoe UI"), sans-serif'

    def canvas(self):
        return self.css().replace('var(--qt-font, "Segoe UI")', '"Segoe UI"')

    def toString(self):
        return f'{self.family()},{self._pt},-1,5,{int(self._weight)},{int(self._italic)},0,0,0,0'

    def __eq__(self, o):
        return isinstance(o, QFont) and self.__dict__ == o.__dict__


scoped(QFont, 'Weight', Thin=100, ExtraLight=200, Light=300, Normal=400, Medium=500, DemiBold=600, Bold=700, ExtraBold=800,
       Black=900)
scoped(QFont, 'StyleHint', AnyStyle=5, SansSerif=0, Helvetica=0, Serif=1, Times=1, TypeWriter=2, Courier=2, Monospace=7)


def _measure(font, text):
    if _dom.real():
        return _host.bridge.measureText(font.canvas(), text)
    return len(text) * font.px() * 0.52


class QFontMetricsF(Checked):
    def __init__(self, font=None, *_):
        self._f = font or QFont()

    def horizontalAdvance(self, text, *_):
        return _measure(self._f, text)

    width = horizontalAdvance

    def height(self):
        return self._f.px() * 1.33

    lineSpacing = height

    def ascent(self):
        return self._f.px() * 1.07

    def descent(self):
        return self._f.px() * 0.26

    def leading(self):
        return 0

    def boundingRect(self, *a):
        text = next(v for v in reversed(a) if isinstance(v, str))
        return QRectF(0, -self.ascent(), self.horizontalAdvance(text), self.height())

    def elidedText(self, text, mode, width, *_):
        if self.horizontalAdvance(text) <= width:
            return text
        while text and self.horizontalAdvance(text + '…') > width:
            text = text[:-1]
        return text + '…'


class QFontMetrics(QFontMetricsF):
    def horizontalAdvance(self, text, *_):
        return round(_measure(self._f, text))

    width = horizontalAdvance

    def height(self):
        return round(super().height())

    lineSpacing = height

    def ascent(self):
        return round(super().ascent())

    def descent(self):
        return round(super().descent())

    def boundingRect(self, *a):
        return super().boundingRect(*a).toRect()

    def size(self, flags, text, *_):
        lines = text.split('\n')
        return QSize(max(map(self.horizontalAdvance, lines)), self.height() * len(lines))


# Pictures


def _mime(data):
    head = bytes(data[:400])
    return ('image/png' if head[:4] == b'\x89PNG' else 'image/jpeg' if head[:2] == b'\xff\xd8' else
            'image/gif' if head[:3] == b'GIF' else 'image/bmp' if head[:2] == b'BM' else
            'image/x-icon' if head[:4] == b'\0\0\1\0' else 'image/svg+xml' if b'<svg' in head or b'<?xml' in head else None)


def _size_of(data):
    if data[:4] == b'\x89PNG':
        return int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')
    if data[:3] == b'GIF':
        return int.from_bytes(data[6:8], 'little'), int.from_bytes(data[8:10], 'little')
    return 16, 16


class QPixmap(Checked):
    def __init__(self, *a):
        self._data, self._w, self._h, self._canvas = None, 0, 0, None
        if a and isinstance(a[0], (str, bytes)) and not isinstance(a[0], QByteArray):
            self.load(a[0])
        elif a and isinstance(a[0], QPixmap):
            self.__dict__.update(a[0].__dict__)
        elif a:
            if isinstance(a[0], (list, tuple)):  # an XPM picture
                a = a[0][0].split()
            self._w, self._h = (a[0].width(), a[0].height()) if isinstance(a[0], QSizeF) else (int(a[0]), int(a[1]))

    def load(self, path, *_):
        return self.loadFromData(resource(path) or b'')

    def loadFromData(self, data, *_):
        data = bytes(data)
        self._data = data if _mime(data) else None
        self._w, self._h = _size_of(data) if self._data else (0, 0)
        return self._data is not None

    def isNull(self):
        return not self._w

    def width(self):
        return self._w

    def height(self):
        return self._h

    def size(self):
        return QSize(self._w, self._h)

    def rect(self):
        return QRect(0, 0, self._w, self._h)

    def fill(self, color=Qt.white):
        self._context()
        p = QPainter(self)
        p.fillRect(QRectF(0, 0, self._w, self._h), QColor(color))
        p.end()

    def scaled(self, *a):
        size = QSizeF(self._w, self._h).scaled(*(a if isinstance(a[-1], Qt.AspectRatioMode) or len(a) > 2 or
                                                 len(a) == 2 and isinstance(a[0], QSizeF) else (*a, Qt.IgnoreAspectRatio))[:3])
        out = _copy.copy(self)
        out._w, out._h = round(size.width()), round(size.height())
        return out

    def scaledToWidth(self, w, *_):
        return self.scaled(w, round(w * self._h / max(self._w, 1)))

    def scaledToHeight(self, h, *_):
        return self.scaled(round(h * self._w / max(self._h, 1)), h)

    def setDevicePixelRatio(self, *_):
        pass

    def devicePixelRatio(self):
        return 1.0

    def _context(self):
        if self._canvas is None and _dom.real():
            self._canvas = _dom.make('canvas')
            self._canvas.width, self._canvas.height = self._w, self._h
        return self._canvas.getContext('2d') if self._canvas else _NoContext()

    def url(self):
        """An address an <img> can show."""
        if self._canvas is not None:
            return self._canvas.toDataURL()
        if self._data:
            import base64

            return f'data:{_mime(self._data)};base64,{base64.b64encode(self._data).decode()}'
        return ''

    def save(self, path, *_):
        import base64

        data = base64.b64decode(self.url().split(',', 1)[1]) if self._canvas is not None else self._data
        if not data:
            return False
        if hasattr(path, 'write'):
            path.write(data)
        else:
            with open(path, 'wb') as f:
                f.write(data)
        return True

    @staticmethod
    def fromImage(image, *_):
        return QPixmap(image)

    def toImage(self):
        out = QImage()
        out.__dict__.update(self.__dict__)
        return out


class QImage(QPixmap):
    pass


scoped(QImage, 'Format', Format_Invalid=0, Format_Mono=1, Format_Indexed8=3, Format_RGB32=4, Format_ARGB32=5,
       Format_ARGB32_Premultiplied=6, Format_RGB888=13, Format_RGBA8888=17, Format_Grayscale8=24)


class QTextCursor(Checked):
    """A place in a text box. Text is plain here: formats are taken and not shown."""

    def __init__(self, edit=None):
        self._e, self._at, self._from = edit, 0, 0
        if isinstance(edit, QTextCursor):
            self._e, self._at, self._from = edit._e, edit._at, edit._from

    def _text(self):
        return self._e.toPlainText()

    def position(self):
        return self._at

    def anchor(self):
        return self._from

    def selectionStart(self):
        return min(self._at, self._from)

    def selectionEnd(self):
        return max(self._at, self._from)

    def hasSelection(self):
        return self._at != self._from

    def selectedText(self):
        return self._text()[self.selectionStart():self.selectionEnd()].replace('\n', '\u2029')

    def clearSelection(self):
        self._from = self._at

    def atEnd(self):
        return self._at >= len(self._text())

    def atStart(self):
        return self._at == 0

    def setPosition(self, at, mode=0):
        self._at = max(0, min(int(at), len(self._text())))
        if not int(mode):
            self._from = self._at

    def movePosition(self, how, mode=0, n=1):
        t, at, M = self._text(), self._at, QTextCursor.MoveOperation
        for _ in range(n):
            start = t.rfind('\n', 0, at) + 1
            end = t.find('\n', at)
            end = len(t) if end < 0 else end
            if how in (M.Start, M.End):
                at = 0 if how == M.Start else len(t)
            elif how in (M.StartOfLine, M.StartOfBlock):
                at = start
            elif how in (M.EndOfLine, M.EndOfBlock):
                at = end
            elif how in (M.PreviousCharacter, M.Left):
                at = max(0, at - 1)
            elif how in (M.NextCharacter, M.Right):
                at = min(len(t), at + 1)
            elif how in (M.StartOfWord, M.WordLeft, M.PreviousWord):
                while at > 0 and (t[at - 1].isalnum() or t[at - 1] == '_'):
                    at -= 1
            elif how in (M.EndOfWord, M.WordRight, M.NextWord):
                while at < len(t) and (t[at].isalnum() or t[at] == '_'):
                    at += 1
            elif how in (M.Down, M.NextBlock):
                if end == len(t):
                    return False
                stop = t.find('\n', end + 1)
                at = end + 1 if how == M.NextBlock else min(end + 1 + at - start, len(t) if stop < 0 else stop)
            elif how in (M.Up, M.PreviousBlock):
                if start == 0:
                    return False
                up = t.rfind('\n', 0, start - 1) + 1
                at = up if how == M.PreviousBlock else min(up + at - start, start - 1)
        self._at = at
        if not int(mode):
            self._from = at
        return True

    def select(self, what):
        S, M = QTextCursor.SelectionType, QTextCursor.MoveOperation
        first, last = {S.WordUnderCursor: (M.StartOfWord, M.EndOfWord), S.Document: (M.Start, M.End)}.get(what, (M.StartOfLine, M.EndOfLine))
        self.movePosition(first)
        self.movePosition(last, 1)

    def _put(self, new):
        t, a, b = self._text(), self.selectionStart(), self.selectionEnd()
        self._e.setPlainText(t[:a] + new + t[b:])
        self._at = self._from = a + len(new)

    def insertText(self, text, *_):
        self._put(text)

    def insertBlock(self, *_):
        self._put('\n')

    def insertHtml(self, html):
        if self._e._html is not None or '<' in html:
            self._e.append(html)
        else:
            self._put(html)

    def removeSelectedText(self):
        self._put('')

    def deleteChar(self):
        if not self.hasSelection():
            self.movePosition(QTextCursor.MoveOperation.NextCharacter, 1)
        self._put('')

    def deletePreviousChar(self):
        if not self.hasSelection():
            self.movePosition(QTextCursor.MoveOperation.PreviousCharacter, 1)
        self._put('')

    def blockNumber(self):
        return self._text().count('\n', 0, self._at)

    def columnNumber(self):
        return self._at - (self._text().rfind('\n', 0, self._at) + 1)

    positionInBlock = columnNumber

    def _nothing(self, *_):
        pass

    beginEditBlock = endEditBlock = setCharFormat = mergeCharFormat = setBlockFormat = mergeBlockFormat = joinPreviousEditBlock = _nothing


scoped(QTextCursor, 'MoveMode', MoveAnchor=0, KeepAnchor=1)
scoped(QTextCursor, 'MoveOperation', NoMove=0, Start=1, Up=2, StartOfLine=3, StartOfBlock=4, StartOfWord=5, PreviousBlock=6, PreviousCharacter=7, PreviousWord=8,
       Left=9, WordLeft=10, End=11, Down=12, EndOfLine=13, EndOfWord=14, EndOfBlock=15, NextBlock=16, NextCharacter=17, NextWord=18, Right=19, WordRight=20,
       NextCell=21, PreviousCell=22, NextRow=23, PreviousRow=24)
scoped(QTextCursor, 'SelectionType', WordUnderCursor=0, LineUnderCursor=1, BlockUnderCursor=2, Document=3)


class QImageWriter(Checked):
    def __init__(self, path='', kind=None):
        self._path = path

    @staticmethod
    def supportedImageFormats():
        return [QByteArray(n) for n in (b'jpeg', b'jpg', b'png', b'webp')]

    def write(self, image):
        return image.save(self._path)


class QImageReader(Checked):
    def __init__(self, path=''):
        self._path = path

    @staticmethod
    def supportedImageFormats():
        return [QByteArray(n) for n in (b'gif', b'jpeg', b'jpg', b'png', b'svg', b'webp')]

    def read(self):
        return QImage(self._path)

    def canRead(self):
        return not self.read().isNull()

    def size(self):
        return self.read().size()

    def setAutoTransform(self, *_):
        pass


class QIcon(Checked):
    def __init__(self, source=None, *_):
        self._name, self._map = None, None
        if isinstance(source, QIcon):
            self.__dict__.update(source.__dict__)
        elif isinstance(source, QPixmap):
            self._map = source
        elif source:
            self._map, self._name = QPixmap(str(source)), str(source)

    def isNull(self):
        return self._map is None or self._map.isNull()

    def addPixmap(self, pixmap, *_):
        self._map = pixmap

    def addFile(self, path, *_):
        self.__init__(path)

    def pixmap(self, *a):
        if self._map is None:
            return QPixmap()
        size = a[0] if a and isinstance(a[0], QSizeF) else QSize(a[0], a[1] if len(a) > 1 and isinstance(a[1], int) else a[0])
        return self._map.scaled(size, Qt.KeepAspectRatio)

    def url(self):
        return self._map.url() if self._map else ''

    def availableSizes(self, *_):
        return [self._map.size()] if self._map else []

    @staticmethod
    def fromTheme(name, fallback=None):
        return fallback or QIcon()

    @staticmethod
    def hasThemeIcon(*_):
        return False


scoped(QIcon, 'Mode', _='Normal Disabled Active Selected')
scoped(QIcon, 'State', Off=1, On=0)


class QCursor(Checked):
    def __init__(self, shape=Qt.ArrowCursor, *_):
        self._shape = shape._shape if isinstance(shape, QCursor) else shape

    def shape(self):
        return self._shape

    def css(self):
        return {1: 'n-resize', 2: 'crosshair', 3: 'wait', 4: 'text', 5: 'ns-resize', 6: 'ew-resize', 7: 'nesw-resize',
                8: 'nwse-resize', 9: 'move', 10: 'none', 11: 'row-resize', 12: 'col-resize', 13: 'pointer',
                14: 'not-allowed', 15: 'help', 16: 'progress', 17: 'grab', 18: 'grabbing'}.get(
            int(self._shape), 'crosshair') if not isinstance(self._shape, QPixmap) and self._shape else (
            'crosshair' if isinstance(self._shape, QPixmap) else 'default')

    @staticmethod
    def pos(*_):
        return QPoint(*QCursor._at)

    _at = (0, 0)


# Shapes and painting


class QPolygonF(list):
    _point = QPointF

    def __init__(self, points=()):
        if isinstance(points, QRectF):
            r = points
            points = [r.topLeft(), QPointF(r.x() + r.width(), r.y()), QPointF(r.x() + r.width(), r.y() + r.height()),
                      QPointF(r.x(), r.y() + r.height()), r.topLeft()]
        super().__init__(points)

    def at(self, i):
        return self[i]

    point = at

    def size(self):
        return len(self)

    count = size

    def isEmpty(self):
        return not self

    def isClosed(self):
        return len(self) > 0 and self[0] == self[-1]

    def __lshift__(self, p):
        self.append(p)
        return self

    def boundingRect(self):
        if not self:
            return QRectF()
        x, y = [p.x() for p in self], [p.y() for p in self]
        return QRectF(min(x), min(y), max(x) - min(x), max(y) - min(y))

    def translated(self, *a):
        d = a[0] if len(a) == 1 else QPointF(*a)
        return type(self)(QPointF(p.x() + d.x(), p.y() + d.y()) for p in self)

    def containsPoint(self, p, *_):
        odd = False
        for a, b in zip(self, self[1:] + self[:1]):
            if (a.y() > p.y()) != (b.y() > p.y()) and p.x() < (b.x() - a.x()) * (p.y() - a.y()) / (b.y() - a.y()) + a.x():
                odd = not odd
        return odd


class QPolygon(QPolygonF):
    pass


class QTransform(Checked):
    """x' = m11 x + m21 y + dx, y' = m12 x + m22 y + dy."""

    def __init__(self, *a):
        self._m = tuple(a) if len(a) == 6 else (1, 0, 0, 1, 0, 0)

    def _then(self, a, b, c, d, e, f):
        A, B, C, D, E, F = self._m
        self._m = (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F)
        return self

    def translate(self, x, y):
        return self._then(1, 0, 0, 1, x, y)

    def scale(self, x, y):
        return self._then(x, 0, 0, y, 0, 0)

    def rotate(self, degrees, *_):
        c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
        return self._then(c, s, -s, c, 0, 0)

    def map(self, *a):
        A, B, C, D, E, F = self._m
        if len(a) == 2:
            return A * a[0] + C * a[1] + E, B * a[0] + D * a[1] + F
        p = a[0]
        if isinstance(p, QPolygonF):
            return type(p)(self.map(q) for q in p)
        if isinstance(p, QPainterPath):
            return p._through(self)
        if hasattr(p, 'p1'):
            return type(p)(self.map(p.p1()), self.map(p.p2()))
        return QPointF(A * p.x() + C * p.y() + E, B * p.x() + D * p.y() + F)

    def inverted(self):
        A, B, C, D, E, F = self._m
        det = A * D - B * C
        if not det:
            return QTransform(), False
        return QTransform(D / det, -B / det, -C / det, A / det, (C * F - D * E) / det, (B * E - A * F) / det), True


class QPainterPath(Checked):
    def __init__(self, start=None):
        self._ops, self._rule = [], Qt.OddEvenFill
        if start is not None:
            self.moveTo(start)

    @staticmethod
    def _xy(a):
        return (a[0].x(), a[0].y(), *QPainterPath._xy(a[1:])) if a and not isinstance(a[0], (int, float)) else tuple(a)

    def moveTo(self, *a):
        self._ops.append(('moveTo', *self._xy(a)))

    def lineTo(self, *a):
        self._ops.append(('lineTo', *self._xy(a)))

    def quadTo(self, *a):
        self._ops.append(('quadraticCurveTo', *self._xy(a)))

    def cubicTo(self, *a):
        self._ops.append(('bezierCurveTo', *self._xy(a)))

    def closeSubpath(self):
        self._ops.append(('closePath',))

    def addRect(self, *a):
        r = a[0] if len(a) == 1 else QRectF(*a)
        self._ops.append(('rect', r.x(), r.y(), r.width(), r.height()))

    def addEllipse(self, *a):
        self._ops.append(('ellipse', *_ellipse(a), 0, 0, 2 * math.pi))

    def addPolygon(self, points):
        for i, p in enumerate(points):
            (self.lineTo if i else self.moveTo)(p)

    def addPath(self, other):
        self._ops += other._ops

    def isEmpty(self):
        return not self._ops

    def setFillRule(self, rule):
        self._rule = rule

    def elementCount(self):
        return len(self._elements())

    def currentPosition(self):
        return QPointF(*self._ops[-1][-2:]) if self._ops else QPointF()

    def _curves(self):
        """The path in moves, lines and cubic curves only."""
        k, x, y, start = 0.5522847498307936, 0.0, 0.0, (0.0, 0.0)
        for op, *n in self._ops:
            if op == 'rect':
                a, b, w, h = n
                yield from (('moveTo', a, b), ('lineTo', a + w, b), ('lineTo', a + w, b + h), ('lineTo', a, b + h), ('closePath',))
                x, y, start = a, b, (a, b)
            elif op == 'ellipse':
                a, b, p, q = n[:4]
                yield 'moveTo', a + p, b
                for c, s in ((1, 0), (0, 1), (-1, 0), (0, -1)):
                    c1, s1 = -s, c
                    yield ('bezierCurveTo', a + p * (c + k * c1), b + q * (s + k * s1), a + p * (c1 + k * c), b + q * (s1 + k * s), a + p * c1, b + q * s1)
                yield ('closePath',)
                x, y, start = a + p, b, (a + p, b)
            elif op == 'quadraticCurveTo':
                a, b, c, d = n
                yield 'bezierCurveTo', x + (a - x) * 2 / 3, y + (b - y) * 2 / 3, c + (a - c) * 2 / 3, d + (b - d) * 2 / 3, c, d
                x, y = c, d
            elif op == 'closePath':
                yield (op,)
                x, y = start
            else:
                yield (op, *n)
                x, y = n[-2:]
                start = (x, y) if op == 'moveTo' else start

    def _through(self, t):
        out = QPainterPath()
        out._rule = self._rule
        out._ops = [(op, *(v for i in range(0, len(n), 2) for v in t.map(n[i], n[i + 1]))) for op, *n in self._curves()]
        return out

    def translated(self, *a):
        d = a[0] if len(a) == 1 else QPointF(*a)
        return self._through(QTransform().translate(d.x(), d.y()))

    def translate(self, *a):
        self._ops = self.translated(*a)._ops

    def elementAt(self, i):
        return self._elements()[i]

    def _elements(self):
        out, start = [], (0.0, 0.0)
        for op, *n in self._curves():
            if op == 'closePath':
                if out and (out[-1].x, out[-1].y) != start:
                    out.append(QPainterPath.Element(*start, 1))
                continue
            start = tuple(n) if op == 'moveTo' else start
            out += [QPainterPath.Element(n[j], n[j + 1], {'moveTo': 0, 'lineTo': 1}.get(op, 2 if j == 0 else 3)) for j in range(0, len(n), 2)]
        return out

    def toFillPolygon(self, *_):
        return QPolygonF([QPointF(e.x, e.y) for e in self._elements() if int(e.type) != 2])

    def boundingRect(self):
        pts = [QPointF(*op[i:i + 2]) for op in self._ops for i in range(1, len(op) - 1, 2) if op[0] not in ('rect', 'ellipse')]
        out = QPolygonF(pts).boundingRect()
        for op in self._ops:
            if op[0] == 'rect':
                out = out.united(QRectF(*op[1:]))
            elif op[0] == 'ellipse':
                x, y, rx, ry = op[1:5]
                out = out.united(QRectF(x - rx, y - ry, 2 * rx, 2 * ry))
        return out


scoped(QPainterPath, 'ElementType', MoveToElement=0, LineToElement=1, CurveToElement=2, CurveToDataElement=3)


class _PathElement:
    def __init__(self, x=0.0, y=0.0, kind=0):
        self.x, self.y, self.type = x, y, QPainterPath.ElementType(kind)

    def isMoveTo(self):
        return int(self.type) == 0

    def isLineTo(self):
        return int(self.type) == 1

    def isCurveTo(self):
        return int(self.type) == 2


QPainterPath.Element = _PathElement


def _ellipse(a):
    if len(a) == 1:
        r = a[0]
        return r.x() + r.width() / 2, r.y() + r.height() / 2, r.width() / 2, r.height() / 2
    if len(a) == 3:
        return a[0].x(), a[0].y(), a[1], a[2]
    x, y, w, h = a
    return x + w / 2, y + h / 2, w / 2, h / 2


class _NoContext:
    """A drawing surface for running without a page: it notes the calls."""

    def __init__(self):
        self.__dict__['calls'] = []

    def __setattr__(self, name, value):
        self.__dict__[name] = value

    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        return lambda *a: self.calls.append((name, *a))


class QPainter(Checked):
    def __init__(self, device=None):
        self._ctx = None
        if device is not None:
            self.begin(device)

    def begin(self, device):
        self._device, self._ctx, self._stack = device, device._context(), []
        self._pen, self._brush, self._font, self._t = QPen(), QBrush(), QFont(device.font()) if hasattr(
            type(device), 'font') else QFont(), QTransform()
        self._ctx.save()
        return True

    def end(self):
        if self._ctx is not None:
            self._ctx.restore()
            self._ctx = None
        return True

    def isActive(self):
        return self._ctx is not None

    def device(self):
        return self._device

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.end()

    def save(self):
        self._stack.append((self._pen, self._brush, self._font))
        self._ctx.save()

    def restore(self):
        self._pen, self._brush, self._font = self._stack.pop()
        self._ctx.restore()

    def setRenderHint(self, *_):
        pass

    setRenderHints = setCompositionMode = setBackgroundMode = setRenderHint

    def setPen(self, pen):
        self._pen = QPen(pen)

    def pen(self):
        return QPen(self._pen)

    def setBrush(self, brush):
        self._brush = QBrush(brush)

    def brush(self):
        return QBrush(self._brush)

    def setFont(self, font):
        self._font = QFont(font)

    def font(self):
        return QFont(self._font)

    def fontMetrics(self):
        return QFontMetrics(self._font)

    def setOpacity(self, v):
        self._ctx.globalAlpha = v

    def translate(self, *a):
        self._ctx.translate(*QPainterPath._xy(a))

    def scale(self, x, y):
        self._ctx.scale(x, y)

    def rotate(self, degrees):
        self._ctx.rotate(math.radians(degrees))

    def setTransform(self, t, combine=False):
        self._ctx.transform(*t._m) if combine else self._reset(t)

    def _reset(self, t=None):
        k = getattr(self._device, '_ratio', 1)
        self._ctx.setTransform(k, 0, 0, k, 0, 0)
        if t:
            self._ctx.transform(*t._m)

    setWorldTransform = setTransform

    def resetTransform(self):
        self._reset()

    def viewport(self):
        return QRect(0, 0, self._device.width(), self._device.height())

    window = viewport

    def _paint(self, trace, fill=True, rule=Qt.OddEvenFill):
        c = self._ctx
        c.beginPath()
        trace(c)
        if fill and self._brush._style != Qt.NoBrush:
            c.fillStyle = self._ink(self._brush)
            c.fill('evenodd' if rule == Qt.OddEvenFill else 'nonzero')
        if self._pen._style != Qt.NoPen:
            p = self._pen
            c.strokeStyle, c.lineWidth = p._color.css(), p._width or 1
            c.lineCap = {0: 'butt', 16: 'square', 32: 'round'}[int(p._cap)]
            c.lineJoin = {0: 'miter', 64: 'bevel', 128: 'round'}[int(p._join)]
            dash = p.dash()
            if dash:
                c.lineCap = 'butt'
            _host.bridge.setDash(c, *dash) if _dom.real() else c.setLineDash(dash)
            c.stroke()

    def _ink(self, brush):
        g = getattr(brush, '_gradient', None) if '_gradient' in brush.__dict__ else None
        if g is None or not isinstance(g, QLinearGradient):
            return brush._color.css()
        made = self._ctx.createLinearGradient(*g._line)
        for at, color in g._stops:
            made.addColorStop(at, color.css())
        return made

    def drawLine(self, *a):
        if len(a) == 1:
            a = (a[0].p1(), a[0].p2())
        x1, y1, x2, y2 = QPainterPath._xy(a)
        self._paint(lambda c: (c.moveTo(x1, y1), c.lineTo(x2, y2)), fill=False)

    def drawLines(self, *a):
        for line in a[0] if isinstance(a[0], (list, tuple)) else a:
            self.drawLine(line)

    def _points(self, a):
        return a[0] if isinstance(a[0], (list, tuple)) else a

    def drawPolyline(self, *a):
        pts = [(p.x(), p.y()) for p in self._points(a)]
        self._paint(lambda c: [(c.lineTo if i else c.moveTo)(*p) for i, p in enumerate(pts)], fill=False)

    def drawPolygon(self, *a):
        rule = a[-1] if isinstance(a[-1], Qt.FillRule) else Qt.OddEvenFill
        pts = [(p.x(), p.y()) for p in self._points(a) if hasattr(p, 'x')]
        self._paint(lambda c: ([(c.lineTo if i else c.moveTo)(*p) for i, p in enumerate(pts)], c.closePath()), rule=rule)

    drawConvexPolygon = drawPolygon

    def drawRect(self, *a):
        r = a[0] if len(a) == 1 else QRectF(*a)
        self._paint(lambda c: c.rect(r.x(), r.y(), r.width(), r.height()))

    def drawRoundedRect(self, *a):
        r, radius = (a[0], a[1]) if isinstance(a[0], QRectF) else (QRectF(*a[:4]), a[4])
        self._paint(lambda c: c.roundRect(r.x(), r.y(), r.width(), r.height(), radius))

    def drawEllipse(self, *a):
        self._paint(lambda c: c.ellipse(*_ellipse(a), 0, 0, 2 * math.pi))

    def _wedge(self, a, close):
        r, start, span = (a[0], a[1], a[2]) if len(a) == 3 else (QRectF(*a[:4]), a[4], a[5])
        x, y, rx, ry = _ellipse((r,))
        a0, a1 = -math.radians(start / 16), -math.radians((start + span) / 16)
        self._paint(lambda c: (c.moveTo(x, y) if close else None, c.ellipse(x, y, rx, ry, 0, a0, a1, span > 0),
                               c.closePath() if close else None), fill=close)

    def drawArc(self, *a):
        self._wedge(a, False)

    def drawPie(self, *a):
        self._wedge(a, True)

    def drawPoint(self, *a):
        x, y = QPainterPath._xy(a)
        w = max(self._pen._width, 1)
        self.fillRect(QRectF(x - w / 2, y - w / 2, w, w), self._pen._color)

    def drawPoints(self, *a):
        for p in self._points(a):
            self.drawPoint(p)

    def drawPath(self, path):
        self._paint(lambda c: [getattr(c, op[0])(*op[1:]) for op in path._ops], rule=path._rule)

    def strokePath(self, path, pen):
        old, self._pen = self._pen, QPen(pen)
        self._paint(lambda c: [getattr(c, op[0])(*op[1:]) for op in path._ops], fill=False)
        self._pen = old

    def fillPath(self, path, brush):
        old, self._pen, self._brush = (self._pen, self._brush), QPen(Qt.NoPen), QBrush(brush)
        self.drawPath(path)
        self._pen, self._brush = old

    def fillRect(self, *a):
        r, brush = (a[0], a[1]) if len(a) == 2 else (QRectF(*a[:4]), a[4])
        self._ctx.fillStyle = self._ink(brush) if isinstance(brush, QBrush) else QColor(brush).css()
        self._ctx.fillRect(r.x(), r.y(), r.width(), r.height())

    def eraseRect(self, *a):
        self.fillRect(*a, Qt.white)

    def setClipRect(self, *a):
        r = a[0] if isinstance(a[0], QRectF) else QRectF(*a[:4])
        self._ctx.beginPath()
        self._ctx.rect(r.x(), r.y(), r.width(), r.height())
        self._ctx.clip()

    def setClipPath(self, path, *_):
        self._ctx.beginPath()
        for op in path._ops:
            getattr(self._ctx, op[0])(*op[1:])
        self._ctx.clip()

    def setClipping(self, *_):
        pass

    def drawText(self, *a):
        """At a point (its baseline), or inside a rectangle with alignment flags."""
        c, m = self._ctx, QFontMetricsF(self._font)
        c.font, c.fillStyle, c.textBaseline = self._font.canvas(), self._pen._color.css(), 'alphabetic'
        if not isinstance(a[0], QRectF) and len(a) in (2, 3):
            x, y = QPainterPath._xy(a[:-1])
            c.fillText(a[-1], x, y)
            return
        r, flags, text = a[:3] if isinstance(a[0], QRectF) else (QRectF(*a[:4]), a[4], a[5])
        if isinstance(flags, str):
            flags, text = 0, flags
        flags, lines = int(flags), []
        for line in str(text).split('\n'):
            words = line.split(' ') if flags & Qt.TextWordWrap else [line]
            at = ''
            for w in words:
                if at and m.horizontalAdvance(f'{at} {w}') > r.width():
                    lines.append(at)
                    at = w
                else:
                    at = f'{at} {w}' if at else w
            lines.append(at)
        h = m.height() * len(lines)
        top = r.y() + (r.height() - h if flags & Qt.AlignBottom else (r.height() - h) / 2 if flags & Qt.AlignVCenter else 0)
        for i, line in enumerate(lines):
            w = m.horizontalAdvance(line)
            x = r.x() + (r.width() - w if flags & Qt.AlignRight else (r.width() - w) / 2 if flags & Qt.AlignHCenter else 0)
            c.fillText(line, x, top + m.height() * i + m.ascent())

    def boundingRect(self, *a):
        text = next(v for v in reversed(a) if isinstance(v, str))
        r = a[0] if isinstance(a[0], QRectF) else QRectF(*a[:4])
        m = QFontMetricsF(self._font)
        return QRectF(r.x(), r.y(), m.horizontalAdvance(text), m.height())

    def drawPixmap(self, *a):
        pixmap = next(v for v in a if isinstance(v, QPixmap))
        r = a[0] if isinstance(a[0], QRectF) else QRectF(*QPainterPath._xy(a[:a.index(pixmap)]), pixmap.width(),
                                                        pixmap.height())
        if _dom.real() and not pixmap.isNull():
            source = pixmap._canvas or _host.wait_for(_host.bridge.image(pixmap.url()))
            self._ctx.drawImage(source, r.x(), r.y(), r.width(), r.height())

    drawImage = drawPixmap


scoped(QPainter, 'RenderHint', flag=True, Antialiasing=1, TextAntialiasing=2, SmoothPixmapTransform=4, HighQualityAntialiasing=8)
scoped(QPainter, 'CompositionMode', CompositionMode_SourceOver=0, CompositionMode_Clear=2, CompositionMode_Source=3,
       CompositionMode_Multiply=13)


class QPalette(Checked):
    def __init__(self, *a):
        self._c = dict(a[0]._c) if a and isinstance(a[0], QPalette) else {}

    def color(self, *a):
        role = int(a[-1])
        return QColor(self._c.get(role) or {0: '#1e1e1e', 1: '#f0f0f0', 6: '#1e1e1e', 8: '#1e1e1e', 9: '#ffffff', 10: '#f0f0f0',
                                            12: '#0078d4', 13: '#ffffff'}.get(role, '#f0f0f0'))

    def setColor(self, *a):
        self._c[int(a[-2])] = QColor(a[-1])

    def brush(self, *a):
        return QBrush(self.color(*a))

    def setBrush(self, *a):
        self.setColor(*a[:-1], QBrush(a[-1]).color())

    def window(self):
        return self.brush(QPalette.Window)

    def text(self):
        return self.brush(QPalette.Text)

    def base(self):
        return self.brush(QPalette.Base)

    def highlight(self):
        return self.brush(QPalette.Highlight)


scoped(QPalette, 'ColorRole', WindowText=0, Button=1, Light=2, Midlight=3, Dark=4, Mid=5, Text=6, BrightText=7, ButtonText=8,
       Base=9, Window=10, Shadow=11, Highlight=12, HighlightedText=13, Link=14, LinkVisited=15, AlternateBase=16,
       ToolTipBase=18, ToolTipText=19, PlaceholderText=20)
QPalette.Background, QPalette.Foreground = QPalette.Window, QPalette.WindowText
scoped(QPalette, 'ColorGroup', _='Active Disabled Inactive')

# Input


class QKeySequence(Checked):
    def __init__(self, keys='', *_):
        self._k = keys._k if isinstance(keys, QKeySequence) else keys if isinstance(keys, str) else self._name(keys)

    @staticmethod
    def _name(keys):
        if isinstance(keys, QKeySequence.StandardKey):
            return {'Copy': 'Ctrl+C', 'Paste': 'Ctrl+V', 'Cut': 'Ctrl+X', 'Undo': 'Ctrl+Z', 'Redo': 'Ctrl+Y', 'Save': 'Ctrl+S',
                    'Open': 'Ctrl+O', 'Delete': 'Del', 'Find': 'Ctrl+F', 'SelectAll': 'Ctrl+A', 'Close': 'Ctrl+W',
                    'New': 'Ctrl+N', 'Print': 'Ctrl+P', 'Quit': 'Ctrl+Q', 'Cancel': 'Esc'}.get(keys.name, keys.name)
        n = int(keys)
        mods = [t for bit, t in ((0x4000000, 'Ctrl'), (0x2000000, 'Shift'), (0x8000000, 'Alt')) if n & bit]
        key = n & 0x1FFFFFF
        names = {v: k[4:] for k, v in Qt.Key.__members__.items()}
        return '+'.join([*mods, *([names[key]] if key in names else [])])

    def toString(self, *_):
        return self._k

    def isEmpty(self):
        return not self._k

    def __eq__(self, o):
        return self._k == QKeySequence(o)._k


scoped(QKeySequence, 'StandardKey', _='UnknownKey HelpContents WhatsThis Open Close Save New Delete Cut Copy Paste Undo Redo Back '
       'Forward Refresh ZoomIn ZoomOut Print AddTab NextChild PreviousChild Find FindNext FindPrevious Replace SelectAll Bold '
       'Italic Underline Quit Cancel')


class QInputEvent(QEvent):
    def modifiers(self):
        return self._mods

    @staticmethod
    def _modifiers(e):
        m = Qt.NoModifier
        for name, bit in (('shiftKey', Qt.ShiftModifier), ('ctrlKey', Qt.ControlModifier), ('altKey', Qt.AltModifier),
                          ('metaKey', Qt.MetaModifier)):
            if getattr(e, name, False):
                m |= bit
        return m


class QMouseEvent(QInputEvent):
    def __init__(self, kind, pos, button=Qt.NoButton, buttons=Qt.NoButton, modifiers=Qt.NoModifier, screen=None):
        super().__init__(kind)
        self._p, self._b, self._bs, self._mods, self._s = QPointF(pos), button, buttons, modifiers, screen or pos

    def pos(self):
        return self._p.toPoint()

    def position(self):
        return self._p

    localPos = position

    def x(self):
        return round(self._p.x())

    def y(self):
        return round(self._p.y())

    def button(self):
        return self._b

    def buttons(self):
        return self._bs

    def globalPos(self):
        return QPoint(self._s.x(), self._s.y())

    def globalPosition(self):
        return QPointF(self._s)

    @classmethod
    def _of(cls, kind, e):
        button = {0: Qt.LeftButton, 1: Qt.MiddleButton, 2: Qt.RightButton}.get(e.button, Qt.NoButton)
        held = Qt.NoButton
        for bit, b in ((1, Qt.LeftButton), (2, Qt.RightButton), (4, Qt.MiddleButton)):
            if e.buttons & bit:
                held |= b
        QCursor._at = (e.clientX, e.clientY)
        return cls(kind, QPointF(e.offsetX, e.offsetY), Qt.NoButton if kind == QEvent.MouseMove else button, held,
                   cls._modifiers(e), QPointF(e.clientX, e.clientY))


class QHoverEvent(QMouseEvent):
    pass


class QEnterEvent(QMouseEvent):
    pass


class QDropEvent(QEvent):
    """Something dragged over a widget or let go on it."""

    def __init__(self, pos, actions, mime, buttons=Qt.NoButton, modifiers=Qt.NoModifier, kind=QEvent.Drop):
        super().__init__(kind)
        self._p, self._acts, self._mime, self._mods, self._from = QPointF(pos), actions, mime, modifiers, None
        self._proposed = self._act = Qt.MoveAction if int(actions) == 2 else Qt.CopyAction

    def pos(self):
        return self._p.toPoint()

    def position(self):
        return self._p

    posF = position

    def mimeData(self):
        return self._mime

    def possibleActions(self):
        return self._acts

    def proposedAction(self):
        return self._proposed

    def acceptProposedAction(self):
        self._act = self._proposed
        self.accept()

    def dropAction(self):
        return self._act

    def setDropAction(self, action):
        self._act = action

    def source(self):
        return self._from

    def keyboardModifiers(self):
        return self._mods

    modifiers = keyboardModifiers


class QDragMoveEvent(QDropEvent):
    def __init__(self, pos, actions, mime, buttons=Qt.NoButton, modifiers=Qt.NoModifier, kind=QEvent.DragMove):
        super().__init__(pos, actions, mime, buttons, modifiers, kind)


class QDragEnterEvent(QDragMoveEvent):
    def __init__(self, pos, actions, mime, buttons=Qt.NoButton, modifiers=Qt.NoModifier):
        super().__init__(pos, actions, mime, buttons, modifiers, QEvent.DragEnter)


class QDragLeaveEvent(QEvent):
    def __init__(self):
        super().__init__(QEvent.DragLeave)


class QContextMenuEvent(QMouseEvent):
    pass


class QWheelEvent(QMouseEvent):
    _dx = _dy = 0

    def angleDelta(self):
        return QPoint(round(self._dx), round(self._dy))

    def pixelDelta(self):
        return self.angleDelta()

    def delta(self):
        return round(self._dy)


class QKeyEvent(QInputEvent):
    def __init__(self, kind, key, modifiers=Qt.NoModifier, text=''):
        super().__init__(kind)
        self._key, self._mods, self._text = key, modifiers, text

    def key(self):
        return self._key

    def text(self):
        return self._text

    def isAutoRepeat(self):
        return False

    def matches(self, standard):
        mods = '+'.join(t for bit, t in ((Qt.ControlModifier, 'Ctrl'), (Qt.ShiftModifier, 'Shift')) if self._mods & bit)
        return QKeySequence(standard)._k == (f'{mods}+' if mods else '') + chr(self._key if self._key < 256 else 32)

    @classmethod
    def _of(cls, kind, e):
        k = e.key
        name = {' ': 'Space', 'ArrowLeft': 'Left', 'ArrowRight': 'Right', 'ArrowUp': 'Up', 'ArrowDown': 'Down', '+': 'Plus',
                '-': 'Minus', '.': 'Period', ',': 'Comma', '/': 'Slash', '=': 'Equal'}.get(k, k.upper() if len(k) == 1 else k)
        key = getattr(Qt, f'Key_{name}', None)
        return cls(kind, key if key is not None else ord(k) if len(k) == 1 else 0, cls._modifiers(e), k if len(k) == 1 else '')


class QPaintEvent(QEvent):
    def __init__(self, rect):
        super().__init__(QEvent.Paint)
        self._r = rect

    def rect(self):
        return self._r


class QResizeEvent(QEvent):
    def __init__(self, size, old=None):
        super().__init__(QEvent.Resize)
        self._new, self._old = size, old or QSize()

    def size(self):
        return self._new

    def oldSize(self):
        return self._old


class QCloseEvent(QEvent):
    def __init__(self):
        super().__init__(QEvent.Close)


class QShowEvent(QEvent):
    def __init__(self):
        super().__init__(QEvent.Show)


class QHideEvent(QEvent):
    def __init__(self):
        super().__init__(QEvent.Hide)


class QFocusEvent(QEvent):
    pass


class QDesktopServices:
    @staticmethod
    def openUrl(url):
        if _host.bridge is not None:
            _host.bridge.openUrl(QUrl(url).toString())
        return True


class QClipboard(QObject):
    dataChanged = pyqtSignal()
    _text = ''

    def setText(self, text, *_):
        QClipboard._text = text
        if _host.bridge is not None:
            _host.bridge.copyText(text)

    def text(self, *_):
        return QClipboard._text

    def setMimeData(self, mime, *_):
        self._mime = mime
        self.setText(mime.text())

    def mimeData(self, *_):
        from .QtCore import QMimeData

        mime = self.__dict__.get('_mime') or QMimeData()
        if not mime.text():
            mime.setText(QClipboard._text)
        return mime

    def clear(self, *_):
        QClipboard._text = ''


scoped(QClipboard, 'Mode', Clipboard=0, Selection=1)


# Checking what is typed


class QValidator(QObject):
    def fixup(self, text):
        return text


scoped(QValidator, 'State', _='Invalid Intermediate Acceptable')


class QDoubleValidator(QValidator):
    _read = float

    def __init__(self, *a):
        nums = [v for v in a if isinstance(v, (int, float))]
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._lo, self._hi = (nums + [-math.inf, math.inf])[:2] if len(nums) >= 2 else (-math.inf, math.inf)

    def setRange(self, lo, hi, *_):
        self._lo, self._hi = lo, hi

    def setBottom(self, v):
        self._lo = v

    def setTop(self, v):
        self._hi = v

    def setDecimals(self, *_):
        pass

    setNotation = setLocale = setDecimals

    def validate(self, text, at=0):
        try:
            v = type(self)._read(text)
            state = QValidator.Acceptable if self._lo <= v <= self._hi else QValidator.Intermediate
        except ValueError:
            state = QValidator.Intermediate if text in ('', '-', '+', '.') else QValidator.Invalid
        return state, text, at


scoped(QDoubleValidator, 'Notation', StandardNotation=0, ScientificNotation=1)


class QIntValidator(QDoubleValidator):
    _read = int


class QRegularExpressionValidator(QValidator):
    def __init__(self, expression=None, parent=None):
        super().__init__(parent)
        self._e = expression

    def validate(self, text, at=0):
        import re

        return QValidator.Acceptable if re.fullmatch(self._e.pattern(), text) else QValidator.Invalid, text, at


QRegExpValidator = QRegularExpressionValidator


# The item model behind lists, tables and trees


class QStandardItem(Checked):
    def __init__(self, *a):
        self._d, self._kids, self._up, self._own = {}, [], None, None
        self._flags = Qt.ItemIsEnabled | Qt.ItemIsSelectable | Qt.ItemIsEditable | Qt.ItemIsDragEnabled | Qt.ItemIsDropEnabled
        for v in a:
            if isinstance(v, str):
                self._d[0] = v
            elif isinstance(v, QIcon):
                self._d[1] = v

    def data(self, role=257):
        role = int(role)
        return self._d.get(0 if role == 2 and 2 not in self._d else role)

    def setData(self, value, role=257):
        self._d[0 if int(role) == 2 else int(role)] = value
        m = self.model()
        if m:
            m._item_changed(self)

    def text(self):
        v = self._d.get(0)
        return '' if v is None else str(v)

    def setText(self, t):
        self.setData(t, 0)

    def icon(self):
        return self._d.get(1) or QIcon()

    def setIcon(self, i):
        self.setData(i, 1)

    def toolTip(self):
        return self._d.get(3) or ''

    def setToolTip(self, t):
        self.setData(t, 3)

    def checkState(self):
        return Qt.CheckState(int(self._d.get(10) or 0))

    def setCheckState(self, s):
        self.setData(Qt.CheckState(int(s)), 10)

    def setCheckable(self, on):
        self._flag(Qt.ItemIsUserCheckable, on)
        if on and 10 not in self._d:
            self._d[10] = Qt.Unchecked

    def isCheckable(self):
        return bool(self._flags & Qt.ItemIsUserCheckable)

    def _flag(self, bit, on):
        self._flags = self._flags | bit if on else self._flags & ~bit

    def setEditable(self, on):
        self._flag(Qt.ItemIsEditable, on)

    def setEnabled(self, on):
        self._flag(Qt.ItemIsEnabled, on)

    def setSelectable(self, on):
        self._flag(Qt.ItemIsSelectable, on)

    def isEnabled(self):
        return bool(self._flags & Qt.ItemIsEnabled)

    def flags(self):
        return self._flags

    def setFlags(self, f):
        self._flags = f

    def setFont(self, v):
        self.setData(v, 6)

    def font(self):
        return self._d.get(6) or QFont()

    def setForeground(self, v):
        self.setData(QBrush(v), 9)

    def setBackground(self, v):
        self.setData(QBrush(v), 8)

    def setTextAlignment(self, v):
        self.setData(v, 7)

    def model(self):
        node = self
        while node._up is not None:
            node = node._up
        return node._own

    def row(self):
        return next((r for r, cells in enumerate(self._up._kids) if self in cells), -1) if self._up else -1

    def column(self):
        return self._up._kids[self.row()].index(self) if self._up else -1

    def index(self):
        return QModelIndex(self.row(), self.column(), self.model(), self) if self._up else QModelIndex()

    def parent(self):
        return self._up if self._up is not None and self._up._own is None else None

    def rowCount(self):
        return len(self._kids)

    def columnCount(self):
        return max(map(len, self._kids), default=0)

    def hasChildren(self):
        return bool(self._kids)

    def child(self, r, c=0):
        return self._kids[r][c] if 0 <= r < len(self._kids) and c < len(self._kids[r]) else None

    def _place(self, r, items):
        for i in items:
            if i is not None:
                i._up = self
        self._kids.insert(r, list(items))
        m = self.model()
        if m:
            m.rowsInserted.emit(self.index(), r, r)

    def appendRow(self, items):
        self._place(len(self._kids), items if isinstance(items, (list, tuple)) else [items])

    def insertRow(self, r, items):
        self._place(r, items if isinstance(items, (list, tuple)) else [items])

    def appendRows(self, items):
        for i in items:
            self.appendRow(i)

    def setChild(self, r, c, item=None):
        if item is None:
            c, item = 0, c
        while len(self._kids) <= r:
            self._kids.append([])
        row = self._kids[r]
        while len(row) <= c:
            blank = QStandardItem()
            blank._up = self
            row.append(blank)
        row[c], item._up = item, self
        m = self.model()
        if m:
            m.layoutChanged.emit()

    def takeRow(self, r):
        row = self._kids.pop(r)
        for i in row:
            i._up = None
        m = self.model()
        if m:
            m.rowsRemoved.emit(self.index(), r, r)
        return row

    def removeRow(self, r):
        self.takeRow(r)

    def removeRows(self, r, n):
        for _ in range(n):
            self.takeRow(r)

    def clone(self):
        c = type(self)()
        c._d, c._flags = dict(self._d), self._flags
        return c


class QStandardItemModel(QAbstractItemModel):
    itemChanged = pyqtSignal(object)
    _item = QStandardItem

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._root, self._heads, self._cols = QStandardItem(), {}, 0
        self._root._own = self
        nums = [v for v in a if isinstance(v, int)]
        if nums:
            self.setRowCount(nums[0])
            self._cols = nums[1]

    def _item_changed(self, item):
        i = item.index()
        self.dataChanged.emit(i, i, [])
        self.itemChanged.emit(item)

    def _node(self, index):
        return self.itemFromIndex(index) if index is not None and index.isValid() else self._root

    def itemFromIndex(self, index):
        inner = index.internalPointer()
        return inner if inner is not None else self._root.child(index.row(), index.column())

    def indexFromItem(self, item):
        return item.index()

    def invisibleRootItem(self):
        return self._root

    def item(self, r, c=0):
        return self._root.child(r, c)

    def setItem(self, r, c, item=None):
        self._root.setChild(r, c, item)
        self._cols = max(self._cols, (c if item is not None else 0) + 1)

    def takeItem(self, r, c=0):
        return self._root._kids[r][c]

    def appendRow(self, items):
        self._root.appendRow(items)

    def insertRow(self, r, items=None):
        self._root.insertRow(r, items if items is not None else [])
        return True

    def takeRow(self, r):
        return self._root.takeRow(r)

    def removeRows(self, r, n, parent=None):
        self._node(parent).removeRows(r, n)
        return True

    def removeColumns(self, c, n, parent=None):
        for row in self._node(parent)._kids:
            del row[c:c + n]
        self._cols = max(0, self._cols - n)
        self.layoutChanged.emit()
        return True

    def index(self, r, c, parent=None):
        node = self._node(parent)
        item = node.child(r, c)
        if item is None and not (0 <= r < node.rowCount() and 0 <= c < self.columnCount()):
            return QModelIndex()
        return QModelIndex(r, c, self, item)

    def parent(self, *index):
        if not index:
            return self._parent
        item = self.itemFromIndex(index[0])
        up = item.parent() if item else None
        return up.index() if up else QModelIndex()

    def rowCount(self, parent=None):
        return self._node(parent).rowCount() if parent is None or parent.column() <= 0 else 0

    def columnCount(self, parent=None):
        return max(self._cols, self._root.columnCount(), len(self._heads) and max(self._head_cols(), default=-1) + 1)

    def _head_cols(self):
        return [s for (o, s, role) in self._heads if o == 1]

    def setRowCount(self, n):
        while len(self._root._kids) > n:
            self._root.takeRow(len(self._root._kids) - 1)
        while len(self._root._kids) < n:
            self._root._kids.append([])
        self.layoutChanged.emit()

    def setColumnCount(self, n):
        self._cols = n
        for row in self._root._kids:
            del row[n:]
        self._heads = {k: v for k, v in self._heads.items() if k[0] != 1 or k[1] < n}
        self.layoutChanged.emit()

    def clear(self):
        self._root._kids, self._heads, self._cols = [], {}, 0
        self.modelReset.emit()

    def data(self, index, role=Qt.DisplayRole):
        item = self.itemFromIndex(index)
        return item.data(role) if item else None

    def setData(self, index, value, role=Qt.EditRole):
        item = self.itemFromIndex(index)
        if item is None:
            item = self._item()
            self.setItem(index.row(), index.column(), item)
        item.setData(value, role)
        return True

    def supportedDropActions(self):
        return Qt.CopyAction | Qt.MoveAction

    def mimeTypes(self):
        return [*super().mimeTypes(), 'application/x-qstandarditemmodeldatalist']

    def mimeData(self, indexes):
        made = super().mimeData(indexes)
        if made is not None:
            made.setData('application/x-qstandarditemmodeldatalist', b'')
            made._items = [(i.row(), i.column(), self.itemFromIndex(i)) for i in indexes]
        return made

    def itemData(self, index):
        item = self.itemFromIndex(index)
        return dict(item._d) if item is not None else {}

    def insertRows(self, row, n, parent=None):
        node = self._node(parent)
        for r in range(row, row + n):
            node.insertRow(r, [type(self)._item() for _ in range(max(self.columnCount(), 1))])
        return True

    def dropMimeData(self, mime, action, row, column, parent):
        items = mime.__dict__.get('_items')
        if items is None:
            return super().dropMimeData(mime, action, row, column, parent)

        def copied(item):
            made = item.clone()
            for kids in item._kids:
                made.appendRow([copied(k) if k is not None else type(item)() for k in kids])
            return made

        node, rows = self._node(parent), {}
        row = len(node._kids) if row < 0 else row
        left = min(c for _, c, _ in items)
        for r, c, item in items:
            rows.setdefault(r, {})[c - left] = item
        for n, r in enumerate(sorted(rows)):
            wide = max(self.columnCount(), max(rows[r]) + 1)
            node.insertRow(row + n, [copied(rows[r][c]) if rows[r].get(c) is not None else type(self)._item() for c in range(wide)])
        return True

    def flags(self, index):
        if not index.isValid():
            return Qt.ItemIsDropEnabled
        item = self.itemFromIndex(index)
        return item.flags() if item else Qt.ItemIsEnabled | Qt.ItemIsSelectable | Qt.ItemIsEditable

    def headerData(self, section, orientation, role=Qt.DisplayRole):
        found = self._heads.get((int(orientation), section, int(role)))
        return section + 1 if found is None and role == Qt.DisplayRole else found

    def setHeaderData(self, section, orientation, value, role=Qt.EditRole):
        self._heads[int(orientation), section, 0 if role == Qt.EditRole else int(role)] = value
        self.headerDataChanged.emit(orientation, section, section)
        return True

    def setHorizontalHeaderLabels(self, labels):
        self._cols = max(self._cols, len(labels))
        for i, t in enumerate(labels):
            self.setHeaderData(i, Qt.Horizontal, t)

    def setVerticalHeaderLabels(self, labels):
        for i, t in enumerate(labels):
            self.setHeaderData(i, Qt.Vertical, t)

    def setHorizontalHeaderItem(self, c, item):
        self._cols = max(self._cols, c + 1)
        self.__dict__.setdefault('_tops', {})[c] = item
        self.setHeaderData(c, Qt.Horizontal, item.text())

    def horizontalHeaderItem(self, c):
        if c not in self.__dict__.setdefault('_tops', {}):
            text = self.headerData(c, Qt.Horizontal, Qt.DisplayRole)
            if text is None or c >= self.columnCount():
                return None
            self._tops[c] = QStandardItem(str(text))
        return self._tops[c]

    def findItems(self, text, flags=Qt.MatchExactly, column=0):
        same = (lambda t: text.lower() in t.lower()) if int(flags) & 7 == 1 else (lambda t: t == text)
        return [r[column] for r in self._root._kids if column < len(r) and same(r[column].text())]

    def sort(self, column, order=Qt.AscendingOrder):
        def key(row):
            v = row[column].data(0) if column < len(row) else None
            return (0, v, '') if isinstance(v, (int, float)) else (1, 0, str(v or '').lower())

        self._root._kids.sort(key=key, reverse=order == Qt.DescendingOrder)
        self.layoutChanged.emit()


def _font_names(data):
    """The family names a TrueType or OpenType file gives itself."""
    count, out = int.from_bytes(data[4:6], 'big'), []
    for i in range(count):
        at = 12 + 16 * i
        if data[at:at + 4] == b'name':
            t = int.from_bytes(data[at + 8:at + 12], 'big')
            n, text = int.from_bytes(data[t + 2:t + 4], 'big'), t + int.from_bytes(data[t + 4:t + 6], 'big')
            for k in range(n):
                platform, _, _, what, size, off = (int.from_bytes(data[t + 6 + 12 * k + 2 * j:t + 8 + 12 * k + 2 * j], 'big') for j in range(6))
                if what == 1:
                    raw = data[text + off:text + off + size]
                    name = raw.decode('utf-16-be' if platform in (0, 3) else 'latin-1', 'replace')
                    if name not in out:
                        out.append(name)
    return out


class QFontDatabase(Checked):
    _own = []

    @staticmethod
    def addApplicationFont(path):
        data = resource(path)
        return QFontDatabase.addApplicationFontFromData(data) if data else -1

    @staticmethod
    def addApplicationFontFromData(data):
        data = bytes(data)
        names = _font_names(data) if data[:4] in (b'\0\1\0\0', b'OTTO', b'true') else []
        if not names:
            return -1
        if _dom.real():
            from js import FontFace
            from pyodide.ffi import to_js

            for n in names:
                face = FontFace.new(n, to_js(data))
                _host.bridge.document.fonts.add(face)
                face.load()
        QFontDatabase._own.append(names)
        return len(QFontDatabase._own) - 1

    @staticmethod
    def applicationFontFamilies(i):
        return QFontDatabase._own[i] if 0 <= i < len(QFontDatabase._own) else []

    @staticmethod
    def removeApplicationFont(i):
        return 0 <= i < len(QFontDatabase._own)

    @staticmethod
    def families(*_):
        return sorted({n for names in QFontDatabase._own for n in names} | {'monospace', 'sans-serif', 'serif', 'system-ui'})

    @staticmethod
    def systemFont(kind):
        return QFont('monospace' if kind == QFontDatabase.SystemFont.FixedFont else 'system-ui')

    def hasFamily(self, name):
        return name in self.families()

    def styles(self, name):
        return ['Regular', 'Italic', 'Bold', 'Bold Italic']


scoped(QFontDatabase, 'SystemFont', GeneralFont=0, FixedFont=1, TitleFont=2, SmallestReadableFont=3)


class QTextOption(Checked):
    def __init__(self, align=Qt.AlignLeft):
        self._v = dict(alignment=align, wrapMode=1, flags=0, tabStopDistance=80.0, textDirection=0)

    def alignment(self):
        return self._v['alignment']

    def wrapMode(self):
        return self._v['wrapMode']

    def flags(self):
        return self._v['flags']

    def setAlignment(self, v):
        self._v['alignment'] = v

    def setWrapMode(self, v):
        self._v['wrapMode'] = v

    def setFlags(self, v):
        self._v['flags'] = v

    def setTabStopDistance(self, v):
        self._v['tabStopDistance'] = v

    def setTextDirection(self, v):
        self._v['textDirection'] = v


scoped(QTextOption, 'WrapMode', NoWrap=0, WordWrap=1, ManualWrap=2, WrapAnywhere=3, WrapAtWordBoundaryOrAnywhere=4)


def _late(name):
    """QAction moved from QtWidgets to QtGui in Qt 6; it is found in both."""
    if name in ('QAction', 'QActionGroup', 'QShortcut'):
        from . import QtWidgets

        return getattr(QtWidgets, name)
    return _missing(name)


_missing = module_getattr(__name__)
__getattr__ = _late

complete(globals())


def qRgba(r, g, b, a):
    return (a & 255) << 24 | (r & 255) << 16 | (g & 255) << 8 | b & 255


def qRgb(r, g, b):
    return qRgba(r, g, b, 255)


def qRed(c):
    return c >> 16 & 255


def qGreen(c):
    return c >> 8 & 255


def qBlue(c):
    return c & 255


def qAlpha(c):
    return c >> 24 & 255


def qGray(*a):
    r, g, b = a if len(a) == 3 else (qRed(a[0]), qGreen(a[0]), qBlue(a[0]))
    return (r * 11 + g * 16 + b * 5) // 32


class QMovie(QObject):
    """A moving picture (GIF): a label shows it, and the browser plays it."""

    frameChanged, started, finished, stateChanged = pyqtSignal(int), pyqtSignal(), pyqtSignal(), pyqtSignal(object)

    def __init__(self, *a):
        super().__init__(next((v for v in a if isinstance(v, QObject)), None))
        self._on, self._size, self._shown = False, None, []
        self.setFileName(next((v for v in a if isinstance(v, str)), ''))

    def setFileName(self, name):
        self._name, self._picture = name, QPixmap(name) if name else QPixmap()

    def fileName(self):
        return self._name

    def isValid(self):
        return not self._picture.isNull()

    def currentPixmap(self):
        return self._picture

    currentImage = currentPixmap

    def setScaledSize(self, size):
        self._size = size
        self._show()

    def scaledSize(self):
        return self._size or QSize()

    def start(self):
        self._on = True
        self._show()
        self.started.emit()

    def stop(self):
        self._on = False
        self._show()

    def setPaused(self, on):
        self._on = not on

    def state(self):
        return QMovie.MovieState(2 if self._on else 0)

    def _show(self):
        for label in self._shown:
            label._play(self)

    def setSpeed(self, *_):
        pass

    setCacheMode = jumpToFrame = setBackgroundColor = setSpeed


scoped(QMovie, 'MovieState', NotRunning=0, Paused=1, Running=2)
scoped(QMovie, 'CacheMode', CacheNone=0, CacheAll=1)
