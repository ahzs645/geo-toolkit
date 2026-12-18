import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createScaleLegend } from '../scales/legend.js'
import { ScaleLegend, scaleLegendPosition } from './scale-legend.js'

describe('shared scale legend presentation', () => {
  it('preserves unequal measured intervals and the same missing color', () => {
    const legend = createScaleLegend(
      {
        domain: [0, 100],
        breaks: [0, 10, 100],
        colors: ['#00ff00', '#ff0000'],
        missingColor: '#999999',
        bins: [
          { min: 0, max: 10, color: '#00ff00', includesMax: false },
          { min: 10, max: 100, color: '#ff0000', includesMax: true },
        ],
      },
      { title: 'Measured concentration', unit: 'ppm' },
    )
    const html = renderToStaticMarkup(createElement(ScaleLegend, { legend }))
    expect(html).toContain('width:10%;background-color:#00ff00')
    expect(html).toContain('width:90%;background-color:#ff0000')
    expect(html).toContain('background-color:#999999')
    expect(html).toContain('Measured concentration')
    expect(html).toContain('No data')
    expect(html).toContain('≤')
  })
})

describe('named classes and a marker', () => {
  const legend = createScaleLegend({
    domain: [0, 12],
    breaks: [0, 4, 12],
    colors: ['#0000ff', '#ff0000'],
    missingColor: '#999999',
    bins: [
      { min: 0, max: 4, color: '#0000ff', includesMax: false },
      { min: 4, max: 12, color: '#ff0000', includesMax: true },
    ],
  })

  it('places a value by the bins it falls in and clamps outside the domain', () => {
    expect(scaleLegendPosition(legend, 2)).toBeCloseTo(2 / 12)
    expect(scaleLegendPosition(legend, 8)).toBeCloseTo(8 / 12)
    expect(scaleLegendPosition(legend, 0)).toBe(0)
    expect(scaleLegendPosition(legend, -5)).toBe(0)
    expect(scaleLegendPosition(legend, 40)).toBe(1)
    expect(scaleLegendPosition(legend, null)).toBeNull()
    expect(scaleLegendPosition(legend, Number.NaN)).toBeNull()
  })

  it('names classes and draws the pointer only for a value', () => {
    const named = renderToStaticMarkup(
      createElement(ScaleLegend, {
        legend,
        binLabel: (_bin, index) => ['Low', 'High'][index],
        marker: { value: 6, label: 'Now 6' },
      }),
    )
    expect(named).toContain('Low')
    expect(named).toContain('High')
    expect(named).not.toContain('≤ value')
    expect(named).toContain('data-scale-marker')
    expect(named).toContain('left:50%')
    const none = renderToStaticMarkup(createElement(ScaleLegend, { legend, marker: { value: null } }))
    expect(none).not.toContain('data-scale-marker')
  })
})
