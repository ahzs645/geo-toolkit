"""QGIS expressions: the language, its functions and the contexts they are worked out in."""
import inspect
import json
import math
import random
import re
import uuid

from .. import _host
from .._enums import scoped
from .._host import Checked
from ..PyQt.QtCore import NULL, QDate, QDateTime, QTime
from ._crs import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsDistanceArea
from ._data import QgsFeature, QgsFeatureRequest, QgsFields, _short, _text, _when
from ._enums import DATE, DATETIME, TIME, Qgis
from ._geometry import QgsGeometry, QgsPointXY


class _Fault(Exception):
    """An error while evaluating: the expression answers NULL and keeps the message."""


_TOKEN = re.compile(r'''\s+|--[^\r\n]*|/\*.*?\*/
|(?P<num>(?:\d+(?:_\d+)*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0b[01]+)
|(?P<str>'(?:[^'\\]|''|\\.)*')
|(?P<col>"(?:[^"]|"")*")
|(?P<var>@\w+)
|(?P<sp>\$\w+)
|(?P<name>[^\W\d]\w*)
|(?P<op>:=|\|\||//|<>|!=|<=|>=|=|<|>|~|\+|-|\*|/|%|\^|\(|\)|\[|\]|,)
|(?P<bad>.)''', re.X | re.S)
_WORDS = {'and', 'or', 'not', 'in', 'is', 'like', 'ilike', 'between', 'case', 'when', 'then', 'else', 'end', 'null'}


def _tokens(text):
    out = []
    for m in _TOKEN.finditer(text):
        kind = m.lastgroup
        if kind is None:
            continue
        v = m[0]
        if kind == 'bad':
            raise SyntaxError(f"syntax error, unexpected '{v}'")
        if kind == 'name' and v.lower() in _WORDS:
            kind, v = 'word', v.lower()
        out.append((kind, v))
    out.append(('end', ''))
    return out


def _unquote(s):
    return re.sub(r"''|\\(.)", lambda m: "'" if m[0] == "''" else {'n': '\n', 't': '\t'}.get(m[1], m[1] if m[1] in "'\\" else m[0]),
                  s[1:-1], flags=re.S)


# Nodes are tuples: (kind, ...). _Parser builds them, _eval works them out.


class _Parser:
    def __init__(self, text):
        self.t, self.i = _tokens(text), 0

    def peek(self, *values):
        kind, v = self.t[self.i]
        return kind in ('op', 'word') and v in values

    def take(self, *values):
        if self.peek(*values):
            self.i += 1
            return self.t[self.i - 1][1]
        return None

    def need(self, v):
        if not self.take(v):
            self.fail(v)

    def fail(self, wanted=None):
        kind, v = self.t[self.i]
        raise SyntaxError('syntax error, unexpected ' + ('end of file' if kind == 'end' else repr(v)) + (
            f', expecting {wanted!r}' if wanted else ''))

    def parse(self):
        node = self.any()
        if self.t[self.i][0] != 'end':
            self.fail()
        return node

    def left(self, below, *ops):
        node = below()
        while (op := self.take(*ops)):
            node = ('bin', op, node, below())
        return node

    def any(self):
        return self.left(self.all, 'or')

    def all(self):
        return self.left(self.negated, 'and')

    def negated(self):
        if self.take('not'):
            return 'un', 'not', self.negated()
        return self.compared()

    def compared(self):
        node = self.added()
        while True:
            op = self.take('=', '!=', '<>', '<=', '>=', '<', '>', '~', 'like', 'ilike', 'is', 'in', 'between', 'not')
            if not op:
                return node
            no = False
            if op == 'not':
                no = True
                op = self.take('like', 'ilike', 'in', 'between')
                if not op:
                    self.fail()
            if op == 'in':
                self.need('(')
                items = []
                while not self.take(')'):
                    items.append(self.any())
                    if not self.take(','):
                        self.need(')')
                        break
                node = 'in', no, node, items
            elif op == 'between':
                low = self.added()
                self.need('and')
                node = 'between', no, node, low, self.added()
            elif op == 'is':
                node = 'is', bool(self.take('not')), node, self.added()
            else:
                other = self.added()
                node = ('un', 'not', ('bin', op, node, other)) if no else ('bin', '<>' if op == '!=' else op, node, other)

    def added(self):
        return self.left(self.times, '+', '-')

    def times(self):
        return self.left(self.power, '*', '/', '//', '%')

    def power(self):
        return self.left(self.joined, '^')

    def joined(self):
        return self.left(self.unary, '||')

    def unary(self):
        if self.take('-'):
            return 'un', '-', self.unary()
        if self.take('+'):
            return self.unary()
        node = self.atom()
        while self.take('['):
            node = 'index', node, self.any()
            self.need(']')
        return node

    def atom(self):
        kind, v = self.t[self.i]
        self.i += 1
        if kind == 'num':
            v = v.replace('_', '')
            if v.startswith('0b'):
                return 'lit', int(v, 2)
            if re.fullmatch(r'\d+', v):
                return 'lit', int(v)
            return 'lit', float(v)
        if kind == 'str':
            return 'lit', _unquote(v)
        if kind == 'col':
            return 'col', v[1:-1].replace('""', '"')
        if kind == 'var':
            return 'fn', 'var', [('lit', v[1:])], None
        if kind == 'sp':
            if v.lower() not in _SPECIAL:
                raise SyntaxError(f'Function is not known: {v}')
            return 'fn', v.lower(), [], None
        if kind == 'word' and v == 'null':
            return 'lit', NULL
        if kind == 'word' and v == 'case':
            pairs, other = [], None
            while self.take('when'):
                test = self.any()
                self.need('then')
                pairs.append((test, self.any()))
            if self.take('else'):
                other = self.any()
            self.need('end')
            return 'case', pairs, other
        if kind == 'op' and v == '(':
            node = self.any()
            self.need(')')
            return node
        if kind == 'name':
            if self.take('('):
                args, names = [], []
                while not self.take(')'):
                    if self.t[self.i][0] == 'name' and self.t[self.i + 1] == ('op', ':='):
                        names.append(self.t[self.i][1].lower())
                        self.i += 2
                    else:
                        if any(names):
                            raise SyntaxError('All parameters following a named parameter must also be named.')
                        names.append(None)
                    args.append(self.any())
                    if not self.take(','):
                        self.need(')')
                        break
                return self.call(v, args, names)
            if v.lower() in ('true', 'false'):
                return 'lit', v.lower() == 'true'
            return 'col', v
        self.i -= 1
        self.fail()

    @staticmethod
    def call(name, args, names):
        low = name.lower()
        if low == 'with_variable' or low in _FUNCTIONS:
            fn = _FUNCTIONS.get(low)
            if fn is not None and fn.args >= 0 and not (fn.least <= len(args) <= fn.args):
                raise SyntaxError(f'{name} function is called with wrong number of arguments. Expected {fn.args} but got {len(args)}.')
            if any(names):
                params = fn.params if fn else []
                full = args[:names.count(None)]
                given = {n: a for n, a in zip(names, args) if n}
                for p in params[len(full):]:
                    full.append(given.pop(p, ('lit', NULL) if given else None))
                while full and full[-1] is None:
                    full.pop()
                if given:
                    raise SyntaxError(f"Invalid parameter name '{next(iter(given))}' for {name}.")
                args = [('lit', NULL) if a is None else a for a in full]
            return 'fn', low, args, None
        if name in _missing_functions():
            raise SyntaxError(f'{name}() is a QGIS function that is not available in the browser yet')
        raise SyntaxError(f'Function is not known: {name}')


def _missing_functions():
    return {'raster_value', 'raster_statistic', 'eval_template', 'relation_aggregate', 'represent_value', 'represent_attributes',
            'layer_property', 'sqlite_fetch_and_increment', 'load_layer', 'exif', 'get_feature_by_id', 'overlay_nearest',
            'item_variables', 'mesh_vertices', 'color_mix', 'ramp_color', 'create_ramp', 'project_color', 'darker', 'lighter'}


def _null(v):
    return v is None or isinstance(v, type(NULL))


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _numeric(v):
    """Whether QGIS would take this value as a number."""
    if isinstance(v, (int, float)):
        return True
    if isinstance(v, str):
        try:
            return math.isfinite(float(v)) and '_' not in v
        except ValueError:
            pass
    return False


def _num(v):
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str) and '_' not in v:
        try:
            return int(v) if re.fullmatch(r'\s*[-+]?\d+\s*', v) else float(v)
        except ValueError:
            pass
    raise _Fault(f"Cannot convert '{_say(v)}' to double")


def _int(v):
    n = _num(v)
    if isinstance(n, float):
        if not math.isfinite(n):
            raise _Fault(f"Cannot convert '{_say(v)}' to int")
        n = int(math.copysign(math.floor(abs(n) + 0.5), n))
    return n


def _say(v):
    if _null(v):
        return ''
    return _text(v) if not isinstance(v, (QgsGeometry, QgsFeature)) else '<geometry>' if isinstance(v, QgsGeometry) else '<feature>'


def _geom(v):
    if isinstance(v, QgsGeometry):
        return v
    if isinstance(v, QgsFeature):
        return v.geometry()
    raise _Fault('Cannot convert to geometry')


def _truth(v):
    """True, False or None for unknown."""
    if _null(v):
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v != 0
    if isinstance(v, str):
        return _num(v) != 0
    if isinstance(v, QgsGeometry):
        return not v.isNull()
    return bool(v)


def _tv(v):
    return NULL if v is None else int(v)


def _like(pattern, any_case):
    out = ''
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if c == '\\' and i + 1 < len(pattern) and pattern[i + 1] in '%_\\':
            i += 1
            out += re.escape(pattern[i])
        else:
            out += '.*' if c == '%' else '.' if c == '_' else re.escape(c)
        i += 1
    return re.compile(out, re.S | (re.I if any_case else 0))


def _order(a, b):
    """-1, 0, 1 as comparisons see two values, or None when they can't be put in order."""
    if isinstance(a, (QDate, QTime, QDateTime)) or isinstance(b, (QDate, QTime, QDateTime)):
        kind = DATETIME if isinstance(a, QDateTime) or isinstance(b, QDateTime) else TIME if isinstance(a, QTime) or isinstance(
            b, QTime) else DATE
        x, y = _when(a, kind), _when(b, kind)
        if _null(x) or _null(y):
            a, b = _say(a), _say(b)
        else:
            a, b = x, y
    elif isinstance(a, (QgsGeometry, QgsFeature)) or isinstance(b, (QgsGeometry, QgsFeature)):
        return 0 if type(a) is type(b) and (a.equals(b) if isinstance(a, QgsGeometry) else a.id() == b.id()) else None
    elif isinstance(a, (list, dict)) or isinstance(b, (list, dict)):
        return 0 if a == b else None
    elif _numeric(a) and _numeric(b) and not (isinstance(a, str) and isinstance(b, str)):
        a, b = _num(a), _num(b)
        if a != b and math.isclose(a, b, rel_tol=4e-16, abs_tol=2.2e-16):
            return 0
    else:
        a, b = _say(a), _say(b)
    return (a > b) - (a < b)


