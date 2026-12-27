const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', hellip: '…', copy: '©', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' } // prettier-ignore
const decoded = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, name: string) => {
    if (name[0] !== '#') return entities[name] ?? entities[name.toLowerCase()] ?? all
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/** The words of what people write as HTML in items and pop-ups, with its paragraphs as lines. No markup is left. */
export const plainWords = (html: unknown): string =>
  typeof html !== 'string'
    ? ''
    : decoded(
        html
          .replace(/<!--[^]*?-->/g, '')
          .replace(/<(style|script)\b[^]*?<\/\1\s*>/gi, '')
          .replace(/\s+/g, ' ')
          .replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr|table|ul|ol)\s*>/gi, '\n')
          .replace(/<li\b[^>]*>/gi, '• ')
          .replace(/<\/t[dh]\s*>/gi, ' ')
          .replace(/<\/?[a-z][^>]*>/gi, ''),
      )
        .replace(/\u00a0/g, ' ')
        .split('\n')
        .map((line) => line.replace(/ +/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
