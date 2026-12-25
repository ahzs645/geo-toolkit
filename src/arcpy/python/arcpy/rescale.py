"""Rescale by Function: values put on a scale by a curve, by the formulas on Esri's page about them."""
import math

import numpy as np

from .core import offer
from .raster import *  # noqa: F403
from .spatial import gives
from .state import ExecuteError


# Each gives a function of the values from its settings (None: worked out from the thresholds), the thresholds and the ends
# of the scale, and where between the thresholds that function may turn.


def _exp(p, low, high, a, b):
    a, b = min(a, b), max(a, b)
    if p[0] is None or p[1] is None:
        if a <= 0:
            raise ExecuteError("The Exponential function needs a scale above 0, or a shift and a base factor.")
        la, lb = math.log(a), math.log(b)
        p = _or(p, (low * lb - high * la) / (lb - la), (lb - la) / (high - low))
    return lambda x: np.exp((x - p[0]) * p[1]), ()


def _log(p, low, high, a, b):
    a, b = min(a, b), max(a, b)
    # Divided through by exp(a), which would not fit for a large scale.
    grown = math.expm1(min(b - a, 700))
    shift = low - (high - low) / grown
    p = _or(p, shift, None)
    if p[1] is None:
        # The factor only moves the curve up, and that goes away on the scale.
        p[1] = 1.0
    return lambda x: np.log(np.where(x > p[0], (x - p[0]) * p[1], np.nan)), ()


def _power(p, low, high, a, b):
    a, b = min(a, b), max(a, b)
    p = _or(p, low - 1 if a == 1 else low, None)
    if p[1] is None:
        span = high - p[0]
        p[1] = 2.0 if a not in (0, 1) else math.log(b) / math.log(span) if a == 1 else 1.0 if b <= 1 else math.log(b) / span
    return lambda x: np.power(x - p[0], p[1]), (p[0],)


def _line(p, low, high, *_):
    low, high = _or(p, low, high)
    return lambda x: np.clip((x - low) / (high - low), 0, 1), (low, high)


def _symmetric(p, low, high, *_):
    low, high = _or(p, low, high)
    half = (high - low) / 2
    middle = low + half
    up = lambda x: np.maximum(0, 1 - np.abs(x - middle) / abs(half))
    return up if half > 0 else lambda x: 1 - up(x), (low, middle, high)


def _logistic(intercept):
    def curve(p, low, high, *_):
        p = _or(p, low, high, intercept)
        a = 100 / p[2] - 1
        b = math.log(a) / ((p[0] + p[1]) / 2 - p[0])
        return lambda x: 100 / (1 + a * np.exp(-(x - p[0]) * b)), ()
    return curve


def _or(p, *plain):
    return [d if v is None else v for v, d in zip(p, plain)]


def _peak(steep, f):
    def curve(p, low, high, *_):
        middle, spread = p
        middle = (low + high) / 2 if middle is None else middle
        spread = steep / (middle - low) ** 2 if spread is None else spread
        return lambda x: f(spread * (x - middle) ** 2), (middle,)
    return curve


def _large(sign):
    def curve(p, low, high, *_):
        middle, spread = _or(p, (low + high) / 2, 5.0)
        return lambda x: 1 / (1 + np.power(np.maximum(x / middle, 0), sign * spread)), ()
    return curve


def _far(small):
    """By the mean and the standard deviation of the values: p has them, times their multipliers."""
    def curve(p, *_):
        mean, std = p
        part = lambda x: std / (np.maximum(x - mean, 0) + std)
        return part if small else lambda x: 1 - part(x), ()
    return curve


# The settings of each, its curve, and whether values under and over the thresholds go to the far end of the scale.
SHAPES = {
    "EXPONENTIAL": (("shift", "baseFactor"), _exp, 0, 1),
    "GAUSSIAN": (("midpoint", "spread"), _peak(math.log(10) * 4, lambda d: np.exp(-d)), 0, 0),
    "LARGE": (("midpoint", "spread"), _large(-1), 0, 1),
    "LINEAR": (("minimum", "maximum"), _line, 0, 1),
    "LOGARITHM": (("shift", "factor"), _log, 0, 1),
    "LOGISTICDECAY": (("minimum", "maximum", "yInterceptPercent"), _logistic(99.0), 1, 0),
    "LOGISTICGROWTH": (("minimum", "maximum", "yInterceptPercent"), _logistic(1.0), 0, 1),
    "MSLARGE": (("meanMultiplier", "STDMultiplier"), _far(False), 0, 1),
    "MSSMALL": (("meanMultiplier", "STDMultiplier"), _far(True), 1, 0),
    "NEAR": (("midpoint", "spread"), _peak(36, lambda d: 1 / (1 + d)), 0, 0),
    "POWER": (("shift", "exponent"), _power, 0, 1),
    "SMALL": (("midpoint", "spread"), _large(1), 1, 0),
    "SYMMETRICLINEAR": (("minimum", "maximum"), _symmetric, 0, 0),
}
EDGES = "lowerThreshold", "valueBelowThreshold", "upperThreshold", "valueAboveThreshold"