def _binary(op, a, b):
    if op == '||':
        return NULL if _null(a) or _null(b) else _say(a) + _say(b)
    if _null(a) or _null(b):
        return NULL
    if op in ('=', '<>', '<', '>', '<=', '>='):
        c = _order(a, b)
        if c is None:
            return int(op == '<>')
        return int({'=': c == 0, '<>': c != 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0}[op])
    if op in ('like', 'ilike', '~'):
        a, b = _say(a), _say(b)
        try:
            return int(bool(re.search(b, a) if op == '~' else _like(b, op == 'ilike').fullmatch(a)))
        except re.error as e:
            raise _Fault(f'Invalid regular expression: {e}') from None
    if op == '+' and isinstance(a, str) and isinstance(b, str):
        return a + b
    if op in '+-' and isinstance(a, (QDate, QDateTime, QTime)):
        if isinstance(b, QgsInterval):
            return _shift(a, b.s if op == '+' else -b.s)
        if op == '-' and isinstance(b, (QDate, QDateTime, QTime)):
            return QgsInterval(_seconds(a) - _seconds(b))
    if op == '+' and isinstance(a, QgsInterval) and isinstance(b, (QDate, QDateTime, QTime)):
        return _shift(b, a.s)
    if isinstance(a, QgsInterval) or isinstance(b, QgsInterval):
        x, y = (v.s if isinstance(v, QgsInterval) else _num(v) for v in (a, b))
        return QgsInterval({'+': x + y, '-': x - y, '*': x * y, '/': x / y if y else 0}[op])
    x, y = _num(a), _num(b)
    try:
        if op in ('+', '-', '*'):
            return x + y if op == '+' else x - y if op == '-' else x * y
        if op == '/':
            return float(x) / y if y else NULL
        if op == '//':
            return math.floor(x / y) if y else NULL
        if op == '%':
            if not y:
                return NULL
            return math.fmod(x, y) if isinstance(x, float) or isinstance(y, float) else int(math.fmod(x, y))
        if op == '^':
            v = math.pow(x, y)
            return v if math.isfinite(v) else NULL
    except (OverflowError, ValueError):
        return NULL
    raise _Fault(f'unknown operator {op}')


class _State:
    __slots__ = ('ctx', 'x', 'vars')

    def __init__(self, ctx, x):
        self.ctx, self.x, self.vars = ctx, x, {}


def _eval(n, s):
    kind = n[0]
    if kind == 'lit':
        return n[1]
    if kind == 'col':
        f = s.ctx.feature() if s.ctx else None
        if f is None:
            fields = s.ctx.fields() if s.ctx else None
            if fields is not None and len(fields) and fields.lookupField(n[1]) < 0 or not fields:
                raise _Fault(f"Field '{n[1]}' not found") if fields else _Fault(f"No feature available for field '{n[1]}' evaluation")
            raise _Fault(f"No feature available for field '{n[1]}' evaluation")
        fields = s.ctx.fields() if s.ctx.fields() and len(s.ctx.fields()) else f.fields()
        i = fields.lookupField(n[1])
        if i < 0:
            raise _Fault(f"Field '{n[1]}' not found")
        v = f._a[i] if i < len(f._a) else NULL
        return NULL if v is None else v
    if kind == 'fn':
        return _call(n, s)
    if kind == 'bin':
        op = n[1]
        if op in ('and', 'or'):
            a = _truth(_eval(n[2], s))
            if a is (op == 'or'):
                return int(a)
            b = _truth(_eval(n[3], s))
            if b is (op == 'or'):
                return int(b)
            return _tv(None if a is None or b is None else b)
        return _binary(op, _eval(n[2], s), _eval(n[3], s))
    if kind == 'un':
        v = _eval(n[2], s)
        if n[1] == 'not':
            t = _truth(v)
            return _tv(None if t is None else not t)
        return NULL if _null(v) else -_num(v)
    if kind == 'is':
        a, b = _eval(n[2], s), _eval(n[3], s)
        same = _null(b) if _null(a) else not _null(b) and _order(a, b) == 0
        return int(same != n[1])
    if kind == 'in':
        a = _eval(n[2], s)
        if not n[3]:
            return int(n[1])
        if _null(a):
            return NULL
        unknown = False
        for item in n[3]:
            b = _eval(item, s)
            if _null(b):
                unknown = True
            elif _order(a, b) == 0:
                return int(not n[1])
        return NULL if unknown else int(n[1])
    if kind == 'between':
        a, lo, hi = (_eval(x, s) for x in n[2:])
        r = _eval(('bin', 'and', ('bin', '>=', ('lit', a), ('lit', lo)), ('bin', '<=', ('lit', a), ('lit', hi))), s)
        return r if _null(r) else bool(r) != bool(n[1])
    if kind == 'case':
        for test, then in n[1]:
            if _truth(_eval(test, s)):
                return _eval(then, s)
        return _eval(n[2], s) if n[2] else NULL
    if kind == 'index':
        a, i = _eval(n[1], s), _eval(n[2], s)
        if _null(a) or _null(i):
            return NULL
        if isinstance(a, dict):
            return a.get(_say(i), NULL)
        if isinstance(a, list):
            i = _int(i)
            return a[i] if -len(a) <= i < len(a) else NULL
        raise _Fault('[] can only be used with map or array values')
    raise _Fault(kind)


def _call(n, s):
    name, args = n[1], n[2]
    if name == 'with_variable':
        old = dict(s.vars)
        s.vars[_say(_eval(args[0], s))] = _eval(args[1], s)
        try:
            return _eval(args[2], s)
        finally:
            s.vars = old
    fn = _FUNCTIONS.get(name)
    if fn is None:
        raise _Fault(f'Function is not known: {name}')
    if fn.lazy:
        return fn.fn(s, *args)
    values = [_eval(a, s) for a in args]
    if not fn.nulls and any(map(_null, values)):
        return NULL
    try:
        v = fn.fn(s, *values) if fn.state else fn.fn(*values)
    except (_Fault, _host.NotInBrowser):
        raise
    except (ValueError, TypeError, OverflowError, ZeroDivisionError, IndexError) as e:
        raise _Fault(str(e)) from e
    if isinstance(v, bool) and name not in ('to_bool',):
        return v
    return NULL if v is None or isinstance(v, float) and math.isnan(v) else v


# Functions


class _Function(Checked):
    def __init__(self, name, fn, args, least=None, nulls=False, state=False, lazy=False, group='', params=(), help=''):
        self.name_, self.fn, self.args, self.least = name, fn, args, args if least is None else least
        self.nulls, self.state, self.lazy, self.group_, self.params, self.help_ = nulls, state, lazy, group, list(params), help
        self._columns, self._shape = [], False

    def name(self):
        return self.name_

    def params_(self):
        return self.args

    def group(self):
        return self.group_

    def groups(self):
        return [self.group_]

    def helpText(self):
        return self.help_

    def usesGeometry(self, *_):
        return self._shape

    def referencedColumns(self, *_):
        return set(self._columns)

    def aliases(self):
        return []


_FUNCTIONS, _SPECIAL = {}, {}


def _fn(names, nulls=False, state=False, lazy=False, group=''):
    def add(f):
        p = [q for q in inspect.signature(f).parameters.values()]
        if state or lazy:
            p = p[1:]
        many = any(q.kind == q.VAR_POSITIONAL for q in p)
        fixed = [q for q in p if q.kind == q.POSITIONAL_OR_KEYWORD]
        least = sum(q.default is q.empty for q in fixed)
        for name in names.split():
            made = _Function(name, f, -1 if many else len(fixed), least, nulls, state, lazy, group, [q.name.strip('_') for q in fixed])
            _FUNCTIONS[name] = made
            if name[0] == '$':
                _SPECIAL[name] = made
        return f

    return add


def _simple(group, table, wrap):
    for name, f in table.items():
        _fn(name, group=group)(wrap(f))


_simple('Math', dict(abs=abs, sqrt=lambda x: math.sqrt(x) if x >= 0 else None, sin=math.sin, cos=math.cos, tan=math.tan, asin=math.asin,
                     acos=math.acos, atan=math.atan, exp=math.exp, radians=math.radians, degrees=math.degrees,
                     ln=lambda x: math.log(x) if x > 0 else None, log10=lambda x: math.log10(x) if x > 0 else None,
                     floor=lambda x: math.floor(x), ceil=lambda x: math.ceil(x)), lambda f: lambda value: f(_num(value)))


@_fn('atan2')
def _(dy, dx):
    return math.atan2(_num(dy), _num(dx))


@_fn('log')
def _(base, value):
    b, x = _num(base), _num(value)
    return math.log(x) / math.log(b) if x > 0 and b > 0 and b != 1 else None


@_fn('pi')
def _():
    return math.pi


@_fn('round')
def _(value, places=0):
    v, n = _num(value), _int(places)
    k = 10.0 ** n
    r = math.copysign(math.floor(abs(v * k) + 0.5), v) / k
    return int(r) if n == 0 else r


@_fn('min max', nulls=True)
def _(*values):
    raise _Fault


_FUNCTIONS['min'].fn = lambda *v: min((x for x in v if not _null(x)), key=_num, default=NULL)
_FUNCTIONS['max'].fn = lambda *v: max((x for x in v if not _null(x)), key=_num, default=NULL)


@_fn('clamp')
def _(min, value, max):  # noqa: A002
    lo, v, hi = _num(min), _num(value), _num(max)
    return lo if v < lo else hi if v > hi else v


@_fn('scale_linear')
def _(value, domain_min, domain_max, range_min, range_max):
    v, a, b, c, d = map(_num, (value, domain_min, domain_max, range_min, range_max))
    return float(c if v <= a else d if v >= b else (d - c) / (b - a) * (v - a) + c)


@_fn('scale_exponential scale_exp scale_polynomial')
def _(value, domain_min, domain_max, range_min, range_max, exponent):
    v, a, b, c, d, e = map(_num, (value, domain_min, domain_max, range_min, range_max, exponent))
    return float(c if v <= a else d if v >= b else (d - c) / (b - a) ** e * (v - a) ** e + c)


@_fn('rand')
def _(min, max, seed=None):  # noqa: A002
    r = random.Random(_say(seed)) if seed is not None else random
    a, b = _int(min), _int(max)
    return r.randint(a, b) if b >= a else None


