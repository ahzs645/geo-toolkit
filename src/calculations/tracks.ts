/**
 * GPS tracks: read GPX, TCX and FIT files from watches and apps, measure them and replay them.
 * Pure TypeScript: no DOM, no dependencies; runs in Node, a worker or the browser.
 */
import { haversineKm } from './geo.js'

export interface TrackPoint {
  lng: number
  lat: number
  /** Metres above sea level. */
  ele?: number
  /** Milliseconds since 1970. */
  time?: number
}

export interface Track {
  name?: string
  /** The activity type the file names, such as `running` or `cycling`. */
  type?: string
  points: TrackPoint[]
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text: string) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code: string) => {
      if (code[0] === '#')
        return String.fromCodePoint(
          code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1)),
        )
      return entities[code] ?? match
    })
    .trim()
}

/** The text of the first `<tag>` (any namespace prefix) in `xml`. */
function child(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i').exec(xml)
  return match ? decodeXml(match[1]) : undefined
}

function blocks(xml: string, tag: string): string[] {
  const pattern = new RegExp(`<(?:[\\w-]+:)?${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>)`, 'gi')
  const found: string[] = []
  for (const match of xml.matchAll(pattern)) found.push(`${match[1]}\u0000${match[2] ?? ''}`)
  return found
}

function attribute(attributes: string, name: string) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attributes)
  return match ? (match[1] ?? match[2]) : undefined
}

function parseTime(text: string | undefined) {
  if (!text) return undefined
  const time = Date.parse(text)
  return Number.isNaN(time) ? undefined : time
}

function finite(text: string | undefined) {
  if (text == null || text === '') return undefined
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

function validPoint(point: TrackPoint) {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lng) <= 180 &&
    !(point.lat === 0 && point.lng === 0)
  )
}

function gpxPoints(xml: string, tag: string): TrackPoint[] {
  const points: TrackPoint[] = []
  for (const block of blocks(xml, tag)) {
    const [attributes, body] = block.split('\u0000')
    const point: TrackPoint = {
      lat: Number(attribute(attributes, 'lat')),
      lng: Number(attribute(attributes, 'lon')),
    }
    const ele = finite(child(body, 'ele'))
    const time = parseTime(child(body, 'time'))
    if (ele != null) point.ele = ele
    if (time != null) point.time = time
    if (validPoint(point)) points.push(point)
  }
  return points
}

/** Every track (`<trk>`, segments joined) and route (`<rte>`) in a GPX file. */
export function parseGpx(xml: string): Track[] {
  if (!/<(?:[\w-]+:)?gpx\b/i.test(xml)) throw new Error('This is not a GPX file')
  const tracks: Track[] = []
  for (const [tag, pointTag] of [
    ['trk', 'trkpt'],
    ['rte', 'rtept'],
  ] as const) {
    for (const block of blocks(xml, tag)) {
      const body = block.split('\u0000')[1]
      // The track's own name comes before its first segment or point.
      const head = body.split(/<(?:[\w-]+:)?(?:trkseg|rtept)\b/i)[0]
      const points = gpxPoints(body, pointTag)
      if (!points.length) continue
      const track: Track = { points }
      const name = child(head, 'name')
      const type = child(head, 'type')
      if (name) track.name = name
      if (type) track.type = type.toLowerCase()
      tracks.push(track)
    }
  }
  if (!tracks.length) {
    // Some apps write bare waypoints.
    const points = gpxPoints(xml, 'wpt')
    if (points.length > 1) tracks.push({ points })
  }
  return tracks
}

/** Every activity lap in a Garmin TCX file, laps joined into one track per activity. */
export function parseTcx(xml: string): Track[] {
  if (!/<(?:[\w-]+:)?TrainingCenterDatabase\b/i.test(xml)) throw new Error('This is not a TCX file')
  const tracks: Track[] = []
  const activities = blocks(xml, 'Activity')
  const sources = activities.length ? activities : blocks(xml, 'Course')
  for (const block of sources) {
    const [attributes, body] = block.split('\u0000')
    const points: TrackPoint[] = []
    for (const trackpoint of blocks(body, 'Trackpoint')) {
      const inner = trackpoint.split('\u0000')[1]
      const position = child(inner, 'Position')
      if (!position) continue
      const point: TrackPoint = {
        lat: Number(child(position, 'LatitudeDegrees')),
        lng: Number(child(position, 'LongitudeDegrees')),
      }
      const ele = finite(child(inner, 'AltitudeMeters'))
      const time = parseTime(child(inner, 'Time'))
      if (ele != null) point.ele = ele
      if (time != null) point.time = time
      if (validPoint(point)) points.push(point)
    }
    if (!points.length) continue
    const track: Track = { points }
    const sport = attribute(attributes, 'Sport')
    const name = child(body.split(/<(?:[\w-]+:)?Lap\b/i)[0], 'Name') ?? child(body, 'Notes')
    if (sport) track.type = sport.toLowerCase()
    if (name) track.name = name
    tracks.push(track)
  }
  return tracks
}

