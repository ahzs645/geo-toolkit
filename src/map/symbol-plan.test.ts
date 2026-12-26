import { describe, expect, it } from 'vitest'
import type { SymbolLayer } from '../layout/symbol-layers.js'
import { BAND_LIMIT, markerPlaces, PLACE_ANGLE, symbolPlan, withBandLimits } from './symbol-plan.js'

const line = (coordinates: number[][]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { id: 1 }, geometry: { type: 'LineString', coordinates } }] }) // prettier-ignore
const area = (coordinates: number[][]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { id: 1 }, geometry: { type: 'Polygon', coordinates: [coordinates] } }] }) // prettier-ignore

describe('what a map draws for a symbol', () => {
  it('gives strokes from the lowest up, with dashes in widths and offsets to the left', () => {
    const layers: SymbolLayer[] = [
      { kind: 'stroke', color: '#ffffff', width: 3, dash: [6, 3], cap: 'round' },
      { kind: 'stroke', color: '#000000', width: 6, opacity: 0.5, effects: [{ type: 'offset', offset: 3 }] },
      { kind: 'stroke', color: '#ff0000', width: 9, off: true },
    ]
    const plan = symbolPlan(layers, 'line', { strength: 0.5 })
    expect(plan.map((p) => p.index)).toEqual([1, 0])
    expect(plan[0].paint).toMatchObject({ 'line-width': 8, 'line-offset': -4, 'line-opacity': 0.25 })
    expect(plan[1]).toMatchObject({ layout: { 'line-cap': 'round' }, paint: { 'line-dasharray': [2, 1], 'line-width': 4 } }) // prettier-ignore
  })
  it('keeps the band of a donut inside a narrow area', () => {
    // 10 by 1 at zoom 0: a band from each side may be nearly as wide as the strip.
    const strip = withBandLimits(area([[0, 0], [10, 0], [10, 1], [0, 1], [0, 0]])) // prettier-ignore
    const wide = (512 / 360) * 1
    const limit = strip.features[0].properties![BAND_LIMIT] as number
    expect(limit).toBeLessThan(wide)
    expect(limit).toBeGreaterThan(wide * 0.9)
    const [band] = symbolPlan([{ kind: 'fill', color: '#828282', effects: [{ type: 'donut', width: 6 }] }], 'polygon')
    expect(band.type).toBe('line')
    expect(JSON.stringify(band.paint['line-width'])).toContain('"min",8')
  })
  it('grows with the zoom', () => {
    const [stroke] = symbolPlan([{ kind: 'stroke', color: '#000000', width: 3 }], 'line', { stops: [[8, 1], [12, 3]] }) // prettier-ignore
    expect(stroke.paint['line-width']).toEqual(['interpolate', ['linear'], ['zoom'], 8, 4, 12, 12])
    const marker: SymbolLayer = { kind: 'marker', shape: 'square', size: 6, fill: '#000000', outline: null, width: 0 }
    const [icon] = symbolPlan([marker], 'point', { stops: [[8, 1], [12, 3]] }) // prettier-ignore
    // Drawn at its largest, so that it stays sharp.
    expect(icon.layout['icon-size']).toEqual(['interpolate', ['linear'], ['zoom'], 8, 1 / 3, 12, 1])
  })
  it('makes tiles of hatching at the distance asked for', () => {
    const [hatch] = symbolPlan([{ kind: 'hatch', color: '#000000', width: 1, angle: 45, separation: 5 }], 'polygon')
    const { width, height, marks } = hatch.image!
    const across = 5 * Math.SQRT2
    expect(width / across).toBeCloseTo(4)
    expect(width).toBeCloseTo(height)
    // Eight lines cross the tile's two sides, and the ones through its corners.
    expect(marks.length).toBeGreaterThanOrEqual(9)
    expect(symbolPlan([{ kind: 'hatch', color: '#000000', width: 1, angle: 45, separation: 5 }], 'line')).toEqual([])
  })
})
describe('the places of markers', () => {
  const bent = line([[0, 0], [10, 0], [10, 10]]) // prettier-ignore
  it('stands them at the ends, looking away from the line', () => {
    const { features } = markerPlaces(bent, { at: 'ends', which: 'both' })
    expect(features.map((f) => [f.geometry.coordinates, Math.round(f.properties![PLACE_ANGLE])])).toEqual([[[0, 0], 180], [[10, 10], -90]]) // prettier-ignore
    expect(features[0].properties!.id).toBe(1)
  })
  it('finds the middle of a line, its corners and the middle of an area', () => {
    const [middle] = markerPlaces(line([[0, 0], [2, 0], [10, 0]]), { at: 'middle' }).features // prettier-ignore
    expect(middle.geometry.coordinates[0]).toBeCloseTo(5)
    expect(markerPlaces(bent, { at: 'vertices' }).features).toHaveLength(3)
    const square = area([[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]) // prettier-ignore
    expect(markerPlaces(square, { at: 'vertices' }).features).toHaveLength(4)
    expect(markerPlaces(square, { at: 'center' }).features[0].geometry.coordinates).toEqual([2, 2])
    expect(markerPlaces(square, { at: 'center' }, () => [1, 1]).features[0].geometry.coordinates).toEqual([1, 1])
  })
})
