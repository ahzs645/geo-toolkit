import type { ReportField } from './types.js'
import { fieldReference, queryFunctions, queryKeywords, queryTokens, type QueryToken } from './query.js'

type Insertion = {
  label: string
  detail: string
  insert: string
  /** Positions the caret inside a function's parentheses. */
  back?: number
}
export type Completion = Insertion & { start: number; end: number }

const operations = [
  ['AND', 'Require both conditions'],
  ['OR', 'Require either condition'],
  ['NOT', 'Reverse a condition'],
  ['IS NULL', 'Find missing values'],
  ['IS NOT NULL', 'Find present values'],
  ['TRUE', 'Boolean value'],
  ['FALSE', 'Boolean value'],
]

const comparisons = [
  ['=', 'Equal to'],
  ['!=', 'Different from'],
  ['>', 'Greater than'],
  ['>=', 'At least'],
  ['<', 'Less than'],
  ['<=', 'At most'],
]

export function queryCompletions(
  source: string,
  fields: readonly ReportField[],
  caret: number,
  selectionEnd: number,
  manual: boolean,
  tokens = queryTokens(source),
): Completion[] {
  const token = tokens.find((t) => t.start < caret && t.start + t.text.length >= caret)
  const bracket = token?.text.startsWith('[')
  const word = token?.kind === 'word' || bracket
  const replace = token && word && caret === selectionEnd
  const start = replace ? token.start : caret
  const end = replace ? start + token.text.length : selectionEnd
  const prefix = source.slice(start, caret).toLowerCase()
  if (!manual && !prefix) return []
  const choices: Insertion[] = []
  for (const field of fields) {
    const key = fieldReference(field.key)
    const hint = [field.label !== field.key && field.label, field.type, field.unit].filter(Boolean).join(' · ')
    choices.push({ label: key, insert: key, detail: hint })
  }
  // Invoking Insert after a complete field offers a comparison without replacing the field.
  if (manual && caret === selectionEnd && token && end === caret) {
    const previous = token.kind === 'space' ? tokens[tokens.indexOf(token) - 1] : token
    const field = previous && fields.find((f) => fieldReference(f.key) === previous.text)
    if (field) {
      const operators = field.type === 'boolean' ? comparisons.slice(0, 2) : comparisons
      const gap = token.kind === 'space' ? '' : ' '
      return [...operators, ...operations.filter(([op]) => op.startsWith('IS '))].map(([label, detail]) => ({
        label,
        detail,
        insert: gap + label + ' ',
        start: caret,
        end: caret,
      }))
    }
  }
  if (!bracket || !replace) {
    for (const fn of queryFunctions) {
      const existing = source.slice(end).startsWith('(')
      choices.push({
        label: fn.name + '(' + fn.args.join(', ') + (fn.optionalLast ? '?' : '') + ')',
        detail: fn.hint,
        insert: existing ? fn.name : fn.name + '()',
        back: existing ? 0 : 1,
      })
    }
    for (const [label, detail] of operations) choices.push({ label, detail, insert: label + ' ' })
  }
  if (!manual && choices.some((c) => c.label.toLowerCase() === prefix)) return []
  const matches = choices.filter(
    (c) =>
      c.label.toLowerCase().startsWith(prefix) ||
      (!bracket && (c.label.toLowerCase().startsWith('[' + prefix) || c.detail.toLowerCase().startsWith(prefix))),
  )
  return (manual && !matches.length ? choices : matches).map((c) => ({ ...c, start, end }))
}

export function queryTokenColor(token: QueryToken, source: string) {
  switch (token.kind) {
    case 'field':
      return 'text-foreground'
    case 'word':
      if (queryKeywords.includes(token.text.toUpperCase())) return 'text-link'
      return /^\s*\(/.test(source.slice(token.start + token.text.length)) ? 'text-warning' : 'text-foreground'
    case 'number':
      return 'text-info'
    case 'string':
      return 'text-success'
    case 'symbol':
      return 'text-link'
    case 'comment':
      return 'text-muted-foreground'
    case 'error':
      return 'text-danger'
  }
}