const FIT_EPOCH_S = 631065600
const SEMICIRCLE = 180 / 2 ** 31
const FIT_SPORTS: Record<number, string> = {
  1: 'running',
  2: 'cycling',
  4: 'fitness',
  5: 'swimming',
  10: 'training',
  11: 'walking',
  12: 'skiing',
  13: 'skiing',
  15: 'rowing',
  16: 'mountaineering',
  17: 'hiking',
}

interface FitField {
  number: number
  size: number
  baseType: number
}

interface FitDefinition {
  global: number
  little: boolean
  fields: FitField[]
  devBytes: number
}

/** The GPS records of a Garmin FIT activity file (positions, altitude and time). */
export function parseFit(data: ArrayBuffer | Uint8Array): Track {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 12) throw new Error('This FIT file is too short')
  const headerSize = bytes[0]
  const signature = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
  if (signature !== '.FIT' || (headerSize !== 12 && headerSize !== 14)) throw new Error('This is not a FIT file')
  const dataSize = view.getUint32(4, true)
  const end = Math.min(bytes.length, headerSize + dataSize)
  const definitions = new Map<number, FitDefinition>()
  const points: TrackPoint[] = []
  let sport: string | undefined
  let lastTimestamp = 0
  let offset = headerSize

  const read = (at: number, size: number, baseType: number, little: boolean): number | null => {
    const type = baseType & 0x1f
    switch (type) {
      case 0x00:
      case 0x02:
      case 0x0a:
        return size === 1 ? bytes[at] : null
      case 0x01:
        return size === 1 ? view.getInt8(at) : null
      case 0x03:
        return size === 2 ? view.getInt16(at, little) : null
      case 0x04:
      case 0x0b:
        return size === 2 ? view.getUint16(at, little) : null
      case 0x05:
        return size === 4 ? view.getInt32(at, little) : null
      case 0x06:
      case 0x0c:
        return size === 4 ? view.getUint32(at, little) : null
      default:
        return null
    }
  }
  const invalid = (value: number | null, baseType: number) => {
    if (value == null) return true
    const type = baseType & 0x1f
    return (
      (type === 0x05 && value === 0x7fffffff) ||
      ((type === 0x06 || type === 0x0c) && value === 0xffffffff) ||
      ((type === 0x04 || type === 0x0b) && value === 0xffff) ||
      ((type === 0x00 || type === 0x02 || type === 0x0a) && value === 0xff)
    )
  }

  while (offset < end) {
    const header = bytes[offset++]
    let local: number
    let compressedTime: number | null = null
    if (header & 0x80) {
      local = (header >> 5) & 0x03
      const timeOffset = header & 0x1f
      let timestamp = (lastTimestamp & ~0x1f) + timeOffset
      if (timeOffset < (lastTimestamp & 0x1f)) timestamp += 0x20
      compressedTime = timestamp
      lastTimestamp = timestamp
    } else if (header & 0x40) {
      local = header & 0x0f
      const little = bytes[offset + 1] === 0
      const global = little ? view.getUint16(offset + 2, true) : view.getUint16(offset + 2, false)
      const count = bytes[offset + 4]
      offset += 5
      const fields: FitField[] = []
      for (let i = 0; i < count; i++, offset += 3)
        fields.push({ number: bytes[offset], size: bytes[offset + 1], baseType: bytes[offset + 2] })
      let devBytes = 0
      if (header & 0x20) {
        const devCount = bytes[offset++]
        for (let i = 0; i < devCount; i++, offset += 3) devBytes += bytes[offset + 1]
      }
      definitions.set(local, { global, little, fields, devBytes })
      continue
    } else {
      local = header & 0x0f
    }
    const definition = definitions.get(local)
    if (!definition) throw new Error('This FIT file is damaged (a record has no definition)')
    const values = new Map<number, number>()
    for (const field of definition.fields) {
      const value = offset + field.size <= end ? read(offset, field.size, field.baseType, definition.little) : null
      if (!invalid(value, field.baseType)) values.set(field.number, value as number)
      offset += field.size
    }
    offset += definition.devBytes
    const timestamp = values.get(253)
    if (timestamp != null) lastTimestamp = timestamp
    if (definition.global === 20) {
      const lat = values.get(0)
      const lng = values.get(1)
      if (lat == null || lng == null) continue
      const point: TrackPoint = { lat: lat * SEMICIRCLE, lng: lng * SEMICIRCLE }
      const altitude = values.get(78) ?? values.get(2)
      if (altitude != null) point.ele = altitude / 5 - 500
      const seconds = timestamp ?? compressedTime
      if (seconds != null) point.time = (seconds + FIT_EPOCH_S) * 1000
      if (validPoint(point)) points.push(point)
    } else if ((definition.global === 18 || definition.global === 12) && values.has(definition.global === 18 ? 5 : 0)) {
      sport = FIT_SPORTS[values.get(definition.global === 18 ? 5 : 0)!] ?? sport
    }
  }
  return sport ? { type: sport, points } : { points }
}

