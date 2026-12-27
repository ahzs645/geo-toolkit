/**
 * The two inputs of Spatial Analyst that hold a table of layers: what a form keeps as text, as ArcGIS does, and the
 * stand-in reads.
 */
const quote = (text: string) => "'" + text.replace(/['"]/g, '') + "'"
const word = (text: string) => (/^[^\s;()'"]+$/.test(text) ? text : quote(text))
const plain = (mark: string) => (/^['"]/.test(mark) ? mark.slice(1, -1) : mark)

/** A raster of Weighted Overlay. A remap row is a value and its place on the scale, or a range and its place. */
export type WeightedRaster = { raster: string; influence: string; field: string; remap: string[][] }
export type WeightedTable = { rasters: WeightedRaster[]; scale: [from: string, to: string, by: string] }
const usual: WeightedTable['scale'] = ['1', '9', '1']

/** "('slope' 60 'Value' (1 9; 2 5; NODATA NODATA); 'land' 40 'Name' (forest 5)); 1 9 1" as a table. */
export function readWeightedTable(text: string): WeightedTable {
  const marks = text.match(/'[^']*'|"[^"]*"|[();]|[^\s();'"]+/g) ?? []
  const rasters: WeightedRaster[] = []
  let at = 1
  if (marks[0] !== '(') return { rasters, scale: [...usual] }
  while (at < marks.length && marks[at] !== ')') {
    if (marks[at] === ';') {
      at++
      continue
    }
    const [raster, influence, field] = marks.slice(at, at + 3).map(plain)
    const remap: string[][] = [[]]
    for (at += 4; at < marks.length && marks[at] !== ')'; at++)
      if (marks[at] === ';') remap.push([])
      else remap.at(-1)!.push(plain(marks[at]))
    at++
    rasters.push({ raster, influence, field, remap: remap.filter((row) => row.length > 1) })
  }
  const scale = marks.slice(at + 1).filter((mark) => mark !== ';')
  return { rasters, scale: scale.length === 3 ? (scale as WeightedTable['scale']) : [...usual] }
}
export const writeWeightedTable = ({ rasters, scale }: WeightedTable) =>
  rasters.length || scale.join() !== usual.join()
    ? `(${rasters
        .map(
          (r) =>
            `${quote(r.raster)} ${r.influence} ${quote(r.field || 'Value')} (${r.remap.map((row) => row.map(word).join(' ')).join('; ')})`,
        )
        .join('; ')});${scale.join(' ')}`
    : ''

/** What Topo to Raster takes, by ArcGIS's words, with the shape each needs and whether a field has its heights. */
export const topoTypes = [
  { value: 'PointElevation', label: 'Point elevation', shape: 'Point', heights: true },
  { value: 'Contour', label: 'Contour', shape: 'Polyline', heights: true },
  { value: 'Stream', label: 'Stream', shape: 'Polyline', heights: false },
  { value: 'Sink', label: 'Sink', shape: 'Point', heights: true },
  { value: 'Boundary', label: 'Boundary', shape: 'Polygon', heights: false },
  { value: 'Lake', label: 'Lake', shape: 'Polygon', heights: false },
  { value: 'Cliff', label: 'Cliff', shape: 'Polyline', heights: false },
  { value: 'Exclusion', label: 'Exclusion', shape: 'Polygon', heights: false },
  { value: 'Coast', label: 'Coast', shape: 'Polygon', heights: false },
] as const
export type TopoInput = { layer: string; /** Empty where it has none. */ field: string; type: string }
/** "'spots' elev PointElevation;'rivers' # Stream" as rows. */
export const readTopoInputs = (text: string): TopoInput[] =>
  (text.match(/(?:'[^']*'|"[^"]*"|[^;'"])+/g) ?? []).flatMap((part) => {
    const [layer, field = '#', type = ''] = (part.match(/'[^']*'|"[^"]*"|[^\s'"]+/g) ?? []).map(plain)
    return layer ? [{ layer, field: field === '#' ? '' : field, type }] : []
  })
export const writeTopoInputs = (rows: readonly TopoInput[]) =>
  rows.map((r) => `${quote(r.layer)} ${r.field ? word(r.field) : '#'} ${r.type}`).join(';')

/** The parts of an interpolation type of LAS Dataset To Raster. */
export type LasInterpolation = {
  type: 'BINNING' | 'TRIANGULATION'
  /** Of binning: what a cell with points gets, and one without. */
  cells: 'AVERAGE' | 'MINIMUM' | 'MAXIMUM' | 'IDW' | 'NEAREST'
  voids: 'NONE' | 'SIMPLE' | 'LINEAR' | 'NATURAL_NEIGHBOR'
  /** Of triangulation. */
  method: 'LINEAR' | 'NATURAL_NEIGHBOR'
  thinning: 'NO_THINNING' | 'WINDOW_SIZE'
  selection: 'MAXIMUM' | 'MINIMUM' | 'CLOSEST_TO_MEAN'
  /** The side of a window, as text. */
  resolution: string
}
/** "TRIANGULATION LINEAR WINDOW_SIZE MAXIMUM 10" in parts, those it does not say at their defaults. */
export function readInterpolation(text: string): LasInterpolation {
  const words = text.trim().toUpperCase().split(/\s+/)
  const pick = <T extends string>(all: readonly T[], from: string[], or: T) =>
    all.find((one) => from.includes(one)) ?? or
  const triangles = words[0] === 'TRIANGULATION'
  const [bins, rest] = triangles ? [[], words.slice(1)] : [words.slice(1), []]
  return {
    type: triangles ? 'TRIANGULATION' : 'BINNING',
    cells: pick(['AVERAGE', 'MINIMUM', 'MAXIMUM', 'IDW', 'NEAREST'], bins.slice(0, 1), 'AVERAGE'),
    voids: pick(['NONE', 'SIMPLE', 'LINEAR', 'NATURAL_NEIGHBOR'], bins.slice(1), 'LINEAR'),
    method: pick(['LINEAR', 'NATURAL_NEIGHBOR'], rest.slice(0, 1), 'LINEAR'),
    thinning: pick(['NO_THINNING', 'WINDOW_SIZE'], rest, 'NO_THINNING'),
    selection: pick(['MAXIMUM', 'MINIMUM', 'CLOSEST_TO_MEAN'], rest, 'MAXIMUM'),
    resolution: rest.find((word) => /^[\d.]+$/.test(word)) ?? '',
  }
}
export const writeInterpolation = (i: LasInterpolation) =>
  i.type === 'BINNING'
    ? `BINNING ${i.cells} ${i.voids}`
    : `TRIANGULATION ${i.method} ${i.thinning}${i.thinning === 'WINDOW_SIZE' ? ` ${i.selection} ${i.resolution}`.trimEnd() : ''}`
