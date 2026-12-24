"""The toolbox's algorithms that make rasters: QGIS's own, and those of its GDAL provider over osgeo/gdal.py."""
import math
import os

from . import _host
from . import _raster as R
from ._native import INT, REAL, Kind, alg
from ._raster import np
from .core import (QgsCoordinateTransform, QgsField, QgsGeometry, QgsPoint, QgsPointXY, QgsProcessingException, QgsProject, QgsRasterLayer,
                   QgsRectangle, QgsVectorFileWriter)
from .core._rasterfile import formula, grid_of

_KINDS_QGIS = (1, 3, 2, 5, 4, 6, 7, 8, 9, 10, 11, 14)  # the order of their choices
_KINDS_GDAL = (1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11, 14)
_WAYS = ('near', 'bilinear', 'cubic', 'cubicspline', 'lanczos', 'average', 'mode', 'max', 'min', 'med', 'q1', 'q3')


def _options(a):
    text = a.asString('CREATION_OPTIONS') or (a.asString('OPTIONS') if a._d('OPTIONS') else a.asString('CREATE_OPTIONS') if a._d('CREATE_OPTIONS') else '')
    return [o for o in text.split('|') if o]


def _number(a, name):
    """An optional number: None where it isn't given."""
    v = a.p[name] if name in a.p else a._d(name).defaultValue()
    return None if v in (None, '') else a.asDouble(name)


def _kind(k):
    if k not in R.KINDS:
        raise QgsProcessingException(f'Cells of the kind {R.KIND_NAMES[k]} can\'t be made in the browser')
    return k


def _put(a, grid):
    path = a.asOutputLayer('OUTPUT')
    grid.save(path, _options(a) if a._d('CREATION_OPTIONS') else ())
    a.got['OUTPUT'] = path


# QGIS's own


def _terrain(kind, **more):
    def go(a):
        g = R.Grid.of(a.raster())
        out = g.like((6,), -9999)
        v = R.terrain(kind, g.bands[0].numbers(), *g.cell(), a.asDouble('Z_FACTOR'), **{k: a.asDouble(n) for k, n in more.items()})
        out.bands[0].values = R.cast(R.filled(v, -9999), 6)
        _put(a, out)
    return go


alg('native:slope', 'Slope', 'Slope')(_terrain('slope'))
alg('native:aspect', 'Aspect', 'Aspect')(_terrain('aspect'))
alg('native:hillshade', 'Hillshade', 'Hillshade', V_ANGLE='Vertical angle')(_terrain('hillshade', azimuth='AZIMUTH', zenith='V_ANGLE'))
alg('native:ruggednessindex', 'Ruggedness index', 'Ruggedness')(_terrain('ruggedness'))


def _calculate(a, cell='CELL_SIZE'):
    layers = [x for x in a.asLayerList('LAYERS') if isinstance(x, QgsRasterLayer)]
    crs = a.asCrs('CRS')
    if not crs.isValid():
        crs = layers[0].crs() if layers else QgsProject.instance().crs()
    box = a.asExtent('EXTENT', crs)
    if box.isNull():
        box = QgsRectangle()
        for lay in layers:
            r = QgsCoordinateTransform(lay.crs(), crs).transformBoundingBox(lay.extent())
            box.combineExtentWith(r)
    size = _number(a, cell) or 0
    if size <= 0:
        for lay in layers:
            r = lay.extent() if lay.crs() == crs else QgsCoordinateTransform(lay.crs(), crs).transformBoundingBox(lay.extent())
            one = r.width() / lay.width()
            size = min(size, one) if size > 0 else one
    if size <= 0:
        raise QgsProcessingException('No raster layer selected')
    w, h = max(1, round(box.width() / size)), max(1, round(box.height() / size))
    bands = {f'{lay.name()}@{n}': (g, n) for lay in layers for g in [R.Grid.of(lay)] for n in range(1, len(g.bands) + 1)}
    if a.a.name().startswith('modeler'):
        bands.update({f'{chr(65 + i)}@{n}': (R.Grid.of(lay), n) for i, lay in enumerate(layers) for n in range(1, lay.bandCount() + 1)})
    try:
        return formula(a.asString('EXPRESSION'), bands, grid_of(box, w, h, crs))
    except R.CalcError as e:
        raise QgsProcessingException(f'Error parsing formula: {e}') from None


