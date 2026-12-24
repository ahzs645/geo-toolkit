class ToolboxAction:
    """Something a plugin adds to the toolbox's own buttons."""

    def __init__(self):
        self.toolbox, self.name, self.group, self.i18n_name, self.i18n_group = None, '', '', '', ''

    def setData(self, toolbox):
        self.toolbox = toolbox

    def getIcon(self):
        from qgis.PyQt.QtGui import QIcon

        return QIcon()

    def execute(self):
        pass

    def tr(self, text, context='ToolboxAction'):
        return text
