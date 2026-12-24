ISOLATION_LEVEL_AUTOCOMMIT, ISOLATION_LEVEL_READ_COMMITTED, ISOLATION_LEVEL_REPEATABLE_READ, ISOLATION_LEVEL_SERIALIZABLE = 0, 1, 2, 3
STATUS_READY, STATUS_BEGIN = 1, 2
TRANSACTION_STATUS_IDLE, TRANSACTION_STATUS_ACTIVE, TRANSACTION_STATUS_INTRANS, TRANSACTION_STATUS_INERROR, TRANSACTION_STATUS_UNKNOWN = range(5)
UNICODE = UNICODEARRAY = None


class connection:
    pass


class cursor:
    pass


class AsIs:
    def __init__(self, v):
        self.adapted = v

    def getquoted(self):
        return str(self.adapted).encode()


def register_type(*_):
    pass


def register_adapter(*_):
    pass


def new_type(*_):
    return None


def quote_ident(name, scope=None):
    return '"' + name.replace('"', '""') + '"'