for _n, _t in (('native:rastercalc', 'Raster calculator'), ('native:modelerrastercalc', 'Raster calculator'), ('qgis:rastercalculator', 'Raster calculator')):
    alg(_n, _t, 'Calculated')(lambda a, cell='CELLSIZE' if _n[0] == 'q' else 'CELL_SIZE': _put(a, _calculate(a, cell)))


@alg('native:virtualrastercalc', 'Raster calculator (virtual)', LAYER_NAME='Output layer name')
def _virtual(a):
    g, name = _calculate(a), a.asString('LAYER_NAME') or a.asString('EXPRESSION')
    path = a.a.parameterDefinition('LAYERS') and _temporary('virtual.tif')
    g.save(path)
    from .core import QgsProcessingContext

    a.c.addLayerToLoadOnCompletion(path, QgsProcessingContext.LayerDetails(name, a.c.project(), 'OUTPUT'))
    a.got['OUTPUT'] = path


def _temporary(name):
    from .core import QgsProcessingUtils

    return QgsProcessingUtils.generateTempFilename(name)


@alg('native:reclassifybytable', 'Reclassify by table', 'Reclassified raster', TABLE='Reclassification table', NO_DATA='Output NoData value',
     NODATA_FOR_MISSING='Use NoData when no range matches value')
def _reclassify(a):
    g, rows = R.Grid.of(a.raster('INPUT_RASTER')), a.asMatrix('TABLE')
    if len(rows) % 3:
        raise QgsProcessingException('Invalid value for TABLE: list must contain a multiple of 3 elements (found ' + str(len(rows)) + ')')

    def end(v, otherwise):
        return otherwise if v is None or str(v).strip() == '' else float(v)

    table = [(end(rows[i], -math.inf), end(rows[i + 1], math.inf), float(rows[i + 2])) for i in range(0, len(rows), 3)]
    none, way, b = a.asDouble('NO_DATA'), a.asEnum('RANGE_BOUNDARIES'), g.bands[a.asInt('RASTER_BAND') - 1]
    v = b.numbers()
    got, done = np.full(v.shape, none) if a.asBool('NODATA_FOR_MISSING') else np.where(np.isnan(v), none, v), np.isnan(v)
    for low, high, to in table:
        over = v >= low if way in (1, 2) or low == -math.inf else v > low
        under = v <= high if way in (0, 2) or high == math.inf else v < high
        hit = ~done & over & under
        got, done = np.where(hit, to, got), done | hit
    out = g.like((_kind(_KINDS_QGIS[a.asEnum('DATA_TYPE')]),), none)
    out.bands[0].values = R.cast(got, out.bands[0].kind)
    _put(a, out)


@alg('native:fillnodata', 'Fill NoData cells', 'Output raster')
def _fill_with(a):
    g = R.Grid.of(a.raster())
    b = g.bands[a.asInt('BAND') - 1]
    out = g.like((b.kind,))
    out.bands[0].values = np.where(b.good(), b.values, R.cast(np.float64(a.asDouble('FILL_VALUE')), b.kind))
    _put(a, out)


@alg('native:createconstantrasterlayer', 'Create constant raster layer', 'Constant', NUMBER='Constant value', OUTPUT_TYPE='Output raster data type')
def _constant(a):
    crs = a.asCrs('TARGET_CRS')
    box, size = a.asExtent('EXTENT', crs), a.asDouble('PIXEL_SIZE')
    if size <= 0:
        raise QgsProcessingException('Pixel size must be greater than 0')
    kind, v = _KINDS_QGIS[a.asEnum('OUTPUT_TYPE')], a.asDouble('NUMBER')
    w, h = max(1, int(box.width() / size + 0.5)), max(1, int(box.height() / size + 0.5))
    g = R.Grid(w, h, (box.xMinimum(), size, 0.0, box.yMaximum(), 0.0, -size), crs, (kind,))
    g.bands[0].values = np.full((h, w), R.cast(np.float64(v), kind)[()])
    _put(a, g)


