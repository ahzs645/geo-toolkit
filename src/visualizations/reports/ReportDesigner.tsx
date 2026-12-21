import { useMemo, useState, type ReactNode } from 'react'
import { Bookmark, ListFilter, PanelsTopLeft, TableProperties } from 'lucide-react'
import { Button } from '../../ui/button.js'
import { FormField, SelectField, FORM_INPUT_CLASS } from '../../ui/form-field.js'
import { cn } from '../../utils.js'
import { ReportQueryError } from './query.js'
import { QueryEditor } from './QueryEditor.js'
import { PivotEditor } from './PivotEditor.js'
import { ReportChart } from './ReportChart.js'
import { ReportTable, ReportRecords } from './ReportTable.js'
import { pivotAggregations, type PivotCell } from './pivot.js'
import {
  defaultReportRecipe,
  reportChartIssue,
  reportChartKinds,
  runReport,
  validateReportRecipe,
  type ReportRecipe,
  type ReportResult,
} from './report.js'
import type { ReportChartKind, ReportDataset, ReportRow } from './types.js'

export type ReportPreset = { name: string; recipe: ReportRecipe }
export type ReportDesignerProps = {
  datasets: readonly ReportDataset[]
  presets?: readonly ReportPreset[]
  onPresetsChange?: (presets: ReportPreset[]) => void
  onInspect?: (datasetId: string, row: ReportRow) => void
  canInspect?: (datasetId: string) => boolean
  renderActions?: (result: ReportResult, getPlot: () => SVGSVGElement | null) => ReactNode
}
const field = cn(FORM_INPUT_CLASS, 'h-8 py-1 text-xs md:text-xs')
const grid = 'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr))]'
const panels = [
  ['query', 'Filter', ListFilter],
  ['pivot', 'Pivot', TableProperties],
  ['layout', 'Layout', PanelsTopLeft],
  ['save', 'Presets', Bookmark],
] as const

