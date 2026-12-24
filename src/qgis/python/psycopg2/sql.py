"""Pieces of SQL put together safely."""
import string


class Composable:
    def __init__(self, wrapped):
        self._wrapped = wrapped

    def __add__(self, other):
        return Composed([*(self._wrapped if isinstance(self, Composed) else [self]), *(other._wrapped if isinstance(other, Composed) else [other])])

    def __eq__(self, other):
        return type(self) is type(other) and self._wrapped == other._wrapped

    def __repr__(self):
        return f'{type(self).__name__}({self._wrapped!r})'

    def as_string(self, context=None):
        return str(self._wrapped)


class Composed(Composable):
    def __init__(self, parts):
        super().__init__(list(parts))

    def __iter__(self):
        return iter(self._wrapped)

    def join(self, between):
        return (SQL(between) if isinstance(between, str) else between).join(self._wrapped)

    def as_string(self, context=None):
        return ''.join(p.as_string(context) for p in self._wrapped)


class SQL(Composable):
    string = property(lambda self: self._wrapped)

    def format(self, *args, **kw):  # noqa: A003
        out, n = [], 0
        for text, name, _, _ in string.Formatter().parse(self._wrapped):
            if text:
                out.append(SQL(text))
            if name is not None:
                if name == '':
                    name, n = n, n + 1
                out.append(kw[name] if isinstance(name, str) and not name.isdigit() else args[int(name)])
        return Composed(out)

    def join(self, parts):
        out = []
        for i, p in enumerate(parts):
            out += [self, p] if i else [p]
        return Composed(out)


class Identifier(Composable):
    def __init__(self, *names):
        super().__init__(names)

    strings = property(lambda self: self._wrapped)

    def as_string(self, context=None):
        return '.'.join('"' + n.replace('"', '""') + '"' for n in self._wrapped)


class Literal(Composable):
    wrapped = property(lambda self: self._wrapped)

    def as_string(self, context=None):
        v = self._wrapped
        return 'NULL' if v is None else str(v).lower() if isinstance(v, bool) else str(v) if isinstance(v, (int, float)) else "'" + str(v).replace("'", "''") + "'"


class Placeholder(Composable):
    def __init__(self, name=None):
        super().__init__(name)

    def as_string(self, context=None):
        return f'%({self._wrapped})s' if self._wrapped else '%s'


NULL, DEFAULT = SQL('NULL'), SQL('DEFAULT')
