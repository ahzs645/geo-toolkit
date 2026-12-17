import { beforeEach, describe, expect, it, vi } from 'vitest'

const { popups, FakePopup } = vi.hoisted(() => {
  const popups: FakePopup[] = []
  class FakePopup {
    open = false
    html = ''
    closers: (() => void)[] = []
    press: (() => void) | null = null
    constructor(readonly options: Record<string, unknown>) {
      popups.push(this)
    }
    setLngLat() {
      return this
    }
    setHTML(html: string) {
      this.html = html
      return this
    }
    on(_: 'close', handler: () => void) {
      this.closers.push(handler)
    }
    addTo() {
      this.open = true
      return this
    }
    getElement() {
      return {
        querySelector: () => ({ addEventListener: (_: string, handler: () => void) => (this.press = handler) }),
      }
    }
    remove() {
      if (!this.open) return this
      this.open = false
      this.closers.forEach((close) => close())
      return this
    }
  }
  return { popups, FakePopup }
})
vi.mock('maplibre-gl', () => ({ Popup: FakePopup }))

import { mapPopupHtml, mapTooltipHtml } from '../../ui/map-tooltip-card.js'
import { createClickPopup } from './feature-click.js'

const view = new EventTarget()
const map = { getContainer: () => ({ ownerDocument: { defaultView: view } }) }
const at = (properties: Record<string, unknown>) => ({ features: [{ properties }], lngLat: { lng: 0, lat: 0 } })
const escape = () => {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
  view.dispatchEvent(event)
  return event
}
const create = () =>
  createClickPopup(
    map as never,
    () => (p) => `<b>${String(p.name)}</b>`,
    () => 'id',
  )

describe('createClickPopup', () => {
  beforeEach(() => void (popups.length = 0))

  it('frames the content with its own close button, not MapLibre’s', () => {
    const popup = create()
    popup.open(at({ id: 1, name: 'A' }))
    expect(popups[0].options.closeButton).toBe(false)
    expect(popups[0].html).toContain('<b>A</b>')
    expect(popups[0].html).toContain('aria-label="Close popup"')
    popups[0].press!()
    expect(popups[0].open).toBe(false)
    expect(popup.shows({ id: 1 })).toBe(false)
  })

  it('names the feature its card is for, until it closes', () => {
    const popup = create()
    popup.open(at({ id: 1, name: 'A' }))
    expect(popup.shows({ id: 1 })).toBe(true)
    expect(popup.shows({ id: 2 })).toBe(false)
    popup.open(at({ id: 2, name: 'B' }))
    expect(popups[0].open).toBe(false)
    expect(popup.shows({ id: 1 })).toBe(false)
    expect(popup.shows({ id: 2 })).toBe(true)
    popup.dispose()
    expect(popup.shows({ id: 2 })).toBe(false)
  })

  it('tells features without an id apart by what they hold', () => {
    const popup = create()
    popup.open(at({ name: 'A' }))
    expect(popup.shows({ name: 'A' })).toBe(true)
    expect(popup.shows({ name: 'B' })).toBe(false)
    popup.dispose()
  })

  it('closes on an Escape nothing over the map took', () => {
    const popup = create()
    popup.open(at({ id: 1 }))
    const taken = (event: Event) => event.preventDefault()
    const first = new Event('keydown', { cancelable: true })
    taken(first)
    view.dispatchEvent(Object.assign(first, { key: 'Escape' }))
    expect(popups[0].open).toBe(true)
    expect(escape().defaultPrevented).toBe(true)
    expect(popups[0].open).toBe(false)
    expect(escape().defaultPrevented).toBe(false)
    popup.dispose()
  })
})

describe('mapPopupHtml', () => {
  it('is the hover card’s content without its frame', () => {
    const card = { title: 'A & B', rows: [['Flown', '2019']] as [string, string][] }
    expect(mapPopupHtml(card)).not.toContain('bg-popover')
    expect(mapPopupHtml(card)).toContain('A &amp; B')
    expect(mapTooltipHtml(card)).toContain(mapPopupHtml(card))
  })
})