@_fn('randf')
def _(min=0.0, max=1.0, seed=None):  # noqa: A002
    return (random.Random(_say(seed)) if seed is not None else random).uniform(_num(min), _num(max))


# Conversions and conditions


@_fn('to_int toint')
def _(value):
    return _int(value)


@_fn('to_real toreal')
def _(value):
    return float(_num(value))


@_fn('to_string tostring')
def _(value):
    return _say(value)


@_fn('to_bool', nulls=True)
def _(value):
    return False if _null(value) else bool(_truth(value) if not isinstance(value, str) else value not in ('', '0', 'false'))


def _parsed(v, kind, fmt):
    if fmt and isinstance(v, str):
        v = {DATE: QDate, TIME: QTime, DATETIME: QDateTime}[kind].fromString(v, fmt)
        return v if v.isValid() else NULL
    r = _when(v, kind)
    if _null(r):
        raise _Fault(f"Cannot convert '{_say(v)}' to {'date' if kind == DATE else 'time' if kind == TIME else 'date & time'}")
    return r


@_fn('to_date todate')
def _(value, format=None, language=None):  # noqa: A002
    return _parsed(value, DATE, format)


@_fn('to_time totime')
def _(value, format=None, language=None):  # noqa: A002
    return _parsed(value, TIME, format)


@_fn('to_datetime todatetime')
def _(value, format=None, language=None):  # noqa: A002
    return _parsed(value, DATETIME, format)


@_fn('coalesce', lazy=True)
def _(s, *args):
    for a in args:
        v = _eval(a, s)
        if not _null(v):
            return v
    return NULL


@_fn('if', lazy=True)
def _(s, condition, result_when_true, result_when_false):
    return _eval(result_when_true if _truth(_eval(condition, s)) else result_when_false, s)


@_fn('try', lazy=True)
def _(s, expression, alternative=None):
    try:
        return _eval(expression, s)
    except _Fault:
        return _eval(alternative, s) if alternative else NULL


@_fn('nullif')
def _(value1, value2):
    return NULL if _order(value1, value2) == 0 else value1


@_fn('regexp_match')
def _(input_string, regex):
    m = re.search(_say(regex), _say(input_string))
    return m.start() + 1 if m else 0


@_fn('regexp_replace')
def _(input_string, regex, replacement):
    return re.sub(_say(regex), _say(replacement), _say(input_string))


@_fn('regexp_substr')
def _(input_string, regex):
    m = re.search(_say(regex), _say(input_string))
    return (m[1] if m.re.groups else m[0]) if m else ''


@_fn('regexp_matches')
def _(string, regex, empty_value=''):
    m = re.search(_say(regex), _say(string))
    return [g if g else empty_value for g in m.groups()] if m else None


# Text


@_fn('lower')
def _(string):
    return _say(string).lower()


@_fn('upper')
def _(string):
    return _say(string).upper()


@_fn('title')
def _(string):
    return re.sub(r"(^|[\s\-(])(\w)", lambda m: m[1] + m[2].upper(), _say(string).lower())


@_fn('trim')
def _(string):
    return _say(string).strip()


@_fn('ltrim')
def _(string, characters=' '):
    return _say(string).lstrip(characters)


@_fn('rtrim')
def _(string, characters=' '):
    return _say(string).rstrip(characters)


@_fn('length')
def _(value):
    if isinstance(value, QgsGeometry):
        return value.length() if int(value.type()) == 1 else NULL
    return len(_say(value))


@_fn('char')
def _(code):
    return chr(_int(code))


@_fn('ascii')
def _(string):
    return ord(_say(string)[0]) if _say(string) else None


@_fn('replace', nulls=False)
def _(string, before, after=None):
    s = _say(string)
    if isinstance(before, dict):
        keys = sorted(before, key=len, reverse=True)
        return re.sub('|'.join(map(re.escape, keys)), lambda m: _say(before[m[0]]), s) if keys else s
    if isinstance(before, list):
        for i, b in enumerate(before):
            s = s.replace(_say(b), _say(after[i]) if isinstance(after, list) else _say(after))
        return s
    return s.replace(_say(before), _say(after))


@_fn('substr')
def _(string, start, length=None):
    s, i = _say(string), _int(start)
    i = i - 1 if i > 0 else max(len(s) + i, 0) if i < 0 else 0
    if length is None:
        return s[i:]
    n = _int(length)
    return s[i:i + n] if n >= 0 else s[i:len(s) + n]


@_fn('left')
def _(string, length):
    n, s = _int(length), _say(string)
    return s[:n] if n >= 0 else s


@_fn('right')
def _(string, length):
    n, s = _int(length), _say(string)
    return s[max(len(s) - n, 0):] if n >= 0 else s


@_fn('rpad')
def _(string, width, fill):
    s, w = _say(string), _int(width)
    return s[:w].ljust(w, _say(fill)[:1] or ' ')


@_fn('lpad')
def _(string, width, fill):
    s, w = _say(string), _int(width)
    return s[:w].rjust(w, _say(fill)[:1] or ' ')


@_fn('strpos')
def _(haystack, needle):
    return _say(haystack).find(_say(needle)) + 1


@_fn('reverse')
def _(value):
    if isinstance(value, QgsGeometry):
        lines = value._lines()
        return QgsGeometry.fromPolylineXY([QgsPointXY(p[0], p[1]) for p in reversed(lines[0])]) if len(lines) == 1 else NULL
    return _say(value)[::-1]


@_fn('repeat')
def _(text, number):
    return _say(text) * max(_int(number), 0)


@_fn('concat', nulls=True)
def _(*values):
    return ''.join('' if _null(v) else _say(v) for v in values)


@_fn('format', nulls=True)
def _(string, *args):
    out = _say(string)
    return re.sub(r'%(\d+)', lambda m: _say(args[int(m[1]) - 1]) if 0 < int(m[1]) <= len(args) else m[0], out)


@_fn('wordwrap')
def _(string, wrap_length, delimiter_string=' '):
    out, n = [], _int(wrap_length)
    for line in _say(string).split('\n'):
        words, row = line.split(delimiter_string), ''
        for w in words:
            if row and (len(row) + len(delimiter_string) + len(w) > n if n > 0 else len(row) >= -n):
                out.append(row)
                row = w
            else:
                row = row + delimiter_string + w if row else w
        out.append(row)
    return '\n'.join(out)


@_fn('format_number')
def _(number, places=0, language=None, omit_group_separators=False, trim_trailing_zeroes=False):
    v, n = _num(number), _int(places)
    r = f'{math.copysign(math.floor(abs(v) * 10 ** n + 0.5) / 10 ** n, v):{"" if omit_group_separators else ","}.{n}f}'
    return r.rstrip('0').rstrip('.') if trim_trailing_zeroes and '.' in r else r


@_fn('uuid')
def _(format='WithBraces'):  # noqa: A002
    u = str(uuid.uuid4())
    return {'WithoutBraces': u, 'Id128': u.replace('-', '')}.get(format, '{' + u + '}')


@_fn('levenshtein')
def _(string1, string2):
    a, b = _say(string1), _say(string2)
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        new = [i]
        for j, y in enumerate(b, 1):
            new.append(min(row[j] + 1, new[-1] + 1, row[j - 1] + (x != y)))
        row = new
    return row[-1]


# Dates


_SPANS = dict(second=1, minute=60, hour=3600, day=86400, week=604800, month=2592000, year=31557600)


class QgsInterval(Checked):
    """A length of time, in seconds."""

    def __init__(self, *a):
        if a and isinstance(a[0], QgsInterval):
            a = (a[0].s,)
        self.s = float(a[0]) if len(a) == 1 else None if not a else float(
            sum(n * _SPANS[k] for n, k in zip(a, ('year', 'month', 'week', 'day', 'hour', 'minute', 'second'))))

    def isValid(self):
        return self.s is not None

    @staticmethod
    def fromString(text):
        try:
            return _FUNCTIONS['to_interval'].handler([text])
        except _Fault:
            return QgsInterval()

    def __eq__(self, o):
        return isinstance(o, QgsInterval) and self.s == o.s

    __hash__ = None

    def __repr__(self):
        return f'<QgsInterval: {self.s:g} seconds>' if self.isValid() else '<QgsInterval: invalid>'


def _in(unit):
    def get(self):
        return (self.s or 0.0) / unit

    def put(self, n):
        self.s = float(n) * unit

    return get, put


for _k, _n in _SPANS.items():
    _get, _put = _in(_n)
    setattr(QgsInterval, _k + 's', _get)
    setattr(QgsInterval, f'set{_k.title()}s', _put)


@_fn('to_interval tointerval')
def _(value):
    if isinstance(value, QgsInterval):
        return value
    total, found = 0.0, False
    for n, unit in re.findall(r'([-+]?\d*\.?\d+)\s*([a-zA-Z]+)', _say(value)):
        k = next((k for k in _SPANS if unit.lower() in (k, k + 's') or k.startswith(unit.lower())), None)
        if k:
            total, found = total + float(n) * _SPANS[k], True
    if not found:
        raise _Fault(f"Cannot convert '{_say(value)}' to interval")
    return QgsInterval(total)


def _seconds(v):
    if isinstance(v, QTime):
        return v.msecsSinceStartOfDay() / 1000
    d = v.date() if isinstance(v, QDateTime) else v
    return d.toJulianDay() * 86400 + (v.time().msecsSinceStartOfDay() / 1000 if isinstance(v, QDateTime) else 0)


def _shift(v, s):
    if isinstance(v, QTime):
        return v.addSecs(int(s))
    if isinstance(v, QDateTime):
        return v.addMSecs(round(s * 1000))
    return QDateTime(v, QTime(0, 0, 0)).addSecs(int(s))


@_fn('now')
def _():
    return QDateTime.currentDateTime()


@_fn('make_date')
def _(year, month, day):
    return _valid(QDate(_int(year), _int(month), _int(day)))


@_fn('make_time')
def _(hour, minute, second):
    s = _num(second)
    return _valid(QTime(_int(hour), _int(minute), int(s), round((s % 1) * 1000)))


@_fn('make_datetime')
def _(year, month, day, hour, minute, second):
    s = _num(second)
    return _valid(QDateTime(QDate(_int(year), _int(month), _int(day)), QTime(_int(hour), _int(minute), int(s), round((s % 1) * 1000))))


@_fn('make_interval')
def _(years=0, months=0, weeks=0, days=0, hours=0, minutes=0, seconds=0):
    return QgsInterval(sum(_num(v) * k for v, k in zip((years, months, weeks, days, hours, minutes, seconds), (
        31557600, 2592000, 604800, 86400, 3600, 60, 1))))


def _valid(d):
    if not d.isValid():
        raise _Fault('Not a valid date or time')
    return d


