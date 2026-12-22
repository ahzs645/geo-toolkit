/** A mission as phases on a clock: where it is, how far along, and what is left. */
import { lineLength, offsetLine, pointOnBearing, stationAlong, type CorridorPoint } from './corridor-geometry.js'

type Point = readonly [lng: number, lat: number]

export interface MissionPhase {
  id: string
  label: string
  minutes: number
  /** The ground covered in this phase. Left out, the mission stays where the last path ended. */
  path?: readonly Point[]
}

export interface MissionState {
  status: 'planned' | 'running' | 'done'
  phase: MissionPhase
  phaseIndex: number
  /** Share of this phase done, 0 to 1. */
  phaseShare: number
  /** Share of the whole mission done, 0 to 1. */
  share: number
  minutesLeft: number
  position: CorridorPoint | null
  bearing: number
}

export const missionMinutes = (phases: readonly MissionPhase[]): number =>
  phases.reduce((sum, phase) => sum + phase.minutes, 0)

/** The mission `elapsed` minutes after its start; before it, waiting at the first path's start. */
export function missionAt(phases: readonly MissionPhase[], elapsed: number): MissionState {
  if (!phases.length) throw new RangeError('Expected at least one phase')
  const total = missionMinutes(phases)
  const time = Math.min(total, Math.max(0, elapsed))
  let start = 0
  let index = 0
  while (index < phases.length - 1 && time >= start + phases[index].minutes) start += phases[index++].minutes
  const phase = phases[index]
  const phaseShare = phase.minutes ? (time - start) / phase.minutes : 1
  let position: CorridorPoint | null = null
  let bearing = 0
  if (phase.path && phase.path.length > 1) {
    const station = stationAlong(phase.path, lineLength(phase.path) * phaseShare)
    position = station.point
    bearing = station.bearing
  } else {
    const earlier = phases.slice(0, index).reverse()
    const last =
      earlier.find((item) => item.path?.length)?.path?.at(-1) ?? phases.find((item) => item.path?.length)?.path?.[0]
    if (last) position = [last[0], last[1]]
  }
  return {
    status: elapsed < 0 ? 'planned' : elapsed >= total ? 'done' : 'running',
    phase,
    phaseIndex: index,
    phaseShare,
    share: total ? time / total : 1,
    minutesLeft: total - time,
    position,
    bearing,
  }
}

/** Back-and-forth lines over a box round `center`; `bearing` is the direction the lines run. */
export function surveyBox(
  center: Point,
  { along, across, spacing, bearing }: { along: number; across: number; spacing: number; bearing: number },
): CorridorPoint[] {
  const passes = Math.max(2, Math.round(across / spacing) + 1)
  const route: CorridorPoint[] = []
  for (let i = 0; i < passes; i++) {
    const middle = pointOnBearing(center, bearing + 90, (i / (passes - 1) - 0.5) * across)
    const ends = [pointOnBearing(middle, bearing, -along / 2), pointOnBearing(middle, bearing, along / 2)]
    route.push(...(i % 2 ? ends.reverse() : ends))
  }
  return route
}

/** Passes up and down a corridor, evenly spread over its width. */
export function surveyCorridor(line: readonly Point[], width: number, spacing: number): CorridorPoint[] {
  const passes = Math.max(1, Math.round(width / spacing) + 1)
  return Array.from({ length: passes }, (_, i) => {
    const pass = offsetLine(line, passes === 1 ? 0 : (i / (passes - 1) - 0.5) * width)
    return i % 2 ? pass.reverse() : pass
  }).flat()
}

/** A flight out, over the survey and home, timed by ground speed (m/s). */
export function flightPhases(
  base: Point,
  survey: readonly Point[],
  speed: number,
  transitSpeed = speed,
): MissionPhase[] {
  const minutes = (path: readonly Point[], rate: number) => lineLength(path) / rate / 60
  const out = [base, survey[0]]
  const home = [survey[survey.length - 1], base]
  return [
    { id: 'out', label: 'Fly out', path: out, minutes: minutes(out, transitSpeed) },
    { id: 'survey', label: 'Survey', path: survey, minutes: minutes(survey, speed) },
    { id: 'return', label: 'Return', path: home, minutes: minutes(home, transitSpeed) },
  ]
}

/** Ground covered by every phase, metres. */
export const missionDistance = (phases: readonly MissionPhase[]): number =>
  phases.reduce((sum, phase) => sum + (phase.path ? lineLength(phase.path) : 0), 0)