@alg('native:rescaleraster', 'Rescale raster', 'Rescaled', MINIMUM='New minimum value', MAXIMUM='New maximum value', NODATA='New NoData value')
def _rescale(a):
    g = R.Grid.of(a.raster())
    b = g.bands[a.asInt('BAND') - 1]
    v, none = b.numbers(), _number(a, 'NODATA')
    none = (b.nodata if b.nodata is not None else math.nan) if none is None else none
    low, high, to, top = np.nanmin(v), np.nanmax(v), a.asDouble('MINIMUM'), a.asDouble('MAXIMUM')
    out = g.like((6,), none)
    out.bands[0].values = R.cast(R.filled((v - low) * (top - to) / (high - low) + to, none), 6)
    _put(a, out)


# The GDAL provider's


def _dataset(a, name='INPUT'):
    from osgeo import gdal

    layer = a.raster(name)
    return gdal.Dataset(R.Grid.of(layer), layer.source())


def _type(a, name='DATA_TYPE', same=True):
    i = a.asEnum(name)
    return (None if i == 0 else _kind(_KINDS_GDAL[i - 1])) if same else _kind(_KINDS_GDAL[i])


def _done(a, ds, path):
    from osgeo import gdal

    if ds is None:
        raise QgsProcessingException(gdal.GetLastErrorMsg() or 'GDAL could not make the raster')
    ds.FlushCache()
    a.got['OUTPUT'] = path


def _valid(crs):
    return crs if crs.isValid() else None


@alg('gdal:warpreproject', 'Warp (reproject)', 'Reprojected', NODATA='NoData value for output bands')
def _warp(a):
    from osgeo import gdal

    path, res = a.asOutputLayer('OUTPUT'), _number(a, 'TARGET_RESOLUTION')
    box = a.asExtent('TARGET_EXTENT')
    _done(a, gdal.Warp(path, _dataset(a), options=gdal.WarpOptions(
        a.asString('EXTRA') or None, srcSRS=_valid(a.asCrs('SOURCE_CRS')), dstSRS=_valid(a.asCrs('TARGET_CRS')), resampleAlg=_WAYS[a.asEnum('RESAMPLING')],
        dstNodata=_number(a, 'NODATA'), xRes=res, yRes=res, outputType=_type(a), creationOptions=_options(a),
        outputBounds=None if box.isNull() else (box.xMinimum(), box.yMinimum(), box.xMaximum(), box.yMaximum()),
        outputBoundsSRS=None if box.isNull() else _valid(a.asCrs('TARGET_EXTENT_CRS')))), path)


@alg('gdal:cliprasterbymasklayer', 'Clip raster by mask layer', 'Clipped (mask)', MASK='Mask layer', KEEP_RESOLUTION='Keep resolution of input raster',
     CROP_TO_CUTLINE='Match the extent of the clipped raster to the extent of the mask layer')
def _clip_mask(a):
    from osgeo import gdal

    path, layer = a.asOutputLayer('OUTPUT'), a.raster()
    res = (layer.rasterUnitsPerPixelX(), layer.rasterUnitsPerPixelY()) if a.asBool('KEEP_RESOLUTION') else (
        a.asDouble('X_RESOLUTION'), a.asDouble('Y_RESOLUTION')) if a.asBool('SET_RESOLUTION') else (None, None)
    box = a.asExtent('TARGET_EXTENT')
    o = gdal.WarpOptions(a.asString('EXTRA') or None, srcSRS=_valid(a.asCrs('SOURCE_CRS')), dstSRS=_valid(a.asCrs('TARGET_CRS')), dstNodata=_number(a, 'NODATA'),
                         dstAlpha=a.asBool('ALPHA_BAND') or None, cropToCutline=a.asBool('CROP_TO_CUTLINE') or None, xRes=res[0], yRes=res[1],
                         targetAlignedPixels=a.asBool('KEEP_RESOLUTION') or None, outputType=_type(a), creationOptions=_options(a),
                         outputBounds=None if box.isNull() else (box.xMinimum(), box.yMinimum(), box.xMaximum(), box.yMaximum()))
    o['cutlineDSName'] = a.source('MASK')
    _done(a, gdal.Warp(path, _dataset(a), options=o), path)


@alg('gdal:cliprasterbyextent', 'Clip raster by extent', 'Clipped (extent)', PROJWIN='Clipping extent', OVERCRS='Override the projection for the output file')
def _clip_box(a):
    from osgeo import gdal

    path, box = a.asOutputLayer('OUTPUT'), a.asExtent('PROJWIN', a.raster().crs())
    _done(a, gdal.Translate(path, _dataset(a), options=gdal.TranslateOptions(
        a.asString('EXTRA') or None, projWin=(box.xMinimum(), box.yMaximum(), box.xMaximum(), box.yMinimum()), noData=_number(a, 'NODATA'), outputType=_type(a),
        outputSRS=_valid(a._d('PROJWIN') and QgsProject.instance().crs()) if a.asBool('OVERCRS') else None, creationOptions=_options(a))), path)


