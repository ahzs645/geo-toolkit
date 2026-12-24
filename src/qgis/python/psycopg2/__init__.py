"""PostgreSQL's Python driver, for plugins that import it at their start. A browser page can't open a database connection, so connecting says so;
a page that has the tables through a web service offers them as layers."""
apilevel, threadsafety, paramstyle, __version__ = '2.0', 2, 'pyformat', '2.9.10 (no connections in the browser)'


class Warning(Exception):  # noqa: A001
    pass


class Error(Exception):
    pgcode = pgerror = cursor = diag = None


class InterfaceError(Error):
    pass


class DatabaseError(Error):
    pass


class DataError(DatabaseError):
    pass


class OperationalError(DatabaseError):
    pass


class IntegrityError(DatabaseError):
    pass


class InternalError(DatabaseError):
    pass


class ProgrammingError(DatabaseError):
    pass


class NotSupportedError(DatabaseError):
    pass


def connect(dsn=None, *_, **__):
    raise OperationalError('A browser page can\'t connect to a PostgreSQL database')


from . import errors, extensions, extras, sql  # noqa: E402,F401
