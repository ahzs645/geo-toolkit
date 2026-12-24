from qgis._toolbox import QgsProcessingToolbox


class ProviderActions:
    actions = {}

    @staticmethod
    def registerProviderActions(provider, actions):
        ProviderActions.actions[provider.id()] = actions

    @staticmethod
    def deregisterProviderActions(provider):
        ProviderActions.actions.pop(provider.id(), None)


class ProviderContextMenuActions:
    actions = QgsProcessingToolbox.actions

    @staticmethod
    def registerProviderContextMenuActions(actions):
        QgsProcessingToolbox.actions.extend(a for a in actions if a not in QgsProcessingToolbox.actions)

    @staticmethod
    def deregisterProviderContextMenuActions(actions):
        for a in actions:
            if a in QgsProcessingToolbox.actions:
                QgsProcessingToolbox.actions.remove(a)
