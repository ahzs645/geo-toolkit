import { describe, expect, it } from 'vitest'
import {
  findPosterPreset,
  layerStackBounds,
  layerStackPlacements,
  layerStackPoint,
  fitLayerStack,
  formatPosterCoordinates,
  nearestPosterPreset,
  posterFrame,
  posterPresetsIn,
  printPixels,
  titleAnchor,
  unfoldGrid,
  measureTrackedText,
  POSTER_SIZE_PRESETS,
  atmosphereLight,
  seasonalWeather,
} from './index.js'

describe('poster presets', () => {
  it('sizes prints at 300 DPI and caps the long side', () => {
    expect(findPosterPreset('a4')).toMatchObject({ width: 2480, height: 3508, dpi: 300 })
    expect(findPosterPreset('a3')).toMatchObject({ width: 3508, height: 4961 })
    const a1 = findPosterPreset('a1')!
    expect(a1.height).toBe(7200)
    expect(a1.dpi).toBeCloseTo(217.5, 1)
    expect(a1.spec).toContain('217 PPI')
    expect(printPixels(10, 10, 300, 600)).toMatchObject({ width: 600, height: 600 })
  })
  it('groups presets and finds the nearest ratio', () => {
    expect(posterPresetsIn('wallpaper').every((preset) => preset.category === 'wallpaper')).toBe(true)
    expect(new Set(POSTER_SIZE_PRESETS.map((preset) => preset.id)).size).toBe(POSTER_SIZE_PRESETS.length)
    expect(nearestPosterPreset(16 / 9, posterPresetsIn('wallpaper')).id).toBe('desktop-4k')
    expect(nearestPosterPreset(1, posterPresetsIn('social')).id).toBe('social-square')
    expect(() => printPixels(0, 1, 300)).toThrow(RangeError)
  })
})

describe('poster layout', () => {
  it('frames the map for each layout', () => {
    expect(posterFrame(1000, 1500, 'full-bleed')).toEqual({
      map: { x: 0, y: 0, width: 1000, height: 1500 },
      footer: null,
      fade: 0,
      header: null,
      radius: 0,
    })
    const mat = posterFrame(1000, 1500, 'gallery-mat')
    expect(mat.map).toEqual({ x: 62, y: 62, width: 876, height: 1500 - 62 - 230 })
    expect(mat.footer).toEqual({ x: 62, y: 1500 - 230, width: 876, height: 230 })
    const fade = posterFrame(1000, 1500, 'minimal-fade')
    expect(fade.map.height).toBe(1500)
    expect(fade.footer!.height).toBe(360)
    expect(fade.fade).toBeGreaterThan(0)
    const card = posterFrame(1000, 1500, 'holiday-card')
    expect(card.radius).toBeGreaterThan(0)
    expect(card.header!.y + card.header!.height).toBe(card.map.y)
    expect(card.map.y + card.map.height).toBe(card.footer!.y)
    expect(card.footer!.y + card.footer!.height).toBeLessThan(1500)
  })
  it('anchors titles in nine positions', () => {
    const area = { x: 0, y: 0, width: 100, height: 200 }
    expect(titleAnchor(area, 'tl', 10, 20)).toEqual({ x: 10, top: 10, align: 'left' })
    expect(titleAnchor(area, 'mc', 10, 20)).toEqual({ x: 50, top: 90, align: 'center' })
    expect(titleAnchor(area, 'br', 10, 20)).toEqual({ x: 90, top: 170, align: 'right' })
  })
  it('formats coordinates with hemispheres', () => {
    expect(formatPosterCoordinates(49.2827, -123.1207)).toBe('49.2827° N · 123.1207° W')
    expect(formatPosterCoordinates(-33.9, 361, 1)).toBe('33.9° S · 1.0° E')
    expect(formatPosterCoordinates(Number.NaN, 0)).toBe('')
  })
  it('measures letter-spaced text', () => {
    const context = {
      measureText: (text: string) => ({ width: text.length * 10 }),
    } as unknown as CanvasRenderingContext2D
    expect(measureTrackedText(context, 'ABC', 2)).toBe(34)
  })
})

