import os

from processing.tools.system import mkdir, userFolder


class ModelerUtils:
    MODELS_FOLDER = 'MODELS_FOLDER'

    @staticmethod
    def defaultModelsFolder():
        return mkdir(os.path.join(userFolder(), 'models'))

    @staticmethod
    def modelsFolders():
        return [ModelerUtils.defaultModelsFolder()]
