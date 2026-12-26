"""Checks of image classification on an image whose classes are known: four fields of plain colours with some noise."""
import json
import os

import arcpy
import numpy as np

from arcpy import classifiers as C, raster as R
from arcpy.data import SpatialReference
from arcpy.sa import *  # noqa: F403
from arcpy.state import ExecuteError
from calls import load, stops
from rasters import CHECKS as ALREADY, check as fresh, ok, rows, same
from shapely.geometry import Point, box
from travel import X, Y, put

CHECKS = []
N = np.nan
COLOURS = np.array([[40, 90, 40], [190, 60, 50], [90, 160, 80], [60, 80, 190]], float)


def check(f):
    fresh(f)
    CHECKS.append(ALREADY.pop())
    return f


def image(name="photo", noise=9):
    """60 by 80 cells of 10: a field in each quarter. Gives the quarter of each cell, from 1."""
    r, c = np.indices((60, 80))
    own = (r >= 30) * 2 + (c >= 40)
    v = COLOURS[own] + np.random.default_rng(2).normal(0, noise, (60, 80, 3))
    f = R.Frame(X, Y, 10, 10, 60, 80, SpatialReference(3005))
    R.put(R.stacked([R.made(np.clip(np.rint(v[..., b]), 0, 255), f, True, "U8") for b in range(3)], ["Red", "Green", "Blue"]), "project.gdb/" + name)
    return own + 1


def field(k, x, y, size=80):
    return box(X + x, Y + y, X + x + size, Y + y + size), {"Classname": "Kind %d" % k, "Classvalue": k * 10, "RED": k, "GREEN": 2 * k, "BLUE": 3 * k}


def training():
    load("project.gdb/samples", [field(1, 100, 450), field(2, 600, 450), field(3, 100, 100), field(4, 600, 100), field(4, 650, 50, 40)])


def right(got, own):
    return (got.nan() == own * 10).mean()


@check
def classifiers_learn_the_samples():
    own = image()
    training()
    for name, train in (("ml", TrainMaximumLikelihoodClassifier), ("rt", TrainRandomTreesClassifier), ("svm", TrainSupportVectorMachineClassifier), ("knn", TrainKNearestNeighborClassifier)):
        train("photo", "samples", name + ".ecd")
        got = ClassifyRaster("photo", name + ".ecd")
        ok(name, right(got, own) > 0.99, right(got, own))
    ok("table", [(r["Value"], r["Class_name"], r["Red"], r["Blue"]) for r in got.rows.values()] == [(10 * k, "Kind %d" % k, k, 3 * k) for k in (1, 2, 3, 4)], got.rows)
    ok("the same trees each time", same(ClassifyRaster("photo", "rt.ecd").nan(), ClassifyRaster("photo", "rt.ecd").nan()))
    image("other", 0)
    ok("another image", right(ClassifyRaster("other", "svm.ecd"), own) == 1)
    put("one", np.ones((60, 80)))
    stops(lambda: ClassifyRaster("one", "ml.ecd"), ExecuteError, "trained on 3")  # "another number of bands"
    with open("strange.ecd", "w") as f:
        json.dump({"EsriClassifierDefinitionFile": 0}, f)
    stops(lambda: ClassifyRaster("photo", "strange.ecd"), ExecuteError, "train it again")  # "a file of ArcGIS Pro"
    arcpy.management.Project("samples", "samples84", arcpy.SpatialReference(4326))
    TrainMaximumLikelihoodClassifier("photo", "samples84", "far.ecd")
    ok("samples in another system", right(ClassifyRaster("photo", "far.ecd"), own) > 0.99)


@check
def groups_without_samples():
    own = image()
    got = IsoClusterUnsupervisedClassification("photo", 4, 20, 2, "found.gsg").nan()
    pairs = {(int(a), int(b)) for a, b in zip(own[2:-2:5].ravel(), got[2:-2:5].ravel())}
    share = np.mean([max((got[own == k] == j).mean() for j in (1, 2, 3, 4)) for k in (1, 2, 3, 4)])
    ok("each field a class of its own", share > 0.98 and len(np.unique(got)) == 4, (share, len(pairs)))
    ok("by its file", same(MLClassify("photo", "found.gsg").nan(), got))
    TrainIsoClusterClassifier("photo", 4, "iso.ecd", skip_factor=2)
    ok("as a classifier", len(np.unique(ClassifyRaster("photo", "iso.ecd").nan())) == 4)
    IsoCluster("photo", "again.gsg", 4, 20, 20, 2)
    ok("the file alone", same(MLClassify("photo", "again.gsg").nan(), got))


@check
def signatures_by_hand():
    put("a", [[1, 2, 3, 10], [1, 2, 3, 12]]), put("b", [[2, 1, 3, 20], [4, 3, 1, 24]]), put("s", [[1, 1, 1, 2], [1, 1, 1, 2]])
    CreateSignatures("a;b", "s", "s.gsg")
    from arcpy.imagery import read_signatures
    one, two = read_signatures("s.gsg")
    a, b = np.array([1, 2, 3, 1, 2, 3.0]), np.array([2, 1, 3, 4, 3, 1.0])
    ok("means", same(one["mean"], [2, 14 / 6]) and same(two["mean"], [11, 22]) and one["cells"] == 6, one)
    ok("spread", np.allclose(one["covariance"], np.cov(a, b), atol=1e-4), one["covariance"])
    got = MLClassify("a;b", "s.gsg", 0, "EQUAL", None, "sure").nan()
    ok("classes", same(got, [[1, 1, 1, 2], [1, 1, 1, 2]]), got)
    ok("how sure", arcpy.Raster("sure").nan().min() >= 1 and arcpy.Raster("sure").nan().max() <= 14)
    put("a", [[1, 2, 3, 10], [1, 200, 3, 12]])
    ok("too far from any", np.isnan(MLClassify("a;b", "s.gsg", 0.01).nan()[1, 1]))


