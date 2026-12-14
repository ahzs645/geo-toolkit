/** Saved maps on this device and share links: the studio's state as JSON in the URL or localStorage. */

const KEY = 'geo-toolkit-poster-studio:maps'
const LIMIT = 24

export interface SavedMap<T> {
  id: string
  name: string
  savedAt: number
  /** A small PNG data URL of the poster. */
  thumbnail: string
  state: T
}

export function loadSavedMaps<T>(): SavedMap<T>[] {
  try {
    const raw = localStorage.getItem(KEY)
    const list = raw ? (JSON.parse(raw) as SavedMap<T>[]) : []
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function storeSavedMaps<T>(maps: SavedMap<T>[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(maps.slice(0, LIMIT)))
    return true
  } catch {
    return false
  }
}

function toBase64Url(text: string) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}

/** A link to this page that opens the same poster. */
export function shareUrl(state: unknown) {
  const url = new URL(window.location.href)
  url.search = ''
  url.searchParams.set('s', toBase64Url(JSON.stringify(state)))
  return url.toString()
}

/** The state in this page's `?s=` link, if any. */
export function sharedState<T>(): Partial<T> | null {
  const value = new URLSearchParams(window.location.search).get('s')
  if (!value) return null
  try {
    const state = JSON.parse(fromBase64Url(value)) as unknown
    return state && typeof state === 'object' ? (state as Partial<T>) : null
  } catch {
    return null
  }
}
