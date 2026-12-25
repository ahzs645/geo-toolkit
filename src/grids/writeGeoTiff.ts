/**
 * Writes a GeoTIFF: one or more bands of any whole or floating type, compressed with Deflate, with their place, their
 * coordinate system, the value that stands for no data and the colours of a palette. DOM- and network-free.
 */
export type GeoTiffCells =
  | Uint8Array
  | Uint8ClampedArray
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array
export type GeoTiffBand = {
  /** Row by row from the top. In floats, NaN is no data. */
  values: GeoTiffCells
  /** 0 for each cell without a value. */
  known?: ArrayLike<number> | null
  name?: string
}
export type GeoTiffRaster = {
  width: number
  height: number
  /** All of one type. */
  bands: GeoTiffBand[]
  /** The outer corner of the first cell. */
  left: number
  top: number
  cellX: number
  cellY: number
  /** An EPSG code, or Esri's description of a system that has none. */
  epsg?: number | null
  wkt?: string | null
  /** Whether the coordinates are degrees; told from `wkt` when left out. */
  geographic?: boolean
  /** Colours as `#rrggbb` by value, for one band of whole numbers from 0 to 255 or 65535. */
  colors?: Record<number, string>
}

/** What ArcGIS marks a floating cell without a value with. */
const NO_FLOAT = -3.4028234663852886e38
const RANGES: [make: (length: number) => GeoTiffCells, low: number, high: number][] = [
  [(n) => new Uint8Array(n), 0, 255],
  [(n) => new Int8Array(n), -128, 127],
  [(n) => new Uint16Array(n), 0, 65535],
  [(n) => new Int16Array(n), -32768, 32767],
  [(n) => new Uint32Array(n), 0, 4294967295],
  [(n) => new Int32Array(n), -2147483648, 2147483647],
]
const isFloat = (values: GeoTiffCells) => values instanceof Float32Array || values instanceof Float64Array
const isSigned = (values: GeoTiffCells) =>
  values instanceof Int8Array || values instanceof Int16Array || values instanceof Int32Array

/** The bands with one value, which no cell has, in place of every cell without one. A wider type is taken if all are in use. */
function marked(bands: GeoTiffBand[]): { bands: GeoTiffCells[]; nodata: number | null } {
  const missing = bands.some(({ values, known }) => (known ? Array.prototype.includes.call(known, 0) : false) || (isFloat(values) && (values as Float32Array).includes(NaN))) // prettier-ignore
  if (!missing) return { bands: bands.map((b) => b.values), nodata: null }
  const fill = (
    values: GeoTiffCells,
    known: GeoTiffBand['known'],
    nodata: number,
    make: (n: number) => GeoTiffCells = (n) => values.slice(0, n),
  ) => {
    // prettier-ignore
    const out = make(values.length)
    const float = isFloat(values)
    for (let i = 0; i < out.length; i++) out[i] = (known && !known[i]) || (float && values[i] !== values[i]) ? nodata : values[i] // prettier-ignore
    return out
  }
  if (isFloat(bands[0].values)) return { bands: bands.map((b) => fill(b.values, b.known, NO_FLOAT)), nodata: NO_FLOAT }
  const used = new Set<number>()
  for (const { values, known } of bands)
    for (let i = 0; i < values.length; i++) if (!known || known[i]) used.add(values[i])
  const signed = isSigned(bands[0].values)
  const bytes = bands[0].values.BYTES_PER_ELEMENT
  const own = RANGES[(bytes === 4 ? 4 : bytes === 2 ? 2 : 0) + (signed ? 1 : 0)]
  // The end of the range first, where fewest values are, then the next type up of the same kind.
  for (const [make, low, high] of [
    own,
    ...RANGES.filter(([, low, high]) => low <= own[1] && high > own[2] && low < 0 === signed),
  ]) {
    // prettier-ignore
    const step = signed ? 1 : -1
    let nodata = signed ? low : high
    while (used.has(nodata) && nodata >= low && nodata <= high) nodata += step
    if (nodata >= low && nodata <= high)
      return { bands: bands.map((b) => fill(b.values, b.known, nodata, make)), nodata }
  }
  return { bands: bands.map((b) => fill(b.values, b.known, NO_FLOAT, (n) => new Float64Array(n))), nodata: NO_FLOAT }
}

