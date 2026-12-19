import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { canonicalLocale } from './storyLanguage.js'

const en = {
  previous: 'Previous scene',
  next: 'Next scene',
  first: 'Return to first chapter',
  start: 'Start reading',
  beginning: 'return to beginning',
  chapter: 'Chapter',
  of: 'of',
  chapters: 'Story chapters',
  narrative: 'Story narrative',
  views: 'Views for this chapter',
  closer: 'Look closer',
  focus: 'On the map',
  sources: 'Sources & context',
  read: 'Read story',
  expand: 'Expand map',
  explore: 'Explore map',
  cover: 'A map story',
  hint: 'chapters · Scroll to begin',
  path: 'Path',
  reset: 'Reset scene',
  empty: 'This story has no scenes.',
  scenes: 'Story scenes',
  layers: 'Map layers',
  all: 'All projects',
  back: 'Back',
  legend: 'Legend',
  map: 'Map',
  show: 'Show',
  hide: 'Hide',
  language: 'Language',
  compare: 'Compare',
  and: 'and',
  closeSelection: 'Close selected feature',
  swipe: 'Swipe to navigate',
  go: 'Go to scene',
  loading: 'Loading',
  failed: 'Could not load',
  retry: 'Retry layers',
  resetShort: 'Reset',
}
export type StoryMessages = typeof en
const fr: StoryMessages = {
  previous: 'Scène précédente',
  next: 'Scène suivante',
  first: 'Revenir au premier chapitre',
  start: 'Commencer la lecture',
  beginning: 'revenir au début',
  chapter: 'Chapitre',
  of: 'sur',
  chapters: 'Chapitres du récit',
  narrative: 'Texte du récit',
  views: 'Vues de ce chapitre',
  closer: 'Voir de plus près',
  focus: 'Sur la carte',
  sources: 'Sources et contexte',
  read: 'Lire le récit',
  expand: 'Agrandir la carte',
  explore: 'Explorer la carte',
  cover: 'Un récit cartographique',
  hint: 'chapitres · Faites défiler pour commencer',
  path: 'Parcours',
  reset: 'Réinitialiser la scène',
  empty: 'Ce récit ne contient aucune scène.',
  scenes: 'Scènes du récit',
  layers: 'Couches de la carte',
  all: 'Tous les projets',
  back: 'Retour',
  legend: 'Légende',
  map: 'Carte',
  show: 'Afficher',
  hide: 'Masquer',
  language: 'Langue',
  compare: 'Comparer',
  and: 'et',
  closeSelection: 'Fermer la sélection',
  swipe: 'Balayer pour naviguer',
  go: 'Aller à la scène',
  loading: 'Chargement',
  failed: 'Échec du chargement de',
  retry: 'Réessayer',
  resetShort: 'Réinitialiser',
}
export interface StoryLanguageOptions {
  locale?: string
  direction?: 'ltr' | 'rtl'
  messages?: Partial<StoryMessages>
}
export function storyLanguage(options: StoryLanguageOptions = {}) {
  const locale = canonicalLocale(options.locale) ?? 'en'
  const messages = { ...(locale.split('-')[0] === 'fr' ? fr : en), ...options.messages }
  const dir =
    options.direction ??
    (/^(Arab|Hebr|Thaa|Nkoo|Adlm|Rohg|Syrc)$/.test(new Intl.Locale(locale).maximize().script ?? '') ? 'rtl' : 'ltr')
  return {
    locale,
    dir,
    messages,
    number: new Intl.NumberFormat(locale),
    percent: new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }),
  }
}
const Context = createContext(storyLanguage())
export function StoryLanguageProvider({
  locale,
  direction,
  messages,
  children,
}: StoryLanguageOptions & { children: ReactNode }) {
  const language = useMemo(() => storyLanguage({ locale, direction, messages }), [locale, direction, messages])
  return <Context.Provider value={language}>{children}</Context.Provider>
}
export function useStoryLanguage() {
  return useContext(Context)
}
