export interface PointGrid {
  /** Packed XYZ triples for occupied cells, in first-observation order. */
  centers: Float32Array
  counts: Uint32Array
  minZ: Float32Array
  maxZ: Float32Array
  meanZ: Float32Array
  /** First contributing input vertex for each cell. */
  firstIndices: Uint32Array
  /** One cell index per input vertex, or -1 if excluded. */
  assignments: Int32Array
  excluded: number
  /** Fully finite vertices below the Z origin, excluded only for voxels. */
  negative: number
}

// Include the high bits of distant cell indices in the spatial hash.
// A hash only picks a starting slot. Full integer indices decide membership.
function fold(index: number) {
  const high = Math.trunc(index / 2 ** 32)
  // Mix before XOR so matching high and low words do not cancel on a regular lattice.
  return index ^ Math.imul(high, 0x9e3779b1)
}
function cellHash(x: number, y: number, z: number) {
  const hash = Math.imul(fold(x), 73856093) ^ Math.imul(fold(y), 19349663) ^ Math.imul(fold(z), 83492791)
  return (hash ^ (hash >>> 16)) >>> 0
}

/**
 * Bin packed XYZ triples into half-open cells anchored at origin. Supply
 * coordinates in a common local unit so the centers retain Float32 precision.
 * 2D cells lie at origin Z and retain all finite heights. 3D voxels start at
 * origin Z. Heights in the statistics always use the original coordinate frame.
 */
export function aggregatePointGrid(
  positions: Float32Array,
  { origin, size, dimensions }: { origin: readonly [number, number, number]; size: number; dimensions: 2 | 3 },
): PointGrid {
  if (positions.length % 3 !== 0) throw new RangeError('Expected complete XYZ triples')
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Expected a positive finite cell size')
  if (dimensions !== 2 && dimensions !== 3) throw new RangeError('Grid dimensions must be 2 or 3')
  if (
    !origin ||
    origin.length !== 3 ||
    !Number.isFinite(origin[0]) ||
    !Number.isFinite(origin[1]) ||
    !Number.isFinite(origin[2])
  ) {
    throw new RangeError('Expected a finite XYZ origin')
  }

  const [ox, oy, oz] = origin
  const voxels = dimensions === 3
  if (positions.length / 3 > 0x7fffffff) throw new RangeError('Too many points for Int32 assignments')
  const assignments = new Int32Array(positions.length / 3)
  // A slot stores the first vertex index plus one, leaving zero for empty.
  // At most half the slots fill, even if every point occupies its own cell.
  const slots = new Uint32Array(assignments.length * 2 + 1)
  let n = 0
  let negative = 0
  let excluded = 0

  for (let i = 0; i < assignments.length; i++) {
    const x = positions[3 * i]
    const y = positions[3 * i + 1]
    const z = positions[3 * i + 2]
    const finite = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
    if (finite && z < oz) negative++
    if (!finite || (voxels && z < oz)) {
      assignments[i] = -1
      excluded++
      continue
    }
    const ix = Math.floor((x - ox) / size)
    const iy = Math.floor((y - oy) / size)
    const iz = voxels ? Math.floor((z - oz) / size) : 0
    if (!Number.isSafeInteger(ix) || !Number.isSafeInteger(iy) || !Number.isSafeInteger(iz)) {
      throw new RangeError('Grid indices exceed integer precision. Use a local origin or larger cells.')
    }
    let slot = cellHash(ix, iy, iz) % slots.length
    while (slots[slot]) {
      const offset = (slots[slot] - 1) * 3
      if (
        ix === Math.floor((positions[offset] - ox) / size) &&
        iy === Math.floor((positions[offset + 1] - oy) / size) &&
        (!voxels || iz === Math.floor((positions[offset + 2] - oz) / size))
      ) {
        break
      }
      if (++slot === slots.length) slot = 0
    }
    if (slots[slot]) assignments[i] = assignments[slots[slot] - 1]
    else {
      slots[slot] = i + 1
      assignments[i] = n++
    }
  }

  // Size all per-cell storage by occupancy, independent of the survey bounds.
  const centers = new Float32Array(n * 3)
  const counts = new Uint32Array(n)
  const minZ = new Float32Array(n)
  const maxZ = new Float32Array(n)
  const sums = new Float64Array(n)
  const firstIndices = new Uint32Array(n)
  for (let i = 0; i < assignments.length; i++) {
    const cell = assignments[i]
    if (cell < 0) continue
    const z = positions[3 * i + 2]
    if (counts[cell] === 0) {
      firstIndices[cell] = i
      for (let axis = 0; axis < 3; axis++) {
        const base = origin[axis]
        const center =
          axis < dimensions ? base + (Math.floor((positions[3 * i + axis] - base) / size) + 0.5) * size : base
        centers[3 * cell + axis] = center
        if (!Number.isFinite(centers[3 * cell + axis])) throw new RangeError('Grid center exceeds Float32 range')
      }
      minZ[cell] = maxZ[cell] = z
    } else {
      minZ[cell] = Math.min(minZ[cell], z)
      maxZ[cell] = Math.max(maxZ[cell], z)
    }
    counts[cell]++
    sums[cell] += z
  }
  const meanZ = new Float32Array(n)
  for (let i = 0; i < n; i++) meanZ[i] = sums[i] / counts[i]
  return { centers, counts, minZ, maxZ, meanZ, firstIndices, assignments, excluded, negative }
}
