/*
 * Widths of Helvetica, in thousandths of the size, from its public AFM metrics. Arial and Liberation Sans have the
 * same ones, so text takes the same room on the screen, in an SVG and in a PDF, and is measured without a browser.
 */
const plain =
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
const heavy =
  '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'
const [plainWidths, heavyWidths] = [plain, heavy].map((list) => list.split(' ').map(Number))
export const FONT_FAMILY = 'Helvetica, Arial, "Liberation Sans", sans-serif'

export function textWidth(text: string, size: number, bold = false): number {
  const widths = bold ? heavyWidths : plainWidths
  let total = 0
  // An accent is as wide as its letter; what is left counts as a digit.
  for (const char of text.normalize('NFD')) {
    const code = char.charCodeAt(0)
    if (code >= 0x300 && code < 0x370) continue
    total += char === '—' || char === '…' ? 1000 : (widths[code - 32] ?? 556)
  }
  return (total * size) / 1000
}
/** Breaks a text at its line ends, and at spaces where a line would be wider than `width`. */
export function wrapText(text: string, width: number, size: number, bold = false): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.split(' ')) {
      const longer = line ? line + ' ' + word : word
      if (line && textWidth(longer, size, bold) > width) {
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
