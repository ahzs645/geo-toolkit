/**
 * What a raster's values are called and drawn with: the colour map inside a TIFF, the attribute table and colour table
 * GDAL and ArcGIS keep beside it (`.aux.xml`), and the value table of ArcGIS (`.vat.dbf`). DOM- and network-free.
 */
export type RasterValue = { value: number; count?: number; color?: string; names: Record<string, string> }
/** `fields` are the columns of text, in the table's order. */
export type RasterValueTable = { fields: string[]; rows: RasterValue[] }

const hex = (channels: readonly number[]) =>
  '#' +
  channels
    .map((c) =>
      Math.max(0, Math.min(255, Math.round(c)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')

/** The colours of a palette TIFF: its ColorMap tag has every red, then every green, then every blue, of 16 bits. */
export function tiffColorMap(map: ArrayLike<number>): string[] {
  const count = Math.floor(map.length / 3)
  // Some writers fill 8 of the 16 bits.
  let most = 0
  for (let i = 0; i < map.length; i++) most = Math.max(most, map[i])
  const scale = most > 255 ? 257 : 1
  return Array.from({ length: count }, (_, i) =>
    hex([map[i] / scale, map[i + count] / scale, map[i + 2 * count] / scale]),
  )
}

/** Rows of a table whose columns are told apart by what they are called, or by what `uses` says they are for. */
export function rasterValueTable(
  columns: string[],
  rows: (string | number | null)[][],
  uses: (string | undefined)[] = [],
): RasterValueTable | null {
  const find = (use: string, pattern: RegExp) => {
    const known = uses.indexOf(use)
    return known >= 0 ? known : columns.findIndex((name) => pattern.test(name))
  }
  const value = find('value', /^value$/i)
  if (value < 0) return null
  const count = find('count', /^(count|histogram)$/i)
  const colors = [find('red', /^red$/i), find('green', /^green$/i), find('blue', /^blue$/i)]
  const colored = colors.every((at) => at >= 0)
  const channels = rows.map((row) => colors.map((at) => (row[at] === null || row[at] === '' ? NaN : Number(row[at]))))
  // Channels are 0 to 255, or shares of 1 with decimals.
  const shares = colored && channels.flat().every((c) => !(c > 1)) && channels.flat().some((c) => c % 1 !== 0)
  const taken = new Set([value, count, ...(colored ? colors : [])])
  const text = columns
    .map((_, at) => at)
    .filter(
      (at) =>
        !taken.has(at) && (uses[at] === 'name' || rows.some((row) => typeof row[at] === 'string' && row[at] !== '')),
    )
  return {
    fields: text.map((at) => columns[at]),
    rows: rows.flatMap((row, i) => {
      const number = Number(row[value])
      if (row[value] === null || row[value] === '' || !Number.isFinite(number)) return []
      return [{
        value: number,
        ...(count >= 0 && Number.isFinite(Number(row[count])) ? { count: Number(row[count]) } : {}),
        ...(colored && channels[i].every(Number.isFinite) ? { color: hex(channels[i].map((c) => (shares ? c * 255 : c))) } : {}),
        names: Object.fromEntries(text.map((at) => [columns[at], String(row[at] ?? '')])),
      }]
    }),
  } // prettier-ignore
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
const unescaped = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, base16, base10, name) =>
    base16
      ? String.fromCodePoint(parseInt(base16, 16))
      : base10
        ? String.fromCodePoint(Number(base10))
        : (ENTITIES[name] ?? all),
  )
const inside = (text: string, tag: string) =>
  [...text.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'g'))].map((m) => m[1] ?? '')
const USES: Record<string, string> = { 1: 'count', 2: 'name', 5: 'value', 6: 'red', 7: 'green', 8: 'blue' }

/** What a `.aux.xml` calls the bands, from the first on; undefined for one it does not name. */
export function auxiliaryBands(xml: string): (string | undefined)[] {
  const names: (string | undefined)[] = []
  for (const [, at, band] of xml.matchAll(/<PAMRasterBand\s[^>]*?band="(\d+)"[^>]*>([\s\S]*?)<\/PAMRasterBand>/g)) {
    const name = unescaped(inside(band, 'Description')[0] ?? '').trim()
    if (name && Number(at) >= 1) names[Number(at) - 1] = name
  }
  return Array.from(names)
}
/** The first band's table in a `.aux.xml`: its attribute table, or its list of category names with its colours. */
export function auxiliaryValues(xml: string): RasterValueTable | null {
  const band = inside(xml, 'PAMRasterBand')[0] ?? xml
  const colors = [...(inside(band, 'ColorTable')[0] ?? '').matchAll(/<Entry\s([^>]*)>/g)].map(([, entry]) =>
    hex(['c1', 'c2', 'c3'].map((c) => Number(new RegExp(`\\b${c}="(\\d+)"`).exec(entry)?.[1] ?? 0))),
  )
  const table = inside(band, 'GDALRasterAttributeTable')[0]
  if (table) {
    const columns = inside(table, 'FieldDefn').map((column) => ({
      name: unescaped(inside(column, 'Name')[0] ?? ''),
      use: USES[inside(column, 'Usage')[0]?.trim()],
      text: inside(column, 'Type')[0]?.trim() === '2',
    }))
    const rows = inside(table, 'Row').map((row) =>
      inside(row, 'F').map((cell, i) =>
        columns[i]?.text ? unescaped(cell) : cell.trim() === '' ? null : Number(cell),
      ),
    )
    const found = rasterValueTable(columns.map((c) => c.name), rows, columns.map((c) => c.use)) // prettier-ignore
    if (found) {
      for (const row of found.rows) if (!row.color && colors[row.value]) row.color = colors[row.value]
      return found
    }
  }
  const names = inside(inside(band, 'CategoryNames')[0] ?? '', 'Category').map(unescaped)
  if (!names.length) return null
  return {
    fields: ['Category'],
    rows: names.flatMap((name, value) =>
      name ? [{ value, ...(colors[value] ? { color: colors[value] } : {}), names: { Category: name } }] : [],
    ),
  }
}

/** The table ArcGIS keeps in a `.vat.dbf`. */
export function dbfValues(bytes: Uint8Array): RasterValueTable | null {
  if (bytes.length < 33) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const [count, start, width] = [view.getUint32(4, true), view.getUint16(8, true), view.getUint16(10, true)]
  const read = (from: number, to: number) => {
    const part = bytes.subarray(from, to)
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(part)
    } catch {
      return new TextDecoder('windows-1252').decode(part)
    }
  }
  const columns: { name: string; type: string; at: number; size: number }[] = []
  for (let field = 32, at = 1; field + 32 <= start && bytes[field] !== 0x0d; field += 32) {
    const size = bytes[field + 16]
    columns.push({
      name: read(field, field + 11).split('\0')[0],
      type: String.fromCharCode(bytes[field + 11]),
      at,
      size,
    })
    at += size
  }
  const rows: (string | number | null)[][] = []
  for (let i = 0; i < count && start + (i + 1) * width <= bytes.length; i++) {
    const from = start + i * width
    if (bytes[from] === 0x2a) continue
    rows.push(
      columns.map(({ type, at, size }) => {
        const text = read(from + at, from + at + size)
          .replace(/\0/g, '')
          .trim()
        return type === 'N' || type === 'F' ? (text === '' ? null : Number(text)) : text
      }),
    )
  }
  return rasterValueTable(columns.map((c) => c.name), rows) // prettier-ignore
}
