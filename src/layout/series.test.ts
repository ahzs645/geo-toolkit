import { describe, expect, it } from 'vitest'
import { coordinateSystem } from '../coordinate-systems.js'
import {
  alignBoxes,
  cameraOnBounds,
  cameraScale,
  degreesText,
  distributeBoxes,
  extentInFrame,
  frameView,
  gridInterval,
  gridMarks,
  guidePlaces,
  pageRange,
  rulerTicks,
  seriesCamera,
  seriesOrder,
  snapTo,
  tableMarks,
  textWidth,
  zoomAtScale,
  type Mark,
} from './index.js'

const ground = 0.0254 / 72 // Metres of paper in a point.
/** Degrees that are so many metres on the equator. */
const degrees = (metres: number) => (metres / (2 * Math.PI * 6378137)) * 360
const texts = (marks: Mark[]) => marks.filter((m) => m.type === 'text')

describe('a map frame', () => {
  const camera = { lng: 137.75, lat: -35.8, zoom: zoomAtScale(36_000, -35.8) }
  const frame = { width: 400, height: 600 }
  it('has the scale of its zoom, and goes to the page and back', () => {
    expect(cameraScale(camera)).toBeCloseTo(36_000, 6)
    const view = frameView(camera, frame)
    expect(view.toPage([137.75, -35.8])).toEqual([200, 300])
    const [lng, lat] = view.toLngLat([17, 540])
    const back = view.toPage([lng, lat])
    expect(back[0]).toBeCloseTo(17, 6)
    expect(back[1]).toBeCloseTo(540, 6)
    // A centimetre on paper is 360 m on the ground.
    const [east] = view.toLngLat([200 + 72 / 2.54, 300])
    expect((((east - 137.75) * Math.PI) / 180) * 6378137 * Math.cos((35.8 * Math.PI) / 180)).toBeCloseTo(360, 3)
  })
  it('shows its extent in another, as much smaller as their scales say', () => {
    const wide = { width: 200, height: 200, camera: { ...camera, zoom: zoomAtScale(360_000, -35.8) } }
    const ring = extentInFrame({ ...frame, camera }, wide)
    expect(ring).toHaveLength(4)
    expect(ring[0][0]).toBeCloseTo(80, 6)
    expect(ring[0][1]).toBeCloseTo(70, 6)
    expect(ring[2][0]).toBeCloseTo(120, 6)
    expect(ring[2][1]).toBeCloseTo(130, 6)
    // The same place a turn of the world away.
    const turned = extentInFrame({ ...frame, camera: { ...camera, lng: camera.lng - 360 } }, wide)
    expect(turned[0][0]).toBeCloseTo(80, 6)
  })
})