/** Projections by Esri's name: their number in a GeoTIFF, and the key of each parameter. */
const PLACE = { false_easting: 3082, false_northing: 3083 }
const ORIGIN = { ...PLACE, central_meridian: 3080, latitude_of_origin: 3081, scale_factor: 3092 }
const CONIC = { false_easting: 3086, false_northing: 3087, central_meridian: 3084, latitude_of_origin: 3085, standard_parallel_1: 3078, standard_parallel_2: 3079 } // prettier-ignore
const CENTRE = { ...PLACE, central_meridian: 3088, latitude_of_center: 3089, latitude_of_origin: 3089, longitude_of_center: 3088 } // prettier-ignore
const PROJECTIONS: Record<string, [number, Record<string, number>]> = {
  transverse_mercator: [1, ORIGIN],
  lambert_conformal_conic: [8, CONIC],
  albers: [11, { ...ORIGIN, standard_parallel_1: 3078, standard_parallel_2: 3079 }],
  albers_conic_equal_area: [11, { ...ORIGIN, standard_parallel_1: 3078, standard_parallel_2: 3079 }],
  lambert_azimuthal_equal_area: [10, CENTRE],
}
/** Datums by Esri's name, which programs know shifts for. */
const DATUMS: Record<string, number> = { D_North_American_1927: 6267, D_North_American_1983: 6269, D_WGS_1984: 6326, D_ETRS_1989: 6258, D_European_1950: 6230, D_NZGD_2000: 6167, D_GDA_1994: 6283, D_OSGB_1936: 6277 } // prettier-ignore
type Keys = [key: number, value: number | string | [number]][]

/**
 * A system without a code: key by key, or by Esri's description whole where its projection has no keys here. Not both:
 * GDAL then takes the whole description for its name. A key of 32767 stands for one spelled out here.
 */
