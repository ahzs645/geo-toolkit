from .extensions import connection, cursor


class DictCursor(cursor):
    pass


class RealDictCursor(cursor):
    pass


class NamedTupleCursor(cursor):
    pass


class LoggingConnection(connection):
    pass


class DictRow(list):
    pass


class RealDictRow(dict):
    pass


class Json:
    def __init__(self, adapted, dumps=None):
        self.adapted = adapted


def execute_values(cur, *_, **__):
    raise TypeError('not a database cursor')


execute_batch = execute_values


def register_uuid(*_, **__):
    pass


def register_default_json(*_, **__):
    pass


register_default_jsonb = register_hstore = register_json = register_default_json
