"""The one door between the QGIS stand-in and the page around it.

`bridge` is set by the page (see `QgisBridge` in runtime.ts). Without one, timers and dialogs run from a plain queue
(`pump`), so the same code can be tested in ordinary Python.
"""
import heapq
import itertools
import sys
import time
import traceback

bridge = None
missing = {}  # the calls plugins asked for that aren't here: name -> how often
errors = []  # what slots and events raised, oldest first


class NotInBrowser(AttributeError):
    """A QGIS or Qt call this layer doesn't have. An AttributeError, so `hasattr` answers False for it."""


def absent(name, why=''):
    if name.endswith('.then'):  # JavaScript asking whether an object is a promise
        raise AttributeError(name)
    missing[name] = missing.get(name, 0) + 1
    raise NotInBrowser(f'{name} is not available in the browser yet' + (f': {why}' if why else ''))


class _AbsentMeta(type):
    def __getattr__(cls, name):
        if name.startswith('__'):
            raise AttributeError(name)
        return placeholder(f'{cls._name}.{name}')

    def __call__(cls, *args, **kwargs):
        if cls.__dict__.get('_name'):
            absent(cls._name)
        absent(f'{cls._name} (base of {cls.__name__})')

    def __or__(cls, other):
        return cls

    __ror__ = __and__ = __rand__ = __or__


_placeholders = {}


def placeholder(name):
    """Stands for a class or constant that isn't here: it can be imported and named, and fails when it is used."""
    if name not in _placeholders:
        _placeholders[name] = _AbsentMeta(name.split('.')[-1], (), {'_name': name})
    return _placeholders[name]


def _known():
    """The names QGIS 3.44 and 4.4 and their Qt have, module by module. Others don't exist there either, so asking for one
    fails the way it does on the desktop: plugins tell QGIS and Qt versions apart by that."""
    import os

    with open(os.path.join(os.path.dirname(__file__), '_names.txt'), encoding='utf-8') as f:
        return {line.split(' ', 1)[0]: set(line.split()[1:]) for line in f}


_names = _known()


def module_getattr(module, prefixes=('Q',)):
    names = _names.get(module)

    def __getattr__(name):
        if name.startswith(prefixes) and not name.startswith('__') and (names is None or name in names):
            return placeholder(f'{module}.{name}')
        raise AttributeError(f'module {module!r} has no attribute {name!r}')

    return __getattr__


class Checked:
    """Base of the classes here: an unknown method says which QGIS call is missing."""

    def __getattr__(self, name):
        if name.startswith('_'):
            raise AttributeError(name)
        for cls in type(self).__mro__:
            if cls.__module__.startswith('qgis') and cls.__name__[0] == 'Q':
                absent(f'{cls.__name__}.{name}')
        raise AttributeError(name)


def report(exc=None):
    """An error in a slot or event: it goes to the page (or stderr) and the program goes on, as in QGIS."""
    exc = exc or sys.exc_info()[1]
    text = ''.join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    errors.append(text)
    if bridge is not None and getattr(bridge, 'error', None):
        bridge.error(str(exc) or type(exc).__name__, text)
    else:
        sys.stderr.write(text)


# Timers and waiting

_queue, _ids, _cancelled = [], itertools.count(1), set()


def later(ms, fn):
    if bridge is not None:
        from pyodide.ffi import create_proxy

        holder = {}

        def run():
            try:
                fn()
            except Exception:
                report()
            finally:
                holder.pop('proxy').destroy()

        holder['proxy'] = create_proxy(run)
        return bridge.later(int(ms), holder['proxy'])
    n = next(_ids)
    heapq.heappush(_queue, (time.monotonic() + ms / 1000, n, fn))
    return n


def cancel(handle):
    if bridge is not None:
        bridge.cancel(handle)
    else:
        _cancelled.add(handle)


def pump(until=None, limit=60):
    """Runs queued timers (without a page): all that are due, or until `until()` is true."""
    stop = time.monotonic() + limit
    while time.monotonic() < stop:
        if until is not None and until():
            return True
        if not _queue:
            return until is None
        due, n, fn = _queue[0]
        wait = due - time.monotonic()
        if wait > 0:
            if until is None and wait > 0.05:
                return True
            time.sleep(min(wait, 0.05))
            continue
        heapq.heappop(_queue)
        if n in _cancelled:
            _cancelled.discard(n)
            continue
        try:
            fn()
        except Exception:
            report()
    return False


class Gate:
    """Holds a Python call until something else in the page opens it: how `dialog.exec()` waits for an answer."""

    def __init__(self):
        self.value, self.is_open = None, False
        self._js = bridge.gate() if bridge is not None else None

    def open(self, value=None):
        if not self.is_open:
            self.value, self.is_open = value, True
            if self._js:
                self._js.open()

    def wait(self):
        if self._js:
            wait_for(self._js.promise)
        elif not pump(lambda: self.is_open):
            raise RuntimeError('Nothing can open this dialog: no page and no queued events')
        return self.value


def wait_for(promise):
    from pyodide.ffi import can_run_sync, run_sync

    if not can_run_sync():
        absent('Waiting inside a call', 'this browser lacks WebAssembly stack switching (JSPI)')
    return run_sync(promise)


_last_breath = 0


def breathe():
    """`processEvents`: lets the page draw and answer clicks, at most every 40 ms."""
    global _last_breath
    if bridge is None:
        pump()
    elif time.monotonic() - _last_breath > 0.04:
        from pyodide.ffi import can_run_sync

        if can_run_sync():
            wait_for(bridge.breathe())
        _last_breath = time.monotonic()
