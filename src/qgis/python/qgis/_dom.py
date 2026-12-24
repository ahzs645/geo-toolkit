"""Page elements for the widgets. Without a page, plain objects with the same few methods stand in for them."""
from . import _host


class _Style:
    def __setattr__(self, name, value):
        self.__dict__[name] = value

    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        return ''

    def setProperty(self, name, value):
        self.__dict__[name] = value


class _Element:
    """Enough of a DOM element to build and read a form in ordinary Python."""

    def __init__(self, tag):
        self.__dict__.update(tagName=tag.upper(), childNodes=[], style=_Style(), parentNode=None, listeners={}, attrs={},
                             className='', textContent='', value='', checked=False, disabled=False, hidden=False,
                             clientWidth=300, clientHeight=150, selectedIndex=-1, scrollTop=0, scrollHeight=0)

    def __setattr__(self, name, value):
        self.__dict__[name] = value
        if name == 'textContent':
            self.childNodes.clear()

    def prepend(self, node):
        self.append(node)
        self.childNodes.insert(0, self.childNodes.pop())

    def append(self, *nodes):
        for n in nodes:
            n.remove()
            self.childNodes.append(n)
            n.parentNode = self

    appendChild = append

    def insertBefore(self, node, before):
        node.remove()
        self.childNodes.insert(self.childNodes.index(before) if before in self.childNodes else len(self.childNodes), node)
        node.parentNode = self

    def remove(self):
        if self.parentNode is not None:
            self.parentNode.childNodes.remove(self)
            self.parentNode = None

    def replaceChildren(self, *nodes):
        for n in list(self.childNodes):
            n.remove()
        self.append(*nodes)

    def setAttribute(self, name, value):
        self.attrs[name] = str(value)

    def getAttribute(self, name):
        return self.attrs.get(name)

    def removeAttribute(self, name):
        self.attrs.pop(name, None)

    def focus(self, *_):
        pass

    blur = select = scrollIntoView = click = focus


def real():
    return _host.bridge is not None and bool(getattr(_host.bridge, 'document', None))


def make(tag, cls='', text=None, **attrs):
    el = _host.bridge.document.createElement(tag) if real() else _Element(tag)
    if cls:
        el.className = cls
    if text is not None:
        el.textContent = text
    for k, v in attrs.items():
        el.setAttribute(k.rstrip('_').replace('_', '-'), v)
    return el


def rich(el, text):
    """Qt's rich text: the page cleans the HTML and keeps only text formatting and links."""
    text = '' if text is None else str(text)
    if real():
        _host.bridge.richText(el, text)
    else:
        el.textContent = text


def listen(el, kind, fn=None, first=None):
    """Runs `fn(event)` in Python; an error in it is reported and doesn't stop the page.

    `fn` can open dialogs and wait, and starts when the browser is already done with the event. `first(event)` runs at once: to stop
    what the browser would do, or to read what it takes back afterwards. When it returns True, `fn` is left out.
    """

    def safe(call):
        def run(event=None):
            try:
                return call(event)
            except Exception:
                _host.report()

        return run

    if real():
        from pyodide.ffi import create_proxy

        _host.bridge.listen(el, kind, fn and create_proxy(safe(fn)), first and create_proxy(safe(first)))
    else:
        el.listeners.setdefault(kind, []).append(lambda e=None: first and safe(first)(e) is True or fn and safe(fn)(e))


def stop(event):
    if event:
        event.stopPropagation()


def prevent(event):
    if event:
        event.preventDefault()


def fire(el, kind, event=None):
    """For tests without a page: what a person's click or typing would send."""
    for run in list(el.listeners.get(kind, [])):
        run(event)


def style(el, **props):
    for k, v in props.items():
        el.style.setProperty(k.replace('_', '-'), v) if real() else setattr(el.style, k, v)
