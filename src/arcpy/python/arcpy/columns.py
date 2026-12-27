"""Tools that turn the fields of a table around, put their values into classes, or read their dates."""
import datetime
import math
import re

import numpy as np

from .core import Result, choice, edit, find, flag, names_of, new, table_of, tool
from .data import Field
from .raster import blank
from .state import ExecuteError, Unsupported, state

WHOLE = ("SmallInteger", "Integer", "BigInteger", "OID")


def written(v):
    """A value as text, as it goes into a text field."""
    if v is None:
        return None
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    return v.strftime("%Y-%m-%d %H:%M:%S") if isinstance(v, datetime.datetime) else str(v)


@tool("management.TransposeFields")
def TransposeFields(in_table, in_field, out_table, in_transposed_field_name, in_value_field_name, attribute_fields=None):
    d, ids = find(in_table)
    pairs = [(d.field(n).name, blank(to) or n) for n, to in table_of(in_field, 2)]
    if not pairs:
        raise ExecuteError("ERROR 000735: Fields To Transpose: Value is required")
    names = names_of(attribute_fields)
    shaped = bool(getattr(d, "shape", None)) and any(n.upper() in ("SHAPE", "SHAPE@") for n in names)
    more = [d.field(n) for n in names if n.upper() not in ("SHAPE", "SHAPE@")]
    used = {f.name.upper() for f in more}
    what, value = str(in_transposed_field_name), str(in_value_field_name)
    if what.upper() in used or value.upper() in used | {what.upper()}:
        raise ExecuteError("ERROR 000012: The new fields need names of their own.")
    long = max([255] + [d.field(n).length or 0 for n, _ in pairs if d.field(n).type == "String"])
    out = new(out_table, d.shape if shaped else None, d.sr if shaped else None, [f.copy() for f in more] + [Field(what, "String", 255), Field(value, "String", long)])
    for i in ids:
        for n, to in pairs:
            out.add({**{f.name: d.get(i, f.name) for f in more}, what: str(to), value: written(d.get(i, n))}, *([d.rows[i]["SHAPE"]] if shaped else []))
    return Result(out.path)


# --- classes


MOST = 4000


def natural(v, k):
    """Upper limits of the k classes whose values differ least within them (Jenks and Fisher, exact up to MOST values)."""
    at, many = np.unique(v, return_counts=True)
    if k >= len(at):
        return at.tolist()
    x = at - at.mean()
    if len(at) > MOST:
        # The work grows with the square of the number of values, so those that lie nearest are taken together.
        state.say(0, "Natural breaks: the %s different values were taken together in %s steps of equal width, so a break can lie up to one step from the best place." % (format(len(at), ","), format(MOST, ",")))
        step = np.minimum((at - at[0]) / (at[-1] - at[0]) * MOST, MOST - 1).astype(int)
        starts = np.flatnonzero(np.diff(step, prepend=-1))
        many, x, at = np.add.reduceat(many, starts), np.add.reduceat(many * x, starts) / np.add.reduceat(many, starts), at[np.append(starts[1:], len(at)) - 1]
    n, s, q = (np.concatenate([[0.0], np.cumsum(c)]) for c in (many, many * x, many * x * x))

    def within(i, j):  # the spread of the values from i up to j, without j
        return q[j] - q[i] - (s[j] - s[i]) ** 2 / (n[j] - n[i])
    ends = np.arange(1, len(at) + 1)
    best, cut = within(0, ends), []
    for c in range(1, k):
        now, where = np.full(len(at), np.inf), np.zeros(len(at), int)
        for j in range(c, len(at)):
            i = np.arange(c, j + 1)
            cost = best[i - 1] + within(i, j + 1)
            m = int(np.argmin(cost))
            now[j], where[j] = cost[m], i[m]
        best = now
        cut.append(where)
    limits, j = [at[-1]], len(at) - 1
    for where in cut[::-1]:
        j = where[j] - 1
        limits.append(at[j])
    return [float(x) for x in limits[::-1]]


def geometric(v, k):
    """Limits whose steps grow or shrink by one factor, the one that spreads the values most evenly over the classes."""
    low, high = v.min(), v.max()
    if high == low:
        return [float(high)]
    best = None
    for f in np.exp(np.linspace(-3, 3, 601)):
        steps = f ** np.arange(k)
        limits = low + (high - low) * np.cumsum(steps) / steps.sum()
        limits[-1] = high
        sizes = np.bincount(np.searchsorted(limits, v, "left"), minlength=k)
        off = float(((sizes - len(v) / k) ** 2).sum())
        if best is None or off < best[0]:
            best = off, limits
    return best[1].tolist()


