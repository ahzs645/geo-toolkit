"""`iface`: the QGIS window as plugins see it. The page decides where its menu bar, toolbars, messages and docks go."""
from . import _dom, _host
from .PyQt.QtCore import QObject, QSize, pyqtSignal
from .PyQt.QtWidgets import QAction, QActionGroup, QMainWindow, QMenu, QToolBar


class QgisApp(QMainWindow):
    """The main window; plugins listen to it for what `iface` also tells."""

    initializationCompleted, projectRead, newProject = pyqtSignal(), pyqtSignal(), pyqtSignal()
    currentThemeChanged, layerSavedAs = pyqtSignal(str), pyqtSignal(object, str)

    def getDatabaseMenu(self, name):
        from .utils import iface

        menu = iface.databaseMenu()
        return next((a.menu() for a in menu.actions() if a.menu() is not None and a.text() == name), None) or menu.addMenu(name)


class QgisInterface(QObject):
    currentLayerChanged = pyqtSignal(object)
    currentThemeChanged = pyqtSignal(str)
    initializationCompleted = pyqtSignal()
    projectRead = pyqtSignal()
    newProjectCreated = pyqtSignal()
    layerSavedAs = pyqtSignal(object, str)
    layoutDesignerOpened = pyqtSignal(object)
    layoutDesignerWillBeClosed = pyqtSignal(object)
    layoutDesignerClosed = pyqtSignal()

    def __init__(self):
        super().__init__(None)
        from .core import QgsLayerTreeModel, QgsProject
        from .gui import QgsLayerTreeMapCanvasBridge, QgsLayerTreeView, QgsMapCanvas, QgsMapToolPan, QgsMessageBar, QgsStatusBar

        w = self._window = QgisApp()
        w.setObjectName('QgisApp')
        for mine, its in (('initializationCompleted', w.initializationCompleted), ('projectRead', w.projectRead), ('newProjectCreated', w.newProject)):
            getattr(self, mine).connect(its.emit)
        w.setWindowTitle('QGIS')
        w._in_layout = w._shown_once = True
        self._canvas = QgsMapCanvas(main=True)
        self._canvas._in_layout = self._canvas._shown_once = True
        QObject.setParent(self._canvas, w)
        self._messages, self._status = QgsMessageBar(), QgsStatusBar()
        for x in (self._messages, self._status):
            x._in_layout = x._shown_once = True
            QObject.setParent(x, w)
        self._tree = QgsLayerTreeView()
        self._tree._in_layout = self._tree._shown_once = True
        self._tree.currentLayerChanged.connect(self._chosen)
        self._menus, self._bars, self._actions, self._pages = {}, {}, {}, []
        for name, title in (('project', 'Project'), ('edit', 'Edit'), ('view', 'View'), ('layer', 'Layer'), ('settings', 'Settings'),
                            ('plugin', 'Plugins'), ('vector', 'Vector'), ('raster', 'Raster'), ('database', 'Database'), ('web', 'Web'),
                            ('processing', 'Processing'), ('help', 'Help')):
            m = self._menus[name] = QMenu(title, w)
            m.setObjectName(f'm{title}Menu')
        self._listed = set()
        self._bridge = QgsLayerTreeMapCanvasBridge(QgsProject.instance().layerTreeRoot(), self._canvas)
        self._pan = QgsMapToolPan(self._canvas)
        self._plugins = self._bar('Plugins', 'mPluginToolBar')
        QgsProject.instance().layersRemoved.connect(self._gone_layers)
        _ = QgsLayerTreeModel
        if _dom.real():
            place = getattr(_host.bridge, 'place', None)
            if place:
                place('window', w.el)
                place('messages', self._messages.el)
                place('status', self._status.el)

    # The window

    def mainWindow(self):
        return self._window

    def mapCanvas(self):
        return self._canvas

    def mapCanvases(self):
        return [self._canvas]

    def messageBar(self):
        return self._messages

    def statusBarIface(self):
        return self._status

    def layerTreeView(self):
        return self._tree

    def layerTreeCanvasBridge(self):
        return self._bridge

    def _bar(self, title, name=''):
        if title not in self._bars:
            b = self._bars[title] = self._window.addToolBar(title)
            b.setObjectName(name or title)
        return self._bars[title]

    def addToolBar(self, bar, *_):
        if isinstance(bar, QToolBar):
            self._window.addToolBar(bar)
            return bar
        return self._window.addToolBar(bar)

    def _menu(self, kind):
        """A menu of the menu bar, put there the first time something is added to it."""
        m = self._menus[kind]
        if kind not in self._listed:
            self._listed.add(kind)
            kinds = list(self._menus)
            after = next((self._menus[k] for k in kinds[kinds.index(kind) + 1:] if k in self._listed), None)
            self._window.menuBar().insertMenu(after.menuAction() if after is not None else None, m)
        return m

    def _add(self, kind, name, action):
        up, name = self._menu(kind), name.strip()
        if name:
            m = next((a.menu() for a in up.actions() if a.menu() is not None and a.menu().title().replace('&', '') == name.replace('&', '')), None)
            up = m or up.addMenu(name)
        up.addAction(action)

    def _drop(self, kind, name, action):
        up, name = self._menus[kind], name.strip().replace('&', '')
        for a in list(up.actions()):
            m = a.menu()
            if m is not None and m.title().replace('&', '') == name:
                m.removeAction(action)
                if not m.actions():
                    up.removeAction(a)
            elif a is action:
                up.removeAction(a)

    def addDockWidget(self, area, dock):
        self._window.addDockWidget(area, dock)

    def addTabifiedDockWidget(self, area, dock, *_):
        self._window.addDockWidget(area, dock)

    def removeDockWidget(self, dock):
        self._window.removeDockWidget(dock)

    def iconSize(self, *_):
        return QSize(24, 24)

    def buttonStyleMenu(self, *_):
        pass

    def initializationCompletedOnce(self):
        self.initializationCompleted.emit()

    # Layers

    def _chosen(self, layer):
        self._canvas.setCurrentLayer(layer)
        self.currentLayerChanged.emit(layer)

    def _gone_layers(self, ids):
        a = self.activeLayer()
        if a is not None and a.id() in ids:
            self._tree._picked(None)

    def activeLayer(self):
        return self._tree.currentLayer()

    def setActiveLayer(self, layer):
        self._tree.setCurrentLayer(layer)
        return True

    def editableLayers(self, *_):
        from .core import QgsProject, QgsVectorLayer

        return [x for x in QgsProject.instance().layers() if isinstance(x, QgsVectorLayer) and x.isEditable()]

    def _load(self, layer, what):
        from .core import QgsProject

        if not layer.isValid():
            self._messages.pushCritical('Layer is not valid', f'{what} could not be loaded: {layer.source()}')
            return None
        QgsProject.instance().addMapLayer(layer)
        self.setActiveLayer(layer)
        return layer

    def addVectorLayer(self, source, name, provider='ogr'):
        from .core import QgsVectorLayer

        return self._load(QgsVectorLayer(source, name or source, provider), 'Vector layer')

    def addRasterLayer(self, source, name='', provider='gdal', *_):
        from .core import QgsRasterLayer

        return self._load(QgsRasterLayer(source, name or source, provider), 'Raster layer')

    def zoomToActiveLayer(self):
        x = self.activeLayer()
        if x is not None:
            self._canvas._go_box(self._canvas._map_box(x, x.extent()))

    def zoomFull(self):
        self._canvas.zoomToFullExtent()

    def zoomToPrevious(self):
        self._canvas.zoomToPreviousExtent()

    def zoomToNext(self):
        self._canvas.zoomToNextExtent()

    def showAttributeTable(self, layer, filterExpression=''):
        show = getattr(_host.bridge, 'showTable', None) if _host.bridge is not None else None
        if show:
            show(layer.id(), filterExpression)
            return None
        return _host.absent('iface.showAttributeTable', 'no table window is connected')

    def showLayerProperties(self, layer, *_):
        show = getattr(_host.bridge, 'showProperties', None) if _host.bridge is not None else None
        return show(layer.id()) if show else _host.absent('iface.showLayerProperties', 'no properties window is connected')

    def openFeatureForm(self, layer, f, updateFeatureOnly=False, showModal=True, *_):
        from .gui import QgsAttributeDialog

        d = QgsAttributeDialog(layer, f)
        if showModal:
            return bool(d.exec())
        d.show()
        return True

    def getFeatureForm(self, layer, f):
        from .gui import QgsAttributeDialog

        return QgsAttributeDialog(layer, f)

    def vectorLayerTools(self):
        return _host.absent('iface.vectorLayerTools')

    def newProject(self, *_):
        from .core import QgsProject

        QgsProject.instance().clear()
        self.newProjectCreated.emit()
        return True

    # Settings pages

    def registerOptionsWidgetFactory(self, f):
        self._pages.append(f)

    def unregisterOptionsWidgetFactory(self, f):
        if f in self._pages:
            self._pages.remove(f)

    def showOptionsDialog(self, parent=None, currentPage='', *_):
        """The settings pages plugins registered, in one window."""
        from .PyQt.QtWidgets import QDialog, QDialogButtonBox, QTabWidget, QVBoxLayout

        d = QDialog(parent)
        d.setWindowTitle('Options')
        d.resize(640, 480)
        lay, tabs, pages = QVBoxLayout(d), QTabWidget(), []
        for f in self._pages:
            w = f.createWidget(tabs)
            if w is not None:
                pages.append(w)
                tabs.addTab(w, f.title())
                if currentPage and w.objectName() == currentPage:
                    tabs.setCurrentWidget(w)
        lay.addWidget(tabs, 1)
        b = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        b.accepted.connect(lambda: ([p.apply() for p in pages], d.accept()))
        b.rejected.connect(lambda: ([p.cancel() for p in pages if hasattr(p, 'cancel')], d.reject()))
        lay.addWidget(b)
        d.show()

    # Hooks that have no counterpart on the page are kept and never called

    def _kept(self, *_):
        return True

    registerCustomDropHandler = unregisterCustomDropHandler = _kept
    registerMapLayerConfigWidgetFactory = unregisterMapLayerConfigWidgetFactory = registerMapToolHandler = unregisterMapToolHandler = _kept
    registerDevToolWidgetFactory = unregisterDevToolWidgetFactory = registerApplicationExitBlocker = unregisterApplicationExitBlocker = _kept
    registerCustomLayoutDropHandler = unregisterCustomLayoutDropHandler = registerProjectPropertiesWidgetFactory = _kept
    unregisterProjectPropertiesWidgetFactory = addCustomActionForLayerType = addCustomActionForLayer = removeCustomActionForLayerType = _kept
    reloadConnections = updateRecentProjects = _kept

    def registerMainWindowAction(self, action, shortcut=''):
        action.setShortcut(shortcut) if shortcut else None
        self._window.addAction(action)
        return True

    def unregisterMainWindowAction(self, action):
        self._window.removeAction(action)
        return True

    def openMessageLog(self, *_):
        show = getattr(_host.bridge, 'showLog', None) if _host.bridge is not None else None
        if show:
            show()

    def cadDockWidget(self):
        return None

    def userProfileManager(self):
        return None

    def registerLocatorFilter(self, f):
        from ._locator import Search

        self.__dict__.setdefault('_search', None)
        self._search = self._search or Search(self)
        self._search.locator.registerFilter(f)

    def deregisterLocatorFilter(self, f):
        if self.__dict__.get('_search'):
            self._search.locator.deregisterFilter(f)

    def locatorSearch(self, text):
        if self.__dict__.get('_search'):
            self._search.ask(text)

    def invalidateLocatorResults(self):
        if self.__dict__.get('_search'):
            self._search.again()

    def insertAddLayerAction(self, action):
        self._menu('layer').addAction(action)

    def removeAddLayerAction(self, action):
        self._menus['layer'].removeAction(action)

    def pluginHelpMenu(self):
        return self._menu('help')

    def firstRightStandardMenu(self):
        return self._menu('help')

    def addWindow(self, action):
        self._menu('view').addAction(action)

    def removeWindow(self, action):
        self._menus['view'].removeAction(action)

    def _action(self, name):
        """QGIS's own commands, for plugins that trigger or restyle them: the ones with a counterpart work."""
        c = self._canvas
        if name not in self._actions:
            does = {'actionPan': lambda *_: c.setMapTool(self._pan), 'actionZoomIn': lambda *_: self._zoom(False),
                    'actionZoomOut': lambda *_: self._zoom(True), 'actionZoomFullExtent': lambda *_: c.zoomToFullExtent(),
                    'actionZoomToLayer': lambda *_: self.zoomToActiveLayer(), 'actionZoomToLayers': lambda *_: self.zoomToActiveLayer(),
                    'actionZoomToSelected': lambda *_: c.zoomToSelected(), 'actionZoomLast': lambda *_: c.zoomToPreviousExtent(),
                    'actionZoomNext': lambda *_: c.zoomToNextExtent(), 'actionDraw': lambda *_: c.refresh(),
                    'actionNewProject': lambda *_: self.newProject(), 'actionToggleEditing': lambda *_: self._toggle_edit()}.get(name)
            a = self._actions[name] = QAction(name[6:], self._window)
            a.setObjectName('m' + name[0].upper() + name[1:])
            if name in _TOOLS:
                a.setCheckable(True)
                a.setActionGroup(self.__dict__.setdefault('_tools', QActionGroup(self._window)))
            if does is None:
                a.triggered.connect(lambda *_: _host.absent(f'iface.{name}().trigger'))
            else:
                a.triggered.connect(does)
        return self._actions[name]

    def _zoom(self, out):
        from .gui import QgsMapToolZoom

        self._canvas.setMapTool(QgsMapToolZoom(self._canvas, out))

    def _own_bar(self, name):
        """One of QGIS's own toolbars, with the commands plugins put theirs between."""
        title = name[:-7].title()
        there = title in self._bars
        bar = self._bar(title, 'm' + name[0].upper() + name[1:])
        if not there:
            for a in _BARS.get(name, ()):
                bar.addAction(self._action('action' + a))
        return bar

    def _toggle_edit(self):
        x = self.activeLayer()
        if x is not None and hasattr(x, 'isEditable'):
            x.commitChanges() if x.isEditable() else x.startEditing()

    def __getattr__(self, name):
        if name.startswith('action') and name[6:7].isupper():
            return lambda: self._action(name)
        if name.endswith('ToolBar') and name[0].islower() and not name.startswith(('add', 'remove')):
            return lambda: self._own_bar(name)
        if name.endswith('Menu') and name[:-4] in self.__dict__.get('_menus', {}):
            return lambda: self._menu(name[:-4])
        return super().__getattr__(name)