function Layout({ recipe, change }: { recipe: ReportRecipe; change: (patch: Partial<ReportRecipe>) => void }) {
  return (
    <div className="space-y-2">
      <div className={grid}>
        <SelectField
          className={field}
          label="Chart"
          value={recipe.chart}
          onChange={(e) => change({ chart: e.target.value as ReportChartKind })}
        >
          {Object.entries(reportChartKinds).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </SelectField>
        <SelectField
          className={field}
          label="Layout"
          disabled={recipe.chart === 'none'}
          value={recipe.layout}
          onChange={(e) => change({ layout: e.target.value as ReportRecipe['layout'] })}
        >
          <option value="chart-first">Chart then table</option>
          <option value="table-first">Table then chart</option>
          <option value="chart-only">Chart only</option>
        </SelectField>
        <SelectField
          className={field}
          label="Decimal places"
          value={recipe.decimals ?? ''}
          onChange={(e) => change({ decimals: e.target.value === '' ? undefined : Number(e.target.value) })}
        >
          <option value="">From field</option>
          {Array.from({ length: 9 }, (_, i) => (
            <option key={i}>{i}</option>
          ))}
        </SelectField>
      </div>
      <FormField label="Report note">
        <textarea
          className={cn(FORM_INPUT_CLASS, 'text-xs md:text-xs')}
          rows={2}
          maxLength={1000}
          value={recipe.note}
          onChange={(e) => change({ note: e.target.value })}
        />
      </FormField>
    </div>
  )
}

/** Recipes are owned by this workspace. Persistence, selection on the map and file formats are supplied by the host. */
export function ReportDesigner({
  datasets,
  presets = [],
  onPresetsChange,
  onInspect,
  canInspect,
  renderActions,
}: ReportDesignerProps) {
  const [draft, setDraft] = useState<ReportRecipe>()
  const [panel, setPanel] = useState<string>()
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [selection, setSelection] = useState<{ cell: PivotCell; label: string; dataset: ReportDataset }>()
  const [plot, setPlot] = useState<HTMLDivElement | null>(null)
  const dataset = datasets.find((d) => d.id === draft?.dataset) ?? datasets[0]
  const recipe = useMemo(
    () => dataset && (draft?.dataset === dataset.id ? draft : defaultReportRecipe(dataset)),
    [draft, dataset],
  )
  const { result, error, queryError } = useMemo(() => {
    try {
      return { result: dataset && runReport(dataset, recipe) }
    } catch (e) {
      return { queryError: e instanceof ReportQueryError, error: e instanceof Error ? e.message : 'Check this report.' }
    }
  }, [dataset, recipe])
  if (!dataset) return <p className="text-xs text-muted-foreground">No report tables available.</p>
  const change = (patch: Partial<ReportRecipe>) => {
    setSelection(undefined)
    setNotice('')
    setDraft({ ...recipe, ...patch })
  }
  function load(r: ReportRecipe, title = '') {
    const source = datasets.find((d) => d.id === r.dataset)
    if (!source) {
      setNotice('This table is unavailable in the current project.')
      return
    }
    try {
      validateReportRecipe(source, r)
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Check this preset.')
      return
    }
    setName(title)
    setDraft(r)
    setNotice('')
    setSelection(undefined)
    setPanel(undefined)
  }
  const saved = presets.find((p) => p.name === name.trim())
  const issue = result && reportChartIssue(result)
  const empty = !result?.rows.length
  const select = (cell: PivotCell, label: string) => setSelection({ cell, label, dataset })
  const table = result && <ReportTable result={result} onSelect={select} />
  const showTable = recipe.chart === 'none' || recipe.layout !== 'chart-only' || !!issue
  return (
    <div data-testid="report-designer" className="min-w-0 space-y-3 text-foreground">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <SelectField
          label="Data table"
          fieldClassName="min-w-0 flex-1 basis-44"
          className={field}
          value={dataset.id}
          onChange={(e) => load(defaultReportRecipe(datasets.find((d) => d.id === e.target.value)!))}
        >
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </SelectField>
        <div role="group" aria-label="Design report" className="flex flex-wrap gap-1">
          {panels.map(([id, label, Icon]) =>
            id === 'save' && !onPresetsChange ? null : (
              <Button
                type="button"
                key={id}
                variant={panel === id ? 'secondary' : 'outline'}
                size="field"
                aria-expanded={panel === id}
                className="gap-1.5 px-2"
                onClick={() => setPanel(panel === id ? undefined : id)}
              >
                <Icon aria-hidden="true" />
                {label}
                {id === 'query' && recipe.query.trim() ? ' •' : ''}
              </Button>
            ),
          )}
        </div>
      </div>
      {panel && (
        <div className="min-w-0 space-y-2 rounded-lg border bg-card p-2.5">
          {panel === 'query' && (
            <QueryEditor fields={dataset.fields} value={recipe.query} onChange={(query) => change({ query })} />
          )}
          {panel === 'pivot' && (
            <PivotEditor
              fields={dataset.fields}
              value={recipe.pivot}
              onChange={(pivot) =>
                change({ pivot, decimals: pivot.measure === recipe.pivot.measure ? recipe.decimals : undefined })
              }
            />
          )}
          {panel === 'layout' && <Layout recipe={recipe} change={change} />}
          {panel === 'save' && onPresetsChange && (
            <>
              <div className={grid}>
                <SelectField
                  label="Saved reports"
                  className={field}
                  value=""
                  onChange={(e) => {
                    const p = presets[Number(e.target.value)]
                    if (p) load(p.recipe, p.name)
                  }}
                >
                  <option value="" disabled>
                    {presets.length ? 'Apply a preset' : 'No saved reports'}
                  </option>
                  {presets.map((p, i) => (
                    <option key={p.name} value={i}>
                      {p.name}
                    </option>
                  ))}
                </SelectField>
                <FormField label="Preset name">
                  <input
                    className={field}
                    maxLength={80}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value)
                      setNotice('')
                    }}
                  />
                </FormField>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={!name.trim() || !!error || !!issue}
                  onClick={() => {
                    onPresetsChange([...presets.filter((p) => p !== saved), { name: name.trim(), recipe }])
                    setNotice('Saved the filter, pivot and layout. The preset uses the current records when opened.')
                  }}
                >
                  {saved ? 'Update preset' : 'Save preset'}
                </Button>
                {saved && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      onPresetsChange(presets.filter((p) => p !== saved))
                      setName('')
                      setNotice('Removed the preset.')
                    }}
                  >
                    Remove preset
                  </Button>
                )}
                {notice && (
                  <span role="status" className="text-xs">
                    {notice}
                  </span>
                )}
              </div>
            </>
          )}
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="xs" onClick={() => load(defaultReportRecipe(dataset))}>
              Reset report
            </Button>
            <Button type="button" variant="outline" size="xs" onClick={() => setPanel(undefined)}>
              Done
            </Button>
          </div>
        </div>
      )}
      {error && !(queryError && panel === 'query') ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        result && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h4 className="text-sm font-semibold">
                {result.measure.label}
                {result.measure.unit ? ' (' + result.measure.unit + ')' : ''} ·{' '}
                {pivotAggregations[recipe.pivot.aggregation]}
              </h4>
              <span className="text-xs tabular-nums text-muted-foreground" role="status">
                {result.rows.length.toLocaleString()} of {dataset.rows.length.toLocaleString()} records
              </span>
            </div>
            {recipe.query.trim() && panel !== 'query' && (
              <button
                type="button"
                className="block max-w-full truncate rounded-md bg-muted px-2 py-1 text-left font-mono text-xs"
                onClick={() => setPanel('query')}
              >
                {recipe.query}
              </button>
            )}
            {recipe.note && <p className="whitespace-pre-wrap break-words text-xs">{recipe.note}</p>}
            {empty ? (
              <p className="text-xs text-muted-foreground">No matching records. Check the data table or filter.</p>
            ) : (
              <>
                {!issue && renderActions?.(result, () => plot?.querySelector('svg') ?? null)}
                {selection && selection.dataset === dataset && (
                  <ReportRecords
                    key={JSON.stringify([selection.label, selection.cell.indices[0]])}
                    result={result}
                    cell={selection.cell}
                    label={selection.label}
                    onInspect={
                      onInspect && (!canInspect || canInspect(dataset.id))
                        ? (row) => onInspect(dataset.id, row)
                        : undefined
                    }
                    onClose={() => setSelection(undefined)}
                  />
                )}
                {showTable && recipe.layout === 'table-first' && table}
                {recipe.chart !== 'none' && (
                  <div ref={setPlot} className="min-w-0 rounded-lg border bg-card p-2">
                    <ReportChart result={result} onSelect={select} />
                    {!issue && recipe.chart === 'box' && (
                      <p className="text-xs text-muted-foreground">
                        Whiskers show the minimum and maximum. Boxes show the middle 50% of the original observations
                        and the median.
                      </p>
                    )}
                  </div>
                )}
                {showTable && recipe.layout !== 'table-first' && table}
              </>
            )}
          </>
        )
      )}
      {dataset.description && <p className="text-xs text-muted-foreground">{dataset.description}</p>}
    </div>
  )
}