def limits_of(v, how, k, interval, share):
    """The upper limit of each class."""
    low, high = float(v.min()), float(v.max())
    if how == "EQUAL_INTERVAL":
        return [low + (high - low) * (i + 1) / k for i in range(k - 1)] + [high]
    if how == "DEFINED_INTERVAL":
        if not interval or not float(interval) > 0:
            raise ExecuteError("ERROR 000735: Interval Size: Value is required")
        n = max(1, math.ceil((high - low) / float(interval) - 1e-9))
        if not 3 <= n <= 1000:
            raise ExecuteError("The interval size gives %d classes. It has to give 3 to 1,000." % n)
        return [low + float(interval) * (i + 1) for i in range(n)]
    if how == "GEOMETRIC_INTERVAL":
        return geometric(v, k)
    if how == "NATURAL_BREAKS":
        return natural(v, k)
    if how == "STANDARD_DEVIATION":
        # Limits a share of a deviation apart, with the mean as one of them.
        step = float(v.std(ddof=0)) * {"ONE": 1, "HALF": 1 / 2, "THIRD": 1 / 3, "QUARTER": 1 / 4}[share]
        if not step:
            return [high]
        m = float(v.mean())
        first, last = math.floor((low - m) / step) + 1, math.ceil((high - m) / step)
        return [m + step * i for i in range(first, last)] + [high]
    raise ExecuteError("Unknown method: %s" % how)


