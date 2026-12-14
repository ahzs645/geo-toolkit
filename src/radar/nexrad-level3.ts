import { bunzip2 } from './bzip2.js'

/**
 * NEXRAD Level 3 products (the US radars' per-site scans, as NOAA sends them and Unidata keeps them
 * in the public `unidata-nexrad-level3` bucket): the header, the product description and the
 * digital radial packet (code 16) of the 8-bit base products. Written from the WSR-88D interface
 * control document for class 1 products (2620001). US government data: public domain.
 *
 * Read here: 153 super-resolution reflectivity (N0B…), 154 super-resolution velocity (N0G…),
 * 159 differential reflectivity (N0X…), 161 correlation coefficient (N0C…), 163 specific
 * differential phase (N0K…) and 165 hydrometeor classification (N0H…). DOM-free.
 */

export class Level3Error extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Level3Error'
  }
}

export type Level3Kind = 'reflectivity' | 'velocity' | 'zdr' | 'cc' | 'kdp' | 'hydrometeor'

export interface Level3ProductInfo {
  code: number
  kind: Level3Kind
  label: string
  units: string
  /** The gate length, km: the packet's range scale does not say it. */
  gateKm: number
}

export const LEVEL3_PRODUCTS: Record<number, Level3ProductInfo> = {
  153: { code: 153, kind: 'reflectivity', label: 'Reflectivity', units: 'dBZ', gateKm: 0.25 },
  154: { code: 154, kind: 'velocity', label: 'Radial velocity', units: 'm/s', gateKm: 0.25 },
  159: { code: 159, kind: 'zdr', label: 'Differential reflectivity', units: 'dB', gateKm: 0.25 },
  161: { code: 161, kind: 'cc', label: 'Correlation coefficient', units: '', gateKm: 0.25 },
  163: { code: 163, kind: 'kdp', label: 'Specific differential phase', units: '°/km', gateKm: 0.25 },
  165: { code: 165, kind: 'hydrometeor', label: 'Hydrometeor class', units: '', gateKm: 0.25 },
}

/** The product's names in the Unidata bucket's keys (`ATX_N0B_2026_12_14_18_49_21`), for the lowest tilt. */
export const LEVEL3_LOWEST_TILT: Record<Level3Kind, string> = {
  reflectivity: 'N0B',
  velocity: 'N0G',
  zdr: 'N0X',
  cc: 'N0C',
  kdp: 'N0K',
  hydrometeor: 'N0H',
}

/** The hydrometeor classes (product 165): each code is ten times the class's number. */
export const HYDROMETEOR_CLASSES: readonly { code: number; key: string; label: string }[] = [
  { code: 10, key: 'BI', label: 'Biological' },
  { code: 20, key: 'GC', label: 'Ground clutter' },
  { code: 30, key: 'IC', label: 'Ice crystals' },
  { code: 40, key: 'DS', label: 'Dry snow' },
  { code: 50, key: 'WS', label: 'Wet snow' },
  { code: 60, key: 'RA', label: 'Light or moderate rain' },
  { code: 70, key: 'HR', label: 'Heavy rain' },
  { code: 80, key: 'BD', label: 'Big drops' },
  { code: 90, key: 'GR', label: 'Graupel' },
  { code: 100, key: 'HA', label: 'Hail and rain' },
  { code: 110, key: 'LH', label: 'Large hail' },
  { code: 120, key: 'GH', label: 'Giant hail' },
  { code: 140, key: 'UK', label: 'Unknown' },
  { code: 150, key: 'RF', label: 'Range folded' },
]

/** One sweep of radials: a byte code a gate, radial after radial. */
export interface RadialSweep {
  /** Each radial's start azimuth, degrees clockwise from north. */
  azimuths: Float32Array
  /** Each radial's width, degrees. */
  widths: Float32Array
  gates: number
  firstGateKm: number
  gateKm: number
  /** `radials × gates` codes, row by radial. */
  codes: Uint8Array
}

/** How a code becomes a value. Codes 0 and 1 are "below threshold" and "range folded" in every product read here. */
export type Level3Scale =
  | { type: 'linear'; minimum: number; increment: number; levels: number }
  | { type: 'float'; scale: number; offset: number; leadingFlags: number; maxCode: number }
  | { type: 'category' }

export interface Level3Product {
  code: number
  info: Level3ProductInfo
  /** The radar's call sign from the WMO header (`ATX`), when present. */
  station: string | null
  latitude: number
  longitude: number
  /** Antenna height above sea level, feet. */
  heightFeet: number
  /** The volume scan's start, ISO 8601 UTC. */
  scanTime: string
  elevationDegrees: number
  vcp: number
  scale: Level3Scale
  sweep: RadialSweep
}

const toIso = (days: number, seconds: number) =>
  new Date((days - 1) * 86_400_000 + seconds * 1000).toISOString().replace('.000Z', 'Z')

/** Where the message starts: after the WMO heading and its AWIPS line, when the file carries them. */
function messageStart(bytes: Uint8Array): { offset: number; station: string | null } {
  const isText = (b: number) => b === 0x01 || b === 0x0d || b === 0x0a || (b >= 0x20 && b < 0x7f)
  if (!isText(bytes[0]) || !isText(bytes[1]) || !isText(bytes[2])) return { offset: 0, station: null }
  let lines = 0
  let lineStart = 0
  let awips: string | null = null
  for (let i = 0; i < Math.min(bytes.length, 64); i += 1) {
    if (bytes[i] !== 0x0a) continue
    const line = String.fromCharCode(...bytes.subarray(lineStart, i))
      .replace(/\r/g, '')
      .replace(String.fromCharCode(1), '')
    if (line.trim()) {
      lines += 1
      if (lines === 2) awips = line.trim()
    }
    lineStart = i + 1
    if (lines === 2) return { offset: i + 1, station: awips && awips.length >= 6 ? awips.slice(3, 6) : null }
  }
  throw new Level3Error('The file has a text heading this reader does not recognise.')
}

