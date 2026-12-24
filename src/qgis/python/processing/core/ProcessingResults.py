from qgis.PyQt.QtCore import QObject, pyqtSignal


class ProcessingResults(QObject):
    resultAdded = pyqtSignal()

    def __init__(self):
        super().__init__()
        self.results = []

    def addResult(self, icon, name, timestamp, result):
        self.results.append((icon, name, timestamp, result))
        self.resultAdded.emit()

    def getResults(self):
        return self.results


resultsList = ProcessingResults()