@check
def segments_of_an_image():
    own = image()
    got = SegmentMeanShift("photo", 12, 15, 20)
    v = np.stack([b.nan() for b in got.bands()], -1)
    ok("one colour a field", len(np.unique(v.reshape(-1, 3), axis=0)) == 4, len(np.unique(v.reshape(-1, 3), axis=0)))
    ok("its own mean", np.abs(v - COLOURS[own - 1]).max() < 1.5, np.abs(v - COLOURS[own - 1]).max())
    stops(lambda: SegmentMeanShift("photo", 25), ExecuteError, "1.0 to 20.0")  # "more than its scale"
    got.save("project.gdb/parts")
    training()
    TrainSupportVectorMachineClassifier("parts", "samples", "parts.ecd", "photo", 500, "COLOR;MEAN;STD;COUNT;COMPACTNESS;RECTANGULARITY")
    ok("by segments", right(ClassifyRaster("parts", "parts.ecd", "photo"), own) == 1)
    with open("parts.ecd") as f:
        kept = json.load(f)
    x = np.array(kept["classes"][0]["rows"][0])
    a = image()
    photo = np.stack([b.nan() for b in arcpy.Raster("photo").bands()], -1)[a == 1]
    ok("means and spreads", np.allclose(x[3:9:2], photo.mean(0), atol=1e-4) and np.allclose(x[4:9:2], photo.std(0), atol=1e-4), x)
    # A field of 400 by 300: its area against that of a circle with the same edge.
    ok("size and form", np.allclose(x[9:], [1200, 4 * np.pi * 400 * 300 / 1400 ** 2, 1], atol=1e-4), x[9:])


@check
def small_steps_do_not_join_what_is_far_apart():
    from arcpy import classifiers
    ramp = np.repeat(np.repeat(np.arange(0, 250, 5.0)[None, :, None], 12, 0), 3, 2)
    got = classifiers.segments(ramp, np.ones(ramp.shape[:2], bool), 22, 20)
    spread = [np.ptp(ramp[got == k][:, 0]) for k in np.unique(got)]
    ok("no patch from dark to light", 4 <= len(spread) <= 25 and max(spread) <= 45, spread)
    ok("one patch where all is alike", len(np.unique(classifiers.segments(np.ones((9, 9, 3)), np.ones((9, 9), bool), 22, 20))) == 1)


@check
def how_right_it_is():
    own = image()
    put("classes", own * 10.0), put("truth", np.where(np.indices(own.shape)[1] < 10, 20, own * 10.0))
    CreateAccuracyAssessmentPoints("classes", "points", "CLASSIFIED", 200)
    got = rows("points", "Classified", "GrndTruth")
    ok("in proportion", [sum(a == k for a, _ in got) for k in (10, 20, 30, 40)] == [50] * 4 and all(b == -1 for _, b in got))
    UpdateAccuracyAssessmentPoints("truth", "points", "checked", "GROUND_TRUTH")
    pairs = rows("checked", "Classified", "GrndTruth")
    wrong = sum(a != b for a, b in pairs)
    ok("both", 0 < wrong < 60 and all(b == a or b == 20 for a, b in pairs), wrong)
    ComputeConfusionMatrix("checked", "matrix")
    table = {r[0]: r[1:] for r in rows("matrix", "ClassValue", "C_10", "C_20", "C_30", "C_40", "Total", "U_Accuracy", "Kappa")}
    ok("all of it", abs(table["P_Accuracy"][5] - (1 - wrong / 200)) < 1e-9 and table["C_20"][1] == 50 and table["Total"][4] == 200, table)
    # Cohen's example: 20 and 15 right of 50, 5 and 10 wrong, kappa 0.4.
    load("project.gdb/small", [(Point(X, Y), {"Classified": a, "GrndTruth": b}) for a, b, n in ((1, 1, 20), (1, 2, 5), (2, 1, 10), (2, 2, 15)) for _ in range(n)])
    ComputeConfusionMatrix("small", "m2")
    last = rows("m2", "ClassValue", "Kappa")[-1]
    ok("kappa", last[0] == "Kappa" and abs(last[1] - 0.4) < 1e-9, last)
    CreateAccuracyAssessmentPoints("classes", "even", "GROUND_TRUTH", 40, "EQUALIZED_STRATIFIED_RANDOM")
    ok("as many of each", sorted(b for _, b in rows("even", "Classified", "GrndTruth")) == [10] * 10 + [20] * 10 + [30] * 10 + [40] * 10)


@check
def trees_and_vectors_beside_plain_ways():
    """A ring round a disc, which no straight line parts."""
    rng = np.random.default_rng(4)
    r, a = rng.uniform(0, 2, 2000), rng.uniform(0, 2 * np.pi, 2000)
    x, y = np.c_[r * np.cos(a), r * np.sin(a)], (r > 1).astype(int)
    for name, f in (("vectors", C.Support(x[:800], y[:800]).classify), ("trees", C.Forest(x[:800], y[:800]).classify), ("neighbours", lambda q: C.neighbours(x[:800], y[:800], 3, q))):
        share = (f(x[800:]) == y[800:]).mean()
        ok(name, share > 0.95, share)
    ok("no two classes", (C.Support(x, y * 0).classify(x) == 0).all())
    k = 5
    d = ((x[800:900, None] - x[None, :800]) ** 2).sum(-1).argsort(1)[:, :k]
    ok("the vote", (C.neighbours(x[:800], y[:800], k, x[800:900]) == (y[:800][d].mean(1) > 0.5)).all())
