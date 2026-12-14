import { describe, expect, it } from 'vitest'
import {
  parseFit,
  parseGpx,
  parseTcx,
  parseTrackFile,
  simplifyTrack,
  trackIsTimed,
  trackProgress,
  trackStats,
  trackToGpx,
  type Track,
} from './tracks.js'

const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>File name</name></metadata>
  <trk>
    <name>Morning run &amp; coffee</name>
    <type>Running</type>
    <trkseg>
      <trkpt lat="49.2800" lon="-123.1200"><ele>10</ele><time>2026-06-01T07:00:00Z</time></trkpt>
      <trkpt lon='-123.1100' lat='49.2800'><ele>20</ele><time>2026-06-01T07:05:00Z</time></trkpt>
    </trkseg>
    <trkseg>
      <trkpt lat="49.2900" lon="-123.1100"><ele>14</ele><time>2026-06-01T07:12:00Z</time></trkpt>
    </trkseg>
  </trk>
  <rte><name>Planned</name><rtept lat="49.1" lon="-123.1"/><rtept lat="49.2" lon="-123.2"/></rte>
</gpx>`

const TCX = `<?xml version="1.0"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities><Activity Sport="Biking"><Id>2026-06-01T07:00:00Z</Id>
    <Lap StartTime="2026-06-01T07:00:00Z"><Track>
      <Trackpoint><Time>2026-06-01T07:00:00Z</Time><Position><LatitudeDegrees>48.85</LatitudeDegrees><LongitudeDegrees>2.35</LongitudeDegrees></Position><AltitudeMeters>35</AltitudeMeters></Trackpoint>
      <Trackpoint><Time>2026-06-01T07:00:05Z</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>
      <Trackpoint><Time>2026-06-01T07:01:00Z</Time><Position><LatitudeDegrees>48.86</LatitudeDegrees><LongitudeDegrees>2.35</LongitudeDegrees></Position></Trackpoint>
    </Track></Lap>
  </Activity></Activities>
