/*
 * Widths of Helvetica, in thousandths of the size, from its public AFM metrics. Arial and Liberation Sans have the
 * same ones, so text takes the same room on the screen, in an SVG and in a PDF, and is measured without a browser.
 */
const plain =
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
const heavy =
  '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'
/* Those of Times, which Times New Roman and Liberation Serif share: upright, bold, italic, bold italic. */
const serif = [
  '250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541',
  '250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520',
  '250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541',
  '250 389 555 500 500 833 778 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832 667 667 667 722 667 667 722 778 389 500 667 611 889 722 722 611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500 333 500 500 444 500 444 333 500 556 278 278 500 278 778 556 500 500 500 389 389 278 556 444 667 500 444 389 348 220 348 570',
]
const widthsOf = (list: string) => list.split(' ').map(Number)
const [plainWidths, heavyWidths, ...serifWidths] = [plain, heavy, ...serif].map(widthsOf)
/** What a text is written with where nothing else is said. */
export const FONT_FAMILY = 'Helvetica, Arial, "Liberation Sans", sans-serif'

export interface LetterStyle {
  bold?: boolean
  italic?: boolean
  /** The name of a font family; Helvetica or its like when left out. */
  font?: string
}
/** The fonts that every PDF reader has, by the names they and those with the same widths go by. */
export type StandardFont = 'Helvetica' | 'Times' | 'Courier'
const standard: Record<string, StandardFont> = {
  helvetica: 'Helvetica', arial: 'Helvetica', 'liberation sans': 'Helvetica', arimo: 'Helvetica',
  times: 'Times', 'times new roman': 'Times', 'liberation serif': 'Times', tinos: 'Times',
  courier: 'Courier', 'courier new': 'Courier', 'liberation mono': 'Courier', cousine: 'Courier',
} // prettier-ignore
export const standardFont = (font?: string): StandardFont | null =>
  font ? (standard[font.trim().toLowerCase()] ?? null) : 'Helvetica'
const alike: Record<StandardFont, string> = {
  Helvetica: FONT_FAMILY,
  Times: '"Times New Roman", Times, "Liberation Serif", serif',
  Courier: '"Courier New", Courier, "Liberation Mono", monospace',
}
/** A `font-family` for a font's name, with those of the same widths after it. */
export function fontFamily(font?: string): string {
  const known = standardFont(font)
  const name = font && `"${font.replace(/["\\\n]/g, '')}"`
  return !name ? FONT_FAMILY : name + ', ' + (known ? alike[known] : 'sans-serif')
}
/** How wide a text is, or undefined where the host does not know the font either. */
export type TextMeasure = (text: string, size: number, style: LetterStyle) => number | undefined
let measure: TextMeasure | undefined
/**
 * Measures the text of fonts other than the three whose widths are here, such as with a canvas. Without it, or where it
 * gives nothing, they are taken for as wide as Helvetica.
 */
export function measureTextWith(host: TextMeasure | undefined) {
  measure = host
}

export function textWidth(text: string, size: number, style: boolean | LetterStyle = false): number {
  const { bold, italic, font } = typeof style === 'boolean' ? { bold: style } : (style as LetterStyle)
  const known = standardFont(font)
  const measured = known ? undefined : measure?.(text, size, { bold, italic, font })
  if (measured !== undefined) return measured
  const widths = known === 'Times' ? serifWidths[(italic ? 2 : 0) + (bold ? 1 : 0)] : bold ? heavyWidths : plainWidths
  const other = known === 'Times' ? 500 : 556
  let total = 0
  // An accent is as wide as its letter; what is left counts as a digit.
  for (const char of text.normalize('NFD')) {
    const code = char.charCodeAt(0)
    if (code >= 0x300 && code < 0x370) continue
    total += known === 'Courier' ? 600 : char === '—' || char === '…' ? 1000 : (widths[code - 32] ?? other)
  }
  return (total * size) / 1000
}
export type TextCase = 'normal' | 'upper' | 'lower' | 'small'
/** How large small capitals are, of the size of the text. */
const SMALL = 0.8
/** A text in upper or lower case, or in small capitals: those are parts of their own, with their share of the size. */
export function casedText(text: string, textCase: TextCase = 'normal'): { text: string; share: number }[] {
  if (textCase === 'upper') return [{ text: text.toLocaleUpperCase(), share: 1 }]
  if (textCase === 'lower') return [{ text: text.toLocaleLowerCase(), share: 1 }]
  if (textCase !== 'small') return [{ text, share: 1 }]
  return (text.match(/\p{Ll}+|[^\p{Ll}]+/gu) ?? ['']).map((part) =>
    /^\p{Ll}/u.test(part) ? { text: part.toLocaleUpperCase(), share: SMALL } : { text: part, share: 1 },
  )
}
/** Breaks a text at its line ends, and at spaces where a line would be wider than `width`. */
export function wrapText(text: string, width: number, size: number, style: boolean | LetterStyle = false): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.split(' ')) {
      const longer = line ? line + ' ' + word : word
      if (line && textWidth(longer, size, style) > width) {
        lines.push(line)
        line = word
      } else line = longer
    }
    return [...lines, line]
  })
}

const beyondLatin1 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'
/** The text in the Windows code page a PDF's built-in fonts take, or null for a letter they lack. */
export function winAnsi(text: string): number[] | null {
  const codes: number[] = []
  for (const char of text.normalize('NFC')) {
    const code = char.codePointAt(0)!
    const special = beyondLatin1.indexOf(char)
    if ((code >= 32 && code < 127) || (code >= 160 && code < 256)) codes.push(code)
    else if (special >= 0) codes.push(128 + special)
    else return null
  }
  return codes
}
