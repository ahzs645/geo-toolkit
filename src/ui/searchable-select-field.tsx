import { useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from './button.js'
import { DialogShell, type DialogShellProps } from './dialog-shell.js'
import { FormField } from './form-field.js'
import { SearchInput } from './map-panels.js'
import { ListState, ResultRow } from './result-list.js'
import { VirtualResultList } from './virtual-result-list.js'

export interface SearchableOption {
  id: string
  label: string
  detail?: string
}

export interface SearchableSelectFieldProps {
  label: string
  allLabel: string
  value: string | null
  /** Pass the options allowed by the current parent filters, in display order. */
  options: readonly SearchableOption[]
  onValueChange: (id: string | null) => void
  disabled?: boolean
  dialogOptions?: Pick<DialogShellProps, 'theme' | 'onOpenEffect' | 'portalContainer'>
}

/** A controlled, searchable single choice. Option updates never mutate a host filter. */
export function SearchableSelectField({
  label,
  allLabel,
  value,
  options,
  onValueChange,
  disabled,
  dialogOptions,
}: SearchableSelectFieldProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const results = useRef<HTMLDivElement>(null)
  if (disabled && open) setOpen(false)
  const current = options.find((item) => item.id === value)?.label ?? value ?? allLabel
  const query = search.trim().toLowerCase()
  const matches = useMemo(
    () =>
      query
        ? options.filter((item) => [item.id, item.label, item.detail].join(' ').toLowerCase().includes(query))
        : options,
    [options, query],
  )
  function pick(id: string | null) {
    if (disabled) return
    onValueChange(id)
    setOpen(false)
  }
  return (
    <FormField label={label} group>
      <DialogShell
        {...dialogOptions}
        size="md"
        title={label}
        open={open}
        onOpenChange={(next) => {
          if (next) setSearch('')
          setOpen(next)
        }}
        trigger={
          <Button
            type="button"
            disabled={disabled}
            variant="outline"
            size="field"
            className="w-full justify-between gap-1 px-2 font-normal text-foreground"
            aria-label={label + ', ' + current}
          >
            <span className="truncate">{current}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        }
        bodyClassName="p-0 workspace-sm:p-0"
        toolbar={
          <SearchInput
            aria-label={'Search ' + label}
            placeholder={'Search ' + options.length + ' options…'}
            icon
            autoFocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !matches.length) return
              if (event.key === 'Enter') {
                event.preventDefault()
                pick(matches[0].id)
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                results.current?.querySelector('button')?.focus()
              }
            }}
          />
        }
      >
        <ResultRow title={allLabel} selected={value == null} onClick={() => pick(null)} />
        <div
          key={query}
          ref={results}
          className="h-[min(48dvh,420px)] overflow-y-auto border-t"
          data-map-sidebar-scroll="true"
        >
          <ListState empty={!matches.length} emptyLabel="No matches.">
            <VirtualResultList
              revealKey={query ? null : value}
              items={matches}
              getKey={(item) => item.id}
              estimateSize={56}
              label={label}
            >
              {(item) => (
                <ResultRow
                  title={item.label}
                  subtitle={item.detail}
                  selected={value === item.id}
                  onClick={() => pick(item.id)}
                />
              )}
            </VirtualResultList>
          </ListState>
        </div>
      </DialogShell>
    </FormField>
  )
}