@alg('gdal:translate', 'Translate (convert format)', 'Converted')
def _translate(a):
    from osgeo import gdal

    path = a.asOutputLayer('OUTPUT')
    _done(a, gdal.Translate(path, _dataset(a), options=gdal.TranslateOptions(
        a.asString('EXTRA') or None, outputSRS=_valid(a.asCrs('TARGET_CRS')), noData=_number(a, 'NODATA'), outputType=_type(a), creationOptions=_options(a))), path)


@alg('gdal:rasterize', 'Rasterize (vector to raster)', 'Rasterized', FIELD='Field to use for a burn-in value', BURN='A fixed value to burn', UNITS='Output raster size units',
     WIDTH='Width/Horizontal resolution', HEIGHT='Height/Vertical resolution', INIT='Pre-initialize the output image with value', INVERT='Invert rasterization')
def _rasterize(a):
    from osgeo import gdal

    s, path, box = a.source(), a.asOutputLayer('OUTPUT'), a.asExtent('EXTENT', a.source().sourceCrs())
    w, h, field = a.asDouble('WIDTH'), a.asDouble('HEIGHT'), (a.asFields('FIELD') or [None])[0]
    o = gdal.RasterizeOptions(a.asString('EXTRA') or None, attribute=field, burnValues=None if field else [a.asDouble('BURN')], noData=_number(a, 'NODATA') or 0.0,
                              initValues=_number(a, 'INIT'), inverse=a.asBool('INVERT') or None, useZ=a.asBool('USE_Z') or None, outputType=_type(a, same=False),
                              creationOptions=_options(a), outputBounds=None if box.isNull() else (box.xMinimum(), box.yMinimum(), box.xMaximum(), box.yMaximum()))
    o['_res' if a.asEnum('UNITS') else '_size'] = [w, h]
    _done(a, gdal.Rasterize(path, _layer(s), options=o), path)


def _layer(source):
    """A feature source with what the rasterizer asks of a layer."""
    if not hasattr(source, 'crs'):
        source.crs = source.sourceCrs
    return source


def _over(a, **o):
    from osgeo import gdal

    layer = a.raster('INPUT_RASTER')
    path = layer.source()
    ds = gdal.Open(path, gdal.GA_Update)
    if ds is None:
        raise QgsProcessingException(f'{path} can\'t be changed: it isn\'t a file here')
    gdal.Rasterize(ds, _layer(a.source()), options=gdal.RasterizeOptions(a.asString('EXTRA') or None, add=a.asBool('ADD') or None, **o))
    _done(a, ds, path)


alg('gdal:rasterize_over', 'Rasterize (overwrite with attribute)')(lambda a: _over(a, attribute=a.asFields('FIELD')[0]))
alg('gdal:rasterize_over_fixed_value', 'Rasterize (overwrite with fixed value)')(lambda a: _over(a, burnValues=[a.asDouble('BURN')]))


def _vector(a, fields, kind, crs, rows):
    s = a.sink([QgsField('fid', INT), *fields], kind, crs)
    for i, (g, *values) in enumerate(rows):
        s.add(g, [i + 1, *values])


@alg('gdal:polygonize', 'Polygonize (raster to vector)', 'Vectorized', FIELD='Name of the field to create')
def _polygonize(a):
    layer = a.raster()
    b = R.Grid.of(layer).bands[a.asInt('BAND') - 1]
    _vector(a, [QgsField(a.asString('FIELD') or 'DN', INT)], Kind.Polygon, layer.crs(),
            ((g, int(v)) for g, v in R.polygons(b, None, a.asBool('EIGHT_CONNECTEDNESS'))))


