"""Names that NumPy 2 took away. ArcGIS Pro comes with NumPy 1, where scripts still find them."""
import numpy as np

NAMES = {
    "NaN": np.nan, "NAN": np.nan, "Inf": np.inf, "Infinity": np.inf, "infty": np.inf, "PINF": np.inf, "NINF": -np.inf, "PZERO": 0.0, "NZERO": -0.0,
    "float_": np.float64, "complex_": np.complex128, "cfloat": np.complex128, "singlecomplex": np.complex64, "longfloat": np.longdouble, "string_": np.bytes_, "unicode_": np.str_,
    "alltrue": np.all, "sometrue": np.any, "product": np.prod, "cumproduct": np.cumprod, "round_": np.round, "row_stack": np.vstack,
}


def accept():
    for name, value in NAMES.items():
        if name not in vars(np):
            setattr(np, name, value)
    if "in1d" not in vars(np):
        np.in1d = lambda ar1, ar2, assume_unique=False, invert=False, **more: np.isin(np.ravel(ar1), ar2, assume_unique=assume_unique, invert=invert, **more)
    if "trapz" not in vars(np):
        np.trapz = np.trapezoid
