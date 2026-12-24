/** Rows of an attribute table: their values and their order. */
export type Value = string | number | boolean | null | undefined | object
export type TableRow = { id: string; values: Record<string, Value> }
export const isEmpty = (value: Value): value is null | undefined => value === null || value === undefined

export type SortKey = { field: string; descending: boolean }
export function sortRows(rows: readonly TableRow[], keys: readonly SortKey[], caseSensitive = false): TableRow[] {
  if (!keys.length) return [...rows]
  const words = new Intl.Collator('en', { sensitivity: caseSensitive ? 'variant' : 'accent', caseFirst: 'upper' })
  return rows
    .map((row, at) => ({ row, at }))
    .sort((a, b) => {
      for (const { field, descending } of keys) {
        const [x, y] = [a.row.values[field], b.row.values[field]]
        // Empty values come first going up and last going down.
        const order =
          isEmpty(x) || isEmpty(y)
            ? Number(isEmpty(y)) - Number(isEmpty(x))
            : typeof x === 'number' && typeof y === 'number'
              ? x - y
              : words.compare(String(x), String(y))
        if (order) return descending ? -order : order
      }
      return a.at - b.at
    })
    .map(({ row }) => row)
}