/** Read a track file by its extension (or contents): GPX, TCX or FIT. */
export function parseTrackFile(name: string, data: ArrayBuffer | Uint8Array): Track[] {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  const isFit =
    extension === 'fit' ||
    (bytes.length > 12 && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === '.FIT')
  if (isFit) {
    const track = parseFit(bytes)
    return track.points.length ? [track] : []
  }
  const text = new TextDecoder().decode(bytes)
  if (extension === 'tcx' || /<(?:[\w-]+:)?TrainingCenterDatabase\b/i.test(text)) return parseTcx(text)
  if (extension === 'gpx' || /<(?:[\w-]+:)?gpx\b/i.test(text)) return parseGpx(text)
  throw new Error('Choose a GPX, TCX or FIT file')
}

const pointKm = (a: TrackPoint, b: TrackPoint) => haversineKm(a.lat, a.lng, b.lat, b.lng)

/** Metres along the track at each point. */
export function trackDistances(track: Track): number[] {
  const distances = [0]
  for (let i = 1; i < track.points.length; i++)
    distances.push(distances[i - 1] + pointKm(track.points[i - 1], track.points[i]) * 1000)
  return distances
}

export interface TrackStats {
  distanceM: number
  /** First to last timestamp; 0 without times. */
  durationMs: number
  /** Time spent moving faster than `minSpeed`. */
  movingMs: number
  /** Metres climbed and descended, smoothed over `climbThreshold`. */
  ascentM: number
  descentM: number
  /** Metres a second over the moving time; 0 without times. */
  averageSpeed: number
  start?: number
  end?: number
  bounds: [number, number, number, number] | null
}

/** Distance, time and climbing of a track. */
export function trackStats(track: Track, options: { minSpeed?: number; climbThreshold?: number } = {}): TrackStats {
  const minSpeed = options.minSpeed ?? 0.3
  const threshold = options.climbThreshold ?? 3
  const points = track.points
  let distanceM = 0
  let movingMs = 0
  let ascentM = 0
  let descentM = 0
  let reference: number | undefined
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const [index, point] of points.entries()) {
    west = Math.min(west, point.lng)
    east = Math.max(east, point.lng)
    south = Math.min(south, point.lat)
    north = Math.max(north, point.lat)
    if (point.ele != null) {
      if (reference == null) reference = point.ele
      else if (point.ele - reference >= threshold) {
        ascentM += point.ele - reference
        reference = point.ele
      } else if (reference - point.ele >= threshold) {
        descentM += reference - point.ele
        reference = point.ele
      }
    }
    if (!index) continue
    const previous = points[index - 1]
    const metres = pointKm(previous, point) * 1000
    distanceM += metres
    if (previous.time != null && point.time != null && point.time > previous.time) {
      const ms = point.time - previous.time
      if (metres / (ms / 1000) >= minSpeed) movingMs += ms
    }
  }
  const times = points.map((point) => point.time).filter((time): time is number => time != null)
  const start = times.length ? Math.min(...times) : undefined
  const end = times.length ? Math.max(...times) : undefined
  return {
    distanceM,
    durationMs: start != null && end != null ? end - start : 0,
    movingMs,
    ascentM,
    descentM,
    averageSpeed: movingMs > 0 ? distanceM / (movingMs / 1000) : 0,
    ...(start != null ? { start, end } : {}),
    bounds: points.length ? [west, south, east, north] : null,
  }
}

