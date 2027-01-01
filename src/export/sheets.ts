import { scaleBarFor } from '../map/map-scale.js'
import { escapeHtml } from '../ui/escape-html.js'

/** Paper and drawing frames use physical millimetres, independent of the screen. */
export interface SheetSize {
  widthMm: number
  heightMm: number
}

const sizes = {
  A1: [594, 841],
  A2: [420, 594],
  A3: [297, 420],
  A4: [210, 297],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
  Tabloid: [279.4, 431.8],
} as const

export type PaperFormat = keyof typeof sizes

export function paperSizeMm(format: PaperFormat, orientation: 'landscape' | 'portrait'): SheetSize {
  if (!Object.prototype.hasOwnProperty.call(sizes, format) || !['portrait', 'landscape'].includes(orientation))
    throw new RangeError('Unknown paper format or orientation.')
  const [short, long] = sizes[format]
  return orientation === 'portrait' ? { widthMm: short, heightMm: long } : { widthMm: long, heightMm: short }
}

function positive(...dimensions: number[]) {
  if (!dimensions.every((d) => Number.isFinite(d) && d > 0))
    throw new RangeError('Sheet dimensions and scales must be positive and finite.')
}

/**
 * Centre a metre-based orthographic view in an available paper frame at 1:N.
 * Reserve margins and labels before passing the frame. An oversized drawing
 * keeps the requested scale and reports fits=false for the caller to handle.
 */
export function fitSheetDrawing(
  drawing: { widthM: number; heightM: number },
  frame: SheetSize,
  denominator: number,
  maxBarMm = 50,
) {
  positive(drawing.widthM, drawing.heightM, frame.widthMm, frame.heightMm, denominator, maxBarMm)
  const mmPerMetre = 1000 / denominator
  const widthMm = drawing.widthM * mmPerMetre
  const heightMm = drawing.heightM * mmPerMetre
  // A paper millimetre is the screen-independent drawing unit for this bar.
  const bar = scaleBarFor(denominator / 1000, maxBarMm)
  if (!bar) throw new RangeError('The scale bar cannot be represented.')
  positive(widthMm, heightMm, bar.pixels, bar.meters)
  return {
    widthMm,
    heightMm,
    mmPerMetre,
    leftMm: (frame.widthMm - widthMm) / 2,
    topMm: (frame.heightMm - heightMm) / 2,
    fits: widthMm <= frame.widthMm + 1e-9 && heightMm <= frame.heightMm + 1e-9,
    scaleBar: { widthMm: bar.pixels, metres: bar.meters, label: bar.label },
  }
}

/**
 * A script-free standalone print document. Supply complete SVG pages with
 * viewBoxes matching the paper aspect. SVGs are isolated image documents so
 * labels and embedded markup cannot become elements of the surrounding HTML.
 * The screen preview adapts to width. Printing requests actual paper size.
 */
export function printSheetHtml(title: string, paper: SheetSize, pages: readonly string[]): string {
  const { widthMm, heightMm } = paper
  positive(widthMm, heightMm)
  if (!pages.length) throw new RangeError('Provide at least one SVG page.')
  const images = Array.from(pages, (svg, index) => {
    if (typeof svg !== 'string' || !svg.trim()) throw new RangeError('Expected an SVG page.')
    return `<img alt="Sheet ${index + 1}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">`
  })
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escapeHtml(title)}</title><style>
@page{size:${widthMm}mm ${heightMm}mm;margin:0}
body{margin:0;font:14px system-ui,sans-serif}
img{display:block;width:${widthMm}mm;height:${heightMm}mm;object-fit:contain;break-inside:avoid;print-color-adjust:exact}
img+img{break-before:page}
@media screen{body{background:#e5e7eb;padding:12px}p{text-align:center}img{max-width:100%;height:auto;margin:12px auto;background:white}}
@media print{p{display:none}}</style></head><body>
<p>Print at 100% on ${widthMm} × ${heightMm} mm paper. Turn off page fitting, margins, headers and footers.</p>
${images.join('\n')}</body></html>`
}