describe('layer stack', () => {
  const plate = { plateWidth: 400, plateHeight: 300 }
  it('lifts stacked plates one above another', () => {
    const placements = layerStackPlacements({ mode: 'stack', count: 6, ...plate, tilt: 60, rotate: 0 })
    expect(placements.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5])
    const centres = placements.map((p) => layerStackPoint(p.matrix, 0, 0))
    for (let i = 1; i < centres.length; i++) expect(centres[i].y).toBeLessThan(centres[i - 1].y)
    // Leaning back by 60° halves the plate's depth on screen.
    const bounds = layerStackBounds([placements[0]], 400, 300)
    expect(bounds.height).toBeCloseTo(150)
  })
  it('collapses to one plate with no spread', () => {
    const placements = layerStackPlacements({ mode: 'stack', count: 3, ...plate, spread: 0 })
    const centres = placements.map((p) => layerStackPoint(p.matrix, 0, 0))
    expect(centres.every((c) => Math.abs(c.x) < 1e-9 && Math.abs(c.y) < 1e-9)).toBe(true)
  })
  it('fans cascaded plates sideways', () => {
    const placements = layerStackPlacements({ mode: 'cascade', count: 4, ...plate, rotate: 0, tilt: 0 })
    const xs = placements.map((p) => layerStackPoint(p.matrix, 0, 0).x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(xs[3] - xs[0]).toBeGreaterThan(300)
  })
  it('unfolds into a flat grid with the top layer first', () => {
    expect(unfoldGrid(6)).toEqual({ columns: 3, rows: 2 })
    expect(unfoldGrid(4)).toEqual({ columns: 2, rows: 2 })
    expect(unfoldGrid(2)).toEqual({ columns: 2, rows: 1 })
    const placements = layerStackPlacements({ mode: 'unfold', count: 6, ...plate })
    const top = layerStackPoint(placements[5].matrix, 0, 0)
    const bottom = layerStackPoint(placements[0].matrix, 0, 0)
    expect(top.x).toBeLessThan(0)
    expect(top.y).toBeLessThan(0)
    expect(bottom.x).toBeGreaterThan(0)
    expect(bottom.y).toBeGreaterThan(0)
    expect(placements.every((p) => p.matrix[0] === 1 && p.matrix[3] === 1)).toBe(true)
  })
  it('fits the stack inside an area', () => {
    const placements = layerStackPlacements({ mode: 'stack', count: 6, ...plate })
    const area = { x: 100, y: 50, width: 800, height: 600 }
    const fit = fitLayerStack(placements, 400, 300, area)
    const bounds = layerStackBounds(placements, 400, 300)
    const left = fit.x + bounds.x * fit.scale
    const top = fit.y + bounds.y * fit.scale
    expect(left).toBeGreaterThanOrEqual(area.x - 1e-6)
    expect(top).toBeGreaterThanOrEqual(area.y - 1e-6)
    expect(left + bounds.width * fit.scale).toBeLessThanOrEqual(area.x + area.width + 1e-6)
    expect(top + bounds.height * fit.scale).toBeLessThanOrEqual(area.y + area.height + 1e-6)
  })
})

describe('poster atmosphere', () => {
  it('tints warm near the horizon and dark at night, nothing at noon', () => {
    expect(atmosphereLight(45).tintAlpha).toBe(0)
    const golden = atmosphereLight(1)
    expect(golden.glow).toBeGreaterThan(0.3)
    expect(golden.tint[0]).toBeGreaterThan(golden.tint[2])
    const night = atmosphereLight(-30)
    expect(night.glow).toBe(0)
    expect(night.tint[2]).toBeGreaterThan(night.tint[0])
    expect(night.tintAlpha).toBeGreaterThan(0.6)
  })
  it('picks seasonal weather by hemisphere', () => {
    expect(seasonalWeather(60, 1).weather).toBe('snow')
    expect(seasonalWeather(-60, 7).weather).toBe('snow')
    expect(seasonalWeather(-60, 1).weather).not.toBe('snow')
    expect(seasonalWeather(10, 7).weather).toBe('rain')
    expect(() => seasonalWeather(0, 13)).toThrow(RangeError)
  })
})