def _shade(kind, title, out, **names):
    def go(a):
        from osgeo import gdal

        asked = {k: a.asBool(n) or None if a._d(n).type() == 'boolean' else a.asDouble(n) for k, n in names.items()}
        percent, thorne = asked.pop('_percent', None), asked.pop('_thorne', None)
        path = a.asOutputLayer('OUTPUT')
        extra = a.asString('EXTRA') if a._d('EXTRA') else ''
        o = gdal.DEMProcessingOptions(extra or None, band=a.asInt('BAND'), computeEdges=a.asBool('COMPUTE_EDGES'), creationOptions=_options(a), **asked,
                                      slopeFormat='percent' if percent else None, alg='ZevenbergenThorne' if thorne else None)
        if kind == 'TRI':
            o['alg'] = 'Riley'
        _done(a, gdal.DEMProcessing(path, _dataset(a), kind, options=o), path)

    alg('gdal:' + title[0], title[1], out)(go)


_shade('slope', ('slope', 'Slope'), 'Slope', scale='SCALE', _percent='AS_PERCENT', _thorne='ZEVENBERGEN')
_shade('aspect', ('aspect', 'Aspect'), 'Aspect', trigonometric='TRIG_ANGLE', zeroForFlat='ZERO_FLAT', _thorne='ZEVENBERGEN')
_shade('hillshade', ('hillshade', 'Hillshade'), 'Hillshade', zFactor='Z_FACTOR', scale='SCALE', azimuth='AZIMUTH', altitude='ALTITUDE', _thorne='ZEVENBERGEN',
       combined='COMBINED', multiDirectional='MULTIDIRECTIONAL')
_shade('TRI', ('triterrainruggednessindex', 'Terrain Ruggedness Index (TRI)'), 'Terrain Ruggedness Index')
_shade('TPI', ('tpitopographicpositionindex', 'Topographic Position Index (TPI)'), 'Terrain Position Index')
_shade('Roughness', ('roughness', 'Roughness'), 'Roughness')


def contours(v, gt, step, base=0.0):
    """(points, height) of each contour: marching squares between the middles of the cells. A square with a corner missing (past the edge too)
    is drawn by quarters round the corners there are, so lines run on halfway into it."""
    p = np.pad(v, 1, constant_values=np.nan)
    corners = np.stack([p[:-1, :-1], p[:-1, 1:], p[1:, 1:], p[1:, :-1]])
    there = ~np.isnan(corners)
    low, high = np.where(there, corners, np.inf).min(0), np.where(there, corners, -np.inf).max(0)
    if not there.any():
        return
    around = ((-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5))

    def squares(r, c):
        """(corners as (x, y, height), the names of the sides after each)"""
        z = corners[:, r, c].tolist()
        at = [(c + dx, r + dy, h) for (dx, dy), h in zip(around, z)]
        side = [(r, c, 'h'), (r, c + 1, 'v'), (r + 1, c, 'h'), (r, c, 'v')]
        if there[:, r, c].all():
            yield at, side
            return
        known = [h for h in z if h == h]
        middle = (c, r, sum(known) / len(known))
        for k in range(4):
            if z[k] == z[k]:
                def half(n):
                    return (at[k][0] + at[n][0]) / 2, (at[k][1] + at[n][1]) / 2, (z[k] + z[n]) / 2 if z[n] == z[n] else z[k]
                after, before = (k + 1) % 4, (k + 3) % 4
                yield [at[k], half(after), middle, half(before)], [side[k], (r, c, k), (r, c, before), side[before]]

    for k in range(math.ceil((low.min() - base) / step), math.floor((high.max() - base) / step) + 1):
        level = base + k * step
        joined, where = {}, {}
        for r, c in zip(*(i.tolist() for i in np.nonzero((low < level) & (high >= level)))):
            for at, side in squares(r, c):
                up = [q[2] >= level for q in at]
                cut = [i for i in range(4) if up[i] != up[(i + 1) % 4]]
                if not cut:
                    continue
                for i in cut:
                    (x0, y0, a), (x1, y1, b) = at[i], at[(i + 1) % 4]
                    t = (level - a) / (b - a)
                    where[side[i]] = R.place(gt, x0 + t * (x1 - x0), y0 + t * (y1 - y0))
                pairs = [cut] if len(cut) == 2 else [(3, 0), (1, 2)] if up[0] != (sum(q[2] for q in at) / 4 >= level) else [(0, 1), (2, 3)]
                for i, j in pairs:
                    joined.setdefault(side[i], []).append(side[j])
                    joined.setdefault(side[j], []).append(side[i])
        ends = [e for e, n in joined.items() if len(n) == 1]
        for start in ends + list(joined):
            if not joined.get(start):
                continue
            line, here = [start], start
            while joined.get(here):
                on = joined[here].pop()
                joined[on].remove(here)
                line.append(on)
                here = on
            yield [where[e] for e in line], level


