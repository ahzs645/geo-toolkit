from . import DatabaseError


def __getattr__(name):
    if name.startswith('_') or not name[0].isupper():
        raise AttributeError(name)
    kind = globals()[name] = type(name, (DatabaseError,), {})
    return kind


def lookup(code):
    return DatabaseError
