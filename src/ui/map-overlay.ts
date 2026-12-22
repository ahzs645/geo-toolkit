export const MAP_OVERLAY_Z = {
  controls: 'z-10',
  legend: 'z-10',
  /** MapLibre popups, set in `styles.css` (`.maplibregl-popup`): over the chrome, under overlays. */
  popup: 'z-[15]',
  passiveOverlay: 'z-20',
  activeOverlay: 'z-50',
  modal: 'z-[1200]',
} as const

/**
 * The two surfaces map chrome is drawn on, so its corners, edges and shadows match on every map.
 * `control`: small things in the map's margin (the zoom buttons, the scale, a status line, a chip).
 * `panel`: a floating panel read or worked in (the legend, the timeline). Both sit `0.5rem` from the
 * map's edge.
 */
export const MAP_CHROME_SURFACE = {
  control: 'rounded-md border border-border bg-background/90 shadow-sm backdrop-blur-sm',
  panel: 'rounded-lg border border-border bg-background/95 shadow-md backdrop-blur',
} as const

/**
 * A map control stack while a panel in it is open (a `MapLayersControl` with `data-state="open"`):
 * over the legend and MapLibre's popups, which share or sit just above the controls' tier, and under
 * the overlays. Without it an open Layers panel long enough to reach the legend drew under it, and
 * the legend took the presses meant for the panel. A class for the stack itself (`:has`), so the
 * stacking context it makes comes forward as a whole.
 */
export const MAP_CONTROLS_OPEN_Z = 'has-[[data-state=open]]:z-[16]'

export const MAP_OVERLAY_ROOT_STYLE = {
  '--map-mobile-sheet-visible-height': '0px',
  '--map-legend-panel-visible-height': '0px',
  '--map-legend-stack-height': '0px',
  '--map-timeline-height': '0px',
  '--map-bottom-left-controls-height': '0px',
  '--map-bottom-right-controls-height': '0px',
  '--map-safe-bottom-offset': 'env(safe-area-inset-bottom, 0px)',
} as const
