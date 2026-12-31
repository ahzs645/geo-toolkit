import { surveyClasses } from './survey.js'

/** Native-coordinate grid. East and north bounds are exclusive. */
export type CopcBounds = [number, number, number, number]
export interface CopcBlock {
  file: string
  bytes: number
  points: number
  sha256: string
  sourceHash: string
  sourcePoints: number
  crs: string
  horizontalEpsg?: number
  verticalEpsg?: number
  minimum: [number, number, number]
  maximum: [number, number, number]
  bounds: CopcBounds
  classes?: Record<string, number>
  writer?: 'rust' | 'pdal'
}
export interface CopcIndex {
  blockSize: number
  files: CopcBlock[]
  sources: number
  points: number
  bytes: number
}
export const COPC_INDEX_LIMITS = { bytes: 16 * 1024 * 1024, files: 4096 } as const

function object(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0
}
function digest(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
}
function vector(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every(Number.isFinite)
}
/** A manifest may refer only to a child of its own folder. No scheme, encoded
 * separators, query, fragment, backslash, empty segments or dot segments. */
export function copcBlockPath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.length <= 512 &&
    /\.copc\.laz$/i.test(file) &&
    file
      .split('/')
      .every(
        (s) =>
          s.length > 0 &&
          s !== '.' &&
          s !== '..' &&
          s === s.trim() &&
          !/[\\%:?#]/.test(s) &&
          Array.from(s).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
      )
  )
}
function block(v: unknown, size: number, i: number): CopcBlock {
  const error = () => Error(`Invalid COPC metadata for block ${i + 1}`)
  if (
    !object(v) ||
    v.schema_version !== 1 ||
    !copcBlockPath(v.file) ||
    !digest(v.sha256) ||
    !digest(v.source_sha256) ||
    !positive(v.source_points) ||
    !positive(v.points) ||
    v.points > v.source_points ||
    !positive(v.bytes) ||
    !Array.isArray(v.identity) ||
    v.identity.length !== 2 ||
    v.identity[0] !== 'source_sha256' ||
    v.identity[1] !== 'original_row' ||
    v.row_base !== 0 ||
    typeof v.crs !== 'string' ||
    !v.crs.trim() ||
    v.crs.length > 65536 ||
    !vector(v.minimum, 3) ||
    !vector(v.maximum, 3) ||
    !vector(v.selection_xy, 4)
  )
    throw error()
  const lo = v.minimum as CopcBlock['minimum'],
    hi = v.maximum as CopcBlock['maximum']
  const b = v.selection_xy as CopcBounds
  for (let j = 0; j < 3; j++) {
    if (lo[j] > hi[j]) throw error()
    if (j < 2 && (b[j + 2] - b[j] !== size || b[j] % size !== 0 || lo[j] < b[j] - 1e-7 || hi[j] >= b[j + 2]))
      throw error()
  }
  const classes = surveyClasses(v.classification_counts, v.points)
  if (v.classification_counts != null && !classes) throw error()
  for (const epsg of [v.horizontal_epsg, v.vertical_epsg]) if (epsg != null && !positive(epsg)) throw error()
  return {
    file: v.file,
    bytes: v.bytes,
    points: v.points,
    sha256: v.sha256,
    sourceHash: v.source_sha256,
    sourcePoints: v.source_points,
    crs: v.crs,
    minimum: lo,
    maximum: hi,
    bounds: b,
    classes,
    horizontalEpsg: positive(v.horizontal_epsg) ? v.horizontal_epsg : undefined,
    verticalEpsg: positive(v.vertical_epsg) ? v.vertical_epsg : undefined,
    writer: v.writer === 'pdal' || v.writer === 'rust' ? v.writer : undefined,
  }
}

/** Accept both a single sheet's manifest and the enclosing multi-sheet manifest.
 * Validate every file before the host opens any point data. */
export function parseCopcIndex(data: unknown): CopcIndex {
  if (
    !object(data) ||
    data.schema_version !== 1 ||
    !positive(data.block_size) ||
    !Array.isArray(data.files) ||
    !data.files.length ||
    data.files.length > COPC_INDEX_LIMITS.files
  )
    throw Error('Expected a version 1 COPC block index')
  const size = data.block_size
  const files = data.files.map((v, i) => block(v, size, i))
  const paths = new Set<string>(),
    cells = new Set<string>()
  const groups = new Map<string, { total: number; expected: number; crs: string }>()
  let bytes = 0,
    points = 0
  for (const f of files) {
    const key = `${f.sourceHash}/${f.bounds[0]}/${f.bounds[1]}`
    if (paths.has(f.file) || cells.has(key)) throw Error('Repeated COPC path or source block')
    paths.add(f.file)
    cells.add(key)
    const g = groups.get(f.sourceHash) ?? { total: 0, expected: f.sourcePoints, crs: f.crs }
    if (g.expected !== f.sourcePoints || g.crs !== f.crs) throw Error('Inconsistent COPC source metadata')
    g.total += f.points
    groups.set(f.sourceHash, g)
    bytes += f.bytes
    points += f.points
  }
  if (
    !positive(bytes) ||
    !positive(points) ||
    Array.from(groups.values()).some((g) => g.total !== g.expected) ||
    (data.points !== undefined && data.points !== points) ||
    (data.source_sha256 !== undefined && (data.source_sha256 !== files[0].sourceHash || groups.size !== 1))
  )
    throw Error('Incomplete COPC index or conflicting source totals')
  return { files, bytes, points, sources: groups.size, blockSize: size }
}

/** Map the relative index paths to selected files. The caller supplies paths
 * relative to the selected index, never arbitrary names from another directory. */
export function matchCopcFiles<T extends { size: number }>(
  index: CopcIndex,
  files: ReadonlyMap<string, T>,
): Map<string, T> {
  const matched = new Map<string, T>()
  for (const b of index.files) {
    const file = files.get(b.file)
    if (!file) continue
    if (file.size !== b.bytes) throw Error(`Size mismatch for ${b.file}`)
    matched.set(b.file, file)
  }
  if (!matched.size) throw Error('Select the matching COPC files with their index')
  return matched
}

/** Check header evidence after a bounded range read. The SHA-256 remains a
 * manifest claim unless the host separately hashes the entire derivative. */
export function checkCopcBlock(
  block: CopcBlock,
  header: {
    copc: boolean
    points: number
    bytes: number
    epsg?: number | null
    verticalEpsg?: number | null
    min: readonly number[]
    max: readonly number[]
  },
) {
  if (
    !header.copc ||
    header.points !== block.points ||
    header.bytes !== block.bytes ||
    (block.horizontalEpsg !== undefined && header.epsg !== block.horizontalEpsg) ||
    (block.verticalEpsg !== undefined && header.verticalEpsg !== block.verticalEpsg) ||
    !vector(header.min, 3) ||
    !vector(header.max, 3) ||
    block.minimum.some(
      (v, i) => Math.abs(header.min[i] - v) > 1e-6 || Math.abs(header.max[i] - block.maximum[i]) > 1e-6,
    )
  )
    throw Error('The COPC header does not match this index entry')
}
