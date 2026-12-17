import { powerGeometry, type LinePosition, type LineVertex, type PowerRoute } from './power-lines.js'

/** A renderer-independent sequence for inspection, not a construction procedure. */
export const powerStages = ['footing', 'frame', 'bracing', 'crossarm', 'insulator', 'conductor'] as const
export type PowerStage = (typeof powerStages)[number]
export interface PowerPiece {
  /** Stable within this route for a given subdivision count. */
  id: string
  index: number
  role: PowerStage
  shape: 'pad' | 'beam' | 'brace' | 'rod' | 'disc' | 'cable'
  a: LineVertex
  b: LineVertex
  band?: number
}
export interface PowerSocket {
  id: string
  index: number
  band: number
  point: LineVertex
}

/**
 * Inspect an individual support or its connected outgoing span in metres.
 * Local +X is right of the line, +Y is up and -Z follows the span.
 * The caller supplies base elevations in a common datum. Missing end ground
 * or a break in the route yields only the selected support.
 */
export function powerAssembly(
  route: PowerRoute,
  index: number,
  ground: { start: number; end?: number | null },
  sections = 48,
) {
  const first = route[index]
  if (
    !first ||
    !Number.isInteger(index) ||
    !Number.isFinite(ground.start) ||
    (ground.end != null && !Number.isFinite(ground.end))
  )
    throw new RangeError('Invalid assembly origin or base elevation')
  const span = first.sag && ground.end != null ? first.span : null
  const rise = span == null ? null : ground.end! - ground.start
  const bearing = (first.bearing * Math.PI) / 180
  const sockets: PowerSocket[] = []
  // Preserve the original frame bisectors at bends outside the chosen span.
  const supports = route.slice(index, index + (span == null ? 1 : 2))
  function project(i: number, right: number, forward: number): LinePosition {
    const angle = supports[i].axis - bearing
    const cos = Math.cos(angle),
      sin = Math.sin(angle)
    return [right * cos + forward * sin, forward * cos - right * sin + (i === 0 ? 0 : span!)]
  }
  const yUp = ([right, along, z]: LineVertex): LineVertex => [right, z, -along]
  supports.forEach((support, i) => {
    const base = i === 0 ? 0 : rise!
    support.attachments.forEach(([x, h], band) =>
      sockets.push({
        id: `${index + i}/socket/${band}`,
        index: index + i,
        band,
        point: yUp([...project(i, x, 0), base + h]),
      }),
    )
  })
  const pieces: PowerPiece[] = []
  const counters = new Map<string, number>()
  function append(piece: Omit<PowerPiece, 'id'>) {
    const key = `${piece.index}/${piece.role}/${piece.band ?? piece.shape}`
    const n = counters.get(key) ?? 0
    counters.set(key, n + 1)
    pieces.push({ ...piece, id: key + '/' + n })
  }

  const lines = powerGeometry(supports, [0, rise], { sections, project })
  for (const line of lines) {
    const { part, detail } = line
    const a = yUp(line.a),
      b = yUp(line.b)
    const owner = index + line.index
    if (part === 'wire') {
      append({ index: owner, role: 'conductor', shape: 'cable', a, b, band: line.band })
      continue
    }
    const role =
      detail === 'arm' ? 'crossarm' : part === 'brace' ? 'bracing' : part === 'structure' ? 'frame' : 'insulator'
    const shape = detail === 'disc' ? 'disc' : part === 'insulator' ? 'rod' : part === 'brace' ? 'brace' : 'beam'
    if (role === 'frame' && a[1] === (line.index === 0 ? 0 : rise)) {
      // Small illustrative shoes under the actual upright endpoints.
      append({ index: owner, role: 'footing', shape: 'pad', a: [a[0], a[1] - 0.45, a[2]], b: a })
    }
    append({ index: owner, role, shape, a, b })
  }
  const stages = powerStages.filter((role) => pieces.some((p) => p.role === role))
  return {
    origin: [...first.point, ground.start] as LineVertex,
    bearing: first.bearing,
    span,
    rise,
    sockets,
    stages,
    pieces,
  }
}
export type PowerAssembly = ReturnType<typeof powerAssembly>
