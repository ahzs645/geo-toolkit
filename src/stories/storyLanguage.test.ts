import { it, expect } from 'vitest'
import { identifyScenes, readStoryLanguages, storyText, localizeStory, storyLocale } from './storyLanguage.js'
import { storyLanguage } from './StoryLanguageProvider.js'
const source = {
  title: 'A forest',
  scenes: identifyScenes([
    {
      id: 'wood',
      label: 'Timber',
      title: 'Volume',
      text: 'Survey',
      focus: 'Forest',
      visibleLayerIds: ['cells'],
      interaction: { type: 'choices', title: 'Next', items: [{ sceneLabel: 'Trees', label: 'See trees' }] },
    },
    { id: 'trees', label: 'Trees', title: 'Heights', text: 'Peaks', focus: 'Trees', visibleLayerIds: ['cells'] },
  ]),
  workspace: { layers: [{ id: 'cells', labelProperty: 'value', data: 'data.geojson' }] },
}
const languages = {
  defaultLocale: 'en',
  translations: {
    fr: { 'scenes/trees/label': 'Cimes', 'workspace/layers/cells/labelProperty': 'valeur', title: 'Forêt' },
    'fr-CA': { title: 'Boisé' },
  },
}
it('resolves stable targets before partial translations and keeps shared data', () => {
  const pkg = { ...source, ...readStoryLanguages(source, languages) }
  const localized = localizeStory(pkg, 'fr-ca')
  expect(localized.title).toBe('Boisé')
  expect(localized.scenes[1]).toMatchObject({ label: 'Cimes', title: 'Heights' })
  expect(localized.scenes[0].interaction?.items[0].sceneId).toBe('trees')
  expect(localized.workspace.layers[0]).toEqual({ id: 'cells', labelProperty: 'valeur', data: 'data.geojson' })
  expect(storyText(source)['scenes/trees/label']).toBe('Trees')
  expect(storyLocale(pkg, 'fr-FR')).toBe('fr')
  expect(localizeStory(pkg, 'de')).toBe(pkg)
  expect(storyLanguage({ locale: 'ar' }).dir).toBe('rtl')
  expect(storyLanguage({ locale: 'fr-CA' }).percent.format(0.283)).toContain('28,3')
})
it('rejects duplicate targets and translation paths outside narrative content', () => {
  expect(() => identifyScenes([...source.scenes, source.scenes[1]])).toThrow('duplicate')
  for (const key of ['workspace/layers/cells/data', 'scenes/trees/id', '__proto__', 'scenes/no/text']) {
    expect(() =>
      readStoryLanguages(source, { defaultLocale: 'en', translations: { fr: { [key]: 'changed' } } }),
    ).toThrow(key)
  }
})