class _Transformation:
    def __init__(self, *given, **named):
        names = SHAPES[self.kind][0] + EDGES
        if len(given) > len(names) or any(k not in names for k in named):
            raise TypeError("Tf%s takes %s" % (self.kind, ", ".join(names)))
        for name, v in {**dict.fromkeys(names), **dict(zip(names, given)), **named}.items():
            setattr(self, name, v)

    def __str__(self):
        return " ".join([self.kind] + ["#" if blank(getattr(self, n)) is None else str(getattr(self, n)) for n in SHAPES[self.kind][0] + EDGES])


KINDS = {}
for _name in ("Exponential", "Gaussian", "Large", "Linear", "Logarithm", "LogisticDecay", "LogisticGrowth", "MSLarge", "MSSmall", "Near", "Power", "Small", "SymmetricLinear"):
    KINDS[_name.upper()] = type("Tf" + _name, (_Transformation,), {"kind": _name.upper()})
    offer("sa.Tf" + _name, KINDS[_name.upper()])


def _read(given):
    """A transformation, or its text: "MSLARGE 1 1 0 10 223.39 1"."""
    if isinstance(given, _Transformation):
        return given
    words = str(given).replace(",", ".").split()
    if words[0].upper() not in KINDS:
        raise ExecuteError("Unknown transformation function: %s" % words[0])
    return KINDS[words[0].upper()](*words[1:])


@gives(1)
def RescaleByFunction(in_raster, transformation_function="MSSMALL", from_scale=1, to_scale=10):
    r, t = ras(in_raster), _read("MSSMALL" if blank(transformation_function) is None else transformation_function)
    first, last = 1.0 if blank(from_scale) is None else float(from_scale), 10.0 if blank(to_scale) is None else float(to_scale)
    if first == last:
        raise ExecuteError("The scale needs two different ends.")
    f = analysis([r])
    v = sample(r, f, "BILINEAR")
    known = v[~np.isnan(v)]
    if not known.size:
        raise ExecuteError("ERROR 010151: The raster has no values here.")
    names, curve, below, above = SHAPES[t.kind]
    number = lambda x, plain=None: plain if blank(x) is None else float(x)
    p = [number(getattr(t, n)) for n in names]
    low, high = number(t.lowerThreshold, float(known.min())), number(t.upperThreshold, float(known.max()))
    if low >= high:
        raise ExecuteError("The lower threshold has to be under the upper one.")
    if t.kind in ("MSLARGE", "MSSMALL"):
        p = [m * x for m, x in zip(_or(p, 1.0, 1.0), (known.mean(), known.std()))]
    grow, turns = curve(p, low, high, first, last)
    with np.errstate(all="ignore"):
        # The least and the most of the function between the thresholds are the ends of the scale.
        ends = grow(np.array([low, high] + [x for x in turns if low < x < high], float))
        if np.isnan(ends).any():  # it has no value at a threshold: the cells it has one for count
            ends = grow(known[(known >= low) & (known <= high)])
        y0, y1 = (float(np.nanmin(ends)), float(np.nanmax(ends))) if not np.isnan(ends).all() else (0.0, 0.0)
        y = grow(v)
    if not y1 > y0:
        raise ExecuteError("The function is flat between the thresholds, so it gives no scale.")
    out = first + (y - y0) * (last - first) / (y1 - y0)
    beyond = lambda x, far: (last if far else first) if blank(x) is None else np.nan if str(x).upper() == "NODATA" else float(x)
    with np.errstate(invalid="ignore"):
        out = np.where(v < low, beyond(t.valueBelowThreshold, below), np.where(v > high, beyond(t.valueAboveThreshold, above), out))
    return made(masked(np.where(np.isnan(v), np.nan, out), f), f)