def _part(unit, get):
    @_fn(unit)
    def part(date):
        if isinstance(date, QgsInterval):
            return date.s / _SPANS[unit]
        return get(date)


def _dated(v):
    d = _when(v, DATETIME) if not isinstance(v, QTime) else v
    if _null(d):
        raise _Fault(f"Cannot convert '{_say(v)}' to date")
    return d


_part('year', lambda v: _dated(v).date().year())
_part('month', lambda v: _dated(v).date().month())
_part('week', lambda v: _iso(_dated(v).date()).isocalendar()[1])
_part('day', lambda v: _dated(v).date().day())
_part('hour', lambda v: _clock(v).hour())
_part('minute', lambda v: _clock(v).minute())
_part('second', lambda v: float(_clock(v).second()) + _clock(v).msec() / 1000)


def _clock(v):
    v = v if isinstance(v, QTime) else _when(v, TIME)
    return v.time() if isinstance(v, QDateTime) else v


def _iso(d):
    import datetime

    return datetime.date(d.year(), d.month(), d.day())


@_fn('day_of_week')
def _(date):
    return _dated(date).date().dayOfWeek() % 7


@_fn('age')
def _(datetime1, datetime2):
    return QgsInterval(_seconds(_dated(datetime1)) - _seconds(_dated(datetime2)))


@_fn('epoch')
def _(date):
    return _dated(date).toMSecsSinceEpoch()


@_fn('datetime_from_epoch')
def _(int):  # noqa: A002
    return QDateTime.fromMSecsSinceEpoch(_int(int))


@_fn('format_date')
def _(datetime, format, language=None):  # noqa: A002
    v = datetime if isinstance(datetime, (QDate, QTime, QDateTime)) else _dated(datetime)
    return v.toString(_say(format))


# Lists and maps


def _list(v):
    if isinstance(v, (list, tuple)):
        return list(v)
    raise _Fault('Cannot convert to array')


@_fn('array', nulls=True)
def _(*values):
    return list(values)


@_fn('array_length')
def _(array):
    return len(_list(array))


@_fn('array_contains')
def _(array, value):
    return any(not _null(x) and _order(x, value) == 0 for x in _list(array))


@_fn('array_count')
def _(array, value):
    return sum(not _null(x) and _order(x, value) == 0 for x in _list(array))


@_fn('array_find')
def _(array, value):
    return next((i for i, x in enumerate(_list(array)) if not _null(x) and _order(x, value) == 0), -1)


@_fn('array_get')
def _(array, pos):
    a, i = _list(array), _int(pos)
    return a[i] if -len(a) <= i < len(a) else NULL


@_fn('array_first')
def _(array):
    return (_list(array) or [NULL])[0]


@_fn('array_last')
def _(array):
    return (_list(array) or [NULL])[-1]


@_fn('array_min')
def _(array):
    return _FUNCTIONS['min'].fn(*_list(array))


@_fn('array_max')
def _(array):
    return _FUNCTIONS['max'].fn(*_list(array))


@_fn('array_sum')
def _(array):
    v = [_num(x) for x in _list(array) if not _null(x) and _numeric(x)]
    return sum(v) if v else None


@_fn('array_mean')
def _(array):
    v = [_num(x) for x in _list(array) if not _null(x) and _numeric(x)]
    return sum(v) / len(v) if v else None


@_fn('array_median')
def _(array):
    import statistics

    v = [_num(x) for x in _list(array) if not _null(x) and _numeric(x)]
    return float(statistics.median(v)) if v else None


@_fn('array_majority')
def _(array, option='all'):
    return _voted(_list(array), max, option)


@_fn('array_minority')
def _(array, option='all'):
    return _voted(_list(array), min, option)


def _voted(a, pick, option):
    counts = {}
    for x in a:
        counts[x] = counts.get(x, 0) + 1
    if not counts:
        return [] if option == 'all' else NULL
    n = pick(counts.values())
    best = [k for k, v in counts.items() if v == n]
    return best if option == 'all' else best[0] if option == 'any' else (best[0] if n * 2 > len(a) else NULL)


@_fn('array_append', nulls=True)
def _(array, value):
    return _list(array) + [value]


@_fn('array_prepend', nulls=True)
def _(array, value):
    return [value, *_list(array)]


@_fn('array_insert', nulls=True)
def _(array, pos, value):
    a = _list(array)
    a.insert(_int(pos), value)
    return a


@_fn('array_remove_at')
def _(array, pos):
    a, i = _list(array), _int(pos)
    if -len(a) <= i < len(a):
        del a[i]
    return a


@_fn('array_remove_all', nulls=True)
def _(array, value):
    return [x for x in _list(array) if not (_null(x) and _null(value) or not _null(x) and not _null(value) and _order(x, value) == 0)]


@_fn('array_cat')
def _(*arrays):
    return [x for a in arrays for x in _list(a)]


@_fn('array_slice')
def _(array, start_pos, end_pos):
    a, i, j = _list(array), _int(start_pos), _int(end_pos)
    i, j = (k + len(a) if k < 0 else k for k in (i, j))
    return a[max(i, 0):j + 1]


@_fn('array_reverse')
def _(array):
    return _list(array)[::-1]


@_fn('array_sort')
def _(array, ascending=True):
    from functools import cmp_to_key

    a = _list(array)
    return sorted([x for x in a if not _null(x)], key=cmp_to_key(lambda x, y: _order(x, y) or 0), reverse=not _truth(ascending)) + [
        x for x in a if _null(x)]


@_fn('array_distinct')
def _(array):
    out = []
    for x in _list(array):
        if x not in out:
            out.append(x)
    return out


@_fn('array_intersect')
def _(array1, array2):
    b = _list(array2)
    return any(x in b for x in _list(array1))


@_fn('array_all')
def _(array_a, array_b):
    a = _list(array_a)
    return all(x in a for x in _list(array_b))


@_fn('array_to_string')
def _(array, delimiter=',', empty_value=''):
    return _say(delimiter).join(empty_value if _null(x) or x == '' else _say(x) for x in _list(array))


@_fn('string_to_array')
def _(string, delimiter=',', empty_value=''):
    s = _say(string)
    return [x if x else empty_value for x in s.split(_say(delimiter))] if s else []


@_fn('generate_series')
def _(start, stop, step=1):
    a, b, k = _num(start), _num(stop), _num(step)
    if not k or (b - a) / k < 0:
        raise _Fault('Step value must be non-zero and lead from start to stop')
    out = []
    while a <= b if k > 0 else a >= b:
        out.append(a)
        a += k
    return out


@_fn('array_foreach', lazy=True)
def _(s, array, expression):
    return [_eval(expression, _with(s, element=x, counter=i)) for i, x in enumerate(_list(_eval(array, s)))]


@_fn('array_filter', lazy=True)
def _(s, array, expression, limit=None):
    out, n = [], _int(_eval(limit, s)) if limit else 0
    for i, x in enumerate(_list(_eval(array, s))):
        if _truth(_eval(expression, _with(s, element=x, counter=i))):
            out.append(x)
            if n and len(out) >= n:
                break
    return out


def _with(s, **more):
    t = _State(s.ctx, s.x)
    t.vars = {**s.vars, **more}
    return t


def _dict(v):
    if isinstance(v, dict):
        return v
    raise _Fault('Cannot convert to map')


@_fn('map', nulls=True)
def _(*values):
    return {_say(k): v for k, v in zip(values[::2], values[1::2])}


@_fn('map_get')
def _(map, key):  # noqa: A002
    return _dict(map).get(_say(key), NULL)


@_fn('map_exist')
def _(map, key):  # noqa: A002
    return _say(key) in _dict(map)


@_fn('map_delete')
def _(map, key):  # noqa: A002
    return {k: v for k, v in _dict(map).items() if k != _say(key)}


@_fn('map_insert', nulls=True)
def _(map, key, value):  # noqa: A002
    return {**_dict(map), _say(key): value}


@_fn('map_concat')
def _(*maps):
    return {k: v for m in maps for k, v in _dict(m).items()}


@_fn('map_akeys')
def _(map):  # noqa: A002
    return sorted(_dict(map))


@_fn('map_avals')
def _(map):  # noqa: A002
    return [_dict(map)[k] for k in sorted(map)]


@_fn('to_json map_to_json')
def _(value):
    return json.dumps(value, default=_text, separators=(',', ':'), ensure_ascii=False)


@_fn('from_json json_to_map')
def _(string):
    return json.loads(_say(string))


# Colours


@_fn('color_rgb')
def _(red, green, blue):
    return ','.join(str(_int(v)) for v in (red, green, blue))


@_fn('color_rgba')
def _(red, green, blue, alpha):
    return ','.join(str(_int(v)) for v in (red, green, blue, alpha))


@_fn('set_color_part color_part')
def _(color, component, value=None):
    from ..PyQt.QtGui import QColor
    from ._style import QgsSymbolLayerUtils

    c = QgsSymbolLayerUtils.decodeColor(_say(color))
    names = dict(red='Red', green='Green', blue='Blue', alpha='Alpha')
    if _say(component) not in names:
        raise _Fault(f"Unknown colour part '{component}'")
    if value is None:
        return getattr(c, component)()
    c = QColor(c)
    getattr(c, 'set' + names[component])(_int(value))
    return QgsSymbolLayerUtils.encodeColor(c)


# Shapes


def _shape(names, f, least=None):
    _fn(names, group='GeometryGroup')(f)
    for n in names.split():
        _FUNCTIONS[n]._shape = n[0] == '$'


def _some(g):
    return NULL if g is None or g.isNull() else g


def _line(what):
    return lambda geometry: getattr(_geom(geometry), what)()


