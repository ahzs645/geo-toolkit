import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PeriodStrip } from './period-strip.js'

const items = [
  { id: 'now', label: 'Now', value: '3', color: '#00ccff', detail: 'Low risk' },
  { id: 'tonight', label: 'Tonight', value: '10+', color: '#660000' },
  { id: 'tomorrow', label: 'Tomorrow', value: null, color: '#00ccff' },
]

describe('period strip', () => {
  it('keeps published values, draws a missing period neutral and reads as a list', () => {
    const html = renderToStaticMarkup(createElement(PeriodStrip, { items, label: 'Forecast' }))
    expect(html).toContain('role="list"')
    expect(html).toContain('10+')
    expect(html).toContain('background-color:#660000;color:#ffffff')
    expect(html).toContain('background-color:#00ccff;color:#111827')
    // The third tile has a colour but no value: it shows the missing label without the colour.
    expect(html.match(/background-color:#00ccff/g)).toHaveLength(1)
    expect(html).toContain('—')
  })

  it('becomes a radio group with the chosen period checked', () => {
    const html = renderToStaticMarkup(
      createElement(PeriodStrip, { items, label: 'Forecast', selectedId: 'tonight', onSelect: () => {} }),
    )
    expect(html).toContain('role="radiogroup"')
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(html.indexOf('aria-checked="true"')).toBeGreaterThan(html.indexOf('Now'))
  })
})
