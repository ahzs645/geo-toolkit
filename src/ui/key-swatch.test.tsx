import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KeySwatch } from './key-swatch.js'

describe('KeySwatch', () => {
  it('draws one mark for each class, place or line', () => {
    const marks = (kind: 'steps' | 'dots' | 'dashes') =>
      renderToStaticMarkup(<KeySwatch kind={kind} colors={['#111111', '#222222', '#333333']} />).match(/background:#/g)
    expect(marks('steps')).toHaveLength(3)
    expect(marks('dots')).toHaveLength(3)
    expect(marks('dashes')).toHaveLength(3)
  })

  it('says what the ends mean as a range, and hides the bar from a screen reader', () => {
    const html = renderToStaticMarkup(
      <KeySwatch kind="gradient" colors={['#111111', '#222222']} low="Smooth" high="Rough" />,
    )
    expect(html).toContain('linear-gradient(90deg, #111111, #222222)')
    expect(html.replace(/<[^>]+>/g, '')).toBe('Smooth to Rough')
    expect(html).toMatch(/aria-hidden="true"[^>]*data-key="gradient"/)
  })

  it('keeps a one-colour gradient valid', () => {
    expect(renderToStaticMarkup(<KeySwatch kind="gradient" colors={['#111111']} />)).toContain('#111111, #111111')
  })
})