_TOOLS = ('actionPan', 'actionPanToSelected', 'actionZoomIn', 'actionZoomOut', 'actionIdentify', 'actionSelect', 'actionSelectRectangle', 'actionSelectPolygon', 'actionSelectFreehand',
          'actionSelectRadius', 'actionMeasure', 'actionMeasureArea', 'actionAddFeature', 'actionVertexTool', 'actionMoveFeature', 'actionSplitFeatures', 'actionReshapeFeatures')
_BARS = {'digitizeToolBar': ('AllEdits', 'ToggleEditing', 'SaveActiveLayerEdits', 'AddFeature', 'VertexTool', 'MultiEditAttributes', 'DeleteSelected', 'CutFeatures',
                             'CopyFeatures', 'PasteFeatures', 'Undo', 'Redo')}


def _pairs():
    """`addPluginToVectorMenu`, `addVectorToolBarIcon` and the rest: one of each for every menu."""
    for word in ('', 'Vector', 'Raster', 'Database', 'Web', 'Mesh'):
        kind = {'': 'plugin', 'Mesh': 'plugin'}.get(word, word.lower())
        title, plain = word or 'Plugins', word or ''

        def add(self, name, action, kind=kind):
            self._add(kind, name, action)

        def drop(self, name, action, kind=kind):
            self._drop(kind, name, action)

        def icon(self, action, title=title):
            self._bar(title).addAction(action)
            return 0

        def unicon(self, action, title=title):
            for b in self._bars.values():
                b.removeAction(action)

        def widget(self, w, title=title):
            return self._bar(title).addWidget(w)

        yield f'addPluginTo{plain}Menu', add
        yield f'removePlugin{plain}Menu', drop
        yield f'add{plain}ToolBarIcon', icon
        yield f'remove{plain}ToolBarIcon', unicon
        yield f'add{plain}ToolBarWidget', widget


for _n, _f in _pairs():
    setattr(QgisInterface, _n, _f)