for _name, _f in {
    'area': lambda geometry: _geom(geometry).area() if int(_geom(geometry).type()) == 2 else NULL,
    'perimeter': lambda geometry: _geom(geometry).length() if int(_geom(geometry).type()) == 2 else NULL,
    'x': lambda geometry: _centre(geometry).x(),
    'y': lambda geometry: _centre(geometry).y(),
    'z': lambda geometry: _zm(geometry, 'z'),
    'm': lambda geometry: _zm(geometry, 'm'),
    'x_min xmin': lambda geometry: _geom(geometry).boundingBox().xMinimum(),
    'x_max xmax': lambda geometry: _geom(geometry).boundingBox().xMaximum(),
    'y_min ymin': lambda geometry: _geom(geometry).boundingBox().yMinimum(),
    'y_max ymax': lambda geometry: _geom(geometry).boundingBox().yMaximum(),
    'centroid': lambda geometry: _some(_geom(geometry).centroid()),
    'point_on_surface': lambda geometry: _some(_geom(geometry).pointOnSurface()),
    'pole_of_inaccessibility': lambda geometry, tolerance: _some(_geom(geometry).poleOfInaccessibility(_num(tolerance))[0]),
    'convex_hull': lambda geometry: _some(_geom(geometry).convexHull()),
    'bounds': lambda geometry: QgsGeometry.fromRect(_geom(geometry).boundingBox()),
    'bounds_width': lambda geometry: _geom(geometry).boundingBox().width(),
    'bounds_height': lambda geometry: _geom(geometry).boundingBox().height(),
    'num_points': lambda geometry: _geom(geometry).constGet().nCoordinates(),
    'num_geometries': lambda geometry: len(_geom(geometry).asGeometryCollection()) if _geom(geometry).isMultipart() else NULL,
    'num_rings': lambda geometry: sum(len(p) for p in _geom(geometry)._rings()),
    'num_interior_rings': lambda geometry: sum(len(p) - 1 for p in _geom(geometry)._rings()),
    'is_closed': lambda geometry: all(p[0][:2] == p[-1][:2] for p in _geom(geometry)._lines()) if _geom(geometry)._lines() else NULL,
    'is_empty': lambda geometry: _geom(geometry).isEmpty(),
    'is_valid': lambda geometry: _geom(geometry).isGeosValid(),
    'is_multipart': lambda geometry: _geom(geometry).isMultipart(),
    'is_empty_or_null': None,
    'make_valid': lambda geometry, method='structure', keep_collapsed=False: _some(_geom(geometry).makeValid()),
    'simplify': lambda geometry, tolerance: _some(_geom(geometry).simplify(_num(tolerance))),
    'smooth': lambda geometry, iterations=1, offset=0.25, min_length=-1.0, max_angle=180.0: _some(_geom(geometry).smooth(
        _int(iterations), _num(offset), _num(min_length), _num(max_angle))),
    'boundary': lambda geometry: _some(_boundary(_geom(geometry))),
    'exterior_ring': lambda geometry: _ring(geometry, 0),
    'interior_ring_n': lambda geometry, index: _ring(geometry, _int(index)),
    'geometry_n': lambda geometry, index: _nth(_geom(geometry).asGeometryCollection(), _int(index)),
    'point_n': lambda geometry, index: _nth_point(_geom(geometry), _int(index)),
    'start_point': lambda geometry: _nth_point(_geom(geometry), 1),
    'end_point': lambda geometry: _nth_point(_geom(geometry), -1),
    'nodes_to_points': lambda geometry, ignore_closing_nodes=False: QgsGeometry.fromMultiPointXY(
        [QgsPointXY(p) for p in _geom(geometry).vertices()]),
    'buffer': lambda geometry, distance, segments=8, *more: _some(_geom(geometry).buffer(_num(distance), _int(segments))),
    'single_sided_buffer': lambda geometry, distance, segments=8, join=1, miter_limit=2.0: _some(_geom(geometry).singleSidedBuffer(
        abs(_num(distance)), _int(segments), 0 if _num(distance) >= 0 else 1, _int(join), _num(miter_limit))),
    'offset_curve': lambda geometry, distance, segments=8, join=1, miter_limit=2.0: _some(_geom(geometry).offsetCurve(
        _num(distance), _int(segments), _int(join), _num(miter_limit))),
    'extend': lambda geometry, start_distance, end_distance: _some(_geom(geometry).extendLine(_num(start_distance), _num(end_distance))),
    'line_merge': lambda geometry: _some(_geom(geometry).mergeLines()),
    'line_interpolate_point': lambda geometry, distance: _some(_geom(geometry).interpolate(_num(distance))),
    'line_interpolate_angle': lambda geometry, distance: math.degrees(_geom(geometry).interpolateAngle(_num(distance))),
    'line_locate_point': lambda geometry, point: _found(_geom(geometry).lineLocatePoint(_geom(point))),
    'line_substring': lambda geometry, start_distance, end_distance: _some(QgsGeometry(_geom(geometry).constGet().curveSubstring(
        _num(start_distance), _num(end_distance)))),
    'angle_at_vertex': lambda geometry, vertex: math.degrees(_geom(geometry).angleAtVertex(_int(vertex))),
    'distance_to_vertex': lambda geometry, vertex: _found(_geom(geometry).distanceToVertex(_int(vertex))),
    'closest_point': lambda geometry1, geometry2: _some(_geom(geometry1).nearestPoint(_geom(geometry2))),
    'shortest_line': lambda geometry1, geometry2: _some(_geom(geometry1).shortestLine(_geom(geometry2))),
    'azimuth': lambda point_a, point_b: math.radians(_centre(point_a).azimuth(_centre(point_b)) % 360),
    'inclination': lambda point_a, point_b: _geom(point_a).constGet().inclination(_geom(point_b).constGet()),
    'project': lambda point, distance, azimuth, elevation=None: QgsGeometry.fromPointXY(_centre(point).project(
        _num(distance), math.degrees(_num(azimuth)))),
    'translate': lambda geometry, dx, dy: _moved(geometry, 'translate', _num(dx), _num(dy)),
    'rotate': lambda geometry, rotation, center=None: _moved(geometry, 'rotate', _num(rotation), _centre(
        center) if center is not None else _geom(geometry).boundingBox().center()),
    'transform': lambda geometry, source_auth_id, dest_auth_id: _moved(geometry, 'transform', QgsCoordinateTransform(
        QgsCoordinateReferenceSystem(source_auth_id), QgsCoordinateReferenceSystem(dest_auth_id))),
    'geom_to_wkt geomtowkt': lambda geometry, precision=8: _geom(geometry).asWkt(_int(precision)),
    'geom_from_wkt geomfromwkt': lambda wkt: _some(QgsGeometry.fromWkt(_say(wkt))),
    'geom_to_wkb': lambda geometry: _geom(geometry).asWkb(),
    'geometry_type': lambda geometry: ('Point', 'Line', 'Polygon', 'Unknown', 'No Geometry')[int(_geom(geometry).type())],
    'collect_geometries': lambda *geometries: QgsGeometry.collectGeometry([_geom(g) for g in (
        geometries[0] if len(geometries) == 1 and isinstance(geometries[0], list) else geometries)]),
    'make_point': lambda x, y, z=None, m=None: _made('POINT' + ('Z' if z is not None else '') + ('M' if m is not None else ''),
                                                     [(x, y, *(v for v in (z, m) if v is not None))]),
    'make_line': lambda *points: _made_line(points),
    'make_polygon': lambda outerRing, *rings: QgsGeometry.fromPolygonXY([[QgsPointXY(p) for p in _geom(r).vertices()] for r in (
        outerRing, *rings)]),
    'make_rectangle_3points': None,
    'make_square': None,
    'segments_to_lines': lambda geometry: QgsGeometry.fromMultiPolylineXY([[QgsPointXY(a[0], a[1]), QgsPointXY(
        b[0], b[1])] for line in _geom(geometry)._lines() for a, b in zip(line, line[1:])]),
    'geometry': lambda feature: feature.geometry() if isinstance(feature, QgsFeature) else _raise('Not a feature'),
}.items():
    if _f is not None:
        _shape(_name, _f)
for _name in ('intersects', 'contains', 'within', 'touches', 'crosses', 'overlaps', 'disjoint'):
    _shape(_name, (lambda what: lambda geometry1, geometry2: getattr(_geom(geometry1), what)(_geom(geometry2)))(_name))
for _name, _f in {'intersection': 'intersection', 'difference': 'difference', 'sym_difference symdifference': 'symDifference',
                  'combine union': 'combine'}.items():
    _shape(_name, (lambda what: lambda geometry1, geometry2: _some(getattr(_geom(geometry1), what)(_geom(geometry2))))(_f))
for _name, _f in {'distance': 'distance', 'hausdorff_distance': 'hausdorffDistance'}.items():
    _shape(_name, (lambda what: lambda geometry1, geometry2: _found(getattr(_geom(geometry1), what)(_geom(geometry2))))(_f))
_shape('intersects_bbox', lambda geometry1, geometry2: _geom(geometry1).boundingBox().intersects(_geom(geometry2).boundingBox()))
_shape('relate', lambda geometry1, geometry2: _host.absent('relate() in an expression'))


@_fn('is_empty_or_null', nulls=True)
def _(geometry):
    return _null(geometry) or _geom(geometry).isNull() or _geom(geometry).isEmpty()


def _raise(text):
    raise _Fault(text)


def _found(v):
    return NULL if v is None or v < 0 else v


def _centre(g):
    g = _geom(g)
    return g.asPoint() if int(g.type()) == 0 and not g.isMultipart() else g.centroid().asPoint()


def _zm(g, what):
    g = _geom(g)
    if int(g.type()) == 0 and not g.isMultipart():
        v = getattr(g.constGet(), what)()
        return NULL if math.isnan(v) else v
    return NULL


def _boundary(g):
    if int(g.type()) == 2:
        rings = [[QgsPointXY(p[0], p[1]) for p in r] for part in g._rings() for r in part]
        return QgsGeometry.fromPolylineXY(rings[0]) if len(rings) == 1 else QgsGeometry.fromMultiPolylineXY(rings)
    if int(g.type()) == 1:
        return QgsGeometry.fromMultiPointXY([QgsPointXY(p[0], p[1]) for line in g._lines() for p in (line[0], line[-1])])
    return QgsGeometry()


def _ring(g, i):
    g = _geom(g)
    if int(g.type()) != 2 or g.isMultipart() and len(g._rings()) > 1:
        return NULL
    r = _nth(g._rings()[0], i + 1)
    return NULL if _null(r) else QgsGeometry.fromPolylineXY([QgsPointXY(p[0], p[1]) for p in r])


def _nth(a, i):
    return a[i - 1] if 0 < i <= len(a) else NULL


def _nth_point(g, i):
    v = list(g.vertices())
    i = i - 1 if i > 0 else len(v) + i
    return QgsGeometry(v[i]) if 0 <= i < len(v) else NULL


def _moved(g, what, *a):
    g = QgsGeometry(_geom(g))
    getattr(g, what)(*a)
    return g


def _made(kind, points):
    return QgsGeometry.fromWkt(f'{kind}(' + ','.join(' '.join(repr(float(_num(v))) for v in p) for p in points) + ')')


def _made_line(points):
    if len(points) == 1 and isinstance(points[0], list):
        points = points[0]
    return QgsGeometry.fromPolyline([p for g in points if not _null(g) for p in _geom(g).vertices()])


# The feature, its layer and the variables


def _here(s):
    f = s.ctx.feature() if s.ctx else None
    if f is None:
        raise _Fault('No feature available')
    return f


