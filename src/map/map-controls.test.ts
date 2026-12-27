import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as MapLibreGL from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { MAP_CONTROLS_OPEN_Z, MAP_OVERLAY_Z } from '../ui/map-overlay.js'
import { MapContext } from './map-context.js'
import { MapControls } from './map-controls.js'
import { MapLayersControl } from './map-layers-control.js'

const tier = (classes: string) => Number(/z-\[?(\d+)\]?$/.exec(classes)?.[1])

describe('MapControls stacking', () => {
  it('brings a stack with an open panel over the legend and popups, under the overlays', () => {
    expect(MAP_CONTROLS_OPEN_Z).toMatch(/^has-\[\[data-state=open\]\]:z-/)
    const open = tier(MAP_CONTROLS_OPEN_Z)
    expect(open).toBeGreaterThan(tier(MAP_OVERLAY_Z.legend))
    expect(open).toBeGreaterThan(tier(MAP_OVERLAY_Z.popup))
    expect(open).toBeLessThan(tier(MAP_OVERLAY_Z.passiveOverlay))
  })

  it('gives the stack the open tier, which the Layers control’s open state selects', () => {
    const html = renderToStaticMarkup(
      createElement(
        MapContext.Provider,
        { value: { map: {} as MapLibreGL.Map, isLoaded: true } },
        createElement(
          MapControls,
          { position: 'top-right', showZoom: false },
          createElement(MapLayersControl, {
            defaultOpen: true,
            basemaps: [{ value: 'map', label: 'Map' }],
            basemap: 'map',
          }),
        ),
      ),
    )
    const stack = /^<div class="([^"]*)"/.exec(html)?.[1] ?? ''
    expect(stack.split(' ')).toContain(MAP_CONTROLS_OPEN_Z)
    expect(html).toContain('data-map-layers-control="" data-state="open"')
  })

  it('keeps the focus in the Layers panel when a label in it is pressed, or the press would close it', () => {
    const html = renderToStaticMarkup(
      createElement(MapLayersControl, {
        defaultOpen: true,
        basemaps: [{ value: 'map', label: 'Map' }],
        basemap: 'map',
      }),
    )
    expect(html).toMatch(/<div id="[^"]*" role="group" aria-label="Layers" tabindex="-1"/)
  })
})
