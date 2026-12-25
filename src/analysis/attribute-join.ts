/** Tables joined by the values of a field, as ArcGIS's Add Join, Join Field and Validate Join do it. */
import { freeName } from './fields.js'

export type JoinRow = Readonly<Record<string, unknown>>
export type JoinSide = { rows: readonly JoinRow[]; field: string }
export type JoinOptions = {
  /** Keep input rows without a match; true unless set. */
  keepAll?: boolean
  /** One record for each match rather than the first match only. */
  many?: boolean
  /** Text matches whatever its capitals. ArcGIS does this when it joins one to first, and not one to many. */
  ignoreCase?: boolean
}
export type JoinMatch = {
  /** The records of the join in the input's order, by row number; `join` is null where nothing matched. */
  records: { input: number; join: number | null }[]
  /** Input rows with a match. */
  matched: number
  /** Whether some input row matches several rows of the join table. */
  oneToMany: boolean
}

/** What rows are compared by: numbers by value whatever their type, text exactly. Null, and only null, matches nothing. */
function keyOf(value: unknown, ignoreCase: boolean): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'bigint') return `n${value}`
  return 's' + (ignoreCase ? String(value).toLowerCase() : String(value))
}

export function matchTables(
  input: JoinSide,
  join: JoinSide,
  { keepAll = true, many = false, ignoreCase = !many }: JoinOptions = {},
): JoinMatch {
  const rows = new Map<string, number[]>()
  join.rows.forEach((row, i) => {
    const key = keyOf(row[join.field], ignoreCase)
    if (key === null) return
    const list = rows.get(key)
    if (list) list.push(i)
    else rows.set(key, [i])
  })
  const records: JoinMatch['records'] = []
  let matched = 0
  let oneToMany = false
  input.rows.forEach((row, i) => {
    const key = keyOf(row[input.field], ignoreCase)
    const found = key === null ? undefined : rows.get(key)
    if (!found) {
      if (keepAll) records.push({ input: i, join: null })
      return
    }
    matched++
    if (found.length > 1) oneToMany = true
    for (const at of many ? found : found.slice(0, 1)) records.push({ input: i, join: at })
  })
  return { records, matched, oneToMany }
}

/**
 * Join Field: the first matching row's values for each input row, under names that are free in the input
 * (`Name_1` where it has a `Name`). Text matches only with the same capitals.
 */
export function transferFields(
  input: JoinSide,
  join: JoinSide,
  fields: readonly string[],
  taken: readonly string[],
): { names: Record<string, string>; rows: Record<string, unknown>[]; matched: number } {
  const used = [...taken]
  const names: Record<string, string> = {}
  for (const field of fields) {
    names[field] = freeName(field, used)
    used.push(names[field])
  }
  const { records, matched } = matchTables(input, join, { ignoreCase: false })
  const rows = records.map(({ join: at }) =>
    Object.fromEntries(fields.map((f) => [names[f], at === null ? null : (join.rows[at][f] ?? null)])),
  )
  return { names, rows, matched }
}

const RESERVED =
  /^(add|all|alter|and|any|as|asc|between|by|case|check|column|create|date|default|delete|desc|distinct|drop|else|exists|float|for|from|grant|group|having|in|index|insert|integer|into|is|key|like|not|null|number|on|or|order|primary|public|row|select|set|size|start|table|then|to|union|unique|update|user|value|values|view|when|where|with)$/i

export type JoinReport = { messages: { text: string; warning?: boolean }[]; matched: number; records: number }
type Named = JoinSide & { name: string; indexed?: boolean; objectIds: boolean }
/** What Validate Join says about a join before it is made. */
export function validateJoin(input: Named, join: Named): JoinReport {
  const messages: JoinReport['messages'] = []
  const warn = (text: string) => messages.push({ text, warning: true })
  messages.push({ text: 'Checking for field name starting with an invalid character...' })
  for (const { name, field } of [input, join])
    if (!/^\p{L}/u.test(field)) warn(`The join field ${field} in the table ${name} starts with an invalid character.`)
  messages.push({ text: 'Checking for field name containing invalid characters...' })
  for (const { name, field } of [input, join])
    if (/[^\p{L}\p{N}_]/u.test(field)) warn(`The join field ${field} in the table ${name} has invalid characters.`)
  messages.push({ text: 'Checking for field name matching ANSI SQL reserved words...' })
  for (const { name, field } of [input, join])
    if (RESERVED.test(field)) warn(`The join field ${field} in the table ${name} is a reserved SQL keyword.`)
  messages.push({ text: 'Checking for indexed join fields...' })
  for (const { name, field, indexed } of [input, join])
    if (!indexed)
      warn(
        `The join field ${field} in the table ${name} is not indexed. To improve performance, we recommend that an index be created.`,
      )
  const both = input.objectIds && join.objectIds
  messages.push({ text: 'Checking for OIDs...' })
  if (!both) warn('Only a one-to-one join can be done because a unique object Id does not exist.')
  const { records, matched, oneToMany } = matchTables(input, join, { keepAll: false, many: both })
  messages.push({ text: 'Checking for join cardinality (1:1 or 1:m joins)...' })
  if (matched)
    messages.push({ text: `A one - to - ${both && oneToMany ? 'many' : 'one'} join has matched ${records.length} records.` }) // prettier-ignore
  else warn('The join does not match any records.')
  messages.push({
    text: `The input table has ${input.rows.length} and the join table has ${join.rows.length} records.`,
  })
  return { messages, matched, records: records.length }
}