_special = {
    '$id': lambda s: _here(s).id(),
    '$geometry': lambda s: _some(_here(s).geometry()),
    '$currentfeature': _here,
    '$x': lambda s: _centre(_here(s)).x() if int(_here(s).geometry().type()) == 0 else _raise('Not a point'),
    '$y': lambda s: _centre(_here(s)).y() if int(_here(s).geometry().type()) == 0 else _raise('Not a point'),
    '$x_at': None,
    '$area': lambda s: _measured(s, 'measureArea', 2),
    '$length': lambda s: _measured(s, 'measureLength', 1),
    '$perimeter': lambda s: _measured(s, 'measurePerimeter', 2),
    '$num_points': lambda s: _here(s).geometry().constGet().nCoordinates() if _here(s).hasGeometry() else NULL,
}
for _name, _f in _special.items():
    if _f:
        _fn(_name, state=True, group='Record and Attributes')(_f)
        _FUNCTIONS[_name]._shape = _name not in ('$id', '$currentfeature')


def _measured(s, what, kind):
    f = _here(s)
    if not f.hasGeometry() or int(f._g.type()) != kind:
        return NULL
    calc = s.x._calc
    if calc is None:
        return f._g.area() if kind == 2 and what == 'measureArea' else f._g.length()
    v = getattr(calc, what)(f._g)
    if what == 'measureArea':
        return calc.convertAreaMeasurement(v, s.x._area_unit) if s.x._area_unit is not None else v
    return calc.convertLengthMeasurement(v, s.x._unit) if s.x._unit is not None else v


@_fn('var', state=True)
def _(s, name):
    name = _say(name)
    if name in s.vars:
        return s.vars[name]
    if name in ('feature', 'geometry', 'id') and s.ctx and s.ctx.feature() is not None:
        f = s.ctx.feature()
        return f if name == 'feature' else f.id() if name == 'id' else _some(f.geometry())
    v = s.ctx.variable(name) if s.ctx else None
    return NULL if v is None else v


@_fn('attribute', state=True)
def _(s, feature, attribute_name=None):
    f = feature if isinstance(feature, QgsFeature) else _here(s)
    name = attribute_name if isinstance(feature, QgsFeature) else feature
    if name is None:
        name = NULL
    i = f.fieldNameIndex(_say(name))
    return f._a[i] if i >= 0 else NULL


@_fn('attributes', state=True)
def _(s, feature=None):
    return (feature or _here(s)).attributeMap()


@_fn('current_value', state=True)
def _(s, field_name):
    return _here(s).attribute(_say(field_name))


@_fn('env')
def _(name):
    import os

    return os.environ.get(_say(name), NULL)


def _layer(v, s=None):
    from ._project import QgsProject

    if hasattr(v, 'getFeatures'):
        return v
    p = QgsProject.instance()
    got = p.mapLayer(_say(v)) or next(iter(p.mapLayersByName(_say(v))), None)
    if got is None:
        raise _Fault(f"Cannot find layer with name or ID '{_say(v)}'")
    return got


@_fn('get_feature', state=True)
def _(s, layer, attribute, value=None):
    lay = _layer(layer)
    want = attribute if isinstance(attribute, dict) else {_say(attribute): value}
    test = ' AND '.join(QgsExpression.createFieldEqualityExpression(k, v) for k, v in want.items())
    return next(iter(lay.getFeatures(QgsFeatureRequest(test))), NULL)


@_fn('get_feature_by_id')
def _(layer, feature_id):
    f = _layer(layer).getFeature(_int(feature_id))
    return f if f.isValid() else NULL


@_fn('layer_property')
def _(layer, property):  # noqa: A002
    lay = _layer(layer)
    get = {'name': 'name', 'id': 'id', 'title': 'title', 'abstract': 'abstract', 'source': 'source', 'feature_count': 'featureCount',
           'min_scale': 'minimumScale', 'max_scale': 'maximumScale', 'crs': None, 'extent': None, 'crs_description': None,
           'type': None}.get(_say(property).lower(), '')
    if get:
        return getattr(lay, get)()
    p = _say(property).lower()
    return lay.crs().authid() if p == 'crs' else lay.crs().description() if p == 'crs_description' else QgsGeometry.fromRect(
        lay.extent()) if p == 'extent' else ('Vector', 'Raster')[int(lay.type())] if p == 'type' else NULL


@_fn('raster_value')
def _(layer, band, point):
    v, ok = _layer(layer).dataProvider().sample(_centre(point), _int(band))
    return v if ok else NULL


def _gathered(s, layer, x, filt, how, by=None, sep='', order=None):
    """A total over a layer's features; kept with the context so each is worked out once."""
    lay = _layer(layer) if layer is not None else (s.ctx.layer() if s.ctx else None)
    if lay is None:
        raise _Fault('Could not calculate aggregate: no layer')
    group = _eval(by, s) if by else None
    memo = s.ctx._memo if s.ctx else {}
    key = (how, lay.id(), repr(x), repr(filt), repr(by), repr(group), sep, lay._version() if hasattr(lay, '_version') else 0)
    if filt is None or not _uses_parent(filt):
        if key in memo:
            return memo[key]
    ctx = QgsExpressionContext(s.ctx) if s.ctx else QgsExpressionContext()
    ctx.setFields(lay.fields())
    values, parent = [], s.ctx.feature() if s.ctx else None
    for f in lay.getFeatures():
        ctx.setFeature(f)
        t = _State(ctx, s.x)
        t.vars = {**s.vars, 'parent': parent}
        if filt is not None and not _truth(_eval(filt, t)) or by and _eval(by, t) != group:
            continue
        values.append((_eval(order, t) if order else 0, _eval(x, t)))
    if order:
        values.sort(key=lambda v: (_null(v[0]), 0 if _null(v[0]) else v[0]))
    out = memo[key] = _total(how, [v for _, v in values], sep)
    return out


def _uses_parent(n):
    return 'parent' in repr(n)


def _total(how, all_values, sep=''):
    v = [x for x in all_values if not _null(x)]
    if how == 'count':
        return len(v)
    if how == 'count_distinct':
        return len(set(v))
    if how == 'count_missing':
        return len(all_values) - len(v)
    if how == 'array_agg':
        return all_values
    if how in ('concatenate', 'concatenate_unique', 'concat'):
        v = [_say(x) for x in v]
        return sep.join(dict.fromkeys(v) if how == 'concatenate_unique' else v)
    if how == 'collect':
        return QgsGeometry.collectGeometry(v) if v else NULL
    if not v:
        return NULL
    if how in ('min', 'minimum'):
        return min(v)
    if how in ('max', 'maximum'):
        return max(v)
    if how == 'sum':
        return sum(map(_num, v))
    if how == 'range':
        return max(v) - min(v)
    from ._misc import QgsStatisticalSummary

    st = QgsStatisticalSummary()
    st.calculate([_num(x) for x in v])
    r = {'mean': st.mean, 'median': st.median, 'stdev': st.stDev, 'stdevsample': st.sampleStDev, 'minority': st.minority,
         'majority': st.majority, 'q1': st.firstQuartile, 'q3': st.thirdQuartile, 'iqr': st.interQuartileRange}
    if how not in r:
        raise _Fault(f"No such aggregate '{how}'")
    return r[how]()


for _name, _f in {'sum': 'sum', 'count': 'count', 'mean': 'mean', 'median': 'median', 'minimum': 'min', 'maximum': 'max', 'stdev': 'stdev',
                  'range': 'range', 'count_distinct': 'count_distinct', 'count_missing': 'count_missing', 'q1': 'q1', 'q3': 'q3',
                  'iqr': 'iqr', 'minority': 'minority', 'majority': 'majority', 'array_agg': 'array_agg', 'collect': 'collect'}.items():
    _fn(_name, lazy=True, group='Aggregates')((lambda how: lambda s, expression, group_by=None, filter=None, order_by=None: _gathered(  # noqa
        s, None, expression, _maybe(filter), how, _maybe(group_by), '', _maybe(order_by)))(_f))


def _maybe(n):
    return None if n is None or n[0] == 'lit' and _null(n[1]) else n


@_fn('concatenate concatenate_unique', lazy=True, group='Aggregates')
def _(s, expression, group_by=None, filter=None, concatenator=None, order_by=None):  # noqa: A002
    return _gathered(s, None, expression, _maybe(filter), 'concatenate', _maybe(group_by), _say(_eval(concatenator, s)) if concatenator
                     else '', _maybe(order_by))


@_fn('aggregate', lazy=True, group='Aggregates')
def _(s, layer, aggregate, expression, filter=None, concatenator=None, order_by=None):  # noqa: A002
    return _gathered(s, _eval(layer, s), expression, _maybe(filter), _say(_eval(aggregate, s)).lower(), None, _say(
        _eval(concatenator, s)) if concatenator else '', _maybe(order_by))


def _overlay(what):
    def run(s, layer, expression=None, filter=None, limit=None, cache=None, *more):  # noqa: A002
        lay, f = _layer(_eval(layer, s)), _here(s)
        if not f.hasGeometry():
            return NULL if _maybe(expression) else False
        g = f.geometry()
        if s.ctx.layer() is not None and s.ctx.layer().crs() != lay.crs():
            g.transform(QgsCoordinateTransform(s.ctx.layer().crs(), lay.crs()))
        n = _int(_eval(limit, s)) if _maybe(limit) else -1
        ctx, out = QgsExpressionContext(s.ctx), []
        ctx.setFields(lay.fields())
        for o in lay.getFeatures(QgsFeatureRequest().setFilterRect(g.boundingBox().buffered(1e-9))):
            if s.ctx.layer() is lay and o.id() == f.id() or not getattr(g, what)(o.geometry()):
                continue
            ctx.setFeature(o)
            t = _State(ctx, s.x)
            if _maybe(filter) and not _truth(_eval(filter, t)):
                continue
            if not _maybe(expression):
                return True
            out.append(_eval(expression, t))
            if 0 < n <= len(out):
                break
        return out if _maybe(expression) else False

    return run


for _name in ('intersects', 'contains', 'within', 'touches', 'crosses', 'equals'):
    _fn('overlay_' + _name, lazy=True)(_overlay(_name))
    _FUNCTIONS['overlay_' + _name].args = 6


# The public classes


class QgsExpressionContextScope(Checked):
    class StaticVariable:
        def __init__(self, name='', value=None, readOnly=False, isStatic=False, description=''):
            self.name, self.value, self.readOnly, self.isStatic, self.description = name, value, readOnly, isStatic, description

    def __init__(self, name=''):
        if isinstance(name, QgsExpressionContextScope):
            self.__dict__.update(name.__dict__)
            self._vars = dict(name._vars)
            return
        self._name, self._vars, self._feature, self._fields, self._layer = name, {}, None, None, None

    def name(self):
        return self._name

    def setVariable(self, name, value, isStatic=False):
        self._vars[name] = value

    def addVariable(self, v):
        self._vars[v.name] = v.value

    def removeVariable(self, name):
        return self._vars.pop(name, self) is not self

    def hasVariable(self, name):
        return name in self._vars

    def variable(self, name):
        return self._vars.get(name)

    def variableNames(self):
        return list(self._vars)

    def variableCount(self):
        return len(self._vars)

    def setFeature(self, f):
        self._feature = f

    def feature(self):
        return self._feature or QgsFeature()

    def hasFeature(self):
        return self._feature is not None

    def setFields(self, f):
        self._fields = f

    def setGeometry(self, g):
        self._vars['geometry'] = g

    def addFunction(self, name, fn):
        fn.name_ = name
        _FUNCTIONS[name.lower()] = _wrapped(name, fn)


