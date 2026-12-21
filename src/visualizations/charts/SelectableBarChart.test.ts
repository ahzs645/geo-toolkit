import { StackedShareBar } from '../../ui/share-bars.js'
import { ChartMarksProvider } from '../../ui/chart-marks.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SelectableBarChart } from './SelectableBarChart.js'

it('keeps signed values on opposite sides of zero and keeps missing categories selectable', () => {
  const items = [-1, 0, 3, null, Infinity].map((value, index) => ({
    id: String(index),
    label: 'Item ' + index,
    value,
    color: 'teal',
  }))
  const html = renderToStaticMarkup(
    createElement(SelectableBarChart, {
      items,
      label: 'Change',
      selectedId: '1',
      onSelectionChange: () => {},
      formatValue: (n) => n + '%',
    }),
  )
  expect(html).toContain('bottom:0%;height:25%')
  expect(html).toContain('bottom:25%;height:75%')
  expect(html).toContain('>0%</span>')
  expect(html.match(/>—<\/span>/g)).toHaveLength(2)
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  expect(html.match(/<button/g)).toHaveLength(5)
})

it('draws horizontal rows against the largest value and keeps missing rows selectable', () => {
  const items = [4, 1, null, 0].map((value, index) => ({
    id: String(index),
    label: 'Class ' + index,
    value,
    color: 'teal',
  }))
  const html = renderToStaticMarkup(
    createElement(SelectableBarChart, {
      items,
      label: 'Stations by class',
      selectedId: '1',
      onSelectionChange: () => {},
      orientation: 'horizontal',
    }),
  )
  expect(html).toContain('width:100%')
  expect(html).toContain('width:25%')
  expect(html.match(/<button/g)).toHaveLength(4)
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  expect(html).toContain('>—</span>')
  expect(html).toContain('>0</span>')
})

it('scopes a custom bar renderer to one chart and retains accessible actions', () => {
  const chart = createElement(SelectableBarChart, {
    items: [-2, null, 3].map((value, i) => ({ id: String(i), value, label: String(i), color: 'red' })),
    label: 'Change',
    selectedId: '2',
    onSelectionChange: () => {},
  })
  const html = renderToStaticMarkup(
    createElement(
      ChartMarksProvider,
      {
        value: {
          Measure: ({ value, min, max, vertical }) =>
            createElement('i', { 'data-value': [value, min, max, vertical].join('/') }),
        },
      },
      chart,
    ),
  )
  expect(html).toContain('data-value="-2/-2/3/true"')
  expect(html).toContain('data-value="/-2/3/true"')
  expect(html.match(/<button/g)).toHaveLength(3)
  expect(html).toContain('aria-pressed="true"')
  expect(renderToStaticMarkup(chart)).not.toContain('data-value=')
})

it('passes the total and tooltip to a stacked measure without changing the unwrapped chart', () => {
  const chart = createElement(StackedShareBar, {
    total: 80,
    segments: [{ key: 'A', title: 'Conifers', color: 'green', value: 20 }],
  })
  const html = renderToStaticMarkup(
    createElement(
      ChartMarksProvider,
      { value: { Measure: ({ value, max, title }) => createElement('span', { title }, value + '/' + max) } },
      chart,
    ),
  )
  expect(html).toContain('title="Conifers">20/80')
  expect(renderToStaticMarkup(chart)).toContain('width:25%')
})
