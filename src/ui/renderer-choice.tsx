import { useCallback, useState, type ReactNode } from 'react'
import { parsePreference, type RendererPreference } from '../rendererPreference.js'

export function useStoredEnginePreference<Id extends string>(
  storageKey: string,
  engines: readonly Id[],
): [RendererPreference<Id>, (value: RendererPreference<Id>) => void] {
  const [preference, setPreference] = useState<RendererPreference<Id>>(() => {
    try {
      return parsePreference(localStorage.getItem(storageKey), engines)
    } catch {
      return 'auto'
    }
  })
  const choose = useCallback(
    (value: RendererPreference<Id>) => {
      setPreference(value)
      try {
        localStorage.setItem(storageKey, value)
      } catch {
        /* Session only. */
      }
    },
    [storageKey],
  )
  return [parsePreference(preference, engines), choose]
}

export function RendererChoiceField<Id extends string>({
  label = 'Drawn by',
  ownLabel,
  engines,
  value,
  onChange,
  note,
  className,
  automaticLabel,
  renderField,
}: {
  label?: string
  ownLabel: string
  engines: readonly { id: Id; label: string }[]
  value: RendererPreference<Id>
  onChange: (value: RendererPreference<Id>) => void
  note?: string | null
  className?: string
  automaticLabel?: string
  renderField?: (props: {
    label: string
    value: string
    onValueChange: (next: string) => void
    children: ReactNode
    description?: string
    fieldClassName?: string
  }) => ReactNode
}) {
  const automatic = automaticLabel ?? 'Automatic: ' + [...engines.map((e) => e.label), ownLabel].join(', then ')
  const children = [
    <option key="auto" value="auto">
      {automatic}
    </option>,
    ...engines.map((engine) => (
      <option key={engine.id} value={engine.id}>
        {engine.label}
      </option>
    )),
    <option key="own" value="own">
      {ownLabel}
    </option>,
  ]
  const select = (next: string) =>
    onChange(
      parsePreference(
        next,
        engines.map((e) => e.id),
      ),
    )
  if (renderField)
    return (
      <>
        {renderField({
          label,
          value,
          onValueChange: select,
          children,
          description: note ?? undefined,
          fieldClassName: className,
        })}
      </>
    )
  return (
    <label className={className}>
      {label}
      <select value={value} onChange={(event) => select(event.currentTarget.value)}>
        {children}
      </select>
      {note && <span role="status">{note}</span>}
    </label>
  )
}
