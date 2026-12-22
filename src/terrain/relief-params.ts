/**
 * Relief settings and look as the query of a tile address or a share link: canonical (the same
 * picture gives the same text) and holding only what the view reads, so moving a slider the view
 * ignores redraws nothing.
 */
import {
  DEFAULT_RELIEF_SETTINGS,
  isReliefView,
  reliefLook,
  reliefViewInfo,
  type ReliefLook,
  type ReliefPositionScale,
  type ReliefQuality,
  type ReliefSettingName,
  type ReliefSettings,
} from './relief.js'

const POSITION_SCALES: readonly ReliefPositionScale[] = ['colours', 'strongest', 'small', 'medium', 'broad']

const KEYS: Readonly<Record<ReliefSettingName, string>> = {
  sunAzimuth: 'az',
  sunAltitude: 'el',
  exaggeration: 've',
  radius: 'rad',
  dominanceInner: 'd0',
  dominanceOuter: 'd1',
  dominanceEye: 'dh',
  featureMin: 'f0',
  featureMax: 'f1',
  featurePower: 'fp',
  featureShading: 'fs',
  positionScale: 'ps',
  positionLightness: 'pl',
}
const NAMES = Object.keys(KEYS) as ReliefSettingName[]

const text = (value: number) => String(Number(value.toPrecision(6)))

/** Names what is measured, without the colours: tiles with the same key hold the same values. */
export function reliefMeasureKey(settings: ReliefSettings, quality: ReliefQuality = 'full'): string {
  const parts = [`v=${settings.view}`]
  if (quality === 'light') parts.push('q=light')
  const { settings: read } = reliefViewInfo(settings.view)
  for (const name of NAMES) {
    if (!read.includes(name)) continue
    const value = settings[name]
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`Relief ${name} must be a number`)
    parts.push(
      `${KEYS[name]}=${typeof value === 'number' ? text(value) : typeof value === 'boolean' ? Number(value) : value}`,
    )
  }
  return parts.join('&')
}

export interface ReliefParams {
  settings: ReliefSettings
  look: ReliefLook
  quality?: ReliefQuality
}

export function encodeReliefParams({ settings, look, quality }: ReliefParams): string {
  const parts = [reliefMeasureKey(settings, quality), `r=${look.range.map(text).join(',')}`, `g=${text(look.gamma)}`]
  if (reliefViewInfo(settings.view).ramp.length) parts.push(`c=${look.ramp.map((c) => c.slice(1)).join('-')}`)
  if (look.waterLevel != null) parts.push(`w=${Number(look.waterLevel.toFixed(2))}`)
  if (look.anaglyph) {
    const { referenceElevation, strength, invert } = look.anaglyph
    parts.push(`a=${text(strength)},${text(referenceElevation)}${invert ? ',1' : ''}`)
  }
  return parts.join('&')
}

/** Reads what `encodeReliefParams` wrote; settings the view does not read come back as defaults. */
export function decodeReliefParams(query: ReadonlyMap<string, string>): ReliefParams {
  const view = query.get('v') ?? ''
  if (!isReliefView(view)) throw new Error(`Unknown relief view: ${view}`)
  const settings: Record<string, unknown> = { ...DEFAULT_RELIEF_SETTINGS, view }
  const number = (name: string, value: string) => {
    const parsed = Number(value)
    if (!value || !Number.isFinite(parsed)) throw new Error(`Bad relief ${name}: ${value}`)
    return parsed
  }
  for (const name of NAMES) {
    const value = query.get(KEYS[name])
    if (value === undefined) continue
    if (name === 'positionScale') {
      if (!(POSITION_SCALES as readonly string[]).includes(value)) throw new Error(`Bad relief ${name}: ${value}`)
      settings[name] = value
    } else settings[name] = name === 'featureShading' ? value === '1' : number(name, value)
  }
  const look = { ...reliefLook(view) }
  const range = query.get('r')
  if (range !== undefined) {
    const [low, high, more] = range.split(',')
    if (more !== undefined) throw new Error(`Bad relief range: ${range}`)
    look.range = [number('range', low), number('range', high ?? '')]
  }
  const gamma = query.get('g')
  if (gamma !== undefined) look.gamma = number('gamma', gamma)
  const ramp = query.get('c')
  if (ramp !== undefined) look.ramp = ramp.split('-').map((c) => `#${c}`)
  const water = query.get('w')
  if (water !== undefined) look.waterLevel = number('water level', water)
  const anaglyph = query.get('a')
  if (anaglyph !== undefined) {
    const [strength, reference, invert] = anaglyph.split(',')
    look.anaglyph = {
      strength: number('red-cyan depth', strength),
      referenceElevation: number('red-cyan height', reference ?? ''),
      ...(invert === '1' ? { invert: true } : {}),
    }
  }
  const params: ReliefParams = { settings: settings as unknown as ReliefSettings, look }
  if (query.get('q') === 'light') params.quality = 'light'
  return params
}
