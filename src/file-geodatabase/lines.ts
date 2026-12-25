import type { Position } from 'geojson'

/*
 * Vertices as the lines of a shapefile, for GDAL to move: it reads and writes those many times faster than text.
 * https://www.esri.com/content/dam/esrisites/sitecore-archive/Files/Pdfs/library/whitepapers/pdfs/shapefile.pdf
 */
const EACH = 20_000
const LINE = 3
/** Up to where a line's points begin, from its record's header on: type, box, one part, how many points, the part. */
const HEAD = 8 + 4 + 32 + 4 + 4 + 4

function header(view: DataView, box: number[]) {
  view.setInt32(0, 9994)
  view.setInt32(24, view.byteLength / 2)
  view.setInt32(28, 1000, true)
  view.setInt32(32, LINE, true)
  box.forEach((value, i) => view.setFloat64(36 + i * 8, value, true))
}
function boxOf(vertices: Position[], from: number, to: number) {
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = from; i < to; i++) {
    const [x, y] = vertices[i]
    if (x < box[0]) box[0] = x
    if (y < box[1]) box[1] = y
    if (x > box[2]) box[2] = x
    if (y > box[3]) box[3] = y
  }
  return box
}

/** A shapefile of lines through all the vertices, in order. A last line of one vertex has it twice, as a line needs two. */
export function lineFiles(vertices: Position[], name = 'shift'): File[] {
  const count = Math.ceil(vertices.length / EACH)
  const points = (n: number) => Math.max(2, Math.min(EACH, vertices.length - n * EACH))
  let size = 100
  for (let n = 0; n < count; n++) size += HEAD + points(n) * 16
  const shapes = new DataView(new ArrayBuffer(size))
  const index = new DataView(new ArrayBuffer(100 + count * 8))
  const box = boxOf(vertices, 0, vertices.length)
  header(shapes, box)
  header(index, box)
  let at = 100
  for (let n = 0; n < count; n++) {
    const words = (HEAD - 8 + points(n) * 16) / 2
    index.setInt32(100 + n * 8, at / 2)
    index.setInt32(104 + n * 8, words)
    shapes.setInt32(at, n + 1)
    shapes.setInt32(at + 4, words)
    shapes.setInt32(at + 8, LINE, true)
    const first = n * EACH
    boxOf(vertices, first, Math.min(vertices.length, first + EACH)).forEach((value, i) =>
      shapes.setFloat64(at + 12 + i * 8, value, true),
    )
    shapes.setInt32(at + 44, 1, true)
    shapes.setInt32(at + 48, points(n), true)
    at += HEAD
    for (let i = 0; i < points(n); i++, at += 16) {
      const vertex = vertices[Math.min(first + i, vertices.length - 1)]
      shapes.setFloat64(at, vertex[0], true)
      shapes.setFloat64(at + 8, vertex[1], true)
    }
  }
  return [new File([shapes.buffer], `${name}.shp`), new File([index.buffer], `${name}.shx`)]
}

/**
 * Puts the vertices where the lines of such a shapefile run now. False, and to be read again, when they are not the
 * same lines any more: GDAL cuts one that crosses the 180th meridian, and leaves out one it can't place.
 */
export function moveToLines(vertices: Position[], shapefile: Uint8Array): boolean {
  const view = new DataView(shapefile.buffer, shapefile.byteOffset, shapefile.byteLength)
  const starts: number[] = []
  for (let at = 100; at + HEAD <= view.byteLength; at += 8 + view.getInt32(at + 4) * 2) {
    const wanted = Math.max(2, Math.min(EACH, vertices.length - starts.length * EACH))
    if (view.getInt32(at + 8, true) !== LINE || view.getInt32(at + 44, true) !== 1) return false
    if (view.getInt32(at + 48, true) !== wanted) return false
    starts.push(at + HEAD)
  }
  if (starts.length !== Math.ceil(vertices.length / EACH)) return false
  for (let i = 0; i < vertices.length; i++) {
    const at = starts[Math.floor(i / EACH)] + (i % EACH) * 16
    const [x, y] = [view.getFloat64(at, true), view.getFloat64(at + 8, true)]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    vertices[i][0] = x
    vertices[i][1] = y
  }
  return true
}
