"""The where clauses of file geodatabases, read into a function on a row."""
import datetime
import re

_TOKEN = re.compile(r"""\s*(?:(?P<num>\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|(?P<str>N?'(?:[^']|'')*')|(?P<name>"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w.$]*)|(?P<op><>|!=|>=|<=|\|\||[=<>(),+\-*/]))""")
_WORDS = {"AND", "OR", "NOT", "IN", "LIKE", "IS", "NULL", "BETWEEN"}
_FUNCS = {
    "UPPER": lambda v: None if v is None else str(v).upper(), "LOWER": lambda v: None if v is None else str(v).lower(),
    "TRIM": lambda v: None if v is None else str(v).strip(), "CHAR_LENGTH": lambda v: None if v is None else len(str(v)),
    "ABS": lambda v: None if v is None else abs(v), "ROUND": lambda v, n=0: None if v is None else round(v, int(n)),
    "SUBSTRING": lambda v, a, n=None: None if v is None else str(v)[int(a) - 1:][: None if n is None else int(n)],
}


def _tokens(text):
    at, out = 0, []
    text = text.rstrip()
    while at < len(text):
        m = _TOKEN.match(text, at)
        if not m:
            raise ValueError("Cannot read this query at: " + text[at:at + 30])
        at, kind, value = m.end(), m.lastgroup, m.group(m.lastgroup)
        if kind == "num":
            out.append(("value", float(value) if re.search(r"[.eE]", value) else int(value)))
        elif kind == "str":
            out.append(("value", value[value.index("'") + 1:-1].replace("''", "'")))
        elif kind == "name" and value.upper() in _WORDS:
            out.append(("word", value.upper()))
        elif kind == "name":
            out.append(("name", value.strip('"[]')))
        else:
            out.append(("op", value))
    return out + [("end", None)]


def written(text):
    """A date as text has it, by ISO 8601. Open data services also write a day with the Z of a time: 2019-05-01Z."""
    return datetime.datetime.fromisoformat(re.sub(r"(?i)^(\d{4}-\d\d-\d\d)z$", r"\1", str(text).strip())).replace(tzinfo=None)


def _date(v):
    if isinstance(v, datetime.date):
        v = v if isinstance(v, datetime.datetime) else datetime.datetime(v.year, v.month, v.day)
        return v.replace(tzinfo=None)
    try:
        return written(v)
    except ValueError:
        raise ValueError("Cannot compare %s with a date" % v) from None


def _pair(a, b):
    """Numbers against text compare as numbers when they can, as the geodatabase does, and text against a date as a date."""
    if isinstance(a, datetime.date) or isinstance(b, datetime.date):
        return _date(a), _date(b)
    if isinstance(a, str) != isinstance(b, str):
        try:
            return float(a), float(b)
        except (TypeError, ValueError):
            return str(a), str(b)
    return a, b


_COMPARE = {
    "=": lambda a, b: a == b, "<>": lambda a, b: a != b, "!=": lambda a, b: a != b,
    ">": lambda a, b: a > b, "<": lambda a, b: a < b, ">=": lambda a, b: a >= b, "<=": lambda a, b: a <= b,
}