@alg('gdal:contour', 'Contour', 'Contours', INTERVAL='Interval between contour lines', FIELD_NAME='Attribute name', CREATE_3D='Produce 3D vector')
def _contour(a):
    layer, high = a.raster(), a.asBool('CREATE_3D')
    g = R.Grid.of(layer)
    v = g.bands[a.asInt('BAND') - 1].values.astype('f8') if a.asBool('IGNORE_NODATA') else g.bands[a.asInt('BAND') - 1].numbers()
    if _number(a, 'NODATA') is not None:
        v = np.where(v == _number(a, 'NODATA'), np.nan, v)
    s = a.sink([QgsField('fid', INT), QgsField('ID', INT), QgsField(a.asString('FIELD_NAME') or 'ELEV', REAL)], Kind.LineStringZ if high else Kind.LineString, layer.crs())
    for i, (line, z) in enumerate(contours(v, g.gt, a.asDouble('INTERVAL'), a.asDouble('OFFSET'))):
        s.add(QgsGeometry.fromPolyline([QgsPoint(*p, z) for p in line]) if high else QgsGeometry.fromPolylineXY([QgsPointXY(*p) for p in line]), [i + 1, i, z])


@alg('gdal:rastercalculator', 'Raster calculator', 'Calculated', FORMULA='Calculation in gdalnumeric syntax', RTYPE='Output raster type')
def _numeric(a):
    grids = {k: (R.Grid.of(a.raster('INPUT_' + k)), a.asInt('BAND_' + k) or 1) for k in 'ABCDEF' if a.p.get('INPUT_' + k) not in (None, '')}
    first = grids['A'][0]
    if a.asEnum('EXTENT_OPT') or any((g.width, g.height) != (first.width, first.height) for g, _ in grids.values()):
        _host.absent('gdal:rastercalculator with rasters of different extents', 'the native raster calculator does this')
    kind = _type(a, 'RTYPE', False)
    none = _number(a, 'NO_DATA')
    none = {1: 255, 2: 65535, 3: -32768, 4: 4294967293, 5: -2147483647, 6: 3.402823466e+38, 7: 1.7976931348623158e+308}.get(kind, 0) if none is None else none
    names = {**{n: getattr(np, n) for n in R.load('numpy').__all__ if not n.startswith('_')}, **{k: g.bands[n - 1].values for k, (g, n) in grids.items()}}
    v = np.broadcast_to(np.asarray(eval(a.asString('FORMULA'), {'__builtins__': {}, 'numpy': R.load('numpy'), 'np': R.load('numpy')}, names)), (first.height, first.width))  # noqa: S307
    ok = np.logical_and.reduce([g.bands[n - 1].good() for g, n in grids.values()])
    out = first.like((kind,), none)
    out.bands[0].values = np.where(ok, R.cast(v, kind), R.cast(np.float64(none), kind))
    _put(a, out)


@alg('gdal:proximity', 'Proximity (raster distance)', 'Proximity map', VALUES='A list of pixel values in the source image to be considered target pixels',
     UNITS='Distance units', MAX_DISTANCE='The maximum distance to be generated', REPLACE='Value to be applied to all pixels that are within the -maxdist of target pixels')
def _proximity(a):
    from osgeo import gdal

    src = _dataset(a)
    g, none = src._open(), _number(a, 'NODATA')
    out = g.like((_type(a, same=False),))
    o = ['DISTUNITS=' + ('GEO', 'PIXEL')[a.asEnum('UNITS')]]
    o += [f'VALUES={a.asString("VALUES")}'] if a.asString('VALUES') else []
    o += [f'MAXDIST={a.asDouble("MAX_DISTANCE")}'] if a.asDouble('MAX_DISTANCE') else []
    o += [f'FIXED_BUF_VAL={a.asDouble("REPLACE")}'] if a.asDouble('REPLACE') else []
    ds = gdal.Dataset(out)
    gdal.ComputeProximity(src.GetRasterBand(a.asInt('BAND')), ds.GetRasterBand(1), o + ([f'NODATA={none}'] if none is not None else []))
    _put(a, out)


