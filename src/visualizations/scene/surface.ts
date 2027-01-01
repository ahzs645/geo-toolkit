import type { PointSceneProps } from './types.js'

const rim = 24
type Triple = [number, number, number]

/**
 * A face projects along parallel rays onto a translated unit square in any
 * plane parallel to the face. If every voxel touched by that square is solid,
 * the entire face is hidden. Test a few planes through voxel centres. Missing
 * a blocker is harmless, so skip grazing intersections and long traversals.
 */
function blockers(axis: number, direction: Triple, strides: Triple) {
  const a = (axis + 1) % 3
  const b = (axis + 2) % 3
  const axisStep = Math.sign(direction[axis]) * strides[axis]
  const da = direction[a] ? strides[a] : 0
  const db = direction[b] ? strides[b] : 0
  const offsets: number[] = []
  for (let layer = 2; layer <= rim; layer++) {
    const distance = (layer - 0.5) / Math.abs(direction[axis])
    const u = direction[a] * distance
    const v = direction[b] * distance
    if (Math.abs(u) > rim || Math.abs(v) > rim) break
    if ((da && Math.abs(u - Math.round(u)) < 0.02) || (db && Math.abs(v - Math.round(v)) < 0.02)) continue
    offsets.push(layer * axisStep + Math.floor(u) * strides[a] + Math.floor(v) * strides[b])
  }
  return (occupied: Uint8Array, cell: number) => {
    // Keep adjacent faces at oblique angles. At their shared edges, multisample
    // coverage and depth interpolation can involve both colours. A front-on
    // face alone is safely covered by its neighbour at every sample.
    if (!da && !db && occupied[cell + axisStep]) return true
    for (const offset of offsets) {
      const k = cell + offset
      if (occupied[k] && occupied[k + da] && occupied[k + db] && occupied[k + da + db]) return true
    }
    return false
  }
}

/** Exact face culling is only valid on a non-overlapping lattice of equal,
 * opaque cubes. Reject sparse volumes and coordinates that cannot represent
 * the shared boundaries exactly. Pad every edge to prevent row/plane wraps. */
export function voxelSurface(xyz: Float32Array, size: number) {
  const count = xyz.length / 3
  if (
    count < 16384 ||
    count > 1000000 ||
    !Number.isInteger(count) ||
    Math.fround(size) !== size ||
    !Number.isInteger(Math.log2(size))
  )
    return null
  const min: Triple = [Infinity, Infinity, Infinity]
  const max: Triple = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < xyz.length; i++) {
    const v = xyz[i]
    if (!Number.isInteger((2 * v) / size) || Math.abs(v / size) > 65536) return null
    const axis = i % 3
    min[axis] = Math.min(min[axis], v)
    max[axis] = Math.max(max[axis], v)
  }
  const [w, h, d] = min.map((v, i) => (max[i] - v) / size + 1)
  const width = w + 2 * rim
  const plane = width * (h + 2 * rim)
  const length = plane * (d + 2 * rim)
  if (![w, h, d].every(Number.isInteger) || w * h * d > 10 * count || length > 8000000) return null
  const occupied = new Uint8Array(length)
  const cells = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const x = (xyz[3 * i] - min[0]) / size
    const y = (xyz[3 * i + 1] - min[1]) / size
    const z = (xyz[3 * i + 2] - min[2]) / size
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null
    const cell = x + rim + (y + rim) * width + (z + rim) * plane
    if (occupied[cell]) return null
    occupied[cell] = 1
    cells[i] = cell
  }
  const strides: Triple = [1, width, plane]
  const masks = new Uint8Array(count)
  let last: Triple | undefined
  let indices: Uint32Array | null = null
  return (matrix: Float32Array, bounds: PointSceneProps['bounds']) => {
    // A tight user crop might clip a nearer face. In that case draw every cube.
    if (min.some((v, i) => bounds[i] > v || bounds[i + 3] < max[i])) return null
    const direction: Triple = [-matrix[2], -matrix[6], -matrix[10]]
    const magnitude = Math.hypot(...direction)
    for (let k = 0; k < 3; k++) if (Math.abs(direction[k]) < magnitude * 1e-10) direction[k] = 0
    if (direction.every((v, k) => v === last?.[k])) return indices
    last = direction
    masks.fill(0)
    let faces = 0
    for (let k = 0; k < 3; k++) {
      if (!direction[k]) continue
      const hidden = blockers(k, direction, strides)
      for (let i = 0; i < count; i++) {
        if (hidden(occupied, cells[i])) continue
        masks[i] |= 1 << k
        faces++
      }
    }
    // Limit memory if there are few hidden faces on an unusual lattice.
    if (!faces || faces > 1000000 || faces > 2 * count) {
      indices = null
      return null
    }
    // Keep the exact original triangle order, corner winding and point IDs.
    indices = new Uint32Array(faces * 6)
    let j = 0
    for (let i = 0; i < count; i++) {
      if (!masks[i]) continue
      for (let k = 0; k < 3; k++) {
        if (!(masks[i] & (1 << k))) continue
        const first = 12 * i + 4 * k
        indices[j++] = first
        indices[j++] = first + 1
        indices[j++] = first + 3
        indices[j++] = first
        indices[j++] = first + 3
        indices[j++] = first + 2
      }
    }
    return indices
  }
}
