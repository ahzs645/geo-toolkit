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
