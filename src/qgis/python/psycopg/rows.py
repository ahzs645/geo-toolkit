"""How psycopg hands out rows."""


def tuple_row(cursor):
    return tuple


def dict_row(cursor):
    return dict


namedtuple_row = scalar_row = dict_row
