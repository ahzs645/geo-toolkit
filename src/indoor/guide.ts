/** A schematic in page points. Sheet coordinates are never navigation vertices. */
export type GuidePoint = readonly [number, number]
export interface GuideEntry {
  id: string
  kind: 'building' | 'place' | 'theatre'
  code: string
  lines: readonly string[]
  point: GuidePoint
  row: GuidePoint
  dark?: boolean
}
type SymbolKind = 'lift' | 'entry' | 'payment' | 'food'
type PathRole = 'road' | 'leader' | 'inset' | 'block' | 'room' | 'link' | 'arrow' | 'direction'
export interface IndoorGuide {
  width: number
  height: number
  title: readonly string[]
  heading: GuidePoint
  eyebrow: string
  credit: string
  numberSize: number
  entries: readonly GuideEntry[]
  paths: readonly { role: PathRole; d: string; id?: string }[]
  captions: readonly {
    text: string
    point: GuidePoint
    angle?: number
    size: number
    tone: 'ink' | 'white' | 'gold' | 'road'
  }[]
  symbols: readonly { kind: SymbolKind; point: GuidePoint; size: number }[]
  legend: readonly { kind: SymbolKind; point: GuidePoint; text: string }[]
}
export interface GuideOptions {
  /** Omitting these options produces a standalone, printable vector sheet. */
  interactive?: boolean
  selected?: string
  /** Crop to the diagram and omit the printed lists. */
  frame?: readonly [number, number, number, number]
  /** Turn the diagram counterclockwise in a portrait frame, keeping its keys upright. */
  portrait?: boolean
}

const colors = {
  ink: '#262327',
  white: '#ffffff',
  gold: '#bb8300',
  road: '#666568',
  link: '#b9d0c7',
  block: '#39373a',
  room: '#8a8989',
  accent: '#005347',
  selected: '#00786c',
}
const styles = {
  road: 'fill="none" stroke="#797779" stroke-width=".35"',
  leader: 'fill="none" stroke="#383539" stroke-width=".6"',
  inset: 'fill="none" stroke="#635f62" stroke-width=".55"',
  block: `fill="${colors.block}"`,
  link: `fill="${colors.link}"`,
  room: `fill="${colors.room}"`,
  arrow: 'fill="#7da398"',
  direction: 'fill="none" stroke="#7da398" stroke-width=".7"',
}
function xml(value: string) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
function num(n: number) {
  if (!Number.isFinite(n)) throw new RangeError('Invalid guide coordinate')
  return Math.round(n * 1000) / 1000
}

function label(
  x: number,
  y: number,
  value: string,
  size: number,
  fill: string,
  weight = 400,
  anchor: 'start' | 'middle' | 'end' = 'start',
  angle = 0,
) {
  return `<text x="${num(x)}" y="${num(y)}" font-size="${num(size)}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}"${angle ? ` transform="rotate(${num(angle)} ${num(x)} ${num(y)})"` : ''}>${xml(value)}</text>`
}
function symbol(kind: SymbolKind, [x, y]: GuidePoint, size: number) {
  const square = '<rect x="-5" y="-5" width="10" height="10" rx=".7"/>'
  let icon
  switch (kind) {
    case 'lift':
      icon = '<circle r="5"/>' + label(0, 2.6, 'e', 9, colors.white, 900, 'middle')
      break
    case 'entry':
      icon = '<path d="M0 -5.2 1.6 -1.8 5.2 -1.4 2.6 1.1 3.2 4.9 0 3 -3.2 4.9 -2.6 1.1 -5.2 -1.4 -1.6 -1.8Z"/>'
      break
    case 'payment':
      icon = square + label(0, 3.3, 'P', 9, colors.white, 800, 'middle')
      break
    case 'food':
      icon =
        square +
        '<path fill="white" stroke="none" d="M-3 -4h.6v3h.6v-3h.6v3h.6v-3H0v3.5l-1 1V4h-1V.5l-1-1zM2.6-4H3v8H2V1H1Q1-3 2.6-4Z"/>'
      break
    default:
      throw new Error('Unknown guide symbol')
  }
  return `<g transform="translate(${num(x)} ${num(y)}) scale(${num(size / 10)})" fill="${colors.gold}" stroke="white" stroke-width=".44">${icon}</g>`
}

