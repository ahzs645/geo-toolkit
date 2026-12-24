"""What plugins' own tests start from."""
import unittest  # noqa: F401
from unittest import TestCase as _TestCase


def start_app(cleanup=True):
    from qgis.core import QgsApplication

    return QgsApplication.instance()


def stop_app():
    pass


class QgisTestCase(_TestCase):
    pass


TestCase = QgisTestCase
