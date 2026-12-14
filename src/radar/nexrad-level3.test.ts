import { describe, expect, it } from 'vitest'
import { Level3Error, isRangeFolded, level3KeyPrefix, level3KeyTime, level3Value, readLevel3 } from './nexrad-level3.js'
import { azimuthIndex, boxCorners, rasterizeSweep, sweepBox, sweepRangeKm } from './polar-raster.js'
import { codeColours, hydrometeorColours } from './radar-colours.js'

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))

// A symbology block with one packet 16: four 90° radials (from 0°, 90°, 180°, 270°) of three gates,
// codes [2 + 10r, 1, 0]. Built with Python's struct; the second is the same block through bz2.
const SYMBOLOGY = '//8AAQAAAEYAAf//AAAANgAQAAAAAwAAAAAD5wAEAAMAAAOEAgEAAAADA4QDhAwBAAAAAwcIA4QWAQAAAAMKjAOEIAEAAA=='
const SYMBOLOGY_BZ2 =
  'QlpoOTFBWSZTWZ1xPYcAACN8QfzUQQBAAAEAAQAEBACAAACgAEDTEoNDNNQppkYmJiM4cK0gJMJ6fRgXSjGdOjsiPlVyJ2eGQQoFmhufxdyRThQkJ1xPYcA='

function product(code: number, compressed: boolean, thresholds: (view: DataView) => void) {
  const heading = new TextEncoder().encode('SDUS56 KSEW 141849\r\r\nN0BATX\r\r\n')
  const symbology = bytes(compressed ? SYMBOLOGY_BZ2 : SYMBOLOGY)
  const message = new Uint8Array(120 + symbology.length)
  const view = new DataView(message.buffer)
  const hw = (n: number) => (n - 1) * 2
  view.setUint16(hw(1), code)
  view.setInt16(hw(10), -1)
  view.setInt32(hw(11), 48195)
  view.setInt32(hw(13), -122496)
  view.setInt16(hw(15), 642)
  view.setUint16(hw(16), code)
  view.setInt16(hw(18), 35)
  view.setUint16(hw(21), Date.UTC(2026, 11, 14) / 86_400_000 + 1)
  view.setUint32(hw(22), 18 * 3600 + 49 * 60 + 21)
  view.setInt16(hw(30), 5)
  thresholds(view)
  view.setUint16(hw(51), compressed ? 1 : 0)
  view.setUint32(hw(52), 70)
  view.setUint32(hw(55), 60)
  message.set(symbology, 120)
  const file = new Uint8Array(heading.length + message.length)
  file.set(heading)
  file.set(message, heading.length)
  return file
}

const reflectivity = (view: DataView) => {
  view.setInt16(60, -320)
  view.setInt16(62, 5)
  view.setInt16(64, 254)
}

describe('readLevel3', () => {
  it('reads the header, the scale and the radials, compressed or not', () => {
    for (const compressed of [false, true]) {
      const read = readLevel3(product(153, compressed, reflectivity))
      expect(read.station).toBe('ATX')
      expect(read.latitude).toBeCloseTo(48.195)
      expect(read.longitude).toBeCloseTo(-122.496)
      expect(read.scanTime).toBe('2026-12-14T18:49:21Z')
      expect(read.elevationDegrees).toBe(0.5)
      expect(read.info.kind).toBe('reflectivity')
      expect(read.scale).toEqual({ type: 'linear', minimum: -32, increment: 0.5, levels: 254 })
      expect([...read.sweep.azimuths]).toEqual([0, 90, 180, 270])
      expect(read.sweep.gates).toBe(3)
      expect([...read.sweep.codes]).toEqual([2, 1, 0, 12, 1, 0, 22, 1, 0, 32, 1, 0])
      expect(sweepRangeKm(read.sweep)).toBe(0.75)
    }
  })

  it('turns codes into values', () => {
    const { scale } = readLevel3(product(153, false, reflectivity))
    expect(level3Value(scale, 0)).toBeNull()
    expect(level3Value(scale, 1)).toBeNull()
    expect(isRangeFolded(scale, 1)).toBe(true)
    expect(level3Value(scale, 2)).toBe(-32)
    expect(level3Value(scale, 132)).toBe(33)
    const cc = readLevel3(
      product(161, false, (view) => {
        view.setFloat32(60, 300)
        view.setFloat32(64, -60.5)
        view.setUint16(70, 255)
        view.setUint16(72, 2)
      }),
    )
    expect(cc.scale.type).toBe('float')
    expect(level3Value(cc.scale, 239.5)).toBeCloseTo(1)
    expect(level3Value(cc.scale, 1)).toBeNull()
    const classes = readLevel3(product(165, false, () => {}))
    expect(level3Value(classes.scale, 40)).toBe(40)
    expect(isRangeFolded(classes.scale, 150)).toBe(true)
  })

  it('refuses products it does not decode', () => {
    expect(() => readLevel3(product(94, false, reflectivity))).toThrow(Level3Error)
    expect(() => readLevel3(new Uint8Array(20))).toThrow(Level3Error)
  })
})

