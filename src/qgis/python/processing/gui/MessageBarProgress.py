from qgis.core import Qgis, QgsProcessingFeedback
from qgis.PyQt.QtWidgets import QProgressBar
from qgis.utils import iface


class MessageBarProgress(QgsProcessingFeedback):
    """Shows an algorithm's progress in the message bar."""

    def __init__(self, algname=None):
        super().__init__(False)
        self.msg, self._item, self._bar = [], None, QProgressBar()
        self._bar.setRange(0, 100)
        if iface is not None:
            self._item = iface.messageBar().createMessage(f'Executing algorithm {algname}' if algname else 'Executing algorithm')
            self._item.layout().addWidget(self._bar)
            iface.messageBar().pushWidget(self._item, Qgis.MessageLevel.Info)
        self.progressChanged.connect(lambda v: self._bar.setValue(int(v)))

    def reportError(self, msg, fatalError=False):
        self.msg.append(msg)
        super().reportError(msg, fatalError)

    def close(self):
        if self._item is not None:
            iface.messageBar().popWidget(self._item)
            self._item = None
        if self.msg and iface is not None:
            iface.messageBar().pushWarning('Processing', '\n'.join(self.msg))
