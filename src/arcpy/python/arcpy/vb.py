"""The VBScript expressions of older Calculate Field steps, on one line: fields in brackets, & and + to join, and the usual functions."""
import math
import re

from .state import ExecuteError, Unsupported

_TOKEN = re.compile(r"""\s*(?:(?P<num>\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|(?P<str>"(?:[^"]|"")*")|(?P<field>\[[^\]]+\])|(?P<name>[A-Za-z_]\w*)|(?P<op><>|<=|>=|[-+*/\\^&(),=<>]))""")


def unread(what):
    raise Unsupported("the VBScript expression with " + what)


def _n(v):
    if isinstance(v, bool):
        return -1 if v else 0
    if isinstance(v, (int, float)):
        return v
    try:
        return float(v) if "." in str(v) or "e" in str(v).lower() else int(v)
    except ValueError:
        raise ExecuteError("ERROR 000539: Type mismatch: %r is not a number" % (v,)) from None


def as_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "True" if v else "False"
    if isinstance(v, float):
        return str(int(v)) if v == int(v) and abs(v) < 1e15 else ("%.15g" % v).upper()
    return str(v)


def _round(v, n=0):
    return round(_n(v), int(n)) if n else float(round(_n(v)))


def _mid(s, a, n=None):
    return as_text(s)[int(a) - 1:][: None if n is None else int(n)]


def _format(v, how=None):
    if how is None:
        return as_text(v)
    if re.fullmatch(r"0+", str(how)):
        return "%0*d" % (len(how), math.floor(_n(v) + 0.5))
    m = re.fullmatch(r"#?,?#*0*\.(0+)|0\.(0+)", str(how))
    if m:
        return "%.*f" % (len(m[1] or m[2]), _n(v))
    unread("the format %s" % how)


# None in, None out, as Null spreads in VBScript, except where said.
FUNCS = {
    "LEFT": lambda s, n: as_text(s)[: int(n)], "RIGHT": lambda s, n: as_text(s)[-int(n):] if int(n) else "", "MID": _mid, "LEN": lambda s: len(as_text(s)), "TRIM": lambda s: as_text(s).strip(" "),
    "LTRIM": lambda s: as_text(s).lstrip(" "), "RTRIM": lambda s: as_text(s).rstrip(" "), "UCASE": lambda s: as_text(s).upper(), "LCASE": lambda s: as_text(s).lower(),
    "REPLACE": lambda s, a, b: as_text(s).replace(as_text(a), as_text(b)), "INSTR": lambda *a: as_text(a[-2]).find(as_text(a[-1]), int(a[0]) - 1 if len(a) == 3 else 0) + 1, "CSTR": as_text,
    "CINT": lambda v: round(_n(v)), "CLNG": lambda v: round(_n(v)), "CDBL": lambda v: float(_n(v)), "INT": lambda v: math.floor(_n(v)), "FIX": lambda v: math.trunc(_n(v)), "ABS": lambda v: abs(_n(v)),
    "SQR": lambda v: math.sqrt(_n(v)), "ROUND": _round, "CHR": lambda n: chr(int(n)), "SPACE": lambda n: " " * int(n), "FORMAT": _format,
}

ARGUMENTS = {**dict.fromkeys(FUNCS, (1, 1)), "LEFT": (2, 2), "RIGHT": (2, 2), "MID": (2, 3), "REPLACE": (3, 3), "INSTR": (2, 3), "ROUND": (1, 2), "FORMAT": (1, 2)}


class _Reader:
    """Loosest to tightest: comparison, &, + -, Mod, \\, * /, minus sign, ^."""

    def __init__(self, text):
        self.t, self.i, self.fields, at = [], 0, [], 0
        text = text.strip()
        while at < len(text):
            m = _TOKEN.match(text, at)
            if not m:
                unread(text[at:at + 30])
            self.t.append((m.lastgroup, m.group(m.lastgroup)))
            at = m.end()
        self.t.append(("end", ""))

    def op(self, *ops):
        k, v = self.t[self.i]
        if k == "op" and v in ops or k == "name" and v.upper() in ops:
            self.i += 1
            return v.upper()

    def chain(self, below, table):
        left = below()
        while True:
            op = self.op(*table)
            if not op:
                return left
            left = (lambda f, a, b: lambda r: f(a(r), b(r)))(table[op], left, below())

    def compare(self):
        def pair(f):
            def test(a, b):
                if a is not None and b is not None and isinstance(a, str) != isinstance(b, str):
                    unread("text compared with a number")
                return None if a is None or b is None else f(a, b)
            return test
        return self.chain(self.join, {"=": pair(lambda a, b: a == b), "<>": pair(lambda a, b: a != b), "<": pair(lambda a, b: a < b), ">": pair(lambda a, b: a > b), "<=": pair(lambda a, b: a <= b), ">=": pair(lambda a, b: a >= b)})

    def join(self):
        return self.chain(self.sum, {"&": lambda a, b: as_text(a) + as_text(b)})

    def sum(self):
        def plus(a, b):
            if a is None or b is None:
                return None
            return a + b if isinstance(a, str) and isinstance(b, str) else _n(a) + _n(b)
        return self.chain(self.mod, {"+": plus, "-": _num(lambda a, b: a - b)})

    def mod(self):
        return self.chain(self.whole, {"MOD": _num(lambda a, b: math.fmod(round(a), round(b)))})

    def whole(self):
        return self.chain(self.product, {"\\": _num(lambda a, b: int(round(a) / round(b)))})

    def product(self):
        return self.chain(self.sign, {"*": _num(lambda a, b: a * b), "/": _num(lambda a, b: a / b)})

    def sign(self):
        if self.op("-"):
            v = self.sign()
            return lambda r: None if v(r) is None else -_n(v(r))
        return self.power()

    def power(self):
        return self.chain(self.unit, {"^": _num(lambda a, b: a ** b)})

    def unit(self):
        k, v = self.t[self.i]
        self.i += 1
        if k == "num":
            n = _n(v)
            return lambda r: n
        if k == "str":
            s = v[1:-1].replace('""', '"')
            return lambda r: s
        if k == "field":
            name = v[1:-1]
            self.fields.append(name)
            return lambda r: r(name)
        if k == "op" and v == "(":
            inner = self.compare()
            self.close()
            return inner
        if k == "name" and v.upper() == "NULL":
            return lambda r: None
        if k == "name" and self.op("("):
            f, args = FUNCS.get(v.upper()), []
            if not f:
                unread("the function " + v)
            while not self.op(")"):
                args.append(self.compare())
                if not self.op(","):
                    self.close()
                    break
            low, high = ARGUMENTS[v.upper()]
            if not low <= len(args) <= high:
                unread("%s with %d values" % (v, len(args)))
            return lambda r: (lambda got: None if got[0] is None else f(*got))([a(r) for a in args])
        unread(v or "nothing where a value belongs")

    def close(self):
        if not self.op(")"):
            raise ExecuteError("ERROR 000539: A bracket is missing in the VBScript expression")


def _num(f):
    return lambda a, b: None if a is None or b is None else f(_n(a), _n(b))


def expression(text):
    """A function from (field name to value) to the value of the expression."""
    r = _Reader(str(text))
    f = r.compare()
    if r.t[r.i][0] != "end":
        unread(r.t[r.i][1])
    return f
