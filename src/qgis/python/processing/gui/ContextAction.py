class ContextAction:
    """Something a plugin adds to an algorithm's right-click menu in the toolbox."""

    name = ''

    def setData(self, itemData, toolbox):
        self.itemData, self.toolbox = itemData, toolbox

    def isEnabled(self):
        return True

    def execute(self):
        raise NotImplementedError

    def tr(self, text, context='ContextAction'):
        return text

    def icon(self):
        from qgis.PyQt.QtGui import QIcon

        return QIcon()