/** Draw a directory or site plan. Only static geometry, plain text and known paint roles are accepted. */
export function renderIndoorGuide(sheet: IndoorGuide, options: GuideOptions = {}) {
  const {
    width,
    height,
    entries,
    heading: [left, top],
  } = sheet
  const { selected, interactive, frame } = options
  const turn = !!frame && !!options.portrait
  const point = ([x, y]: GuidePoint): GuidePoint => (turn ? [y, width - x] : [x, y])
  const box =
    frame && turn ? [frame[1], width - frame[0] - frame[2], frame[3], frame[2]] : (frame ?? [0, 0, width, height])
  if (box[2] <= 0 || box[3] <= 0 || width <= 0 || height <= 0) throw new RangeError('Invalid guide dimensions')
  const index = new Map(entries.map((e) => [e.id, e]))
  if (index.size !== entries.length || entries.some((e) => !e.id || !e.lines.length))
    throw new Error('Invalid guide entry')
  function item(id: string, content: string, tab = false) {
    const entry = index.get(id)
    if (!entry) throw new Error('Unknown guide feature')
    if (!interactive) return content
    const title = xml(entry.code + ' · ' + entry.lines.join(' '))
    return `<g data-guide-id="${xml(id)}" cursor="pointer"${tab ? ` tabindex="0" role="button" aria-label="${title}" aria-pressed="${selected === id}"` : ''}><title>${title}</title>${content}</g>`
  }
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(box[2])}pt" height="${num(box[3])}pt" viewBox="${box.map(num).join(' ')}" font-family="Arial, Helvetica, sans-serif" stroke-linejoin="round">`,
    `<title>${xml(sheet.title.join(' '))}</title>`,
  ]
  // A second viewport clips paths outside the sheet even in a wider preview.
  out.push(
    `<svg x="${num(box[0])}" y="${num(box[1])}" width="${num(box[2])}" height="${num(box[3])}" viewBox="${box.map(num).join(' ')}" overflow="hidden">`,
  )
  if (turn) out.push(`<g transform="translate(0 ${num(width)}) rotate(-90)">`)
  out.push(`<rect width="${num(width)}" height="${num(height)}" fill="white"/>`)
  for (const { role, d, id } of sheet.paths) {
    if (!Object.hasOwnProperty.call(styles, role) || !/^[-0-9., MmLlHhVvCcSsQqTtAaZz]+$/.test(d))
      throw new Error('Invalid guide path')
    const paint = id && id === selected ? `fill="${role === 'link' ? '#80ccbb' : colors.selected}"` : styles[role]
    const path = `<path ${paint} d="${d}"/>`
    out.push(id ? item(id, path) : path)
  }
  out.push('<g pointer-events="none">')
  for (const c of sheet.captions) {
    if (!Object.hasOwnProperty.call(colors, c.tone)) throw new Error('Unknown guide caption')
    out.push(label(...c.point, c.text, c.size, colors[c.tone], 600, 'start', c.angle))
  }
  out.push('</g>')
  if (turn) out.push('</g>')
  out.push('<g pointer-events="none">')
  for (const s of sheet.symbols) out.push(symbol(s.kind, point(s.point), s.size))
  out.push('</g>')
  for (const e of entries) {
    const building = e.kind === 'building',
      chosen = e.id === selected
    const [x, y] = point(e.point)
    if (x < box[0] || y < box[1] || x > box[0] + box[2] || y > box[1] + box[3]) continue
    let marker = ''
    if (building) {
      marker = label(
        x,
        y + sheet.numberSize * 0.35,
        e.code,
        sheet.numberSize,
        e.dark ? colors.ink : colors.white,
        900,
        'middle',
      )
    } else {
      const dark = e.kind === 'theatre' || chosen
      marker = `<circle cx="${num(x)}" cy="${num(y)}" r="4.8" fill="${dark ? colors.accent : colors.white}" stroke="white" stroke-width=".8"/>`
      marker += label(x, y + 2, e.code, 5.6, dark ? colors.white : colors.ink, 700, 'middle')
    }
    out.push(item(e.id, marker, true))
  }
  if (selected && index.has(selected)) {
    const e = index.get(selected)!
    const r = e.kind === 'building' ? sheet.numberSize : 7
    const [x, y] = point(e.point)
    out.push(
      `<circle cx="${num(x)}" cy="${num(y)}" r="${num(r)}" fill="none" stroke="#efad16" stroke-width="2.4" pointer-events="none"/>`,
    )
  }
  if (!frame) {
    out.push(label(left, top - 29, sheet.eyebrow, 8.6, colors.accent, 700))
    sheet.title.forEach((line, i) => out.push(label(left, top + 23 * i, line, 26, colors.ink, 900)))
    for (const e of entries) {
      const [x, y] = e.row,
        building = e.kind === 'building',
        chosen = e.id === selected
      const ink = chosen ? colors.selected : colors.ink
      let text = label(x, y, e.code, building ? 10.6 : 8.1, ink, 800, 'middle')
      e.lines.forEach(
        (line, i) =>
          (text += label(
            x + (building ? 16 : 13),
            y + i * 12,
            line,
            building ? 8.4 : 8,
            chosen ? ink : building ? colors.road : colors.ink,
            building || chosen ? 700 : 400,
          )),
      )
      out.push(item(e.id, text))
    }
    for (const s of sheet.legend) {
      out.push(symbol(s.kind, s.point, 11), label(s.point[0] + 12, s.point[1] + 3, s.text, 8.8, colors.ink, 500))
    }
    out.push(label(width - 46, height - 36, sheet.credit, 8.5, colors.road, 600, 'end'))
  }
  return out.join('') + '</svg></svg>'
}
