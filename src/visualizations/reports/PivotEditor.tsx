import { useRef, useState, type DragEvent } from 'react'
import { ChevronUp, GripVertical, Plus, X } from 'lucide-react'
import { Button } from '../../ui/button.js'
import { CheckboxField, FORM_INPUT_CLASS, SelectField } from '../../ui/form-field.js'
import { cn } from '../../utils.js'
import {
  allowedAggregations,
  pivotAggregations,
  validatePivotSpec,
  type PivotAggregation,
  type PivotSpec,
} from './pivot.js'
import { canPlace, isNested, placeField, type PivotTarget } from './pivotEdit.js'
import type { ReportField } from './types.js'

export type PivotEditorProps = {
  fields: readonly ReportField[]
  value: PivotSpec
  onChange: (next: PivotSpec) => void
}

const selectClass = cn(FORM_INPUT_CLASS, 'h-8 py-1 text-xs md:text-xs touch:min-h-10')
const grid = 'grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr))]'

/** The host supplies the filtered records separately so the same editor works for multiple data engines. */
export function PivotEditor({ fields, value, onChange }: PivotEditorProps) {
  const dragging = useRef<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [over, setOver] = useState<PivotTarget | null>(null)
  const catalog = new Map(fields.map((field) => [field.key, field]))
  const active = selected == null ? undefined : catalog.get(selected)
  try {
    validatePivotSpec(fields, value)
  } catch (error) {
    return (
      <div className="space-y-2 text-xs">
        <p role="alert">{error instanceof Error ? error.message : 'Check the pivot fields.'}</p>
        {fields.length > 0 && fields.length === catalog.size && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onChange({ rows: [], columns: [], measure: fields[0].key, aggregation: 'count' })}
          >
            Reset pivot fields
          </Button>
        )}
      </div>
    )
  }

  function commit(next: PivotSpec) {
    setSelected(null)
    setOver(null)
    onChange(next)
  }

  function drag(key: string) {
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        dragging.current = key
        event.dataTransfer.setData('application/x-geotoolkit-report-field', key)
        event.dataTransfer.effectAllowed = 'move'
      },
      onDragEnd() {
        dragging.current = null
        setOver(null)
      },
    }
  }

  // The instance-local ref prevents drops from another editor or a different window.
  function drop(target: PivotTarget, index?: number) {
    return {
      onDragOver(event: DragEvent) {
        const key = dragging.current
        if (key === null || !canPlace(value, target, key)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOver(target)
      },
      onDragLeave(event: DragEvent) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(null)
      },
      onDrop(event: DragEvent) {
        const key = dragging.current
        const field = key == null ? undefined : catalog.get(key)
        if (!field) return
        event.preventDefault()
        event.stopPropagation()
        dragging.current = null
        commit(placeField(value, field, target, index))
      },
    }
  }

  function axis(target: 'rows' | 'columns') {
    const title = target === 'rows' ? 'Rows' : 'Columns'
    return (
      <div
        role="group"
        aria-label={title}
        {...drop(target)}
        className={cn('min-w-0 rounded-md border border-dashed p-1.5', over === target && 'border-primary bg-accent')}
      >
        <div className="mb-1 flex min-h-6 items-center justify-between gap-1">
          <span className="pl-1 font-medium">{title}</span>
          {active && (
            <Button
              type="button"
              size="2xs"
              variant="secondary"
              aria-label={`Add to ${title.toLowerCase()} · ${active.label}`}
              disabled={!canPlace(value, target, active.key)}
              className="gap-1 px-1.5 touch:min-h-10"
              onClick={() => commit(placeField(value, active, target))}
            >
              <Plus aria-hidden="true" />
              Add
            </Button>
          )}
        </div>
        {value[target].length === 0 && <p className="px-1 py-1.5 text-muted-foreground">All records</p>}
        <div className="space-y-1">
          {value[target].map((key, index) => {
            const field = catalog.get(key)!
            return (
              <div
                key={key}
                {...drop(target, index)}
                className="flex min-w-0 items-center rounded border bg-card p-0.5"
              >
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-auto min-h-7 min-w-0 flex-1 cursor-grab justify-start gap-1 whitespace-normal px-0.5 py-1 text-left touch:min-h-10"
                  {...drag(key)}
                  title={field.label}
                  aria-pressed={selected === key}
                  onClick={() => setSelected(selected === key ? null : key)}
                >
                  <GripVertical aria-hidden="true" className="text-muted-foreground" />
                  <span className="min-w-0 break-words">{field.label}</span>
                </Button>
                {index > 0 && (
                  <Button
                    type="button"
                    size="icon-2xs"
                    variant="ghost"
                    className="shrink-0 touch:size-10"
                    title={`Move ${field.label} up`}
                    aria-label={`Move ${field.label} up`}
                    onClick={() => commit(placeField(value, field, target, index - 1))}
                  >
                    <ChevronUp aria-hidden="true" />
                  </Button>
                )}
                <Button
                  type="button"
                  size="icon-2xs"
                  variant="ghost"
                  className="shrink-0 touch:size-10"
                  title={`Remove ${field.label} from ${target}`}
                  aria-label={`Remove ${field.label} from ${target}`}
                  onClick={() => commit(placeField(value, field, 'remove'))}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const measure = catalog.get(value.measure)!
  const labelClassName = active ? 'flex min-h-6 items-center pr-14 touch:min-h-10' : undefined
  return (
    <div className="min-w-0 space-y-2 text-xs text-foreground">
      <p className="text-muted-foreground" role="status">
        {active
          ? `Place ${active.label} in rows, columns or values.`
          : 'Drag a field into a group or select it to place it.'}
      </p>
      <div role="group" aria-label="Available fields" className="flex max-h-28 flex-wrap gap-1 overflow-y-auto p-0.5">
        {fields.map((field) => (
          <Button
            type="button"
            size="xs"
            key={field.key}
            variant={field.key === selected ? 'default' : 'outline'}
            {...drag(field.key)}
            aria-pressed={field.key === selected}
            className="max-w-full cursor-grab gap-1 pl-1 font-normal touch:min-h-10"
            title={field.label}
            onClick={() => setSelected(selected === field.key ? null : field.key)}
          >
            <GripVertical aria-hidden="true" className="opacity-60" />
            <span className="truncate">{field.label}</span>
          </Button>
        ))}
      </div>
      <div className={grid}>
        {axis('rows')}
        {axis('columns')}
      </div>
      <div className={grid}>
        <div {...drop('measure')} className={cn('min-w-0 rounded-md', over === 'measure' && 'ring-1 ring-ring')}>
          <SelectField
            label="Values"
            labelClassName={labelClassName}
            className={selectClass}
            value={value.measure}
            onChange={(event) => commit(placeField(value, catalog.get(event.target.value)!, 'measure'))}
            hintAction={
              active && (
                <Button
                  size="2xs"
                  variant="secondary"
                  type="button"
                  aria-label={`Use ${active.label} as value`}
                  title={`Use ${active.label} as value`}
                  className="absolute right-0 top-0 gap-1 px-1.5 touch:min-h-10"
                  onClick={() => commit(placeField(value, active, 'measure'))}
                >
                  <Plus aria-hidden="true" />
                  Use
                </Button>
              )
            }
          >
            {fields.map((field) => (
              <option key={field.key} value={field.key}>
                {field.label}
              </option>
            ))}
          </SelectField>
        </div>
        <SelectField
          label="Statistic"
          labelClassName={labelClassName}
          value={value.aggregation}
          className={selectClass}
          onChange={(event) => {
            const aggregation = event.target.value as PivotAggregation
            commit({ ...value, aggregation, subtotals: aggregation !== 'single' && !!value.subtotals })
          }}
        >
          {allowedAggregations(measure).map((key) => (
            <option key={key} value={key}>
              {pivotAggregations[key]}
            </option>
          ))}
        </SelectField>
      </div>
      {isNested(value) && value.aggregation !== 'single' && (
        <CheckboxField
          label="Subtotals for nested groups"
          checked={!!value.subtotals}
          onCheckedChange={(subtotals) => commit({ ...value, subtotals })}
        />
      )}
    </div>
  )
}