class QgsExpressionContext(Checked):
    def __init__(self, scopes=None):
        self._memo = {}
        if isinstance(scopes, QgsExpressionContext):
            self._scopes = list(scopes._scopes)
            self._f, self._fields, self._layer_, self._memo = scopes._f, scopes._fields, scopes._layer_, scopes._memo
        else:
            self._scopes = list(scopes or [])
            self._f = self._fields = self._layer_ = None

    def appendScope(self, s):
        self._scopes.append(s)

    __lshift__ = lambda self, s: (self.appendScope(s), self)[1]  # noqa: E731

    def appendScopes(self, s):
        self._scopes += s

    def popScope(self):
        return self._scopes.pop() if self._scopes else None

    def scope(self, i):
        return self._scopes[i]

    def scopes(self):
        return self._scopes

    def scopeCount(self):
        return len(self._scopes)

    def lastScope(self):
        if not self._scopes:
            self._scopes.append(QgsExpressionContextScope())
        return self._scopes[-1]

    activeScopeForVariable = lambda self, name: next((s for s in reversed(self._scopes) if s.hasVariable(name)), None)  # noqa: E731

    def setFeature(self, f):
        self._f = f

    def feature(self):
        return self._f if self._f is not None else next((s._feature for s in reversed(self._scopes) if s._feature is not None), None)

    def hasFeature(self):
        return self.feature() is not None

    def setFields(self, f):
        self._fields = f

    def fields(self):
        if self._fields is not None:
            return self._fields
        return next((s._fields for s in reversed(self._scopes) if s._fields is not None), None) or QgsFields()

    def layer(self):
        return self._layer_ or next((s._layer for s in reversed(self._scopes) if s._layer is not None), None)

    def setGeometry(self, g):
        self.lastScope().setGeometry(g)

    def hasVariable(self, name):
        return any(s.hasVariable(name) for s in self._scopes)

    def variable(self, name):
        for s in reversed(self._scopes):
            if name in s._vars:
                v = s._vars[name]
                return v() if callable(v) and not isinstance(v, type) and not hasattr(v, 'getFeatures') else v
        return None

    def variableNames(self):
        return sorted({n for s in self._scopes for n in s._vars})

    def variablesToMap(self):
        return {n: self.variable(n) for n in self.variableNames()}

    def setOriginalValueVariable(self, v):
        self.lastScope().setVariable('value', v)

    def setFeedback(self, *_):
        pass

    def clearCachedValues(self):
        self._memo = {}


class QgsExpressionContextUtils:
    @staticmethod
    def globalScope():
        from ._misc import QgsApplication

        s = QgsExpressionContextScope('Global')
        s._vars.update(qgis_version=Qgis.version(), qgis_version_no=Qgis.versionInt(), qgis_short_version='.'.join(
            Qgis.version().split('-')[0].split('.')[:2]), qgis_release_name=Qgis.releaseName(), qgis_platform='desktop', qgis_os_name='web',
                       user_account_name='', user_full_name='', qgis_locale='en_US', **QgsApplication._variables)
        return s

    @staticmethod
    def setGlobalVariable(name, value):
        from ._misc import QgsApplication

        QgsApplication._variables[name] = value

    @staticmethod
    def removeGlobalVariable(name):
        from ._misc import QgsApplication

        QgsApplication._variables.pop(name, None)

    @staticmethod
    def projectScope(p):
        s = QgsExpressionContextScope('Project')
        if p is not None:
            s._vars.update(project_title=p.title(), project_path=p.fileName(), project_folder=p.homePath(), project_filename=p.baseName(),
                           project_crs=p.crs().authid(), project_crs_definition=p.crs().toProj(), project_ellipsoid=p.ellipsoid(),
                           project_distance_units='meters', project_area_units='square meters', **p.customVariables())
        return s

    @staticmethod
    def setProjectVariable(p, name, value):
        p.setCustomVariables({**p.customVariables(), name: value})

    @staticmethod
    def layerScope(lay):
        s = QgsExpressionContextScope('Layer')
        if lay is not None:
            s._layer = lay
            s._vars.update(layer_name=lay.name(), layer_id=lay.id(), layer_crs=lay.crs().authid(), layer=lay)
            if hasattr(lay, 'fields'):
                s._fields = lay.fields()
            names, values = lay.customProperty('variableNames', []), lay.customProperty('variableValues', [])
            s._vars.update(zip([names] if isinstance(names, str) else names, [values] if isinstance(names, str) else values))
        return s

    @staticmethod
    def setLayerVariable(lay, name, value):
        names, values = list(lay.customProperty('variableNames', []) or []), list(lay.customProperty('variableValues', []) or [])
        if name in names:
            values[names.index(name)] = value
        else:
            names.append(name)
            values.append(value)
        lay.setCustomProperty('variableNames', names)
        lay.setCustomProperty('variableValues', values)

    @staticmethod
    def globalProjectLayerScopes(lay):
        from ._project import QgsProject

        return [QgsExpressionContextUtils.globalScope(), QgsExpressionContextUtils.projectScope(QgsProject.instance()),
                QgsExpressionContextUtils.layerScope(lay)]

    @staticmethod
    def mapSettingsScope(settings):
        s = QgsExpressionContextScope('Map Settings')
        s._vars.update(map_id='canvas', map_scale=settings.scale(), map_crs=settings.destinationCrs().authid(),
                       map_extent=QgsGeometry.fromRect(settings.extent()), map_extent_width=settings.extent().width(),
                       map_extent_height=settings.extent().height(), map_rotation=0)
        return s

    @staticmethod
    def processingAlgorithmScope(alg, params, context):
        s = QgsExpressionContextScope('Algorithm')
        s._vars['algorithm_id'] = alg.id() if alg else ''
        return s


class _NodeView(Checked):
    """What `rootNode()` gives: enough to see what kind of expression it is."""

    def __init__(self, n):
        self._n = n

    def nodeType(self):
        return QgsExpressionNode.NodeType({'lit': 5, 'col': 4, 'fn': 3, 'bin': 1, 'un': 0, 'in': 2, 'case': 6, 'index': 7, 'between': 8,
                                          'is': 1}[self._n[0]])

    def dump(self):
        return _dump(self._n)

    def name(self):
        return self._n[1]

    def value(self):
        return self._n[1]

    def referencedColumns(self):
        whole = QgsExpression()
        whole._node = self._n
        return whole.referencedColumns()

    def opLeft(self):
        return _NodeView(self._n[2])

    def opRight(self):
        return _NodeView(self._n[3])

    def op(self):
        return self._n[1]


class QgsExpressionNode(Checked):
    pass


scoped(QgsExpressionNode, 'NodeType', _='ntUnaryOperator ntBinaryOperator ntInOperator ntFunction ntColumnRef ntLiteral ntCondition '
                                        'ntIndexOperator ntBetweenOperator')


_RANK = {'or': 1, 'and': 2, 'is': 3, '+': 4, '-': 4, '*': 5, '/': 5, '//': 5, '%': 5, '^': 6, '||': 7}


def _dump(n):
    """An expression as QGIS writes it out: brackets only where they matter."""
    k = n[0]
    if k == 'lit':
        v = n[1]
        return str(v).upper() if isinstance(v, bool) else format(v, '.17g') if isinstance(v, float) else QgsExpression.quotedValue(v)
    if k == 'col':
        return n[1] if re.fullmatch(r'[^\W\d]\w*', n[1]) else QgsExpression.quotedColumnRef(n[1])
    if k == 'fn':
        return n[1] if n[1][0] == '$' else f'{n[1]}({", ".join(map(_dump, n[2]))})'
    if k in ('bin', 'is'):
        word = n[1].upper() if k == 'bin' else 'IS NOT' if n[1] else 'IS'
        rank = _RANK.get(n[1] if k == 'bin' else 'is', 3)
        a, b = ((_RANK.get(m[1] if m[0] == 'bin' else 'is', 3) if m[0] in ('bin', 'is') else 9, _dump(m)) for m in n[2:])
        return f'{f"({a[1]})" if a[0] < rank else a[1]} {word} {f"({b[1]})" if b[0] <= rank else b[1]}'
    if k == 'un':
        m = n[2]
        if n[1] == 'not' and m[0] == 'bin' and m[1] in ('like', 'ilike'):
            return f'{_dump(m[2])} NOT {m[1].upper()} {_dump(m[3])}'
        return ('NOT ' if n[1] == 'not' else '- ') + (f'( {_dump(m)} )' if m[0] in ('bin', 'is') else _dump(m))
    if k == 'in':
        return f'{_dump(n[2])} {"NOT" if n[1] else ""} IN ({", ".join(map(_dump, n[3]))})'
    if k == 'between':
        return f'{_dump(n[2])} {"NOT " if n[1] else ""}BETWEEN {_dump(n[3])} AND {_dump(n[4])}'
    if k == 'case':
        return 'CASE ' + ' '.join(f'WHEN {_dump(a)} THEN {_dump(b)}' for a, b in n[1]) + (f' ELSE {_dump(n[2])}' if n[2] else '') + ' END'
    return f'{_dump(n[1])}[{_dump(n[2])}]'


def _nodes(n):
    if isinstance(n, tuple) and n and isinstance(n[0], str):
        yield n
    if isinstance(n, (tuple, list)):
        for c in n:
            if isinstance(c, (tuple, list)):
                yield from _nodes(c)