</TrainingCenterDatabase>`

/** A minimal FIT file: a session (cycling) and record messages, one with a compressed timestamp. */
function fitFile(records: { lat: number; lng: number; seconds: number; altitude?: number }[]) {
  const body: number[] = []
  const u16 = (value: number) => body.push(value & 255, (value >> 8) & 255)
  const u32 = (value: number) => body.push(value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255)
  // Definition: local 0 = record (20): timestamp, lat, lng, altitude.
  body.push(0x40, 0, 0)
  u16(20)
  body.push(4, 253, 4, 0x86, 0, 4, 0x85, 1, 4, 0x85, 2, 2, 0x84)
  // Definition: local 1 = record without timestamp, for compressed-time headers.
  body.push(0x41, 0, 0)
  u16(20)
  body.push(2, 0, 4, 0x85, 1, 4, 0x85)
  const semicircles = (degrees: number) => Math.round((degrees / 180) * 2 ** 31)
  records.forEach((record, index) => {
    if (index === records.length - 1) {
      // Compressed timestamp header: local type 1, offset = seconds & 31.
      body.push(0x80 | (1 << 5) | (record.seconds & 0x1f))
      u32(semicircles(record.lat) >>> 0)
      u32(semicircles(record.lng) >>> 0)
      return
    }
    body.push(0x00)
    u32(record.seconds)
    u32(semicircles(record.lat) >>> 0)
    u32(semicircles(record.lng) >>> 0)
    u16(record.altitude != null ? Math.round((record.altitude + 500) * 5) : 0xffff)
  })
  // Session (18): sport (field 5) = 2 cycling.
  body.push(0x42, 0, 0)
  u16(18)
  body.push(1, 5, 1, 0x00)
  body.push(0x02, 2)
  const header = [14, 0x20, 0, 0, ...[0, 0, 0, 0], 0x2e, 0x46, 0x49, 0x54, 0, 0]
  const size = body.length
  header[4] = size & 255
  header[5] = (size >> 8) & 255
  return new Uint8Array([...header, ...body, 0, 0])
}

describe('track files', () => {
  it('reads GPX tracks, segments joined, and routes', () => {
    const tracks = parseGpx(GPX)
    expect(tracks).toHaveLength(2)
    expect(tracks[0].name).toBe('Morning run & coffee')
    expect(tracks[0].type).toBe('running')
    expect(tracks[0].points).toHaveLength(3)
    expect(tracks[0].points[1]).toEqual({ lat: 49.28, lng: -123.11, ele: 20, time: Date.parse('2026-06-01T07:05:00Z') })
    expect(tracks[1]).toMatchObject({ name: 'Planned', points: [{ lat: 49.1 }, { lat: 49.2 }] })
    expect(() => parseGpx('<kml/>')).toThrow(/not a GPX/)
  })
  it('reads TCX activities, skipping points without a position', () => {
    const [track] = parseTcx(TCX)
    expect(track.type).toBe('biking')
    expect(track.points).toHaveLength(2)
    expect(track.points[0].ele).toBe(35)
  })
  it('reads FIT records, compressed timestamps and the sport', () => {
    const epoch = 1_100_000_000
    const track = parseFit(
      fitFile([
        { lat: 49.28, lng: -123.12, seconds: epoch, altitude: 12 },
        { lat: 49.281, lng: -123.119, seconds: epoch + 10 },
        { lat: 49.282, lng: -123.118, seconds: epoch + 15 },
      ]),
    )
    expect(track.type).toBe('cycling')
    expect(track.points).toHaveLength(3)
    expect(track.points[0].lat).toBeCloseTo(49.28, 6)
    expect(track.points[0].ele).toBeCloseTo(12, 6)
    expect(track.points[1].ele).toBeUndefined()
    expect(track.points[0].time).toBe((epoch + 631065600) * 1000)
    expect(track.points[2].time).toBe((epoch + 15 + 631065600) * 1000)
    expect(() => parseFit(new Uint8Array(20))).toThrow(/not a FIT/)
  })
  it('picks the reader by name or content', () => {
    const bytes = new TextEncoder().encode(GPX)
    expect(parseTrackFile('run.gpx', bytes)).toHaveLength(2)
    expect(parseTrackFile('mystery.bin', new TextEncoder().encode(TCX))[0].type).toBe('biking')
    expect(() => parseTrackFile('notes.txt', new TextEncoder().encode('hello'))).toThrow(/GPX, TCX or FIT/)
  })
})

describe('track measures', () => {
  const track: Track = parseGpx(GPX)[0]
  it('measures distance, time, moving time and climbing', () => {
    const stats = trackStats(track)
    expect(stats.distanceM).toBeGreaterThan(1800)
    expect(stats.distanceM).toBeLessThan(1900)
    expect(stats.durationMs).toBe(12 * 60_000)
    expect(stats.ascentM).toBe(10)
    expect(stats.descentM).toBe(6)
    expect(stats.averageSpeed).toBeCloseTo(stats.distanceM / 720, 3)
    expect(stats.bounds).toEqual([-123.12, 49.28, -123.11, 49.29])
  })
  it('replays by time, holding pauses, or by distance', () => {
    expect(trackIsTimed(track)).toBe(true)
    const half = trackProgress(track, 0.5)
    // 6 of 12 minutes: past the second point (5 min), 1/7 of the way to the third.
    expect(half.index).toBe(1)
    expect(half.time).toBe(Date.parse('2026-06-01T07:06:00Z'))
    expect(half.head[1]).toBeCloseTo(49.28 + 0.01 / 7, 6)
    expect(half.coordinates).toHaveLength(3)
    const end = trackProgress(track, 1)
    expect(end.head).toEqual([-123.11, 49.29])
    const byDistance = trackProgress(track, 0, 'distance')
    expect(byDistance.coordinates).toEqual([[-123.12, 49.28]])
    expect(() => trackProgress({ points: [] }, 0.5)).toThrow(RangeError)
  })
  it('simplifies and writes GPX that reads back', () => {
    const line: Track = { points: Array.from({ length: 50 }, (_, i) => ({ lat: 49 + i * 0.001, lng: -123 })) }
    expect(simplifyTrack(line, 5).points).toHaveLength(2)
    const gpx = trackToGpx({ ...track, name: 'A <b> & "c"' })
    const [back] = parseGpx(gpx)
    expect(back.name).toBe('A <b> & "c"')
    expect(back.points).toHaveLength(3)
    expect(back.points[2].time).toBe(track.points[2].time)
  })
})
