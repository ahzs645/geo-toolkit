import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { piecewiseTimeScale } from '../calculations/piecewise-time.js'
import { ArcGauge } from './arc-gauge.js'
import { HorizonTimeline } from './horizon-timeline.js'
import { LevelStrip } from './level-strip.js'
import { OutlookChart } from './outlook-chart.js'
import { RiskMatrix } from './risk-matrix.js'
import { Sparkline } from './sparkline.js'

const nothing = () => undefined

describe('watch components', () => {
  it('names every risk with its place on the matrix, and says which is selected', () => {
    const html = renderToStaticMarkup(
      <RiskMatrix
        selectedId="fire"
        onSelect={nothing}
        items={[
          { id: 'fire', label: 'Wildfire', likelihood: 0.97, consequence: 0.9, level: 'high' },
          { id: 'wind', label: 'Wind', likelihood: 0.02, consequence: 0.4, level: 'low' },
        ]}
      />,
    )
    expect(html.match(/<button/g)).toHaveLength(2)
    expect(html).toMatch(/Wildfire[^"]*very likely/i)
    expect(html).toMatch(/Wind[^"]*very unlikely/i)
    expect(html.match(/aria-(pressed|current)="true"/g)).toHaveLength(1)
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
  })

  it('tells two risks of one name apart, and leaves none out', () => {
    const likelihoods = [0, 0.05, 0.1, 0.33, 0.66, 0.9, 1]
    const html = renderToStaticMarkup(
      <RiskMatrix
        items={likelihoods.map((likelihood, i) => ({
          id: String(i),
          label: 'Trees at the wire',
          detail: `Span ${i}`,
          likelihood,
          consequence: i / 6,
          level: 'medium',
        }))}
      />,
    )
    expect(new Set(html.match(/aria-label="Trees[^"]*"/g))).toHaveLength(likelihoods.length)
  })

  it('draws a strip of levels on the axis it is given, and stops at what is not known', () => {
    const scale = piecewiseTimeScale([{ from: 0, to: 10, share: 1 }])
    const spans = [
      { from: 0, to: 4, level: 'medium' as const },
      { from: 4, to: 10, level: 'high' as const },
    ]
    const html = renderToStaticMarkup(<LevelStrip label="High in 4 h" spans={spans} scale={scale} />)
    expect(html).toContain('aria-label="High in 4 h"')
    expect(html).toMatch(/x="40.00%" width="60.00%"/)
    const report = renderToStaticMarkup(<LevelStrip label="Reported" spans={spans} scale={scale} unknownFrom={2} />)
    expect(report.match(/<rect/g)).toHaveLength(1)
    expect(report).toMatch(/width="20.00%"/)
  })

  it('reads the timeline out as a slider within its own ends', () => {
    const html = renderToStaticMarkup(
      <HorizonTimeline
        time={6}
        now={0}
        onTimeChange={nothing}
        segments={[
          { from: -24, to: 0, share: 1, label: 'Past' },
          { from: 0, to: 48, share: 3, label: 'Next 48 h' },
        ]}
        playing={false}
        onPlayingChange={nothing}
        horizons={[{ hours: 0, label: 'Now' }]}
        ticks={[]}
        title="In 6 h"
        label="Replay time"
        formatTime={(time) => `${time} h`}
      />,
    )
    expect(html).toMatch(/role="slider"/)
    expect(html).toContain('aria-valuenow="6"')
    expect(html).toContain('aria-valuemin="-24"')
    expect(html).toContain('aria-valuemax="48"')
    expect(html).toContain('aria-valuetext="6 h"')
  })

  it('gives charts and gauges a name and a reading in text', () => {
    const chart = renderToStaticMarkup(
      <OutlookChart
        label="River flow"
        unit="m³/s"
        series={[
          [-1, 100],
          [0, 124],
          [4, 200],
        ]}
        time={0}
        now={0}
        threshold={{ value: 166, label: 'Record of 166' }}
        formatTime={String}
      />,
    )
    expect(chart).toMatch(/aria-label="River flow[^"]*124/)
    expect(
      renderToStaticMarkup(<ArcGauge label="Flow" value={400} min={0} max={300} display="400" unit="m³/s" />),
    ).not.toContain('NaN')
    expect(renderToStaticMarkup(<Sparkline label="Flow" values={[3, 3, 3]} />)).not.toContain('NaN')
    expect(renderToStaticMarkup(<Sparkline label="Flow" values={[]} />)).not.toContain('NaN')
  })
})
