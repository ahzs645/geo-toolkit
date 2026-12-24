"""PostgreSQL's newer Python driver: as psycopg2, it can be imported and can't connect."""
from psycopg2 import (  # noqa: F401
    DatabaseError, DataError, Error, IntegrityError, InterfaceError, InternalError, NotSupportedError, OperationalError, ProgrammingError, connect, errors, sql)


class Connection:
    connect = staticmethod(connect)


class Cursor:
    pass