/** Whether every point has a time that never goes backwards, so the track can replay in real time. */
export function trackIsTimed(track: Track): boolean {
  if (track.points.length < 2) return false
  let previous = -Infinity
  for (const point of track.points) {
    if (point.time == null || point.time < previous) return false
    previous = point.time
  }
  return track.points[track.points.length - 1].time! > track.points[0].time!
}

export interface TrackProgress {
  /** The track up to the progress point, ending at the interpolated head. */
  coordinates: [number, number][]
  head: [number, number]
  /** Metres covered and the time at the head (undefined without times). */
  distanceM: number
  time?: number
  /** Index of the last whole point covered. */
  index: number
}

/**
 * The track drawn up to `fraction` (0–1) of its time (when timed, so pauses replay as pauses)
 * or of its length: for a replay's playhead.
 */
export function trackProgress(
  track: Track,
  fraction: number,
  by: 'time' | 'distance' = trackIsTimed(track) ? 'time' : 'distance',
  distances = trackDistances(track),
): TrackProgress {
  const points = track.points
  if (!points.length) throw new RangeError('This route has no points yet')
  const f = Math.min(1, Math.max(0, fraction))
  const measure = by === 'time' ? points.map((point) => point.time!) : distances
  const first = measure[0]
  const target = first + (measure[measure.length - 1] - first) * f
  let index = 0
  while (index < points.length - 1 && measure[index + 1] <= target) index++
  const a = points[index]
  const b = points[Math.min(points.length - 1, index + 1)]
  const span = measure[Math.min(points.length - 1, index + 1)] - measure[index]
  const t = span > 0 ? (target - measure[index]) / span : 0
  const head: [number, number] = [a.lng + (b.lng - a.lng) * t, a.lat + (b.lat - a.lat) * t]
  const coordinates = points.slice(0, index + 1).map((point): [number, number] => [point.lng, point.lat])
  if (t > 0) coordinates.push(head)
  const distanceM = distances[index] + (distances[Math.min(points.length - 1, index + 1)] - distances[index]) * t
  const result: TrackProgress = { coordinates, head, distanceM, index }
  if (a.time != null && b.time != null) result.time = a.time + (b.time - a.time) * t
  return result
}

/** Fewer points with the same shape: Douglas-Peucker in degrees scaled by latitude. */
export function simplifyTrack(track: Track, toleranceM: number): Track {
  const points = track.points
  if (points.length < 3 || !(toleranceM > 0)) return track
  const cos = Math.cos((points[0].lat * Math.PI) / 180)
  const metresPerDegree = 111_320
  const xy = points.map((point) => [point.lng * cos * metresPerDegree, point.lat * metresPerDegree])
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    const [ax, ay] = xy[first]
    const [bx, by] = xy[last]
    const dx = bx - ax
    const dy = by - ay
    const length = Math.hypot(dx, dy)
    let farthest = -1
    let distance = toleranceM
    for (let i = first + 1; i < last; i++) {
      const [px, py] = xy[i]
      const d = length ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / length : Math.hypot(px - ax, py - ay)
      if (d > distance) {
        distance = d
        farthest = i
      }
    }
    if (farthest > 0) {
      keep[farthest] = 1
      stack.push([first, farthest], [farthest, last])
    }
  }
  return { ...track, points: points.filter((_, index) => keep[index]) }
}

function escapeXml(text: string) {
  return text.replace(/[<>&"']/g, (char) => `&${{ '<': 'lt', '>': 'gt', '&': 'amp', '"': 'quot', "'": 'apos' }[char]};`)
}

/** A GPX 1.1 file of the track, for saving a recording or a planned route. */
export function trackToGpx(track: Track, creator = '@pgmaps/geo-toolkit'): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="${escapeXml(creator)}" xmlns="http://www.topografix.com/GPX/1/1">`,
    '  <trk>',
  ]
  if (track.name) lines.push(`    <name>${escapeXml(track.name)}</name>`)
  if (track.type) lines.push(`    <type>${escapeXml(track.type)}</type>`)
  lines.push('    <trkseg>')
  for (const point of track.points) {
    const inner = [
      point.ele != null ? `<ele>${point.ele.toFixed(1)}</ele>` : '',
      point.time != null ? `<time>${new Date(point.time).toISOString()}</time>` : '',
    ].join('')
    lines.push(`      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lng.toFixed(7)}">${inner}</trkpt>`)
  }
  lines.push('    </trkseg>', '  </trk>', '</gpx>', '')
  return lines.join('\n')
}
