/** Python's own modules that work in a browser, for telling a script's helpers from what comes with Python. */
export const standard = new Set(
  (
    '__future__ abc argparse array ast asyncio atexit base64 bisect builtins bz2 calendar cmath codecs collections colorsys configparser contextlib contextvars copy copyreg csv ctypes dataclasses datetime decimal ' +
    'difflib dis email encodings enum errno filecmp fileinput fnmatch fractions functools gc getopt getpass gettext glob graphlib gzip hashlib heapq hmac html http importlib inspect io ipaddress itertools json ' +
    'keyword linecache locale logging lzma math mimetypes numbers operator optparse os pathlib pickle pkgutil platform posixpath ntpath pprint queue random re reprlib runpy sched secrets shelve shlex shutil signal ' +
    'socket sqlite3 ssl stat statistics string struct subprocess symtable sys sysconfig tarfile tempfile textwrap threading time timeit token tokenize tomllib traceback types typing unicodedata unittest urllib uuid ' +
    'arcgisscripting warnings weakref webbrowser xml zipfile zipimport zlib zoneinfo'
  ).split(' '),
)
/** Packages fetched when a script imports them: Pyodide's, and those of packages.ts. */
export const packages = new Set(
  'numpy pandas scipy shapely pyproj dateutil pytz six xlrd matplotlib pylab mpl_toolkits PIL requests certifi openpyxl et_xmlfile xlsxwriter networkx sklearn skimage statsmodels sympy lxml bs4 yaml jinja2 tqdm'.split(
    ' ',
  ),
)
