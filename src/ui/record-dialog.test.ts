import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RecordEntry } from './record-dialog.js'

const render = (props: Parameters<typeof RecordEntry>[0]) => renderToStaticMarkup(createElement(RecordEntry, props))

describe('record entry', () => {
  it('is a plain row when there is nothing to open', () => {
    const html = render({ title: 'Mar 18, 2024', meta: 'Routine · No violations' })
    expect(html).toContain('Routine · No violations')
    expect(html).not.toContain('<button')
    expect(render({ title: 'x', children: false })).not.toContain('<button')
  })

  it('names the content its button opens, and hides it until then', () => {
    const closed = render({ title: 'Mar 18, 2024', children: 'Details' })
    const id = /aria-controls="([^"]+)"/.exec(closed)?.[1]
    expect(closed).toContain('aria-expanded="false"')
    expect(closed).toContain(`id="${id}" hidden=""`)
    const open = render({ title: 'Mar 18, 2024', defaultOpen: true, children: 'Details' })
    expect(open).toContain('aria-expanded="true"')
    expect(open).not.toContain('hidden=""')
  })
})
