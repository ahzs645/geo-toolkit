import { describe, expect, it } from 'vitest'
import { blendColors, LAYER_BLEND_GLSL, LAYER_BLEND_MODES, type LayerBlendMode } from './layer-blend.js'

const a = [0.2, 0.6, 1] as const
const b = [0.7, 0.4, 0] as const

describe('layer blend modes', () => {
  // Worked by hand from the published formulas.
  it.each<[LayerBlendMode, number[]]>([
    ['normal', [0.7, 0.4, 0]],
    ['screen', [0.76, 0.76, 1]],
    ['color-dodge', [0.6667, 1, 1]],
    ['lighten', [0.7, 0.6, 1]],
    ['linear-dodge', [0.9, 1, 1]],
    ['multiply', [0.14, 0.24, 0]],
    ['color-burn', [0, 0, 1]],
    ['darken', [0.2, 0.4, 0]],
    ['linear-burn', [0, 0, 0]],
    ['difference', [0.5, 0.2, 1]],
    ['exclusion', [0.62, 0.52, 1]],
    ['overlay', [0.28, 0.52, 1]],
    ['hard-light', [0.52, 0.48, 0]],
    ['soft-light', [0.2992, 0.552, 1]],
    ['linear-light', [0.6, 0.4, 0]],
    ['pin-light', [0.4, 0.6, 0]],
    ['vivid-light', [0.3333, 0.5, 1]],
    // lum(a) = 0.524 and lum(b) = 0.446: a is moved by -0.078.
    ['luminosity', [0.122, 0.522, 0.922]],
  ])('%s', (mode, expected) => {
    blendColors(mode, a, b).forEach((v, i) => expect(v).toBeCloseTo(expected[i], 3))
  })

  it('keeps what the colour modes promise', () => {
    const lum = (c: readonly number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
    for (const mode of ['saturation', 'hue', 'color'] as const) expect(lum(blendColors(mode, a, b))).toBeCloseTo(lum(a))
    expect(lum(blendColors('luminosity', a, b))).toBeCloseTo(lum(b))
    // A grey layer takes the colour away, and lends its light alone.
    expect(new Set(blendColors('color', a, [0.5, 0.5, 0.5]).map((v) => v.toFixed(4))).size).toBe(1)
  })

  it('has a branch in the shader for every mode, by its place in the list', () => {
    LAYER_BLEND_MODES.forEach(({ id }, i) => {
      if (id !== 'normal') expect(LAYER_BLEND_GLSL).toContain(`mode == ${i})`)
    })
  })
})
