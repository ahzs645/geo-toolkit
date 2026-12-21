import type * as MapLibreGL from 'maplibre-gl'
import * as MapLibreGLRuntime from 'maplibre-gl'
import type { MapFeatureClickEvent, MapFeatureProperties } from './types.js'

type LayerClickEvent = {
  features?: Array<{ properties?: Record<string, unknown> }>
  lngLat?: { lng: number; lat: number }
  originalEvent?: Event & { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }
}

/** Modifier keys and the clicked map position of a MapLibre layer click. */
export function featureClickEvent(event: LayerClickEvent): MapFeatureClickEvent {
  const original = event.originalEvent
  return {
    shiftKey: original?.shiftKey === true,
    altKey: original?.altKey === true,
    ctrlKey: original?.ctrlKey === true,
    metaKey: original?.metaKey === true,
    lngLat: event.lngLat ? [event.lngLat.lng, event.lngLat.lat] : null,
  }
}

/** `MapPopup`'s frame, with room at the right for the close button. */
const CLICK_CARD_CLASS =
  'geo-motion-map-popup relative break-words rounded-md border bg-popover p-3 pr-9 text-xs text-popover-foreground shadow-md touch:pr-12'
/** `MapPopupCard`'s close button. */
const CLICK_CARD_CLOSE_CLASS =
  'absolute right-1.5 top-1.5 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground touch:right-1 touch:top-1 touch:p-3'
/** Lucide's `x`, as the React cards draw it. */
const CLOSE_ICON =
  '<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

/** The framed card round a `clickHtml` string. MapLibre's own close button is a bare "×" on the content's corner. */
export function clickCardHtml(content: string) {
  return `<div class="${CLICK_CARD_CLASS}">${content}<button type="button" data-map-popup-close class="${CLICK_CARD_CLOSE_CLASS}" aria-label="Close popup">${CLOSE_ICON}</button></div>`
}

/** What tells one feature from another: its id, or everything it holds when it has none. */
export function clickCardKey(properties: MapFeatureProperties, idProperty: string) {
  const id = properties[idProperty]
  return id == null ? JSON.stringify(properties) : `id:${String(id)}`
}

/**
 * One click popup per layer, anchored where the feature was clicked: a framed card that its close button, Escape and
 * a click elsewhere on the map all close. `open` handles the layer's click event, `shows` says whether the open card
 * is that feature's (its hover card would only repeat it), and `dispose` cleans up.
 */
export function createClickPopup(
  map: MapLibreGL.Map,
  html: () => ((properties: MapFeatureProperties) => string | null) | undefined,
  idProperty: () => string,
) {
  let popup: MapLibreGLRuntime.Popup | null = null
  let shown: string | null = null
  const view = map.getContainer().ownerDocument.defaultView
  const handleKey = (event: KeyboardEvent) => {
    // A menu or dialog over the map takes the Escape first and marks it handled.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    popup?.remove()
  }
  const open = (event: LayerClickEvent) => {
    const properties = event.features?.[0]?.properties
    const content = properties ? html()?.(properties) : null
    if (!content || !event.lngLat) return
    popup?.remove()
    const next = new MapLibreGLRuntime.Popup({
      offset: 10,
      className: 'mapcn-popup',
      maxWidth: '320px',
      closeButton: false,
      focusAfterOpen: false,
    })
      .setLngLat(event.lngLat)
      .setHTML(clickCardHtml(content))
    next.on('close', () => {
      if (popup !== next) return
      popup = null
      shown = null
      view?.removeEventListener('keydown', handleKey)
    })
    next.addTo(map)
    next
      .getElement()
      .querySelector('[data-map-popup-close]')
      ?.addEventListener('click', () => next.remove())
    popup = next
    shown = clickCardKey(properties!, idProperty())
    view?.addEventListener('keydown', handleKey)
  }
  const shows = (properties: MapFeatureProperties | null | undefined) =>
    shown !== null && !!properties && clickCardKey(properties, idProperty()) === shown
  const dispose = () => popup?.remove()
  return { open, shows, dispose }
}