@alg('gdal:sieve', 'Sieve', 'Sieved')
def _sieve(a):
    g = R.Grid.of(a.raster())
    b, mask = g.bands[0], a.asRasterLayer('MASK_LAYER')
    ok = R.Grid.of(mask).bands[0].values != 0 if mask else np.ones(b.values.shape, bool) if a.asBool('NO_MASK') else b.good()
    out = g.like((b.kind,), b.nodata)
    out.bands[0].values = R.sieve(b.values, ok, a.asInt('THRESHOLD'), a.asBool('EIGHT_CONNECTEDNESS'))
    _put(a, out)


@alg('gdal:fillnodata', 'Fill NoData', 'Filled', DISTANCE='Maximum distance (in pixels) to search out for values to interpolate',
     ITERATIONS='Number of smoothing iterations to run after the interpolation')
def _fill(a):
    g = R.Grid.of(a.raster())
    b, mask = g.bands[a.asInt('BAND') - 1], a.asRasterLayer('MASK_LAYER')
    v, done = R.fill(b.values, R.Grid.of(mask).bands[0].values != 0 if mask else b.good(), a.asInt('DISTANCE'), a.asInt('ITERATIONS'))
    out = g.like((b.kind,), b.nodata)
    out.bands[0].values = R.cast(np.where(done, v, b.values), b.kind)
    _put(a, out)


@alg('gdal:merge', 'Merge', 'Merged', PCT='Grab pseudocolor table from first layer', SEPARATE='Place each input file into a separate band')
def _merge(a):
    grids = [R.Grid.of(x) for x in a.asLayerList('INPUT')]
    if not grids:
        raise QgsProcessingException('No input rasters')
    boxes, first, apart = [g.box() for g in grids], grids[0], a.asBool('SEPARATE')
    box = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    w, h, gt = R.fit(first, first.crs, first.cell(), None, box)
    kind, none, skip = _type(a, same=False), _number(a, 'NODATA_OUTPUT'), _number(a, 'NODATA_INPUT')
    out = R.Grid(w, h, gt, first.crs, [kind] * (len(grids) if apart else len(first.bands)), none)
    for b in out.bands:
        b.values = np.full((h, w), R.cast(np.float64(none or 0), kind)[()])
    for i, g in enumerate(grids):
        for b in g.bands:
            b.nodata = skip
        part = R.Grid(w, h, gt, first.crs)
        part.bands = [out.bands[i]] if apart else out.bands
        R.warp([g], part)
    _put(a, out)


@alg('gdal:buildvirtualraster', 'Build virtual raster', 'Virtual', SEPARATE='Place each input file into a separate band', PROJ_DIFFERENCE='Allow projection difference')
def _mosaic(a):
    from osgeo import gdal

    path = a.asOutputLayer('OUTPUT')
    _done(a, gdal.BuildVRT(path, [gdal.Dataset(R.Grid.of(x), x.source()) for x in a.asLayerList('INPUT')], options=gdal.BuildVRTOptions(
        a.asString('EXTRA') or None, resolution=('average', 'highest', 'lowest')[a.asEnum('RESOLUTION')], separate=a.asBool('SEPARATE') or None,
        outputSRS=_valid(a.asCrs('ASSIGN_CRS')), srcNodata=a.asString('SRC_NODATA') or None, resampleAlg=_WAYS[a.asEnum('RESAMPLING')])), path)


@alg('gdal:assignprojection', 'Assign projection')
def _assign(a):
    path = a.raster().source()
    g = R.Grid.open(path)
    g.crs = a.asCrs('CRS')
    g.save(path)
    a.got['OUTPUT'] = path


@alg('gdal:convertformat', 'Convert format', 'Converted')
def _convert(a):
    s, path = a.source(), a.asOutputLayer('OUTPUT')
    o = QgsVectorFileWriter.SaveVectorOptions()
    o.driverName = QgsVectorFileWriter.driverForExtension(os.path.splitext(path)[1])
    w = QgsVectorFileWriter.create(path, s.fields(), s.wkbType(), s.sourceCrs(), a.c.transformContext(), o)
    if w.hasError():
        raise QgsProcessingException(f'Could not create file: {w.errorMessage()}')
    for f in a.rows(s, None, 2):
        w.addFeature(f)
    del w
    a.got['OUTPUT'] = path
