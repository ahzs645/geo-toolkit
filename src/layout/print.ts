import { svgMark, type Mark, type Page } from './marks.js'

/**
 * How a page goes on paper of another size: at its own size, made to fit, or at its own size over as many sheets
 * as it takes.
 */
export type PrintTiling = 'actual' | 'fit' | 'tile'

/** Where the page lies on each sheet, in points, and how much it was scaled. */
export interface PrintSheets {
  scale: number
  columns: number
  rows: number
  sheets: { x: number; y: number }[]
}

/** Less than this share of a sheet is rounding between inches and millimetres, not another sheet. */
const spare = 0.002
export function printSheets(page: Page, paper: Page, tiling: PrintTiling = 'actual'): PrintSheets {
  const scale = tiling === 'fit' ? Math.min(paper.width / page.width, paper.height / page.height) : 1
  const [width, height] = [page.width * scale, page.height * scale]
  const across = tiling === 'tile' ? Math.max(1, Math.ceil(width / paper.width - spare)) : 1
  const down = tiling === 'tile' ? Math.max(1, Math.ceil(height / paper.height - spare)) : 1
  // In the middle of paper with room to spare, and from the top left corner of paper without.
  const left = Math.max(0, (paper.width - width) / 2)
  const top = Math.max(0, (paper.height - height) / 2)
  const sheets = Array.from({ length: across * down }, (_, i) => ({
    x: across > 1 ? 0 - (i % across) * paper.width : left,
    y: down > 1 ? 0 - Math.floor(i / across) * paper.height : top,
  }))
  return { scale, columns: across, rows: down, sheets }
}

const n = (value: number) => String(Math.round(value * 1000) / 1000)
const plain = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/**
 * A document that prints a page, given as the marks that `pageSvg` draws, on paper of its own size or another. The
 * paper's size and the lack of margins are in its style, which browsers follow for a PDF and offer for a printer.
 */
export function printHtml(
  page: Page,
  marks: readonly Mark[],
  { paper = page, tiling, title = '' }: { paper?: Page; tiling?: PrintTiling; title?: string } = {},
): string {
  const { sheets, scale } = printSheets(page, paper, tiling)
  const [width, height] = [n(paper.width), n(paper.height)]
  const place = ({ x, y }: { x: number; y: number }) => `translate(${n(x)} ${n(y)}) scale(${scale})`
  const parts = sheets.map(
    (at, i) =>
      `<svg class="sheet" viewBox="0 0 ${width} ${height}"><g transform="${place(at)}">` +
      `${i ? '<use href="#printed-page"/>' : `<g id="printed-page">${marks.map(svgMark).join('')}</g>`}</g></svg>`,
  )
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${plain(title)}</title><style>` +
    `@page{size:${width}pt ${height}pt;margin:0}html,body{margin:0;padding:0}` +
    // A sheet as tall as the paper can spill over by a rounding error, onto a blank one.
    `div{width:${width}pt;height:${n(paper.height - 0.5)}pt;overflow:hidden;break-inside:avoid}` +
    `div+div{break-before:page}` +
    `.sheet{display:block;width:${width}pt;height:${height}pt}` +
    `</style></head><body>${parts.map((part) => `<div>${part}</div>`).join('')}</body></html>`
  )
}

/** Opens the browser's print window for a document, from a hidden frame that leaves the page as it is. */
export async function printDocument(html: string): Promise<void> {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0'
  frame.setAttribute('aria-hidden', 'true')
  document.body.append(frame)
  const sheet = frame.contentDocument!
  sheet.open()
  sheet.write(html)
  sheet.close()
  frame.title = sheet.title
  await Promise.all([...sheet.images].map((image) => image.decode().catch(() => undefined)))
  const view = frame.contentWindow!
  view.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 1000))
  // What a browser calls the job, and a PDF of it, is the title of the page around the frame.
  const { title } = document
  if (sheet.title) document.title = sheet.title
  view.focus()
  view.print()
  document.title = title
}