class _Reader:
    def __init__(self, text):
        self.t, self.i = _tokens(text), 0

    def take(self, kind, *values):
        k, v = self.t[self.i]
        if k == kind and (not values or v in values):
            self.i += 1
            return True, v
        return False, None

    def need(self, kind, value):
        if not self.take(kind, value)[0]:
            raise ValueError("Expected %s in the query" % value)

    def either(self):
        parts = [self.both()]
        while self.take("word", "OR")[0]:
            parts.append(self.both())
        return parts[0] if len(parts) == 1 else lambda r: _any(p(r) for p in parts)

    def both(self):
        parts = [self.no()]
        while self.take("word", "AND")[0]:
            parts.append(self.no())
        return parts[0] if len(parts) == 1 else lambda r: _all(p(r) for p in parts)

    def no(self):
        if self.take("word", "NOT")[0]:
            inner = self.no()
            return lambda r: _not(inner(r))
        return self.test()

    def test(self):
        start = self.i
        if self.take("op", "(")[0]:
            try:
                inner = self.either()
                self.need("op", ")")
                if self.t[self.i][0] in ("end", "word") or self.t[self.i] == ("op", ")"):
                    return inner
            except ValueError:
                pass
            self.i = start
        left = self.sum()
        flip = self.take("word", "NOT")[0]
        turn = (lambda f: lambda r: _not(f(r))) if flip else (lambda f: f)
        ok, op = self.take("op", *_COMPARE)
        if ok:
            right, f = self.sum(), _COMPARE[op]
            def compare(r):
                a, b = left(r), right(r)
                return None if a is None or b is None else f(*_pair(a, b))
            return compare
        if self.take("word", "IS")[0]:
            no = self.take("word", "NOT")[0]
            self.need("word", "NULL")
            return lambda r: (left(r) is None) != no
        if self.take("word", "IN")[0]:
            self.need("op", "(")
            start, options = self.i, [self.sum()]
            while self.take("op", ",")[0]:
                options.append(self.sum())
            # Scripts write lists of thousands of values, one for every feature. Those of one kind are looked up at once.
            listed = {o(None) for o in options} if all(k == "value" for k, _ in self.t[start:self.i:2]) and len(options) * 2 - 1 == self.i - start else ()
            kind = str if all(isinstance(v, str) for v in listed) else (int, float) if not any(isinstance(v, str) for v in listed) else ()
            self.need("op", ")")
            def among(r):
                a = left(r)
                if a is None:
                    return None
                return a in listed if listed and isinstance(a, kind) else any(x == y for x, y in (_pair(a, o(r)) for o in options))
            return turn(among)
        if self.take("word", "LIKE")[0]:
            pattern = self.sum()
            def like(r):
                a, p = left(r), pattern(r)
                if a is None or p is None:
                    return None
                return bool(re.fullmatch("".join(".*" if c == "%" else "." if c == "_" else re.escape(c) for c in p), str(a), re.S))
            return turn(like)
        if self.take("word", "BETWEEN")[0]:
            low = self.sum()
            self.need("word", "AND")
            high = self.sum()
            def between(r):
                v = left(r)
                return None if v is None else _pair(v, low(r))[0] >= _pair(v, low(r))[1] and _pair(v, high(r))[0] <= _pair(v, high(r))[1]
            return turn(between)
        if self.i > start and self.t[self.i][0] in ("end", "word"):
            return left
        raise ValueError("Cannot read this query")

    def sum(self):
        left = self.product()
        while True:
            ok, op = self.take("op", "+", "-", "||")
            if not ok:
                return left
            left = _math(op, left, self.product())

    def product(self):
        left = self.unit()
        while True:
            ok, op = self.take("op", "*", "/")
            if not ok:
                return left
            left = _math(op, left, self.unit())

    def unit(self):
        if self.take("op", "-")[0]:
            inner = self.unit()
            return lambda r: None if inner(r) is None else -inner(r)
        ok, v = self.take("value")
        if ok:
            return lambda r: v
        if self.take("word", "NULL")[0]:
            return lambda r: None
        if self.take("op", "(")[0]:
            inner = self.sum()
            self.need("op", ")")
            return inner
        ok, name = self.take("name")
        if not ok:
            raise ValueError("Cannot read this query")
        if name.upper() in ("DATE", "TIMESTAMP") and self.t[self.i][0] == "value" and isinstance(self.t[self.i][1], str):
            when = _date(self.take("value")[1])
            return lambda r: when
        if self.take("op", "(")[0]:
            args = [self.sum()]
            while self.take("op", ",")[0]:
                args.append(self.sum())
            self.need("op", ")")
            f = _FUNCS.get(name.upper())
            if not f:
                raise ValueError("The query uses %s, which is not supported here" % name)
            return lambda r: f(*[a(r) for a in args])
        return lambda r: r(name)


def _math(op, a, b):
    f = {"+": lambda x, y: x + y, "-": lambda x, y: x - y, "*": lambda x, y: x * y, "/": lambda x, y: x / y if y else None, "||": lambda x, y: str(x) + str(y)}[op]
    return lambda r: None if a(r) is None or b(r) is None else f(a(r), b(r))


def _any(values):
    values = list(values)
    return True if any(values) else None if None in values else False


def _all(values):
    values = list(values)
    return False if any(v is False for v in values) else None if None in values else all(values)


def _not(v):
    return None if v is None else not v


def where(text):
    """A test on a row, given as a function from field name to value. Unknown (NULL) counts as no."""
    if not text or not str(text).strip():
        return lambda row: True
    reader = _Reader(str(text))
    test = reader.either()
    if reader.t[reader.i][0] != "end":
        raise ValueError("Cannot read this query after: " + str(reader.t[reader.i][1]))
    return lambda row: test(row) is True
