import type { RadialSweep } from './nexrad-level3.js'

/**
 * Draws a radar sweep (radials of gates round a site) onto a Web Mercator grid, so a map can show
 * it as one picture: each pixel takes the code of the gate under its centre (nearest, no blending,
 * so codes stay codes). Ground range is taken as the slant range: at the lowest tilts the two differ
 * by under 0.5% to 460 km. DOM-free.
 */

const EARTH_RADIUS_M = 6_371_008.8
const MERCATOR_RADIUS_M = 6_378_137
const DEG = Math.PI / 180

export interface RadarSite {
  latitude: number
  longitude: number
}

/** A Web Mercator box, metres: `[west, south, east, north]`. */
export type MercatorBox = readonly [number, number, number, number]

export const mercatorX = (longitude: number) => MERCATOR_RADIUS_M * longitude * DEG
export const mercatorY = (latitude: number) =>
  MERCATOR_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.06, Math.min(85.06, latitude)) * DEG) / 2))
export const mercatorLongitude = (x: number) => x / MERCATOR_RADIUS_M / DEG
export const mercatorLatitude = (y: number) => (2 * Math.atan(Math.exp(y / MERCATOR_RADIUS_M)) - Math.PI / 2) / DEG

/** The Web Mercator box round a site's range, for a sweep reaching `rangeKm`. */
export function sweepBox(site: RadarSite, rangeKm: number): MercatorBox {
  const dLat = (rangeKm * 1000) / EARTH_RADIUS_M / DEG
  const north = Math.min(85, site.latitude + dLat)
  const south = Math.max(-85, site.latitude - dLat)
  // The circle's widest east–west reach is at its poleward edge's latitude, or the site's.
  const widest = Math.max(Math.abs(north), Math.abs(south))
  const dLon = Math.min(180, dLat / Math.max(0.01, Math.cos(widest * DEG)))
  return [mercatorX(site.longitude - dLon), mercatorY(south), mercatorX(site.longitude + dLon), mercatorY(north)]
}

/** The corners of a box as longitude / latitude, clockwise from the north-west: an image source's coordinates. */
export function boxCorners(box: MercatorBox): [[number, number], [number, number], [number, number], [number, number]] {
  const [w, s, e, n] = box
  const west = mercatorLongitude(w)
  const east = mercatorLongitude(e)
  const north = mercatorLatitude(n)
  const south = mercatorLatitude(s)
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ]
}

/** Each 0.1° of azimuth's radial, or -1 where no radial covers it. */
export function azimuthIndex(sweep: RadialSweep): Int32Array {
  const index = new Int32Array(3600).fill(-1)
  for (let r = 0; r < sweep.azimuths.length; r += 1) {
    const start = Math.round(sweep.azimuths[r] * 10)
    const width = Math.max(1, Math.round(sweep.widths[r] * 10))
    for (let k = 0; k < width; k += 1) index[(((start + k) % 3600) + 3600) % 3600] = r
  }
  return index
}

/**
 * The sweep's codes on a `width × height` grid over `box` (row 0 north). 0 where no gate reaches,
 * which every product read here treats as no data.
 */
export function rasterizeSweep(
  sweep: RadialSweep,
  site: RadarSite,
  box: MercatorBox,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(width * height)
  const radials = azimuthIndex(sweep)
  const [w, s, e, n] = box
  const lat0 = site.latitude * DEG
  const lon0 = site.longitude * DEG
  const sinLat0 = Math.sin(lat0)
  const cosLat0 = Math.cos(lat0)
  const maxKm = sweep.firstGateKm + sweep.gates * sweep.gateKm
  // Longitude terms per column and latitude terms per row: the inner loop is the distance and bearing.
  const lonCos = new Float64Array(width)
  const lonSin = new Float64Array(width)
  for (let col = 0; col < width; col += 1) {
    const dLon = mercatorLongitude(w + ((col + 0.5) / width) * (e - w)) * DEG - lon0
    lonCos[col] = Math.cos(dLon)
    lonSin[col] = Math.sin(dLon)
  }
  for (let row = 0; row < height; row += 1) {
    const lat = mercatorLatitude(n - ((row + 0.5) / height) * (n - s)) * DEG
    const sinLat = Math.sin(lat)
    const cosLat = Math.cos(lat)
    for (let col = 0; col < width; col += 1) {
      const cosC = sinLat0 * sinLat + cosLat0 * cosLat * lonCos[col]
      const km = (Math.acos(Math.max(-1, Math.min(1, cosC))) * EARTH_RADIUS_M) / 1000
      if (km >= maxKm || km < sweep.firstGateKm) continue
      const y = lonSin[col] * cosLat
      const x = cosLat0 * sinLat - sinLat0 * cosLat * lonCos[col]
      let tenths = Math.floor((Math.atan2(y, x) / DEG) * 10)
      if (tenths < 0) tenths += 3600
      const radial = radials[tenths % 3600]
      if (radial < 0) continue
      const gate = Math.floor((km - sweep.firstGateKm) / sweep.gateKm)
      out[row * width + col] = sweep.codes[radial * sweep.gates + gate]
    }
  }
  return out
}

/** The furthest a sweep reaches, km. */
export const sweepRangeKm = (sweep: RadialSweep) => sweep.firstGateKm + sweep.gates * sweep.gateKm

/**
 * Colours codes into RGBA bytes through a 256-entry table (`lut`, 4 bytes a code, as
 * `codeColours` builds): the step a host repeats when only the colours change.
 */
export function colourCodes(codes: Uint8Array, lut: Uint8Array, out = new Uint8ClampedArray(codes.length * 4)) {
  const lut32 = new Uint32Array(lut.buffer, lut.byteOffset, 256)
  const out32 = new Uint32Array(out.buffer, out.byteOffset, codes.length)
  for (let i = 0; i < codes.length; i += 1) out32[i] = lut32[codes[i]]
  return out
}
