"""PyQt's low-level helpers."""


def isdeleted(thing):
    return bool(getattr(thing, '_gone', False))


def delete(thing):
    if hasattr(thing, '_destroy'):
        thing._destroy()


def cast(thing, kind):
    return thing


def unwrapinstance(thing):
    return id(thing)


def setapi(*_):
    pass


def transferto(*_):
    pass


transferback = transferto
