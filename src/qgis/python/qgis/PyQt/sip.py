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


SIP_VERSION, SIP_VERSION_STR = 0x060F00, '6.15.0'


def ispyowned(thing):
    return True


ispycreated = ispyowned


def wrapinstance(address, kind):
    from .. import _host

    _host.absent('sip.wrapinstance', 'there are no C++ objects in a browser')


class voidptr:
    def __init__(self, *_):
        from .. import _host

        _host.absent('sip.voidptr', 'there is no shared memory with C++ in a browser')


def setapi(*_):
    pass


def transferto(*_):
    pass


transferback = transferto
