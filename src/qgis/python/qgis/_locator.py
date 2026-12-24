"""The search box for the search sources plugins add. It comes into the status bar with the first of them."""
from .core import QgsLocator, QgsLocatorContext
from .PyQt.QtCore import Qt, QTimer
from .PyQt.QtWidgets import QAction, QLineEdit, QListWidget, QListWidgetItem


class Search:
    def __init__(self, iface):
        self.iface, self.locator, self.results = iface, QgsLocator(), []
        self.box, self.list = QLineEdit(), QListWidget(iface.mainWindow())
        self.box.setPlaceholderText('Type to locate (Ctrl+K)')
        self.box.setClearButtonEnabled(True)
        self.box.setMinimumWidth(220)
        self.wait = QTimer()
        self.wait.setSingleShot(True)
        self.wait.timeout.connect(self.again)
        self.box.textChanged.connect(lambda *_: self.wait.start(200))
        self.box.returnPressed.connect(lambda: self.open(self.list.currentItem() or self.list.item(0)))
        self.locator.foundResult.connect(self.found)
        self.list.setWindowTitle('Results')
        self.list.setWindowFlags(Qt.WindowType.Popup)
        self.list.itemActivated.connect(self.open)
        self.list.itemClicked.connect(self.open)
        iface.statusBarIface().addPermanentWidget(self.box)
        self.key = QAction('Locate', iface.mainWindow())
        self.key.setShortcut('Ctrl+K')
        self.key.triggered.connect(lambda *_: self.box.setFocus())
        iface.mainWindow().addAction(self.key)

    def ask(self, text):
        self.box.setText(text)
        self.box.setFocus()

    def again(self):
        self.results = []
        self.list.clear()
        self.list.hide()
        if self.box.text().strip():
            c, canvas = QgsLocatorContext(), self.iface.mapCanvas()
            c.targetExtent, c.targetExtentCrs = canvas.extent(), canvas.mapSettings().destinationCrs()
            self.locator.fetchResults(self.box.text(), c)
        else:
            self.locator.cancel()

    def found(self, r):
        rank = (int(r.filter.priority()), r.filter.displayName(), -r.score)
        at = next((i for i, (k, _) in enumerate(self.results) if k > rank), len(self.results))
        self.results.insert(at, (rank, r))
        item = QListWidgetItem(r.displayString + (f'  ({r.description})' if r.description else ''))
        item.setIcon(r.icon)
        item.setToolTip(r.filter.displayName())
        self.list.insertItem(at, item)
        if not self.list.isVisible():
            w = self.iface.mainWindow()
            self.list.resize(380, 240)
            self.list.move(max(0, w.width() - 390), max(0, w.height() - 270))
            self.list.show()

    def open(self, item):
        i = self.list.row(item) if item is not None else -1
        if 0 <= i < len(self.results):
            r = self.results[i][1]
            self.box.clear()
            self.list.hide()
            r.filter.triggerResult(r)
