import type { Map as MapLibreMap } from 'maplibre-gl'
import type { MapFeatureId } from './types.js'

interface PointerState {
  cursor: string
  owners: number
  fills: number
  boxZoom: boolean
  doubleClickZoom: boolean
}

const pointers = new WeakMap<MapLibreMap, PointerState>()

/** Overlapping hits share the canvas cursor. Only fills suspend the map's zoom gestures. */
export function claimPointer(map: MapLibreMap, fill: boolean) {
  const canvas = map.getCanvas()
  const state = pointers.get(map) ?? {
    cursor: canvas.style.cursor,
    owners: 0,
    fills: 0,
    boxZoom: false,
    doubleClickZoom: false,
  }
  if (state.owners++ === 0) {
    pointers.set(map, state)
    canvas.style.cursor = 'pointer'
  }
  if (fill && state.fills++ === 0) {
    state.boxZoom = map.boxZoom.isEnabled()
    state.doubleClickZoom = map.doubleClickZoom.isEnabled()
    if (state.boxZoom) map.boxZoom.disable()
    if (state.doubleClickZoom) map.doubleClickZoom.disable()
  }
  return () => {
    if (fill && --state.fills === 0) {
      if (state.boxZoom) map.boxZoom.enable()
      if (state.doubleClickZoom) map.doubleClickZoom.enable()
    }
    if (--state.owners === 0) {
      pointers.delete(map)
      // A drawing tool may have set its own cursor during this hover.
      if (canvas.style.cursor === 'pointer') canvas.style.cursor = state.cursor
    }
  }
}

// Fill layers sharing a source also share its legacy 'hover' flag.
const fillHits = new WeakMap<object, Map<string, number>>()

export function highlightFeature(map: MapLibreMap, source: string, id: MapFeatureId, key: string) {
  const owner = map.getSource(source)
  if (!owner) return
  const target = { source, id }
  const hits = key === 'hover' ? (fillHits.get(owner) ?? new Map<string, number>()) : null
  if (hits) {
    fillHits.set(owner, hits)
    hits.set(String(id), (hits.get(String(id)) ?? 0) + 1)
  }
  map.setFeatureState(target, { [key]: true })
  return () => {
    // Reusing a source name after a style or identity change creates a new
    // owner. MapLibre 5 can throw if we remove a key it never received.
    if (map.getSource(source) !== owner) return
    if (hits) {
      const remaining = (hits.get(String(id)) ?? 1) - 1
      if (remaining) hits.set(String(id), remaining)
      else {
        hits.delete(String(id))
        map.setFeatureState(target, { hover: false })
      }
    } else if (map.getFeatureState(target)[key]) map.removeFeatureState(target, key)
  }
}
