"""Image classification: segments, training, classes and how right they are. The mathematics is in classifiers.py."""
import json
import os
import re

import numpy as np
import shapely

from . import classifiers as C, core as T, grids
from .core import tool
from .data import Field
from .raster import *  # noqa: F403
from .spatial import gives
from .state import APP, ExecuteError, env, state

PARTS = ("COLOR", "MEAN", "STD", "COUNT", "COMPACTNESS", "RECTANGULARITY")


def seeded():
    seed = str(blank(env.randomGenerator) or "").split()
    return np.random.default_rng(int(seed[0]) if seed and seed[0].isdigit() and int(seed[0]) else 1)


def number(v, name, default, least=0):
    v = default if blank(v) is None else float(v)
    if v < least:
        raise ExecuteError("ERROR 000800: %s has to be %s or more." % (name, least))
    return v


def written(path):
    """The place of a file that a tool made earlier in this run, or that came with it."""
    p = str(path).replace("\\", "/")
    for at in (p, os.path.join(str(env.workspace or ""), p), os.path.basename(p)):
        if os.path.isfile(at):
            return at
    raise ExecuteError("ERROR 000732: %s does not exist or is not supported" % path)


# --- what is known of each cell


class Seen:
    """The numbers of the cells of an image, one row each for the cells that have them all."""

    def __init__(self, in_raster, more=None, used=None):
        r = ras(in_raster)
        extra = None if blank(more) is None else ras(more)
        self.frame = f = analysis([r, extra] if extra is not None else [r])
        base = [sample(b, f) for b in r.bands()]
        side = [sample(b, f) for b in extra.bands()] if extra is not None else []
        asked = [p.upper() for p in T.listed(used)] if blank(used) is not None else []
        odd = [p for p in asked if p not in PARTS]
        if odd:
            raise ExecuteError("Unknown segment attribute: %s. They are %s." % (odd[0], ", ".join(PARTS)))
        columns, names = [], []
        if not asked or "COLOR" in asked:
            columns, names = list(base), list(r.bandNames)
        if not asked or asked == ["COLOR"]:
            columns, names = columns + side, names + ["2:" + n for n in extra.bandNames] if side else names
        else:
            columns, names = self.by_segment(base, side, asked, columns, names)
        self.known = np.logical_and.reduce([~np.isnan(c) for c in columns])
        if blank(env.mask) is not None:
            self.known &= burnt(env.mask, f)
        self.x = np.stack([c[self.known] for c in columns], 1)
        self.names, self.used = names, asked

    def by_segment(self, base, side, asked, columns, names):
        """The attributes of whole segments: patches of joined cells of one colour, as Segment Mean Shift makes them."""
        f = self.frame
        ok = np.logical_and.reduce([~np.isnan(b) for b in base + side])
        label = C.segments(np.stack([np.nan_to_num(b) for b in base], -1), ok, 1e-6, 1)
        n = label.max() + 1
        inside, own = np.flatnonzero(ok), label[ok]
        size = np.bincount(own, minlength=n)

        def put(values, name):
            out = np.full(f.rows * f.cols, np.nan)
            out[inside] = values[own]
            columns.append(out.reshape(f.rows, f.cols)), names.append(name)
        for i, b in enumerate(side or base, 1):
            m = np.bincount(own, b[ok], n) / size
            if "MEAN" in asked:
                put(m, "MEAN_%d" % i)
            if "STD" in asked:
                put(np.sqrt(np.maximum(np.bincount(own, b[ok] ** 2, n) / size - m * m, 0)), "STD_%d" % i)
        if "COUNT" in asked:
            put(size.astype(float), "COUNT")
        r, c = np.divmod(inside, f.cols)
        if "COMPACTNESS" in asked:
            wide = np.pad(label, 1, constant_values=-1)
            mid, edge = wide[1:-1, 1:-1], np.zeros(label.shape)
            for other, length in ((wide[1:-1, :-2], f.cy), (wide[1:-1, 2:], f.cy), (wide[:-2, 1:-1], f.cx), (wide[2:, 1:-1], f.cx)):
                edge += (mid != other) * length
            around = np.bincount(own, edge[ok], n)
            put(4 * np.pi * size * f.cx * f.cy / around ** 2, "COMPACTNESS")
        if "RECTANGULARITY" in asked:
            order = np.argsort(own, kind="stable")
            starts = np.concatenate([[0], np.cumsum(size)[:-1]])
            tall, broad = ((np.maximum.reduceat(v[order], starts) - np.minimum.reduceat(v[order], starts) + 1) for v in (r, c))
            put(size / (tall * broad), "RECTANGULARITY")
        return columns, names

    def classes(self, codes):
        """A raster of the class of each known cell."""
        v = np.full(self.known.shape, np.nan)
        v[self.known] = codes
        return made(v, self.frame, True)

    def by(self, f):
        """What `f` says of each cell. Cells with the same numbers are asked about once: photographs repeat a lot."""
        x = self.x
        some = x[:: max(1, len(x) // 5000)]
        if len(x) < 20_000 or len(np.unique(some, axis=0)) > 0.9 * len(some):
            return f(x)
        one, back = np.unique(x, axis=0, return_inverse=True)
        return f(one)[back.ravel()]


def coloured(r, classes):
    """The names and colours of the classes, as the attribute table of the raster."""
    look = {c["value"]: c for c in classes}
    values, counts = np.unique(r.v[r.known], return_counts=True)
    fields = [Field("Value", "Integer"), Field("Count", "Double"), Field("Class_name", "String", 255), *(Field(n, "Integer") for n in ("Red", "Green", "Blue"))]
    rows = {}
    for i, (v, n) in enumerate(zip(values.tolist(), counts.tolist()), 1):
        c = look.get(v, {})
        red, green, blue = c.get("color") or shade(i - 1)
        rows[i] = {"Value": int(v), "Count": float(n), "Class_name": c.get("name") or str(v), "Red": red, "Green": green, "Blue": blue, "SHAPE": None}
    r.table = (fields, rows)
    return r


def shade(i):
    """Colours a golden angle apart, for classes that have none of their own."""
    import colorsys
    return tuple(int(round(255 * c)) for c in colorsys.hsv_to_rgb((i * 0.381966 + 0.08) % 1, 0.55 + 0.2 * (i % 2), 0.85 - 0.12 * (i % 3)))


# --- training samples


def field_of(d, *names):
    by = {f.name.lower().replace("_", ""): f for f in d.all_fields()}
    return next((by[n] for n in names if n in by), None)


def samples(item, f, most=0):
    """The training samples: for each class its value, name and colour, and the cells of the grid that belong to it."""
    d, g, _ = features(item)
    _, g = placed(item, f.sr)
    value, name = field_of(d, "classvalue", "value", "classcode"), field_of(d, "classname", "class", "name")
    if value is None and name is None:
        raise ExecuteError("The training samples need a field Classvalue with the number of the class, or Classname with its name.")
    if value is not None and value.type not in ("Integer", "SmallInteger", "BigInteger", "Double", "Single"):
        value, name = None, name or value
    paint = [field_of(d, n) for n in ("red", "green", "blue")]
    classes, turn = {}, {}
    order = np.full((f.rows, f.cols), -1)
    for i, shape in g.items():
        said = d.get(i, value.name) if value is not None else turn.setdefault(d.get(i, name.name), len(turn) + 1)
        if said is None or value is None and d.get(i, name.name) is None:
            continue
        v = int(said)
        c = classes.setdefault(v, {"value": v, "name": str(d.get(i, name.name) or v) if name is not None else str(v), "color": None, "samples": 0})
        if all(paint) and c["color"] is None:
            rgb = [d.get(i, p.name) for p in paint]
            c["color"] = [int(x) for x in rgb] if all(x is not None for x in rgb) else None
        c["samples"] += 1
        a, b = cells(shape, f)
        order[a, b] = v
    if not classes:
        raise ExecuteError("ERROR 000117: The training samples have no features with a class.")
    return [classes[k] for k in sorted(classes)], order


def trained(kind, in_raster, in_training_features, out, more, used, most=0, least=1, **options):
    """Takes the samples of an image under the training features and keeps them with the settings."""
    seen = Seen(in_raster, more, used)
    classes, where = samples(in_training_features, seen.frame)
    codes, rng = where[seen.known], seeded()
    kept, empty = [], []
    for k, c in enumerate(classes):
        own = np.flatnonzero(codes == c["value"])
        c["cells"] = len(own)
        if len(own) < least:
            empty.append(c["name"])
            continue
        if most and len(own) > most:
            own = np.sort(rng.choice(own, most, replace=False))
        kept.append((c, seen.x[own]))
    if empty:
        note("%s: too few cells of the image lie under the samples, so the class was left out." % ", ".join(empty))
    if not kept:
        raise ExecuteError("No training sample lies on the image.")
    model = {"classifier": kind, "columns": seen.names, "used": seen.used, "classes": [c for c, _ in kept], **options}
    if kind == "MAXIMUM_LIKELIHOOD":
        for c, x in kept:
            c["mean"], c["covariance"] = x.mean(0).tolist(), C.spread(x).tolist()
    else:
        for c, x in kept:
            c["rows"] = x.tolist()
    return definition(model, out)


def definition(model, out):
    """A classifier definition file. It holds the samples and settings, from which the same classifier is made again."""
    path = str(out)
    path = path if path.lower().endswith(".ecd") else path + ".ecd"
    at = state.file(path)
    with open(at, "w", encoding="utf-8") as f:
        json.dump({"madeBy": APP, "version": 1, **model}, f)
    return T.Result(path)


def read_definition(path):
    try:
        with open(written(path), encoding="utf-8") as f:
            model = json.load(f)
    except ValueError:
        model = None
    if not isinstance(model, dict) or model.get("version") != 1 or not isinstance(model.get("classes"), list):
        raise ExecuteError("%s is not a classifier definition made here. Those of ArcGIS Pro hold its own trained classifier, which cannot be read: train it again on the samples." % path)
    return model


def classifier(model):
    """What says the class of rows of numbers, and the classes in its order."""
    classes, kind = model["classes"], model["classifier"]
    if kind == "MAXIMUM_LIKELIHOOD":
        means, spreads = [c["mean"] for c in classes], [c["covariance"] for c in classes]
        return lambda x: C.likelihoods(x, means, spreads)[0].argmax(1)
    rows = [np.array(c["rows"], float) for c in classes]
    x, y = np.concatenate(rows), np.repeat(np.arange(len(rows)), [len(r) for r in rows])
    if kind == "RANDOM_TREES":
        return C.Forest(x, y, model["trees"], model["depth"]).classify
    middle, wide = x.mean(0), x.std(0)
    wide = np.where(wide > 1e-9 * np.maximum(np.abs(middle), 1), wide, 1)  # a column of one value only
    x = (x - middle) / wide
    if kind == "K_NEAREST_NEIGHBOR":
        return lambda q: C.neighbours(x, y, model["neighbours"], (q - middle) / wide)
    if kind == "SUPPORT_VECTOR_MACHINE":
        machine = C.Support(x, y)
        return lambda q: machine.classify((q - middle) / wide)
    raise ExecuteError("Unknown classifier: %s" % kind)


@tool("sa.TrainMaximumLikelihoodClassifier", "ia.TrainMaximumLikelihoodClassifier")
def TrainMaximumLikelihoodClassifier(in_raster, in_training_features, out_classifier_definition, in_additional_raster=None, used_attributes=None, dimension_value_field=None):
    timeless(dimension_value_field)
    return trained("MAXIMUM_LIKELIHOOD", in_raster, in_training_features, out_classifier_definition, in_additional_raster, used_attributes, least=2)


@tool("sa.TrainRandomTreesClassifier", "ia.TrainRandomTreesClassifier")
def TrainRandomTreesClassifier(in_raster, in_training_features, out_classifier_definition, in_additional_raster=None, max_num_trees=50, max_tree_depth=30, max_samples_per_class=1000, used_attributes=None, dimension_value_field=None):
    timeless(dimension_value_field)
    return trained("RANDOM_TREES", in_raster, in_training_features, out_classifier_definition, in_additional_raster, used_attributes, int(number(max_samples_per_class, "Max Samples Per Class", 1000)),
                   trees=int(number(max_num_trees, "Max Number of Trees", 50, 1)), depth=int(number(max_tree_depth, "Max Tree Depth", 30, 1)))


@tool("sa.TrainSupportVectorMachineClassifier", "ia.TrainSupportVectorMachineClassifier")
def TrainSupportVectorMachineClassifier(in_raster, in_training_features, out_classifier_definition, in_additional_raster=None, max_samples_per_class=500, used_attributes=None, dimension_value_field=None):
    timeless(dimension_value_field)
    return trained("SUPPORT_VECTOR_MACHINE", in_raster, in_training_features, out_classifier_definition, in_additional_raster, used_attributes, int(number(max_samples_per_class, "Max Samples Per Class", 500)))


@tool("sa.TrainKNearestNeighborClassifier", "ia.TrainKNearestNeighborClassifier")
def TrainKNearestNeighborClassifier(in_raster, in_training_features, out_classifier_definition, in_additional_raster=None, kNN=1, max_samples_per_class=1000, used_attributes=None, dimension_value_field=None):
    timeless(dimension_value_field)
    return trained("K_NEAREST_NEIGHBOR", in_raster, in_training_features, out_classifier_definition, in_additional_raster, used_attributes, int(number(max_samples_per_class, "Max Samples Per Class", 1000)),
                   neighbours=int(number(kNN, "K-Nearest Neighbors", 1, 1)))


def timeless(field):
    if blank(field) is not None:
        cannot("training on a multidimensional raster")


def grouped(x, count, rounds, least, step, merges=5, near=0.5):
    """Groups of the samples taken every `step` cells each way, with the mean and spread of each."""
    if count < 2:
        raise ExecuteError("ERROR 000800: The number of classes has to be 2 or more.")
    if len(x) < 2:
        raise ExecuteError("Too few cells to find classes in. Take a smaller sample interval.")
    own = C.migrating(x, count, rounds, least, merges, near)
    n = own.max() + 1
    if n < count:
        note("%d classes were found of the %d asked for: smaller or closer ones were joined with others." % (n, count))
    return [{"value": k + 1, "name": "Class %d" % (k + 1), "color": None, "samples": 0, "cells": int((own == k).sum()), "mean": x[own == k].mean(0).tolist(), "covariance": C.spread(x[own == k]).tolist()} for k in range(n)]


def thinned(seen, step):
    """The cells of every `step`th row and column."""
    r, c = np.nonzero(seen.known)
    own = seen.x[(r % step == 0) & (c % step == 0)]
    return own if len(own) > 1 else seen.x


@tool("sa.TrainIsoClusterClassifier", "ia.TrainIsoClusterClassifier")
def TrainIsoClusterClassifier(in_raster, max_classes, out_classifier_definition, in_additional_raster=None, max_iterations=20, min_samples_per_cluster=20, skip_factor=10, used_attributes=None, max_merge_per_iter=5, max_merge_distance=0.5):
    seen = Seen(in_raster, in_additional_raster, used_attributes)
    step = int(number(skip_factor, "Skip Factor", 10, 1))
    classes = grouped(thinned(seen, step), int(max_classes), int(number(max_iterations, "Max Number Of Iterations", 20, 1)), int(number(min_samples_per_cluster, "Min Number of Samples Per Cluster", 20)), step,
                      int(number(max_merge_per_iter, "Max Number of Cluster Merges Per Iteration", 5)), number(max_merge_distance, "Maximum Merge Distance", 0.5))
    return definition({"classifier": "MAXIMUM_LIKELIHOOD", "columns": seen.names, "used": seen.used, "classes": classes}, out_classifier_definition)


@gives(2, out="out_raster_dataset")
def ClassifyRaster(in_raster, in_classifier_definition, in_additional_raster=None):
    model = read_definition(in_classifier_definition)
    seen = Seen(in_raster, in_additional_raster, ";".join(model.get("used") or []) or None)
    if len(seen.names) != len(model["columns"]):
        raise ExecuteError("The classifier was trained on %d bands and attributes, and this image has %d." % (len(model["columns"]), len(seen.names)))
    says, values = classifier(model), np.array([c["value"] for c in model["classes"]])
    return coloured(seen.classes(values[seen.by(says)]), model["classes"])


# --- segments


@gives(1, out="out_raster_dataset")
def SegmentMeanShift(in_raster, spectral_detail=15.5, spatial_detail=15, min_segment_size=20, band_indexes=None, max_segment_size=-1):
    if number(max_segment_size, "Maximum Segment Size", -1, -1) > 0:
        cannot("SegmentMeanShift with a largest size")
    spectral, spatial = number(spectral_detail, "Spectral Detail", 15.5, 1), number(spatial_detail, "Spatial Detail", 15, 1)
    if max(spectral, spatial) > 20:
        raise ExecuteError("ERROR 000800: Spectral and spatial detail go from 1.0 to 20.0.")
    r = ras(in_raster)
    bands = r.bands()
    asked = re.split(r"[\s,;]+", str(band_indexes).strip()) if blank(band_indexes) is not None else [str(i + 1) for i in range(min(3, len(bands)))]
    if len(asked) > 3:
        raise ExecuteError("Segment Mean Shift works on one to three bands.")
    f = analysis([r])
    v = np.stack([masked(sample(bands[r._band(b)], f), f) for b in asked], -1)
    known = ~np.isnan(v).any(-1)
    if not known.any():
        raise ExecuteError("The image has no cells with a value in the bands chosen.")
    if any(bands[r._band(b)].pixelType != "U8" for b in asked):  # Esri brings other images to 0 to 255 first
        for b in range(v.shape[-1]):
            low, high = np.percentile(v[..., b][known], [0.5, 99.5])
            v[..., b] = np.clip((v[..., b] - low) / max(high - low, 1e-12) * 255, 0, 255)
    note("Segment Mean Shift: Esri does not publish what its details of 1 to 20 stand for, so segments differ from those of ArcGIS Pro. Higher still means more and smaller ones.")
    state.progress("Bringing like cells together…")
    near = 6 + (20 - spectral) * 5
    smooth = C.settled(v, known, int(round(1 + (20 - spatial) / 4)), near)
    state.progress("Finding the segments…")
    label = C.segments(smooth, known, near / 3, max(1, int(number(min_segment_size, "Minimum Segment Size", 20))))
    own = label[known]
    size = np.bincount(own)
    out = []
    for b in range(v.shape[-1]):
        mean = np.full(known.shape, np.nan)
        mean[known] = np.floor(np.bincount(own, v[..., b][known]) / size + 0.5)[own]
        out.append(made(mean, f, True, "U8" if known.all() else "S16"))
    state.say(0, "%d segments, the smallest of %d cells." % (len(size), size.min()))
    return stacked(out, [r.bandNames[r._band(b)] for b in asked])


# --- signature files


def signatures(classes, columns, out):
    """A signature file (.gsg) as Esri describes it."""
    path = str(out)
    path = path if path.lower().endswith(".gsg") else path + ".gsg"
    n = len(columns)
    lines = ["# Signatures", "# Number of selected grids", "/*           %d" % n, "# Layer-Number   Grid-name", *("/*           %d %s" % (i, c) for i, c in enumerate(columns, 1)), "",
             "#  Type   Number of Classes   Number of Layers   Number of Parametric Layers", "    1          %d                 %d                  %d" % (len(classes), n, n), "# ==============================================================="]
    for c in classes:
        lines += ["", "#  Class ID   Number of Cells     Class Name", "       %d             %d          %s" % (c["value"], c["cells"], c["name"]), "# Layers   " + " ".join("%14d" % (i + 1) for i in range(n)),
                  "# Means", "           " + " ".join("%14.5f" % m for m in c["mean"]), "# Covariance", *("%4d       " % (i + 1) + " ".join("%14.5f" % x for x in row) for i, row in enumerate(c["covariance"]))]
    with open(state.file(path), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def read_signatures(path):
    with open(written(path), encoding="utf-8", errors="replace") as f:
        lines = [x.split() for x in f if x.strip() and not x.lstrip().startswith(("#", "/*"))]
    try:
        kind, count, n = (int(x) for x in lines[0][:3])
        classes, at = [], 1
        for _ in range(count):
            head, mean = lines[at], [float(x) for x in lines[at + 1]]
            spread = [[float(x) for x in row[1:]] for row in lines[at + 2:at + 2 + n]]
            if len(mean) != n or any(len(row) != n for row in spread) or len(spread) != n:
                raise ValueError
            classes.append({"value": int(head[0]), "cells": int(float(head[1])), "name": " ".join(head[2:]) or head[0], "color": None, "mean": mean, "covariance": spread})
            at += 2 + n
    except (ValueError, IndexError):
        raise ExecuteError("%s cannot be read as a signature file with covariances." % path)
    return classes


def bands_of(item):
    """The bands of one raster or of several, one after the other."""
    names, out = [], []
    for one in T.listed(item) if isinstance(item, (str, list, tuple)) else [item]:
        r = ras(one)
        out += r.bands()
        names += [r.name if r.bandCount == 1 else "%s_%s" % (r.name, b) for b in r.bandNames]
    return out[0] if len(out) == 1 else out, names


def many(item):
    """The cells of several bands together."""
    bands, names = bands_of(item)
    bands = bands if isinstance(bands, list) else [bands]
    f = analysis(bands)
    seen = Seen.__new__(Seen)
    v = [sample(b, f) for b in bands]
    seen.frame, seen.names, seen.used = f, names, []
    seen.known = np.logical_and.reduce([~np.isnan(b) for b in v])
    if blank(env.mask) is not None:
        seen.known &= burnt(env.mask, f)
    seen.x = np.stack([b[seen.known] for b in v], 1)
    return seen


def likely(seen, classes, weights=None):
    means, spreads = [c["mean"] for c in classes], [c["covariance"] for c in classes]
    values = np.array([c["value"] for c in classes])
    return coloured(seen.classes(values[seen.by(lambda x: C.likelihoods(x, means, spreads, weights)[0].argmax(1))]), classes)


@gives(2, out="Output_classified_raster")
def IsoClusterUnsupervisedClassification(Input_raster_bands, Number_of_classes, Minimum_class_size=20, Sample_interval=10, Output_signature_file=None):
    seen = many(Input_raster_bands)
    step = int(number(Sample_interval, "Sample interval", 10, 1))
    classes = grouped(thinned(seen, step), int(Number_of_classes), 20, int(number(Minimum_class_size, "Minimum class size", 20)), step)
    if blank(Output_signature_file) is not None:
        signatures(classes, seen.names, Output_signature_file)
    return likely(seen, classes)


@tool("sa.IsoCluster", "ia.IsoCluster")
def IsoCluster(in_raster_bands, out_signature_file, number_classes, number_iterations=20, min_class_size=20, sample_interval=10):
    seen = many(in_raster_bands)
    step = int(number(sample_interval, "Sample interval", 10, 1))
    return T.Result(signatures(grouped(thinned(seen, step), int(number_classes), int(number(number_iterations, "Number of iterations", 20, 1)), int(number(min_class_size, "Minimum class size", 20)), step), seen.names, out_signature_file))


@tool("sa.CreateSignatures", "ia.CreateSignatures")
def CreateSignatures(in_raster_bands, in_samples, out_signature_file, compute_covariance="COVARIANCE", sample_field=None):
    if not agreed(compute_covariance, "COVARIANCE", True):
        cannot("CreateSignatures without covariances")
    seen = many(in_raster_bands)
    r = ras(in_samples, False)
    if r is not None:
        codes, names = by_field(r, sample(r, seen.frame), sample_field)[seen.known], {}
    else:
        d, ids = T.find(in_samples)
        _, g = placed(in_samples, seen.frame.sr)
        value, _, texts, _ = valued(d, ids, sample_field if blank(sample_field) is not None else "OBJECTID")
        v = np.full(seen.known.shape, np.nan)
        for i, shape in g.items():
            if i in value:
                v[cells(shape, seen.frame)] = value[i]
        codes, names = v[seen.known], {n: t for t, n in (texts or {}).items()}
    classes = []
    for k in np.unique(codes[~np.isnan(codes)]):
        x = seen.x[codes == k]
        if len(x) < 2:
            note("Class %d has one cell only and was left out." % k)
            continue
        classes.append({"value": int(k), "cells": len(x), "name": str(names.get(k, int(k))), "mean": x.mean(0).tolist(), "covariance": C.spread(x).tolist()})
    if not classes:
        raise ExecuteError("No sample lies on the rasters.")
    return T.Result(signatures(classes, seen.names, out_signature_file))


@gives(2, "MaximumLikelihoodClassification", out="out_classified_raster")
def MLClassify(in_raster_bands, in_signature_file, reject_fraction="0.0", a_priori_probabilities="EQUAL", in_a_priori_file=None, out_confidence_raster=None):
    if blank(in_a_priori_file) is not None or chosen(a_priori_probabilities, "EQUAL") == "FILE":
        cannot("MLClassify with a file of probabilities")
    seen, classes = many(in_raster_bands), read_signatures(in_signature_file)
    if len(classes[0]["mean"]) != seen.x.shape[1]:
        raise ExecuteError("The signature file is for %d bands, and there are %d." % (len(classes[0]["mean"]), seen.x.shape[1]))
    size = np.array([c["cells"] for c in classes], float)
    weights = size / size.sum() if chosen(a_priori_probabilities, "EQUAL") == "SAMPLE" else None
    reject = number(reject_fraction, "Reject fraction", 0.0)
    if not reject and blank(out_confidence_raster) is None:
        return likely(seen, classes, weights)
    from scipy.stats import chi2
    how, far = C.likelihoods(seen.x, [c["mean"] for c in classes], [c["covariance"] for c in classes], weights)
    best = how.argmax(1)
    sure = chi2.sf(far[np.arange(len(best)), best], seen.x.shape[1])  # the share of its class that lies further out
    values = np.array([c["value"] for c in classes], float)[best]
    values[sure < reject] = np.nan
    if blank(out_confidence_raster) is not None:
        steps = np.array([0.995, 0.99, 0.975, 0.95, 0.9, 0.75, 0.5, 0.25, 0.1, 0.05, 0.025, 0.01, 0.005])
        put(seen.classes(1 + (sure[:, None] < steps).sum(1)), out_confidence_raster)
    return coloured(seen.classes(values), classes)


# --- how right it is


def class_at(item, f=None, xy=None):
    """The class of places, from a raster of classes or from training features; -1 where there is none."""
    r = ras(item, False)
    if r is not None:
        return np.nan_to_num(read_at(r.nan(), r.frame, xy(r.frame.sr)), nan=-1).astype(int)
    d, _, sr = features(item)
    field = field_of(d, "classvalue", "value", "classcode")
    if field is None:
        raise ExecuteError("The features need a field Classvalue with the number of the class.")
    out, at = np.full(len(xy(sr)), -1), shapely.points(xy(sr))
    for i, g in placed(item, sr)[1].items():
        out[shapely.intersects(g, at)] = int(d.get(i, field.name) or 0)
    return out


@tool("sa.CreateAccuracyAssessmentPoints", "ia.CreateAccuracyAssessmentPoints")
def CreateAccuracyAssessmentPoints(in_class_data, out_points, target_field="CLASSIFIED", num_random_points=500, sampling="STRATIFIED_RANDOM", polygon_dimension_field=None, geometry_type=None):
    timeless(polygon_dimension_field)
    if chosen(geometry_type, "POINT") != "POINT":
        cannot("CreateAccuracyAssessmentPoints with %s" % geometry_type)
    how, target = chosen(sampling, "STRATIFIED_RANDOM"), chosen(target_field, "CLASSIFIED")
    if how not in ("STRATIFIED_RANDOM", "EQUALIZED_STRATIFIED_RANDOM", "RANDOM") or target not in ("CLASSIFIED", "GROUND_TRUTH"):
        raise ExecuteError("Unknown sampling or target field.")
    count, rng = int(number(num_random_points, "Number of Random Points", 500, 1)), seeded()
    r = ras(in_class_data, False)
    if r is not None:
        v, f = r.nan(), r.frame
    else:
        _, g, sr = features(in_class_data)
        f = plan(g, None, sr)
        _, order = samples(in_class_data, f)
        v = np.where(order < 0, np.nan, order.astype(float))
    flat = v.ravel()
    inside = np.flatnonzero(~np.isnan(flat))
    if not len(inside):
        raise ExecuteError("The class data has no cells with a class.")
    values, sizes = np.unique(flat[inside], return_counts=True)
    if how == "RANDOM":
        at = rng.choice(inside, min(count, len(inside)), replace=False)
    else:
        many_ = np.maximum(np.round(count * sizes / sizes.sum()), 10) if how == "STRATIFIED_RANDOM" else np.full(len(values), max(1, count // len(values)))
        at = np.concatenate([rng.choice(inside[flat[inside] == k], int(min(n, s)), replace=False) for k, n, s in zip(values, many_, sizes)])
    row, col = np.divmod(at, f.cols)
    jitter = rng.random((2, len(at)))
    x, y = f.x + (col + jitter[0]) * f.cx, f.top - (row + jitter[1]) * f.cy
    out = T.new(out_points, "Point", f.sr, [Field("Classified", "Integer"), Field("GrndTruth", "Integer")])
    for a, b, k in zip(x.tolist(), y.tolist(), flat[at].astype(int).tolist()):
        out.add({"Classified": k if target == "CLASSIFIED" else -1, "GrndTruth": k if target != "CLASSIFIED" else -1}, shapely.Point(a, b))
    return T.Result(out.path)


@tool("sa.UpdateAccuracyAssessmentPoints", "ia.UpdateAccuracyAssessmentPoints")
def UpdateAccuracyAssessmentPoints(in_class_data, in_points, out_points, target_field="CLASSIFIED", polygon_dimension_field=None, point_dimension_field=None):
    timeless(polygon_dimension_field), timeless(point_dimension_field)
    d, ids = T.find(in_points)
    names = [field_of(d, "classified"), field_of(d, "grndtruth")]
    if None in names or d.shape != "Point":
        raise ExecuteError("The points need the fields Classified and GrndTruth.")
    target = names[chosen(target_field, "CLASSIFIED") != "CLASSIFIED"].name
    own = T.shapes(d, ids, d.sr)
    got = class_at(in_class_data, xy=lambda sr: shapely.get_coordinates(list(T.shapes(d, ids, sr).values())))
    out = T.new(out_points, "Point", d.sr, [f.copy() for f in names])
    for (i, g), k in zip(own.items(), got.tolist()):
        out.add({**{f.name: d.get(i, f.name) for f in names}, target: k}, g)
    return T.Result(out.path)


@tool("sa.ComputeConfusionMatrix", "ia.ComputeConfusionMatrix")
def ComputeConfusionMatrix(in_accuracy_assessment_points, out_confusion_matrix):
    d, ids = T.find(in_accuracy_assessment_points)
    said, true = field_of(d, "classified"), field_of(d, "grndtruth")
    if said is None or true is None:
        raise ExecuteError("The points need the fields Classified and GrndTruth.")
    pairs = [(d.get(i, said.name), d.get(i, true.name)) for i in ids]
    left = [p for p in pairs if None in p or min(p) < 0]
    pairs = [p for p in pairs if None not in p and min(p) >= 0]
    if left:
        note("%d points have no class or no ground truth and were left out." % len(left))
    if not pairs:
        raise ExecuteError("No point has both a class and a ground truth.")
    k = sorted({int(v) for p in pairs for v in p})
    m = np.zeros((len(k), len(k)))
    for a, b in pairs:
        m[k.index(int(a)), k.index(int(b))] += 1
    total, along, down = m.sum(), m.sum(1), m.sum(0)
    chance = (along * down).sum() / total ** 2
    right = np.trace(m) / total
    kappa = (right - chance) / (1 - chance) if chance < 1 else 1.0
    names = ["C_%d" % v for v in k]
    out = T.new(out_confusion_matrix, None, None, [Field("ClassValue", "String", 255), *(Field(n, "Double") for n in names), Field("Total", "Double"), Field("U_Accuracy", "Double"), Field("Kappa", "Double")])
    share = lambda a, b: float(a / b) if b else 0.0
    for i, n in enumerate(names):
        out.add({"ClassValue": n, **dict(zip(names, m[i].tolist())), "Total": float(along[i]), "U_Accuracy": share(m[i, i], along[i]), "Kappa": 0.0})
    out.add({"ClassValue": "Total", **dict(zip(names, down.tolist())), "Total": float(total), "U_Accuracy": 0.0, "Kappa": 0.0})
    out.add({"ClassValue": "P_Accuracy", **{n: share(m[i, i], down[i]) for i, n in enumerate(names)}, "Total": 0.0, "U_Accuracy": float(right), "Kappa": 0.0})
    out.add({"ClassValue": "Kappa", **{n: 0.0 for n in names}, "Total": 0.0, "U_Accuracy": 0.0, "Kappa": float(kappa)})
    state.say(0, "%d of %d points are right (%.1f %%), kappa %.3f." % (np.trace(m), total, 100 * right, kappa))
    return T.Result(out.path)
