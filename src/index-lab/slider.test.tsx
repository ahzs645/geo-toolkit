import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Slider } from './slider.js'

const thumbs = (html: string) => html.match(/<span[^>]*role="slider"[^>]*>/g) ?? []

describe('Slider', () => {
  it('draws one thumb under its own name', () => {
    const [thumb, ...rest] = thumbs(renderToStaticMarkup(<Slider value={[4]} max={10} aria-label="Height" />))
    expect(rest).toHaveLength(0)
    expect(thumb).toContain('aria-label="Height"')
  })

  it('draws a range with a name and a worded value for each end', () => {
    const [start, end] = thumbs(
      renderToStaticMarkup(
        <Slider value={[2, 6]} max={10} thumbLabels={['Start', 'End']} formatValue={(value) => `km ${value}`} />,
      ),
    )
    expect(start).toContain('aria-label="Start"')
    expect(start).toContain('aria-valuetext="km 2"')
    expect(end).toContain('aria-label="End"')
    expect(end).toContain('aria-valuetext="km 6"')
  })
})
