import type { ProjectSceneDef } from '../projects/storyTypes.js'

/** Keys name existing text leaves only. Named collections use IDs, never display labels. */
export interface StoryLanguages {
  defaultLocale?: string
  translations?: Record<string, Record<string, string>>
}

export function sceneKey(scene: Pick<ProjectSceneDef, 'id' | 'label'>) {
  return scene.id ?? scene.label
}

export function identifyScenes(scenes: readonly ProjectSceneDef[]): ProjectSceneDef[] {
  const ids = new Set<string>()
  const named = scenes.map((scene, i) => {
    const id = scene.id ?? 'scene-' + (i + 1)
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate scenes[' + i + '].id')
    ids.add(id)
    return { ...scene, id }
  })
  return named.map((scene) => {
    if (!scene.interaction) return scene
    const items = scene.interaction.items.map((item) => {
      const matches = named.filter((s) => (item.sceneId ? s.id === item.sceneId : s.label === item.sceneLabel))
      if (matches.length !== 1) throw new Error('Unknown or ambiguous interaction target in ' + scene.id)
      return { ...item, sceneId: matches[0].id, sceneLabel: matches[0].label }
    })
    return { ...scene, interaction: { ...scene.interaction, items } }
  })
}

export function canonicalLocale(value: unknown) {
  if (typeof value !== 'string') return undefined
  try {
    return Intl.getCanonicalLocales(value)[0]
  } catch {
    return undefined
  }
}

export function storyLocale(story: StoryLanguages, requested?: string) {
  const locale = canonicalLocale(requested)
  const fallback = story.defaultLocale ?? 'en'
  const available = [fallback, ...Object.keys(story.translations ?? {})]
  return available.find((l) => l === locale) ?? available.find((l) => l === locale?.split('-')[0]) ?? fallback
}

// Traverse known narrative structures only. Translator input never controls
// traversal, property assignment, URLs, geometry, layer IDs or interactions.
const children = new Set([
  'scenes',
  'layers',
  'places',
  'workspace',
  'interaction',
  'items',
  'image',
  'links',
  'files',
  'mapActions',
  'legend',
  'highlights',
  'comparison',
  'callout',
  'catalogMetrics',
])
const textFields = new Set([
  'title',
  'summary',
  'region',
  'sourceNote',
  'status',
  'label',
  'text',
  'focus',
  'kicker',
  'description',
  'group',
  'detail',
  'note',
  'selectionTitleProperty',
  'selectionDetailProperty',
  'alt',
  'value',
  'leftLabel',
  'rightLabel',
  'labelProperty',
  'paragraphs',
  'details',
])
function visit(node: unknown, path: string, read: (key: string, text: string) => string): unknown {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node))
    return node.map((item: unknown, i) => {
      const id =
        item && typeof item === 'object' && 'id' in item && typeof item.id === 'string'
          ? encodeURIComponent(item.id)
          : i
      if (typeof item === 'string' && (path === 'details' || path.endsWith('/paragraphs')))
        return read(path + '/' + i, item)
      return visit(item, path + '/' + id, read)
    })
  const copy = { ...node } as Record<string, unknown>
  for (const [field, value] of Object.entries(copy)) {
    const key = path ? path + '/' + field : field
    if (textFields.has(field) && typeof value === 'string') copy[field] = read(key, value)
    else if (children.has(field) || field === 'paragraphs' || field === 'details') copy[field] = visit(value, key, read)
  }
  return copy
}

export function storyText(story: object) {
  const result: Record<string, string> = {}
  visit(story, '', (key, text) => (result[key] = text))
  return result
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Call after validating the base story and assigning stable IDs. */
export function readStoryLanguages(
  base: object,
  raw: { defaultLocale?: unknown; translations?: unknown },
): StoryLanguages {
  if (raw.defaultLocale === undefined && raw.translations === undefined) return {}
  const defaultLocale = canonicalLocale(raw.defaultLocale)
  if (!defaultLocale) throw new Error('Invalid defaultLocale')
  if (raw.translations === undefined) return { defaultLocale }
  if (!record(raw.translations)) throw new Error('Invalid translations')
  const source = storyText(base)
  const translations: NonNullable<StoryLanguages['translations']> = {}
  for (const [tag, fields] of Object.entries(raw.translations)) {
    const locale = canonicalLocale(tag)
    if (
      !locale ||
      locale === defaultLocale ||
      Object.prototype.hasOwnProperty.call(translations, locale) ||
      !record(fields)
    )
      throw new Error('Invalid translations.' + tag)
    const target: Record<string, string> = {}
    for (const [key, value] of Object.entries(fields)) {
      if (
        !Object.prototype.hasOwnProperty.call(source, key) ||
        typeof value !== 'string' ||
        !value.trim() ||
        (key.endsWith('Property') && !/^[A-Za-z_][\w-]*$/.test(value))
      )
        throw new Error('Invalid translations.' + tag + '.' + key)
      target[key] = value
    }
    translations[locale] = target
  }
  return { defaultLocale, translations }
}

export function localizeStory<T extends StoryLanguages>(story: T, requested?: string): T {
  const locale = storyLocale(story, requested)
  if (locale === story.defaultLocale || !story.translations) return story
  const exact = story.translations[locale]
  const base = story.translations[locale.split('-')[0]]
  return visit(story, '', (key, text) => exact?.[key] ?? base?.[key] ?? text) as T
}
