import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LayerCard } from './layer-card.js'

describe('LayerCard', () => {
  it('lists the facts it was given and leaves out the empty ones', () => {
    const html = renderToStaticMarkup(
      <LayerCard
        title="Burn scars"
        description="Where fires burned."
        facts={[
          { label: 'Source', value: 'BC Wildfire Service' },
          { label: 'Updated', value: undefined },
          { label: 'Note', value: '' },
        ]}
      />,
    )
    expect(html).toContain('BC Wildfire Service')
    expect(html.match(/<dt/g)).toHaveLength(1)
  })

  it('keeps the picture away from focus and a screen reader, and draws no frame without one', () => {
    const card = (picture?: string) => renderToStaticMarkup(<LayerCard title="Roads" picture={picture} />)
    expect(card('map')).toMatch(/aria-hidden="true"[^>]*inert/)
    expect(card()).not.toContain('bg-muted')
  })
})
