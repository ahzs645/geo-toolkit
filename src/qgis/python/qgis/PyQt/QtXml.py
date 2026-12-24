"""QDomDocument over Python's own XML parser."""
from xml.dom import minidom

from .._enums import complete
from .._host import Checked, module_getattr


class QDomNode(Checked):
    def __init__(self, node=None):
        self._n = node

    def isNull(self):
        return self._n is None

    def __bool__(self):
        return self._n is not None

    def __eq__(self, o):
        return isinstance(o, QDomNode) and self._n is o._n

    __hash__ = object.__hash__

    def nodeName(self):
        return self._n.nodeName if self._n else ''

    def nodeValue(self):
        return self._n.nodeValue or '' if self._n else ''

    def setNodeValue(self, v):
        self._n.nodeValue = v

    def toElement(self):
        return QDomElement(self._n if self._n is not None and self._n.nodeType == 1 else None)

    def toText(self):
        return QDomText(self._n if self._n is not None and self._n.nodeType in (3, 4) else None)

    def isElement(self):
        return self._n is not None and self._n.nodeType == 1

    def isText(self):
        return self._n is not None and self._n.nodeType == 3

    def parentNode(self):
        return QDomNode(self._n.parentNode if self._n else None)

    def ownerDocument(self):
        return QDomDocument._of(self._n.ownerDocument)

    def childNodes(self):
        return QDomNodeList([QDomNode(n) for n in (self._n.childNodes if self._n else [])])

    def hasChildNodes(self):
        return bool(self._n and self._n.childNodes)

    def firstChild(self):
        return QDomNode(self._n.firstChild if self._n else None)

    def lastChild(self):
        return QDomNode(self._n.lastChild if self._n else None)

    def nextSibling(self):
        return QDomNode(self._n.nextSibling if self._n else None)

    def previousSibling(self):
        return QDomNode(self._n.previousSibling if self._n else None)

    def _elements(self, nodes, name):
        return next((QDomElement(n) for n in nodes if n.nodeType == 1 and (not name or n.tagName == name)), QDomElement())

    def firstChildElement(self, name=''):
        return self._elements(self._n.childNodes if self._n else [], name)

    def lastChildElement(self, name=''):
        return self._elements(reversed(self._n.childNodes if self._n else []), name)

    def nextSiblingElement(self, name=''):
        n = self._n.nextSibling if self._n else None
        while n is not None and not (n.nodeType == 1 and (not name or n.tagName == name)):
            n = n.nextSibling
        return QDomElement(n)

    def appendChild(self, child):
        self._n.appendChild(child._n)
        return child

    def insertBefore(self, child, before):
        self._n.insertBefore(child._n, before._n)
        return child

    def insertAfter(self, child, after):
        self._n.insertBefore(child._n, after._n.nextSibling)
        return child

    def removeChild(self, child):
        self._n.removeChild(child._n)
        return child

    def replaceChild(self, new, old):
        self._n.replaceChild(new._n, old._n)
        return old

    def cloneNode(self, deep=True):
        return type(self)(self._n.cloneNode(deep))

    def namedItem(self, name):
        return next((QDomNode(n) for n in (self._n.childNodes if self._n else []) if n.nodeName == name), QDomNode())

    def clear(self):
        self._n = None

    def attributes(self):
        a = self._n.attributes if self._n and self._n.attributes else None
        return QDomNamedNodeMap([a.item(i) for i in range(a.length)] if a else [])


class QDomNodeList(list):
    def count(self):
        return len(self)

    size = length = count

    def isEmpty(self):
        return not self

    def at(self, i):
        return self[i] if 0 <= i < len(self) else QDomNode()

    item = at


class QDomNamedNodeMap(QDomNodeList):
    def __init__(self, nodes):
        super().__init__([QDomAttr(n) for n in nodes])

    def namedItem(self, name):
        return next((n for n in self if n.name() == name), QDomAttr())

    def contains(self, name):
        return any(n.name() == name for n in self)


class QDomAttr(QDomNode):
    def name(self):
        return self._n.name

    def value(self):
        return self._n.value


class QDomText(QDomNode):
    def data(self):
        return self._n.data if self._n else ''


class QDomElement(QDomNode):
    def tagName(self):
        return self._n.tagName if self._n else ''

    def setTagName(self, name):
        self._n.tagName = self._n.nodeName = name

    def attribute(self, name, default=''):
        return self._n.getAttribute(name) if self._n and self._n.hasAttribute(name) else default

    def setAttribute(self, name, value):
        self._n.setAttribute(name, str(value))

    def hasAttribute(self, name):
        return bool(self._n and self._n.hasAttribute(name))

    def removeAttribute(self, name):
        if self.hasAttribute(name):
            self._n.removeAttribute(name)

    def text(self):
        def walk(n):
            return n.data if n.nodeType in (3, 4) else ''.join(map(walk, n.childNodes))

        return walk(self._n) if self._n else ''

    def elementsByTagName(self, name):
        return QDomNodeList([QDomElement(n) for n in (self._n.getElementsByTagName(name) if self._n else [])])


class QDomDocument(QDomNode):
    def __init__(self, name=''):
        super().__init__(minidom.Document())

    @staticmethod
    def _of(doc):
        d = QDomDocument()
        d._n = doc
        return d

    def setContent(self, data, *_):
        try:
            self._n = minidom.parseString(data.encode() if isinstance(data, str) else bytes(
                data.readAll() if hasattr(data, 'readAll') else data))
            return True, '', 0, 0
        except Exception as e:
            return False, str(e), getattr(e, 'lineno', 0), getattr(e, 'offset', 0)

    def toString(self, indent=1):
        if indent < 0:
            return self._n.toxml()
        for node in self._n.getElementsByTagName('*'):
            for n in list(node.childNodes):
                if n.nodeType == 3 and not n.data.strip() and len(node.childNodes) > 1:
                    node.removeChild(n)
        return self._n.toprettyxml(indent=' ' * indent)

    def toByteArray(self, indent=1):
        from .QtCore import QByteArray

        return QByteArray(self.toString(indent).encode())

    def documentElement(self):
        return QDomElement(self._n.documentElement)

    def createElement(self, name):
        return QDomElement(self._n.createElement(name))

    def createTextNode(self, text):
        return QDomText(self._n.createTextNode(text))

    def createCDATASection(self, text):
        return QDomText(self._n.createCDATASection(text))

    def createComment(self, text):
        return QDomNode(self._n.createComment(text))

    def createProcessingInstruction(self, target, data):
        return QDomNode(self._n.createProcessingInstruction(target, data))

    def elementsByTagName(self, name):
        return QDomNodeList([QDomElement(n) for n in self._n.getElementsByTagName(name)])

    def importNode(self, node, deep):
        return QDomNode(self._n.importNode(node._n, deep))


__getattr__ = module_getattr(__name__)

complete(globals())
