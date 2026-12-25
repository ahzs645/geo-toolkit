import * as MapLibreGLRuntime from 'maplibre-gl'

export interface GlyphPlace {
  /** With `{fontstack}` and `{range}`, as in a style. */
  url: string
  /** The ranges it has, such as `0-255`; left out, it is asked for all of them. */
  ranges?: readonly string[]
  /** The fonts it has; left out, all. */
  fonts?: readonly string[]
}

const PROTOCOL = 'geo-toolkit-glyphs'
const sets = new Map<string, readonly GlyphPlace[]>()
let registered = false

/** Which of the places to ask for a range of a font, in order. */
export const glyphUrls = (places: readonly GlyphPlace[], fontstack: string, range: string): string[] =>
  places
    .filter((p) => (!p.ranges || p.ranges.includes(range)) && (!p.fonts || p.fonts.includes(fontstack)))
    .map((p) => p.url.replace('{fontstack}', encodeURIComponent(fontstack)).replace('{range}', range))

/**
 * A `glyphs` value for a style that reads letters from several places: a host's own copies first,
 * which work without a network, then a service for the rest. Letters that nobody gives are drawn
 * with the computer's own fonts, as MapLibre does.
 */
export function glyphsFrom(places: readonly GlyphPlace[]): string {
  if (!registered) {
    registered = true
    MapLibreGLRuntime.addProtocol(PROTOCOL, async ({ url }, abort) => {
      const [, key, fontstack, range] = /^[^:]+:\/\/([^/]+)\/(.+)\/([^/]+)$/.exec(url) ?? []
      let problem: unknown = new Error('No place has these letters.')
      for (const from of glyphUrls(sets.get(key) ?? [], decodeURIComponent(fontstack), range)) {
        try {
          const response = await fetch(from, { signal: abort.signal })
          if (response.ok) return { data: await response.arrayBuffer() }
          problem = new Error(`${response.status}`)
        } catch (error) {
          if (abort.signal.aborted) throw error
          problem = error
        }
      }
      throw problem
    })
  }
  const asked = JSON.stringify(places)
  let key = [...sets].find(([, known]) => JSON.stringify(known) === asked)?.[0]
  if (!key) {
    key = 'set' + sets.size
    sets.set(key, places)
  }
  return `${PROTOCOL}://${key}/{fontstack}/{range}`
}