function spelledOut(wkt: string, geographic: boolean): Keys {
  const number = (pattern: RegExp) => Number(pattern.exec(wkt)?.[1] ?? NaN)
  const [major, flat] = [number(/SPHEROID\["[^"]*",\s*([\d.eE+]+)/i), number(/SPHEROID\["[^"]*",[^,]+,\s*([\d.eE+]+)/i)]
  const earth: Keys = [[2048, 32767], [2050, DATUMS[/DATUM\["([^"]+)"/i.exec(wkt)?.[1] ?? ''] ?? 32767], [2054, 9102], [2056, 32767], [2057, [major]], [2059, [flat]]] // prettier-ignore
  const described = `ESRI PE String = ${wkt}`
  if (geographic) return [[1024, 2], ...earth, [2049, described]]
  const [code, keys] = PROJECTIONS[/PROJECTION\["([^"]+)"/i.exec(wkt)?.[1].toLowerCase() ?? ''] ?? []
  const unit = number(/,\s*UNIT\["[^"]*",\s*([\d.eE+-]+)[^U]*$/i)
  if (!code || !(major > 0) || !(unit > 0)) return [[1024, 32767], [3072, 32767], [3073, described]] // prettier-ignore
  const parameters: Keys = [...wkt.matchAll(/PARAMETER\["([^"]+)",\s*([-\d.eE+]+)/gi)].flatMap(([, name, value]) =>
    keys![name.toLowerCase()] ? [[keys![name.toLowerCase()], [Number(value)]]] : [],
  )
  return [
    [1024, 1], ...earth, [2049, `GCS Name = ${/GEOGCS\["([^"]+)"/i.exec(wkt)?.[1] ?? 'Unknown'}`], [3072, 32767], [3073, `PCS Name = ${/PROJCS\["([^"]+)"/i.exec(wkt)?.[1] ?? 'Unknown'}`],
    [3074, 32767], [3075, code], [3076, unit === 1 ? 9001 : 32767], ...(unit === 1 ? [] : [[3077, [unit]] as Keys[number]]), ...parameters,
  ] // prettier-ignore
}
/** The keys that say which coordinate system it is in. */
function geoKeys({ epsg, wkt, geographic = /^\s*GEOGCS/i.test(wkt ?? '') }: GeoTiffRaster) {
  const code = epsg && epsg > 0 && epsg < 32767 ? epsg : null
  if (!code && !wkt) return null
  // A code alone is no help to a program that doesn't know it.
  const shorts: Keys = code
    ? [[1024, geographic ? 2 : 1], [geographic ? 2048 : 3072, code], ...((wkt ? [[geographic ? 2049 : 3073, `ESRI PE String = ${wkt}`]] : []) as Keys)]
    : spelledOut(wkt!, geographic) // prettier-ignore
  shorts.push([1025, 1])
  shorts.sort((a, b) => a[0] - b[0])
  const [directory, doubles] = [[1, 1, 0, shorts.length], [] as number[]]
  let text = ''
  for (const [key, value] of shorts) {
    if (typeof value === 'number') directory.push(key, 0, 1, value)
    else if (typeof value === 'string') {
      directory.push(key, 34737, value.length + 1, text.length)
      text += value + '|'
    } else directory.push(key, 34736, 1, doubles.push(value[0]) - 1)
  }
  return { directory, doubles, text }
}

async function deflated(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export async function writeGeoTiff(raster: GeoTiffRaster): Promise<Uint8Array> {
  const { width, height, left, top, cellX, cellY, colors } = raster
  const count = raster.bands.length
  if (
    !count ||
    raster.bands.some(
      ({ values }) => values.length !== width * height || values.constructor !== raster.bands[0].values.constructor,
    )
  )
    // prettier-ignore
    throw new Error('Every band of a GeoTIFF must have the same type and width × height cells.')
  const { bands, nodata } = marked(raster.bands)
  const size = bands[0].BYTES_PER_ELEMENT
  // Strips of about a megabyte, each band's own after the other's.
  const rows = Math.max(1, Math.min(height, Math.floor(1_000_000 / (width * size))))
  const strips: Uint8Array[] = []
  for (const band of bands)
    for (let row = 0; row < height; row += rows) {
      const cells = band.subarray(row * width, Math.min(height, row + rows) * width)
      let raw = new Uint8Array(cells.buffer, cells.byteOffset, cells.byteLength)
      if (!LITTLE) {
        raw = raw.slice()
        for (let i = 0; i < raw.length; i += size) raw.subarray(i, i + size).reverse()
      }
      strips.push(await deflated(raw))
    }

  type Tag = [tag: number, type: 2 | 3 | 4 | 12, values: number[] | Uint8Array]
  const text = (words: string) => new TextEncoder().encode(words + '\0')
  const each = (value: number) => Array.from({ length: count }, () => value)
  const format = isFloat(bands[0]) ? 3 : isSigned(bands[0]) ? 2 : 1
  const palette = colors && count === 1 && format === 1 && size < 4 ? colors : null
  const tags: Tag[] = [
    [256, 4, [width]],
    [257, 4, [height]],
    [258, 3, each(size * 8)],
    [259, 3, [8]],
    [262, 3, [palette ? 3 : 1]],
    [273, 4, strips.map(() => 0)],
    [277, 3, [count]],
    [278, 4, [rows]],
    [279, 4, strips.map((strip) => strip.length)],
    [284, 3, [2]],
  ]
  if (palette)
    tags.push([320, 3, [1, 3, 5].flatMap((at) => Array.from({ length: 2 ** (size * 8) }, (_, value) => (palette[value] ? parseInt(palette[value].slice(at, at + 2), 16) * 257 : 0)))]) // prettier-ignore
  if (count > 1) tags.push([338, 3, Array.from({ length: count - 1 }, () => 0)])
  tags.push([339, 3, each(format)], [33550, 12, [cellX, cellY, 0]], [33922, 12, [0, 0, 0, left, top, 0]])
  const keys = geoKeys(raster)
  if (keys) {
    tags.push([34735, 3, keys.directory])
    if (keys.doubles.length) tags.push([34736, 12, keys.doubles])
    if (keys.text) tags.push([34737, 2, text(keys.text)])
  }
  const names = raster.bands.flatMap(({ name }, i) => name ? [`<Item name="DESCRIPTION" sample="${i}" role="description">${escaped(name)}</Item>`] : []) // prettier-ignore
  if (names.length) tags.push([42112, 2, text(`<GDALMetadata>${names.join('')}</GDALMetadata>`)])
  if (nodata !== null) tags.push([42113, 2, text(String(nodata))])

  const bytesOf = { 2: 1, 3: 2, 4: 4, 12: 8 }
  const even = (n: number) => n + (n % 2)
  let data = 8 + 2 + tags.length * 12 + 4
  const places = tags.map(([, type, values]) => {
    const long = values.length * bytesOf[type]
    if (long <= 4) return null
    const at = data
    data = even(data + long)
    return at
  })
  let end = data
  const offsets = tags.find(([tag]) => tag === 273)![2] as number[]
  strips.forEach((strip, i) => {
    offsets[i] = end
    end = even(end + strip.length)
  })
  if (end > 0xffffffff) throw new Error('This raster is over 4 GB, which a GeoTIFF of this kind cannot hold.')
  const out = new Uint8Array(end)
  const view = new DataView(out.buffer)
  view.setUint16(0, 0x4949)
  view.setUint16(2, 42, true)
  view.setUint32(4, 8, true)
  view.setUint16(8, tags.length, true)
  tags.forEach(([tag, type, values], i) => {
    const at = 10 + i * 12
    view.setUint16(at, tag, true)
    view.setUint16(at + 2, type, true)
    view.setUint32(at + 4, values.length, true)
    const place = places[i] ?? at + 8
    if (places[i] !== null) view.setUint32(at + 8, place, true)
    values.forEach((value: number, k: number) => {
      const to = place + k * bytesOf[type]
      if (type === 2) out[to] = value
      else if (type === 3) view.setUint16(to, value, true)
      else if (type === 4) view.setUint32(to, value, true)
      else view.setFloat64(to, value, true)
    })
  })
  strips.forEach((strip, i) => out.set(strip, offsets[i]))
  return out
}