class QgsExpression(Checked):
    class ParserError(Checked):
        def __init__(self, text=''):
            self.errorMsg, self.firstLine, self.firstColumn, self.lastLine, self.lastColumn = text, 0, 0, 0, 0

    def __init__(self, text=''):
        self._text = self._error = self._fault = ''
        self._node = self._calc = self._unit = self._area_unit = None
        if isinstance(text, QgsExpression):
            self.__dict__.update(text.__dict__)
        elif text:
            self.setExpression(text)
        else:
            self._error = 'No root node! Parsing failed?' if text == '' else ''

    def setExpression(self, text):
        self._text, self._error, self._fault, self._node = str(text), '', '', None
        if not self._text.strip():
            return
        try:
            self._node = _Parser(self._text).parse()
        except SyntaxError as e:
            self._error = e.msg

    def expression(self):
        return self._text

    def dump(self):
        return _dump(self._node) if self._node else ''

    def isValid(self):
        return self._node is not None

    def __bool__(self):
        return bool(self._text)

    def __eq__(self, o):
        return isinstance(o, QgsExpression) and self._text == o._text

    __hash__ = object.__hash__

    def __repr__(self):
        return f"<QgsExpression: '{self._text}'>"

    def hasParserError(self):
        return self._node is None

    def parserErrorString(self):
        return self._error

    def parserErrors(self):
        return [QgsExpression.ParserError(self._error)] if self._error else []

    def hasEvalError(self):
        return bool(self._fault)

    def evalErrorString(self):
        return self._fault

    def setEvalErrorString(self, v):
        self._fault = v

    def rootNode(self):
        return _NodeView(self._node) if self._node else None

    def isField(self):
        return bool(self._node) and self._node[0] == 'col'

    def prepare(self, ctx=None):
        self._fault = ''
        return self._node is not None

    def evaluate(self, ctx=None):
        self._fault = ''
        if self._node is None:
            self._fault = 'No root node! Parsing failed?'
            return None if not self._text else NULL
        if ctx is not None and not isinstance(ctx, QgsExpressionContext):
            c = QgsExpressionContext()
            c.setFeature(ctx)
            c.setFields(ctx.fields())
            ctx = c
        try:
            return _eval(self._node, _State(ctx, self))
        except _Fault as e:
            self._fault = str(e)
            return NULL

    def evaluateToDouble(self, *a):
        v = self.evaluate(*a[1:]) if len(a) > 1 else self.evaluate()
        return float(v) if _numeric(v) else 0.0

    def referencedColumns(self):
        out = set()
        for n in _nodes(self._node or ()):
            if n[0] == 'col':
                out.add(n[1])
            elif n[0] == 'fn' and n[1] in ('attribute', 'attributes', '$currentfeature') or n[0] == 'fn' and n[1] == 'var' and n[2][0][
                    1] == 'feature':
                out.add(QgsFeatureRequest.ALL_ATTRIBUTES)
            elif n[0] == 'fn' and n[1] in _FUNCTIONS:
                out |= set(_FUNCTIONS[n[1]]._columns)
        return out

    def referencedAttributeIndexes(self, fields):
        names = self.referencedColumns()
        if QgsFeatureRequest.ALL_ATTRIBUTES in names:
            return set(range(len(fields)))
        return {i for i in map(fields.lookupField, names) if i >= 0}

    def referencedVariables(self):
        return {n[2][0][1] for n in _nodes(self._node or ()) if n[0] == 'fn' and n[1] == 'var' and n[2][0][0] == 'lit'}

    def referencedFunctions(self):
        return {n[1] for n in _nodes(self._node or ()) if n[0] == 'fn'}

    def needsGeometry(self):
        return any(n[0] == 'fn' and (n[1] in _FUNCTIONS and _FUNCTIONS[n[1]]._shape or n[1] == 'var' and n[2][0][1] in (
            'geometry', 'feature')) for n in _nodes(self._node or ()))

    def setGeomCalculator(self, calc):
        self._calc = QgsDistanceArea(calc) if calc is not None else None

    def geomCalculator(self):
        return self._calc

    def setDistanceUnits(self, u):
        self._unit = u

    def distanceUnits(self):
        return self._unit if self._unit is not None else Qgis.DistanceUnit.Unknown

    def setAreaUnits(self, u):
        self._area_unit = u

    def areaUnits(self):
        return self._area_unit if self._area_unit is not None else Qgis.AreaUnit.Unknown

    @staticmethod
    def checkExpression(text, ctx=None, error=None):
        x = QgsExpression(text)
        return not x.hasParserError(), x.parserErrorString()

    @staticmethod
    def quotedColumnRef(name):
        return '"' + str(name).replace('"', '""') + '"'

    @staticmethod
    def quotedString(text):
        return "'" + str(text).replace("'", "''").replace('\\', '\\\\').replace('\n', '\\n').replace('\t', '\\t') + "'"

    @staticmethod
    def quotedValue(v, *_):
        if _null(v):
            return 'NULL'
        if isinstance(v, bool):
            return str(v).upper()
        if isinstance(v, (int, float)):
            return _short(v) if isinstance(v, int) else repr(v).rstrip('0').rstrip('.') if 'e' not in repr(v) else repr(v)
        if isinstance(v, list):
            return 'array( ' + ', '.join(map(QgsExpression.quotedValue, v)) + ' )'
        if isinstance(v, dict):
            return 'map( ' + ', '.join(f'{QgsExpression.quotedString(k)}, {QgsExpression.quotedValue(x)}' for k, x in v.items()) + ' )'
        return QgsExpression.quotedString(_text(v))

    @staticmethod
    def createFieldEqualityExpression(name, value, fieldType=0):
        col = QgsExpression.quotedColumnRef(name)
        return f'{col} IS NULL' if _null(value) else f'{col} = {QgsExpression.quotedValue(value)}'

    @staticmethod
    def replaceExpressionText(text, ctx, distanceArea=None):
        def put(m):
            x = QgsExpression(m[1].strip())
            if distanceArea is not None:
                x.setGeomCalculator(distanceArea)
            v = x.evaluate(ctx)
            return m[0] if x.hasParserError() or x.hasEvalError() else _say(v)

        return re.sub(r'\[%(.*?)%\]', put, text, flags=re.S)

    @staticmethod
    def formatPreviewString(v, htmlOutput=True, maximumPreviewLength=60):
        if _null(v):
            return '<i>NULL</i>' if htmlOutput else 'NULL'
        if isinstance(v, (QgsGeometry, QgsFeature)):
            return '<i>&lt;geometry&gt;</i>' if isinstance(v, QgsGeometry) else '<i>&lt;feature&gt;</i>'
        t = f"'{v}'" if isinstance(v, str) else _text(v)
        return t[:maximumPreviewLength] + ('…' if len(t) > maximumPreviewLength else '')

    @staticmethod
    def isFunctionName(name):
        return name.lower() in _FUNCTIONS

    @staticmethod
    def functionIndex(name):
        return list(_FUNCTIONS).index(name.lower()) if name.lower() in _FUNCTIONS else -1

    @staticmethod
    def functionCount():
        return len(_FUNCTIONS)

    @staticmethod
    def Functions():
        return list(_FUNCTIONS.values())

    @staticmethod
    def registerFunction(fn, transferOwnership=False):
        name = fn.name() if callable(getattr(fn, 'name', None)) else fn.name_
        if name.lower() in _FUNCTIONS:
            return False
        _FUNCTIONS[name.lower()] = _wrapped(name, fn)
        return True

    @staticmethod
    def unregisterFunction(name):
        return _FUNCTIONS.pop(name.lower(), None) is not None

    @staticmethod
    def helpText(name):
        fn = _FUNCTIONS.get(name.lower())
        return fn.helpText() if fn else ''

    @staticmethod
    def variableHelpText(name):
        return ''


scoped(QgsExpression, 'SpatialOperator', soBbox=0, soIntersects=1, soContains=2, soCrosses=3, soEquals=4, soDisjoint=5, soOverlaps=6,
       soTouches=7, soWithin=8)
QgsFeatureRequest.ALL_ATTRIBUTES = '#!allattributes!#'
QgsFeatureRequest.AllAttributes = '#!allattributes!#'


def _wrapped(name, fn):
    """A plugin's own function in the form the parser calls."""
    if isinstance(fn, _Function):
        return fn

    def run(s, *args):
        return fn.func(list(args), s.ctx, s.x, None)

    n = fn.params()
    made = _Function(name, run, n, 0 if n < 0 else n, fn.handlesNull(), True, False, fn.group(), help=fn.helpText())
    made._columns, made._shape = list(fn.referencedColumns(None)), fn.usesGeometry(None)
    return made


class QgsExpressionFunction(Checked):
    def __init__(self, name='', params=0, group='', helpText='', lazyEval=False, handlesNull=False, isContextual=False, *_):
        self._n, self._p, self._g, self._h, self._nulls = name, params, group, helpText, handlesNull

    def name(self):
        return self._n

    def params(self):
        return self._p if isinstance(self._p, int) else len(self._p)

    def group(self):
        return self._g

    def groups(self):
        return [self._g] if isinstance(self._g, str) else self._g

    def helpText(self):
        return self._h

    def handlesNull(self):
        return self._nulls

    def usesGeometry(self, node=None):
        return False

    def referencedColumns(self, node=None):
        return [QgsFeatureRequest.ALL_ATTRIBUTES]

    def func(self, values, context, parent, node=None):
        return NULL


class _PyFunction(QgsExpressionFunction):
    def __init__(self, fn, args, group, usesgeometry, columns, handlesnull, helpText, register_as=None):
        p = list(inspect.signature(fn).parameters)
        self._tail = [n for n in p if n in ('feature', 'parent', 'context')]
        n = -1 if args == -1 else len(p) - len(self._tail) if args == 'auto' else args
        super().__init__(register_as or fn.__name__, n, group, helpText or inspect.getdoc(fn) or '', handlesNull=handlesnull)
        self._fn, self._uses, self._cols, self._auto = fn, usesgeometry, columns, args == 'auto'

    def usesGeometry(self, node=None):
        return self._uses

    def referencedColumns(self, node=None):
        return self._cols

    def func(self, values, context, parent, node=None):
        more = {'feature': context.feature() if context else None, 'parent': parent, 'context': context}
        try:
            if self._auto:
                return self._fn(*values, *(more[n] for n in self._tail))
            return self._fn(values, *(more[n] for n in self._tail))
        except _host.NotInBrowser:
            raise
        except Exception as e:
            raise _Fault(f'{type(e).__name__}: {e}') from e

    def __call__(self, *a, **k):
        return self._fn(*a, **k)


def qgsfunction(args='auto', group='custom', usesgeometry=False, referenced_columns=('#!allattributes!#',), handlesnull=False,
                helpText='', register=True, name=None, usesGeometry=None, params_as_list=None, **_):
    """Makes a plain Python function usable in expressions (the decorator of `qgis.core` and `qgis.utils`)."""

    def add(fn):
        f = _PyFunction(fn, args, group, usesgeometry if usesGeometry is None else usesGeometry, list(referenced_columns), handlesnull,
                        helpText, name)
        if register:
            _FUNCTIONS.pop(f.name().lower(), None)
            QgsExpression.registerFunction(f)
        return f

    if callable(args):
        fn, args = args, 'auto'
        return add(fn)
    return add


__all__ = ['QgsExpression', 'QgsExpressionContext', 'QgsExpressionContextScope', 'QgsExpressionContextUtils', 'QgsExpressionFunction',
           'QgsExpressionNode', 'QgsInterval', 'qgsfunction']