@tool("management.ReclassifyField")
def ReclassifyField(in_table, field, method="EQUAL_INTERVAL", classes=None, interval=None, standard_deviations="ONE", reclass_table=None, reverse_values="ASC", output_field_name=None):
    d, _ = find(in_table)
    f = d.field(field)
    how = choice(method or "EQUAL_INTERVAL", "DEFINED_INTERVAL", "EQUAL_INTERVAL", "GEOMETRIC_INTERVAL", "MANUAL", "NATURAL_BREAKS", "QUANTILE", "STANDARD_DEVIATION", "UNIQUE_VALUES")
    down, text = flag(reverse_values, "DESC", "ASC"), f.type == "String"
    if text and how != "UNIQUE_VALUES":
        raise ExecuteError("A text field takes the method Unique values only.")
    if not text and f.type not in (*WHOLE, "Double", "Single"):
        raise ExecuteError("ERROR 000728: The field to reclassify has to hold numbers or text.")
    d, ids = edit(in_table)
    name = str(blank(output_field_name) or f.name)
    got = {i: d.get(i, f.name) for i in ids}
    got = {i: v for i, v in got.items() if v is not None}
    if not got:
        raise ExecuteError("ERROR 000117: The field %s has no values." % f.name)
    k = int(blank(classes) or 5)
    if not 1 <= k <= 256:
        raise ExecuteError("The number of classes is from 1 to 256.")
    v = np.array(list(got.values()), object if text else float)
    values, ranges, kind = None, {}, "Integer"
    if how == "UNIQUE_VALUES":
        every = sorted(set(got.values()))
        number = {x: len(every) - n if down else n + 1 for n, x in enumerate(every)}
        values, limits, given = {i: number[x] for i, x in got.items()}, every, [number[x] for x in every]
        ranges = {i: written(x) for i, x in got.items()}
    elif how == "QUANTILE":
        # As many records in each, the first ones having one more where it does not come out even. Equal values stay together.
        order = np.sort(v)
        k = min(k, len(np.unique(order)))
        sizes = np.full(k, len(order) // k) + (np.arange(k) < len(order) % k)
        limits = list(dict.fromkeys(float(order[e - 1]) for e in np.cumsum(sizes)))
    elif how == "MANUAL":
        rows = [(float(a), blank(b)) for a, b in table_of(reclass_table, 2)] if blank(reclass_table) is not None else []
        if not rows:
            raise ExecuteError("ERROR 000735: Reclassification Table: Value is required")
        rows.sort(key=lambda r: r[0])
        limits, given = [a for a, _ in rows], [b for _, b in rows]
        if not max(limits) > v.min():
            raise ExecuteError("At least one upper bound has to be more than the least value, %g." % v.min())
        if all(b is None for b in given):
            given = None
        else:
            try:
                given = [float(b) for b in given]
                kind = "Integer" if all(b.is_integer() for b in given) else "Double"
                given = [int(b) if kind == "Integer" else b for b in given]
            except (TypeError, ValueError):
                given, kind = [None if b is None else str(b) for b in given], "String"
    else:
        limits = limits_of(v, how, k, blank(interval), choice(blank(standard_deviations) or "ONE", "ONE", "HALF", "THIRD", "QUARTER"))
    if values is None:
        if how != "MANUAL":
            given = [len(limits) - n if down else n + 1 for n in range(len(limits))]
        edge = np.array(limits) + abs(limits[-1]) * 1e-12
        at = np.searchsorted(edge, v, "left")
        beyond = -9999 if kind != "String" else "-9999"
        values = {i: given[n] if n < len(limits) else beyond for i, n in zip(got, at)} if given else None
        starts = [float(v.min())] + limits[:-1]
        ranges = {i: "%s - %s" % (short(starts[n]), short(limits[n])) if n < len(limits) else "> %s" % short(limits[-1]) for i, n in zip(got, at)}
    made = [] if values is None else [(Field(name if text else name + "_CLASS", kind, 255 if kind == "String" else None), values)]
    if not text:
        made.append((Field(name + "_RANGE", "String", 255), ranges))
    for x, held in made:
        if d.has(x.name):
            raise ExecuteError("ERROR 000012: The field %s already exists." % x.name)
        d.fields.append(x)
        for i, row in d.rows.items():
            row[x.name] = held.get(i)
    state.say(0, "Upper Bound    Reclassed Value")
    for n, a in enumerate(limits[:256]):
        state.say(0, "%s    %s" % (a if text else short(a), "" if given is None else given[n]))
    return Result(d.path)


def short(v):
    return written(float("%.6f" % v)) if abs(v) >= 1e-4 or not v else "%.6g" % v


# --- time

MONTHS = "January February March April May June July August September October November December".split()
DAYS = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split()
SINCE = datetime.datetime(1970, 1, 1)
UNIX = {"unix_s": 1, "unix_ms": 1e3, "unix_us": 1e6, "unix_hex": 1}
# The parts of a format, longest first, as patterns.
PARTS = {"yyyy": r"\d{4}", "yy": r"\d{2}", "MMMM": "|".join(MONTHS), "MMM": "|".join(m[:3] for m in MONTHS), "MM": r"\d{2}", "M": r"\d{1,2}", "dddd": "|".join(DAYS), "ddd": "|".join(x[:3] for x in DAYS), "dd": r"\d{2}", "d": r"\d{1,2}",
         "HH": r"\d{2}", "H": r"\d{1,2}", "hh": r"\d{2}", "h": r"\d{1,2}", "mm": r"\d{2}", "m": r"\d{1,2}", "ss": r"\d{2}", "s+": r"\d+", "s": r"\d{1,2}", "tt": r"[AaPp]\.?[Mm]\.?", "t": "[AaPp]"}
SPLIT = re.compile(r"(?<=\.)s+|yyyy|yy|M{1,4}|d{1,4}|HH?|hh?|mm?|ss?|tt?|'[^']*'|.", re.S)


def layout(text):
    """A format such as "MM/dd/yyyy HH:mm", also as ArcGIS Pro writes it with its language: "1033;MMMM dd, yyyy;AM;PM"."""
    parts = str(text).split(";")
    text = parts[1] if len(parts) > 1 and parts[0].strip().isdigit() else parts[0]
    out, dot = [], False
    for piece in SPLIT.findall(text):
        known = "s+" if dot and set(piece) == {"s"} else piece if piece in PARTS else None
        # The T between a date and a time is a letter of its own.
        out.append((known, piece.strip("'") if known is None else len(piece)))
        dot = piece == "."
    return out


def reader(text):
    """What turns text or numbers of a format into dates. None for what does not fit."""
    if str(text) in UNIX:
        def since(v):
            try:
                return SINCE + datetime.timedelta(seconds=(int(str(v), 16) if text == "unix_hex" else float(v)) / UNIX[text])
            except (ValueError, OverflowError):
                return None
        return since
    parts, names = "", []
    pieces = layout(text)
    for known, piece in pieces:
        if known:
            names.append(known)
            parts += "(%s)" % PARTS[known]
        else:
            parts += re.escape(piece)
    if not names:
        raise ExecuteError("Not a time format: %s" % text)
    zone = r"(Z|[+-]\d{2}:?\d{2})?" if (None, "T") in pieces else "()"
    fits = re.compile(parts + zone, re.I)

    def read(v):
        v = str(int(v)) if isinstance(v, float) and v.is_integer() else str(v).strip()
        if names[0] in ("MM", "dd", "HH", "hh") and v.isdigit() and "/" not in str(text):
            v = v.zfill(sum(n for k, n in pieces if k))
        m = fits.fullmatch(v)
        if not m:
            return None
        got = dict(zip(names, m.groups()))
        one = lambda *keys: next((int(got[k]) for k in keys if k in got), None)
        year = one("yyyy")
        if year is None:
            year = one("yy")
            year = 1899 if year is None else year + (2000 if year < 50 else 1900)
        month = one("MM", "M") or next(([m[:3].lower() for m in MONTHS].index(got[k][:3].lower()) + 1 for k in ("MMMM", "MMM") if k in got), None)
        hour = one("HH", "H")
        if hour is None:
            hour = one("hh", "h") or 0
            half = (got.get("tt") or got.get("t") or "").upper()[:1]
            hour = hour % 12 + (12 if half == "P" else 0) if half else hour
        part = got.get("s+")
        try:
            t = datetime.datetime(year, month or (12 if year == 1899 else 1), one("dd", "d") or (30 if year == 1899 else 1), hour, one("mm", "m") or 0, one("ss", "s") or 0, int(part.ljust(6, "0")[:6]) if part else 0)
        except ValueError:
            return None
        off = m.groups()[-1]
        if off and off.upper() != "Z":  # to UTC
            t -= datetime.timedelta(hours=int(off[1:3]), minutes=int(off[-2:])) * (-1 if off[0] == "-" else 1)
        return t
    return read


def writer(text):
    """What writes dates in a format."""
    if str(text) in UNIX:
        return lambda t: "%x" % round((t - SINCE).total_seconds()) if text == "unix_hex" else str(round((t - SINCE).total_seconds() * UNIX[text]))
    pieces = layout(text)

    def write(t):
        h, late = t.hour % 12 or 12, "PM" if t.hour >= 12 else "AM"
        words = {"yyyy": "%04d" % t.year, "yy": "%02d" % (t.year % 100), "MMMM": MONTHS[t.month - 1], "MMM": MONTHS[t.month - 1][:3], "MM": "%02d" % t.month, "M": str(t.month), "dddd": DAYS[t.weekday()], "ddd": DAYS[t.weekday()][:3], "dd": "%02d" % t.day, "d": str(t.day),
                 "HH": "%02d" % t.hour, "H": str(t.hour), "hh": "%02d" % h, "h": str(h), "mm": "%02d" % t.minute, "m": str(t.minute), "ss": "%02d" % t.second, "s": str(t.second), "tt": late, "t": late[0]}
        return "".join(p if k is None else ("%06d" % t.microsecond)[:p].ljust(p, "0") if k == "s+" else words[k] for k, p in pieces)
    return write


@tool("management.ConvertTimeField", fixed={"timezone_or_field": ()})
def ConvertTimeField(in_table, input_time_field, input_time_format=None, output_time_field=None, output_time_type="DATE", output_time_format=None, timezone_or_field=None):
    d, ids = edit(in_table)
    f, name = d.field(input_time_field), blank(output_time_field)
    if name is None:
        raise ExecuteError("ERROR 000735: Output Field Name: Value is required")
    if d.has(str(name)):
        raise ExecuteError("ERROR 000012: The field %s already exists." % name)
    kind = choice(output_time_type or "DATE", "DATE", "TEXT", "LONG", "SHORT", "DOUBLE", "FLOAT", "BIGINTEGER", "DATEONLY", "TIMEONLY", "TIMESTAMPOFFSET")
    if kind in ("DATEONLY", "TIMEONLY", "TIMESTAMPOFFSET"):
        raise Unsupported("ConvertTimeField to the type %s. Date and Text hold it" % kind)
    if f.type != "Date" and blank(input_time_format) is None:
        raise ExecuteError("ERROR 000735: Input Format: Value is required for a field of text or numbers")
    if kind != "DATE" and blank(output_time_format) is None:
        raise ExecuteError("ERROR 000735: Output Format: Value is required for this type")
    read = (lambda v: v) if f.type == "Date" else reader(str(input_time_format))
    write = None if kind == "DATE" else writer(str(output_time_format))
    out = Field(str(name), {"TEXT": "String", "LONG": "Integer", "SHORT": "SmallInteger", "DOUBLE": "Double", "FLOAT": "Single", "BIGINTEGER": "BigInteger"}.get(kind, "Date"), 255 if kind == "TEXT" else None)
    result, lost = {}, 0
    for i in ids:
        v = d.get(i, f.name)
        t = None if v is None or v == "" else read(v)
        lost += t is None and v is not None
        if t is not None and write:
            t = write(t)
            if kind != "TEXT":
                try:
                    t = float(t) if kind in ("DOUBLE", "FLOAT") else int(t)
                except ValueError:
                    raise ExecuteError("The format %s does not give numbers, as the type %s needs." % (output_time_format, kind)) from None
                if kind in ("LONG", "SHORT") and abs(t) >= (2 ** 31 if kind == "LONG" else 2 ** 15):
                    raise ExecuteError("%d does not fit a field of the type %s. Take DOUBLE or TEXT." % (t, kind))
        result[i] = t
    d.fields.append(out)
    for i, row in d.rows.items():
        row[out.name] = result.get(i)
    if lost:
        state.say(1, "WARNING 001053: %d values do not fit the format %s and are left empty." % (lost, input_time_format))
    return Result(d.path)
