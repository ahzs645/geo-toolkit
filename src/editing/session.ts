import type { LineString, Polygon } from 'geojson'
import type { Coordinate } from './vertices.js'

/** The host owns immutable snapshots, including IDs, selection and temporary geometry. */
export type History<T> = { past: T[]; present: T; future: T[] }
export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] }
}
export function applyEdit<T>(history: History<T>, next: T, limit = 30): History<T> {
  if (history.present === next) return history
  return { past: [...history.past, history.present].slice(-Math.max(1, limit)), present: next, future: [] }
}
export function undoEdit<T>({ past, present, future }: History<T>): History<T> {
  if (!past.length) return { past, present, future }
  return { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] }
}
export function redoEdit<T>({ past, present, future }: History<T>): History<T> {
  if (!future.length) return { past, present, future }
  return { past: [...past, present], present: future[0], future: future.slice(1) }
}
export function finishSketch(points: Coordinate[], kind: 'Polygon'): Polygon
export function finishSketch(points: Coordinate[], kind: 'LineString'): LineString
export function finishSketch(points: Coordinate[], kind: 'Polygon' | 'LineString'): Polygon | LineString {
  const clean = points.filter(([x, y], i) => !i || x !== points[i - 1][0] || y !== points[i - 1][1])
  if (kind === 'LineString') {
    if (clean.length < 2) throw Error('Choose at least two distinct points.')
    return { type: kind, coordinates: clean }
  }
  if (clean.length && clean[0][0] === clean[clean.length - 1][0] && clean[0][1] === clean[clean.length - 1][1])
    clean.pop()
  if (clean.length < 3) throw Error('Choose at least three polygon vertices.')
  return { type: kind, coordinates: [[...clean, clean[0]]] }
}