describe('bucket keys', () => {
  it('names a site, product and day, and reads a key back', () => {
    expect(level3KeyPrefix('KATX', 'N0B', new Date('2026-12-04T03:00:00Z'))).toBe('ATX_N0B_2026_12_04')
    expect(level3KeyPrefix('ATX', 'N0G', new Date('2026-01-31T00:00:00Z'))).toBe('ATX_N0G_2026_01_31')
    expect(level3KeyTime('ATX_N0B_2026_12_14_18_49_21')).toBe('2026-12-14T18:49:21Z')
    expect(level3KeyTime('nonsense')).toBeNull()
  })
})

describe('rasterizeSweep', () => {
  it('puts each radial on its side of the site', () => {
    const read = readLevel3(product(153, false, reflectivity))
    const site = { latitude: read.latitude, longitude: read.longitude }
    const box = sweepBox(site, 1)
    const size = 41
    const codes = rasterizeSweep(read.sweep, site, box, size, size)
    const middle = Math.floor(size / 2)
    // North of the site is in the 0–90° radial, east in the 90–180° one, and so on clockwise.
    expect(codes[(middle - 4) * size + middle + 1]).toBe(2)
    expect(codes[(middle + 1) * size + middle + 4]).toBe(12)
    expect(codes[(middle + 4) * size + middle - 1]).toBe(22)
    expect(codes[(middle - 1) * size + middle - 4]).toBe(32)
    // Past the sweep's 0.75 km reach (a corner of the 1 km box) nothing is drawn.
    expect(codes[0]).toBe(0)
    const [[west, north], , [east, south]] = boxCorners(box)
    expect(west).toBeLessThan(site.longitude)
    expect(east).toBeGreaterThan(site.longitude)
    expect(north).toBeGreaterThan(site.latitude)
    expect(south).toBeLessThan(site.latitude)
  })

  it('indexes every tenth of a degree a radial covers', () => {
    const index = azimuthIndex({
      azimuths: Float32Array.from([359.5, 0.5]),
      widths: Float32Array.from([1, 1]),
      gates: 1,
      firstGateKm: 0,
      gateKm: 1,
      codes: new Uint8Array(2),
    })
    expect(index[3595]).toBe(0)
    expect(index[0]).toBe(0)
    expect(index[5]).toBe(1)
    expect(index[20]).toBe(-1)
  })
})

describe('colours', () => {
  it('builds a lookup from a scale, leaving no data clear and marking range folding', () => {
    const { scale } = readLevel3(product(153, false, reflectivity))
    const lut = codeColours(scale, (value) => (value >= 0 ? [value, 0, 0, 255] : null))
    expect([...lut.subarray(0, 4)]).toEqual([0, 0, 0, 0])
    expect(lut[4 * 1 + 3]).toBe(255)
    expect([...lut.subarray(4 * 2, 4 * 2 + 4)]).toEqual([0, 0, 0, 0])
    expect([...lut.subarray(4 * 102, 4 * 102 + 4)]).toEqual([18, 0, 0, 255])
    const { lut: classes, legend } = hydrometeorColours()
    expect(classes[4 * 40 + 3]).toBe(255)
    expect(classes[4 * 41 + 3]).toBe(0)
    expect(legend).toHaveLength(14)
  })
})
