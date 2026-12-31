// SPDX-License-Identifier: Apache-2.0
// Modified from OpenIndoorMaps scene-data. No bundled drawings or floor registry.
import { blockBounds, type IndoorDrawing, type IndoorLabel } from '../geometry.js'
import type { IndoorPoint } from '../floors.js'
import { createIndoorDirectory, type IndoorPlace } from '../directory.js'

export function openIndoorMapsDirectory<F extends string>(
  places: readonly IndoorPlace<F>[],
  labels: readonly string[],
  targets: readonly { floor: string; number: string; key: string }[],
  rank?: (query: string, limit: number) => readonly string[],
) {
  if (labels.length !== places.length) throw new Error('Mismatched indoor directory and drawing')
  const numbers = new Map(places.map((p, i) => [p.key, labels[i]]))
  return createIndoorDirectory(places, { label: (p) => numbers.get(p.key)!, targets, rank })
}

export function projectOpenIndoorPoint(
  p: number[],
  transform: number[][],
  datumFeet: number,
  clearanceMetres = 0.09,
): IndoorPoint {
  const [o, x, y] = transform
  const axis = (k: number) => o[k] + (x[k] - o[k]) * p[0] + (y[k] - o[k]) * p[1]
  return [axis(0), (p[2] - datumFeet) * 0.3048 + clearanceMetres, -axis(1)]
}

// No project, picking or graph deserialization. Each file contains exactly
// one indexed, pre-coloured campus shell or occupied floor in local metres.
export function decodeOpenIndoorDrawing(bytes: Uint8Array): IndoorDrawing & { bounds: Float32Array } {
  if (bytes.byteLength < 20) throw new Error('Invalid campus drawing')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const read = (i: number) => view.getUint32(i * 4, true)
  const count = read(1),
    length = read(2),
    common = read(3),
    solidEnd = read(4)
  const start = 5 + count * 4,
    end = (start + length) * 4
  if (
    read(0) !== 1 ||
    count === 0 ||
    length === 0 ||
    end >= bytes.length ||
    common > solidEnd ||
    solidEnd > length ||
    length % 3 ||
    common % 3 ||
    solidEnd % 3
  )
    throw new Error('Invalid campus drawing')
  const positions = new Float32Array(count * 3)
  const colors = new Uint8Array(count * 3)
  const indices = new Uint32Array(length)
  for (let i = 0; i < count; i++) {
    const rgb = read(5 + 3 * count + i)
    for (let j = 0; j < 3; j++) {
      positions[i * 3 + j] = view.getInt32((5 + j * count + i) * 4, true) / 1000
      colors[i * 3 + j] = (rgb >>> (16 - 8 * j)) & 255
    }
  }
  let previous = 0
  for (let i = 0; i < length; i++) {
    previous += view.getInt32((start + i) * 4, true)
    if (previous < 0 || previous >= count) throw new Error('Invalid campus triangle')
    indices[i] = previous
  }
  const labels: IndoorLabel[] = JSON.parse(new TextDecoder().decode(bytes.subarray(end)))
  if (
    !Array.isArray(labels) ||
    labels.some(
      (label) =>
        !Array.isArray(label) ||
        label.length !== 4 ||
        typeof label[0] !== 'string' ||
        !label.slice(1).every((n) => Number.isFinite(n)),
    )
  )
    throw new Error('Invalid campus labels')
  return { positions, colors, indices, bounds: blockBounds(positions, indices), common, solidEnd, labels }
}