describe('grids', () => {
  it('writes degrees with the minutes and seconds they have', () => {
    expect(degreesText(-122.5, 'x')).toBe(`122°30'W`)
    expect(degreesText(49.0125, 'y')).toBe(`49°00'45"N`)
    expect(degreesText(190, 'x')).toBe('170°W')
    expect([degreesText(0, 'y'), degreesText(180, 'x'), degreesText(-180, 'x')]).toEqual(['0°', '180°', '180°'])
  })
  it('takes round intervals', () => {
    expect([gridInterval(60, true), gridInterval(1, true) * 60, gridInterval(5500, false)]).toEqual([10, 10, 1000])
  })
  it('draws a graticule through its degrees, with labels outside the frame', () => {
    const frame = { width: 648, height: 468 }
    const camera = { lng: 134, lat: -26, zoom: zoomAtScale(30_000_000, -26) }
    const { marks, interval } = gridMarks(camera, frame, { interval: [10, 10], parts: ['lines', 'ticks', 'labels'] })
    expect(interval).toEqual([10, 10])
    const labels = texts(marks)
    const top = labels.filter((m) => m.y < 0).map((m) => m.text)
    expect(top).toEqual(labels.filter((m) => m.y > frame.height).map((m) => m.text))
    const view = frameView(camera, frame)
    const [[west, north], [east, south]] = [view.toLngLat([0, 0]), view.toLngLat([648, 468])]
    const across = Array.from({ length: 36 }, (_, i) => i * 10).filter((d) => d > west && d < east)
    expect(top).toEqual(across.map((d) => degreesText(d, 'x')))
    const up = Array.from({ length: 17 }, (_, i) => i * 10 - 80).filter((d) => d > south && d < north)
    expect(labels.filter((m) => m.x < 0).map((m) => m.text)).toEqual(up.map((d) => degreesText(d, 'y')))
    // Each label is over its own meridian.
    for (const mark of labels.filter((m) => m.y < 0))
      expect(view.toPage([parseFloat(mark.text), 0])[0]).toBeCloseTo(mark.x, 3)
  })
  it('writes no label over another', () => {
    const frame = { width: 648, height: 468 }
    const camera = { lng: 133.45, lat: -24.9, zoom: zoomAtScale(30_000_000, -24.9) }
    for (const vertical of [false, true]) {
      const parts = ['lines', 'labels', 'corners', 'interior'] as const
      const { marks } = gridMarks(camera, frame, {
        interval: [10, 10],
        parts,
        vertical,
        cornerSize: 8,
        interiorSize: 8,
      })
      const boxes = texts(marks).map((m) => {
        const [w, h] = [textWidth(m.text, m.size), m.size * 0.7]
        const left = m.align === 'right' ? m.x - w : m.align === 'center' ? m.x - w / 2 : m.x
        return m.turn ? [m.x - h, m.y - w / 2, m.x, m.y + w / 2] : [left, m.y - h, left + w, m.y]
      })
      expect(boxes.length).toBeGreaterThan(30)
      boxes.forEach((a, i) =>
        boxes.slice(i + 1).forEach((b) => expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false)),
      )
      // Still all the corners, two labels each.
      expect(texts(marks).filter((m) => /'/.test(m.text))).toHaveLength(8)
    }
  })
  it('counts a measured grid in its own system, whose lines lean', () => {
    const utm = coordinateSystem(26910)!
    const frame = { width: 500, height: 400 }
    const [lng, lat] = utm.toLngLat(650_000, 5_450_000)
    const camera = { lng, lat, zoom: zoomAtScale(50_000, lat) }
    const { marks, interval } = gridMarks(camera, frame, { system: utm })
    expect(interval).toEqual([2000, 2000])
    const view = frameView(camera, frame)
    const bottom = texts(marks).filter((m) => m.y > 400)
    expect(bottom.map((m) => m.text)).toContain('650,000')
    // Where a line meets the edge, the ground has the easting that is written there.
    for (const mark of bottom) {
      const [x, y] = view.toLngLat([mark.x, 400])
      expect(utm.fromLngLat(x, y)[0]).toBeCloseTo(Number(mark.text.replace(/,/g, '')), 0)
    }
    const line = marks.find((m) => m.type === 'path' && m.points.length > 10)
    expect(line?.type === 'path' && Math.abs(line.points[0][0] - line.points.at(-1)![0])).toBeGreaterThan(1)
  })
  it('stays inside a round frame and is empty where a system does not reach', () => {
    const frame = { width: 300, height: 300 }
    const { marks } = gridMarks({ lng: 137, lat: -35, zoom: 7 }, frame, {
      shape: 'ellipse',
      parts: ['lines', 'corners'],
    })
    for (const mark of marks)
      if (mark.type === 'path')
        for (const [x, y] of mark.points) expect(Math.hypot(x - 150, y - 150)).toBeLessThan(150.001)
    expect(texts(marks)).toHaveLength(1)
    const none = { toLngLat: () => [NaN, NaN], fromLngLat: () => [NaN, NaN] }
    expect(gridMarks({ lng: 0, lat: 0, zoom: 3 }, frame, { system: none }).marks).toEqual([])
  })
})

describe('a map series', () => {
  it('orders its pages by text, numbers or backwards, and keeps the order of equals', () => {
    expect(seriesOrder(['Utah', 'Iowa', null, 'ohio'])).toEqual([2, 1, 3, 0])
    expect(seriesOrder([10, 9, 100])).toEqual([1, 0, 2])
    expect(seriesOrder([1, 2, 1], true)).toEqual([1, 0, 2])
  })
  it('fits a feature with its margin', () => {
    // A kilometre each way on the equator, on 10 cm of paper: 1:10,000.
    const side = 0.1 / ground
    const half = degrees(500)
    const bounds = [-half, -half, half, half]
    const scale = (
      margin: number,
      unit: 'percent' | 'map' | 'in' | 'mm',
      roundTo?: number,
      frame = { width: side, height: side },
    ) => cameraScale(seriesCamera(bounds, frame, { type: 'best', margin, unit, roundTo }))
    expect(scale(0, 'percent')).toBeCloseTo(10_000, 0)
    expect(scale(100, 'percent')).toBeCloseTo(20_000, 0)
    expect(scale(10, 'mm')).toBeCloseTo(12_500, 0)
    expect(scale(250, 'map')).toBeCloseTo(15_000, 0)
    expect(scale(10, 'percent', 5000)).toBeCloseTo(15_000, 6)
    // The closer side counts.
    expect(scale(0, 'percent', undefined, { width: side * 3, height: side / 2 })).toBeCloseTo(20_000, 0)
    expect(cameraScale(seriesCamera(bounds, { width: 9, height: 9 }, { type: 'center', scale: 24_000 }))).toBeCloseTo(
      24_000,
      6,
    )
    const point = seriesCamera(
      [5, 45, 5, 45],
      { width: 9, height: 9 },
      { type: 'best', margin: 10, unit: 'percent' },
      5000,
    )
    expect(cameraScale(point)).toBeCloseTo(5000, 6)
    expect(point.lng).toBe(5)
    expect(cameraOnBounds([0, -10, 20, 10], { width: 10, height: 10 }).lat).toBeCloseTo(0, 9)
  })
  it('reads a range of pages in the order it is typed', () => {
    expect(pageRange('9, 5–7, 2', 10)).toEqual([9, 5, 6, 7, 2])
    expect(pageRange('3-1', 3)).toEqual([3, 2, 1])
    expect([pageRange('0-2', 5), pageRange('6', 5), pageRange('a', 5), pageRange('', 5)]).toEqual([
      null,
      null,
      null,
      null,
    ])
  })
})

describe('arranging', () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  it('lines boxes up with the first, or with a page', () => {
    const boxes = [box(10, 10, 20, 20), box(50, 40, 40, 10)]
    expect(alignBoxes(boxes, 'right')[1]).toMatchObject({ x: -10, y: 40 })
    expect(alignBoxes(boxes, 'middle')[1]).toMatchObject({ x: 50, y: 15 })
    expect(alignBoxes(boxes, 'center', box(0, 0, 100, 100)).map((b) => b.x)).toEqual([40, 30])
  })
  it('spreads boxes by their edges or their centres', () => {
    const boxes = [box(100, 0, 20, 5), box(0, 0, 10, 5), box(12, 0, 30, 5)]
    expect(distributeBoxes(boxes, 'x').map((b) => b.x)).toEqual([100, 0, 40])
    expect(distributeBoxes(boxes, 'x', 'centers').map((b) => b.x + b.width / 2)).toEqual([110, 5, 57.5])
    // Too large for gaps: edge to edge.
    expect(distributeBoxes([box(0, 0, 50, 5), box(10, 0, 50, 5), box(20, 0, 50, 5)], 'x').map((b) => b.x)).toEqual([
      0, 50, 100,
    ])
  })
  it('snaps to the nearest line in reach', () => {
    expect(snapTo([10, 60], [13, 62, 200], 4)).toEqual({ by: 2, at: 62 })
    expect(snapTo([10], [20], 4)).toBeUndefined()
  })
  it('puts guides and ticks at their places', () => {
    expect(guidePlaces(792, 'edge', { margin: 72 })).toEqual([72, 720])
    expect(guidePlaces(100, 'center')).toEqual([50])
    expect(guidePlaces(100, 'even', { count: 3 })).toEqual([25, 50, 75])
    const ticks = rulerTicks(144, 'in', 1)
    expect(ticks.filter((t) => t.label).map((t) => [t.at, t.label])).toEqual([[0, '0'], [72, '1'], [144, '2']]) // prettier-ignore
    expect(ticks[1].at).toBe(4.5)
  })
})

describe('a table', () => {
  const fields = [{ heading: 'State' }, { heading: 'People', align: 'right' as const }]
  const rows = Array.from({ length: 10 }, (_, i) => ['State ' + i, String(i * 1000)])
  it('fills its box, goes on in more columns and says what it left out', () => {
    const one = tableMarks({ width: 300, height: 200 }, fields, rows, { size: 8 })
    expect([one.rows, one.fields]).toEqual([10, 2])
    expect(Math.max(...texts(one.marks).map((m) => m.x))).toBeCloseTo(296, 6)
    const more = tableMarks({ width: 300, height: 80 }, fields, rows, { size: 8, fills: ['#eeeeee', null] })
    expect(more.rows).toBe(10)
    expect(texts(more.marks).filter((m) => m.text === 'State')).toHaveLength(2)
    const few = tableMarks({ width: 60, height: 40 }, fields, rows, { size: 8 })
    expect([few.rows, few.fields]).toEqual([2, 1])
    for (const { width, height, laid } of [
      { width: 300, height: 80, laid: more },
      { width: 60, height: 40, laid: few },
    ])
      for (const m of texts(laid.marks)) expect(m.x <= width && m.y <= height).toBe(true)
  })
})
