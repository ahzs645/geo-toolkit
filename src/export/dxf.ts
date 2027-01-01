/** Model-space coordinates in local metres, with positive Y up. */
export type DxfPoint = readonly [x: number, y: number]

/** A closed polyline can include or omit its repeated closing point. */
export type DxfEntity =
  | { layer: string; points: readonly DxfPoint[]; closed?: boolean }
  | { layer: string; center: DxfPoint; radius: number }

export interface DxfOptions {
  /** One ASCII comment per entry. Control and non-ASCII characters become spaces. */
  comments?: readonly string[]
}

function checkPoint(point: DxfPoint) {
  if (point?.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
    throw new RangeError('A DXF point requires two finite coordinates.')
}

function equal([x, y]: DxfPoint, [u, v]: DxfPoint) {
  return x === u && y === v
}

function vertices(points: readonly DxfPoint[], closed: boolean) {
  const result: DxfPoint[] = []
  for (const point of points) {
    checkPoint(point)
    if (!result.length || !equal(result[result.length - 1], point)) result.push(point)
  }
  if (closed && result.length && equal(result[0], result[result.length - 1])) result.pop()
  if (result.length < (closed ? 3 : 2)) throw new RangeError('Too few vertices for a DXF polyline.')
  if (closed) {
    const [[x, y], [u, v]] = result
    if (!result.some(([a, b]) => (u - x) * (b - y) !== (v - y) * (a - x)))
      throw new RangeError('A closed DXF polyline needs three non-collinear vertices.')
  }
  return result
}

/**
 * ASCII DXF (AutoCAD 2000) with metre insertion units, layered LWPOLYLINEs
 * and CIRCLEs. Layers use 1–255 ASCII letters, digits, underscores or hyphens
 * and are written in uppercase. Each ring is an independent outline.
 */
export function toDxf(entities: Iterable<DxfEntity>, { comments = [] }: DxfOptions = {}): string {
  let nextHandle = 1
  const handle = () => (nextHandle++).toString(16).toUpperCase()
  const spaces = [
    { name: '*Model_Space', id: handle() },
    { name: '*Paper_Space', id: handle() },
  ]
  const layers = new Set(['0'])
  let xmin = Infinity,
    ymin = Infinity,
    xmax = -Infinity,
    ymax = -Infinity
  function include(x: number, y: number) {
    xmin = Math.min(xmin, x)
    ymin = Math.min(ymin, y)
    xmax = Math.max(xmax, x)
    ymax = Math.max(ymax, y)
  }

  // Gather layers and extents while consuming a possibly single-use iterable.
  const drawing: (string | number)[] = []
  for (const entity of entities) {
    if (typeof entity.layer !== 'string' || !/^[a-zA-Z0-9_-]{1,255}$/.test(entity.layer))
      throw new RangeError('Invalid DXF layer name.')
    const layer = entity.layer.toUpperCase()
    layers.add(layer)
    const circle = 'center' in entity
    drawing.push(0, circle ? 'CIRCLE' : 'LWPOLYLINE', 5, handle(), 330, spaces[0].id, 100, 'AcDbEntity', 8, layer)
    if (circle) {
      checkPoint(entity.center)
      const [x, y] = entity.center
      const r = entity.radius
      if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(Math.max(Math.abs(x), Math.abs(y)) + r))
        throw new RangeError('A DXF circle needs a positive radius and finite bounds.')
      include(x - r, y - r)
      include(x + r, y + r)
      drawing.push(100, 'AcDbCircle', 10, x, 20, y, 30, 0, 40, r)
    } else {
      const points = vertices(entity.points, !!entity.closed)
      drawing.push(100, 'AcDbPolyline', 90, points.length, 70, entity.closed ? 1 : 0)
      for (const [x, y] of points) {
        include(x, y)
        drawing.push(10, x, 20, y)
      }
    }
  }
  if (!drawing.length) throw new RangeError('A DXF drawing requires at least one entity.')

  // Symbol records own the model and paper space blocks. Each entity belongs
  // to the model space block record, regardless of its display layer.
  const tables: (string | number)[] = []
  function table(name: string, count: number) {
    const id = handle()
    tables.push(0, 'TABLE', 2, name, 5, id, 330, 0, 100, 'AcDbSymbolTable', 70, count)
    return (subclass: string, key: string, record = handle()) =>
      tables.push(0, name, 5, record, 330, id, 100, 'AcDbSymbolTableRecord', 100, subclass, 2, key)
  }
  const lineType = table('LTYPE', 1)
  lineType('AcDbLinetypeTableRecord', 'Continuous')
  tables.push(70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0, 0, 'ENDTAB')
  const layerRecord = table('LAYER', layers.size)
  for (const name of layers) {
    layerRecord('AcDbLayerTableRecord', name)
    tables.push(70, 0, 62, 7, 6, 'Continuous')
  }
  tables.push(0, 'ENDTAB')
  const blockRecord = table('BLOCK_RECORD', spaces.length)
  for (const { id, name } of spaces) blockRecord('AcDbBlockTableRecord', name, id)
  tables.push(0, 'ENDTAB')

  const blocks: (string | number)[] = []
  for (const { name, id } of spaces) {
    blocks.push(0, 'BLOCK', 5, handle(), 330, id, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin')
    blocks.push(2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, '')
    blocks.push(0, 'ENDBLK', 5, handle(), 330, id, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd')
  }
  const header: (string | number)[] = [9, '$ACADVER', 1, 'AC1015', 9, '$HANDSEED', 5, handle()]
  header.push(9, '$INSUNITS', 70, 6, 9, '$MEASUREMENT', 70, 1)
  header.push(9, '$EXTMIN', 10, xmin, 20, ymin, 30, 0, 9, '$EXTMAX', 10, xmax, 20, ymax, 30, 0)
  for (const text of comments) header.push(999, text.replace(/[^ -~]/g, ' ').slice(0, 255))
  const section = (name: string, tags: (string | number)[]) =>
    ['0', 'SECTION', '2', name, tags.join('\r\n'), '0', 'ENDSEC'].join('\r\n')
  return [
    section('HEADER', header),
    section('TABLES', tables),
    section('BLOCKS', blocks),
    section('ENTITIES', drawing),
    '0',
    'EOF',
    '',
  ].join('\r\n')
}
