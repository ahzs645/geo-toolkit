import { useState } from 'react'
import { Button } from '../../ui/button.js'
import type { PivotCell } from './pivot.js'
import type { ReportResult } from './report.js'

const pageSize = 25
function Pager({ page, setPage, count }: { page: number; setPage: (n: number) => void; count: number }) {
  if (count <= pageSize) return null
  return (
    <div className="flex items-center justify-end gap-2 pt-1 text-xs">
      <span>
        {page * pageSize + 1}–{Math.min(count, (page + 1) * pageSize)} of {count}
      </span>
      <Button variant="outline" type="button" size="xs" disabled={!page} onClick={() => setPage(page - 1)}>
        Previous
      </Button>
      <Button
        variant="outline"
        type="button"
        size="xs"
        disabled={(page + 1) * pageSize >= count}
        onClick={() => setPage(page + 1)}
      >
        Next
      </Button>
    </div>
  )
}

export function ReportTable({
  result,
  onSelect,
}: {
  result: ReportResult
  onSelect?: (cell: PivotCell, label: string) => void
}) {
  const { pivot, format } = result
  const [offset, setPage] = useState(0)
  const page = Math.max(0, Math.min(offset, Math.ceil(pivot.rows.length / pageSize) - 1))
  return (
    <div className="min-w-0">
      <div className="max-h-80 overflow-auto rounded-md border">
        <table
          aria-label="Report summary"
          className="w-full border-separate border-spacing-0 text-right text-xs tabular-nums"
        >
          <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
            <tr>
              <th className="sticky left-0 bg-muted px-2 py-2 text-left font-medium">{result.rowHeading}</th>
              {pivot.columns.map((col, i) => (
                <th key={i} className="min-w-24 px-2 py-2 font-medium">
                  {result.columnHeading ? col.label : result.measure.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pivot.rows.slice(page * pageSize, (page + 1) * pageSize).map((row, i) => (
              <tr key={i} className={row.subtotal ? 'bg-muted font-bold' : 'hover:bg-muted/40'}>
                <th scope="row" className="sticky left-0 max-w-48 border-t bg-card px-2 py-1.5 text-left font-medium">
                  <span className="block truncate" title={row.label}>
                    {row.label}
                  </span>
                </th>
                {pivot.cells[page * pageSize + i].map((cell, j) => {
                  const label = row.label + ' · ' + pivot.columns[j].label
                  return (
                    <td key={j} className={pivot.columns[j].subtotal ? 'border-t bg-muted font-bold' : 'border-t'}>
                      {onSelect && cell.indices.length ? (
                        <button
                          type="button"
                          aria-label={label + ' · ' + format(cell.value) + ' · Show records'}
                          onClick={() => onSelect(cell, label)}
                          className="w-full whitespace-nowrap px-2 py-1.5 text-right hover:bg-accent hover:underline focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring"
                        >
                          {format(cell.value)}
                        </button>
                      ) : (
                        <span className="px-2">{format(cell.value)}</span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} count={pivot.rows.length} setPage={setPage} />
    </div>
  )
}

export function ReportRecords({
  result,
  cell,
  label,
  onInspect,
  onClose,
}: {
  result: ReportResult
  cell: PivotCell
  label: string
  onInspect?: (row: ReportResult['rows'][number]) => void
  onClose: () => void
}) {
  const [page, setPage] = useState(0)
  const { fields } = result.dataset
  return (
    <section aria-label="Source records" className="space-y-1.5 rounded-lg border bg-muted/40 p-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong className="break-words text-xs">
          {label} · {cell.indices.length} {cell.indices.length === 1 ? 'record' : 'records'}
        </strong>
        <Button type="button" size="xs" variant="outline" onClick={onClose}>
          Close records
        </Button>
      </div>
      <div className="max-h-64 overflow-auto">
        <table aria-label="Source records" className="w-full whitespace-nowrap text-left text-xs tabular-nums">
          <thead>
            <tr>
              {onInspect && <th aria-label="Actions" />}
              {fields.map((f) => (
                <th key={f.key} className="px-2 py-1">
                  {f.label}
                  {f.unit ? ' (' + f.unit + ')' : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cell.indices.slice(page * pageSize, (page + 1) * pageSize).map((i) => {
              const row = result.rows[i]
              return (
                <tr key={i}>
                  {onInspect && (
                    <td>
                      <Button type="button" size="2xs" variant="outline" onClick={() => onInspect(row)}>
                        Show on map
                      </Button>
                    </td>
                  )}
                  {fields.map((f) => (
                    <td key={f.key} className="border-t px-2 py-1.5">
                      {row[f.key] == null ? '—' : String(row[f.key])}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Pager page={page} count={cell.indices.length} setPage={setPage} />
    </section>
  )
}