/** Reads a Level 3 product of a code in `LEVEL3_PRODUCTS`. Throws `Level3Error` for anything else. */
export function readLevel3(input: ArrayBuffer | Uint8Array): Level3Product {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const { offset, station } = messageStart(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.byteLength - offset)
  if (view.byteLength < 120) throw new Level3Error('The file is shorter than a product header.')
  // Halfword n of the message (1-based), as the interface control document numbers them.
  const at = (n: number) => (n - 1) * 2
  const code = view.getUint16(at(1))
  const info = LEVEL3_PRODUCTS[code]
  if (!info) throw new Level3Error(`Product ${code} is not one this reader decodes.`)
  if (view.getInt16(at(10)) !== -1) throw new Level3Error('The product description block is missing.')
  const latitude = view.getInt32(at(11)) / 1000
  const longitude = view.getInt32(at(13)) / 1000
  const heightFeet = view.getInt16(at(15))
  const vcp = view.getInt16(at(18))
  const scanTime = toIso(view.getUint16(at(21)), view.getUint32(at(22)))
  const elevationDegrees = view.getInt16(at(30)) / 10

  let scale: Level3Scale
  if (info.kind === 'reflectivity' || info.kind === 'velocity')
    scale = {
      type: 'linear',
      minimum: view.getInt16(at(31)) / 10,
      increment: view.getInt16(at(32)) / 10,
      levels: view.getInt16(at(33)),
    }
  else if (info.kind === 'hydrometeor') scale = { type: 'category' }
  else
    scale = {
      type: 'float',
      scale: view.getFloat32(at(31)),
      offset: view.getFloat32(at(33)),
      maxCode: view.getUint16(at(36)),
      leadingFlags: view.getUint16(at(37)),
    }

  const compressed = view.getUint16(at(51)) === 1
  const unpackedSize = view.getUint32(at(52))
  const symbologyOffset = view.getUint32(at(55)) * 2
  if (symbologyOffset < 120 || symbologyOffset >= view.byteLength) throw new Level3Error('The product has no data.')
  let symbology = new Uint8Array(view.buffer, view.byteOffset + symbologyOffset, view.byteLength - symbologyOffset)
  if (compressed) symbology = bunzip2(symbology, unpackedSize)
  const sweep = readRadialPacket(symbology, info.gateKm)
  return {
    code,
    info,
    station,
    latitude,
    longitude,
    heightFeet,
    scanTime,
    elevationDegrees,
    vcp,
    scale,
    sweep,
  }
}

/** The symbology block's first packet, which must be digital radial data (code 16). */
function readRadialPacket(block: Uint8Array, gateKm: number): RadialSweep {
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength)
  if (view.byteLength < 30 || view.getInt16(0) !== -1 || view.getInt16(2) !== 1)
    throw new Level3Error('The symbology block is missing.')
  // Block header (10 bytes), then the first layer's divider and length (6 bytes).
  let p = 16
  const packet = view.getUint16(p)
  if (packet !== 16) throw new Level3Error(`The data is packet ${packet}, not digital radials (16).`)
  const firstGate = view.getInt16(p + 2)
  const gates = view.getInt16(p + 4)
  const radials = view.getInt16(p + 12)
  p += 14
  if (gates <= 0 || radials <= 0) throw new Level3Error('The radial packet is empty.')
  const azimuths = new Float32Array(radials)
  const widths = new Float32Array(radials)
  const codes = new Uint8Array(radials * gates)
  for (let r = 0; r < radials; r += 1) {
    if (p + 6 > view.byteLength) throw new Level3Error('The radial packet ends early.')
    const count = view.getInt16(p)
    azimuths[r] = view.getInt16(p + 2) / 10
    widths[r] = view.getInt16(p + 4) / 10
    p += 6
    if (p + count > view.byteLength) throw new Level3Error('A radial runs past the data.')
    codes.set(block.subarray(p, p + Math.min(count, gates)), r * gates)
    p += count + (count % 2) // Radials are padded to whole halfwords.
  }
  return { azimuths, widths, gates, firstGateKm: firstGate * gateKm, gateKm, codes }
}

/** A code's value in the product's units; null for no data (below threshold) and range folding. */
export function level3Value(scale: Level3Scale, code: number): number | null {
  if (code < 2) return null
  if (scale.type === 'linear') return code - 2 < scale.levels ? scale.minimum + (code - 2) * scale.increment : null
  if (scale.type === 'float') {
    if (code < scale.leadingFlags || code > scale.maxCode || !scale.scale) return null
    return (code - scale.offset) / scale.scale
  }
  return code
}

/** True where a code is range folded (the radar cannot place the echo): drawn apart from no data. */
export const isRangeFolded = (scale: Level3Scale, code: number) =>
  scale.type === 'category' ? code === 150 : code === 1

/** The Unidata bucket key prefix for a site, product and UTC day: list keys with it, newest last. */
export function level3KeyPrefix(site: string, product: string, day: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const id = site.length === 4 && /^[KP]/.test(site) ? site.slice(1) : site
  return `${id}_${product}_${day.getUTCFullYear()}_${pad(day.getUTCMonth() + 1)}_${pad(day.getUTCDate())}`
}

/** The scan time a bucket key names (`ATX_N0B_2026_12_14_18_49_21` → `2026-12-14T18:49:21Z`). */
export function level3KeyTime(key: string): string | null {
  const match = /_(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})$/.exec(key)
  return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z` : null
}
