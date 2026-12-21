import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Button } from '../../ui/button.js'
import { compileReportQuery, queryLimit, queryTokens, ReportQueryError } from './query.js'
import { queryCompletions, queryTokenColor, type Completion } from './querySuggestions.js'
import type { ReportField } from './types.js'

export type QueryEditorProps = {
  fields: readonly ReportField[]
  value: string
  onChange: (source: string) => void
  label?: string
}

type Menu = { source: string; caret: number; end: number; manual: boolean; index: number }

const editorStyle = 'm-0 block w-full whitespace-pre-wrap break-words border-0 p-2 [font:inherit] [tab-size:2]'

/** Keep selection, IME and undo on a real textarea. Highlighting mirrors its text and scrolling. */
export function QueryEditor({ fields, value, onChange, label = 'Filter expression' }: QueryEditorProps) {
  const id = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const afterInsert = useRef<number | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const tokens = useMemo(() => queryTokens(value), [value])
  const problem = useMemo(() => {
    try {
      compileReportQuery(value, fields)
      return null
    } catch (e) {
      if (e instanceof ReportQueryError) return e
      throw e
    }
  }, [value, fields])

  const items = menu?.source === value ? queryCompletions(value, fields, menu.caret, menu.end, menu.manual, tokens) : []
  const active = menu && items.length ? Math.min(menu.index, items.length - 1) : -1
  const open = active >= 0
  // Let a partial word complete before reporting it as an unknown field.
  const error = open && problem?.offset === items[active].start ? null : problem
  useEffect(() => {
    const node = input.current
    const view = node?.ownerDocument.defaultView
    if (!open || !view) return
    // A dialog can handle Escape during document capture. Dismiss just this list first.
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== node || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setMenu(null)
    }
    view.addEventListener('keydown', dismiss, true)
    return () => view.removeEventListener('keydown', dismiss, true)
  }, [open])
  useEffect(() => {
    const ul = list.current
    const item = ul?.children[active] as HTMLElement | undefined
    if (!ul || !item) return
    if (item.offsetTop < ul.scrollTop) ul.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = item.offsetTop + item.offsetHeight - ul.clientHeight
  }, [active, value])

  const syncScroll = () => {
    if (input.current && mirror.current) mirror.current.scrollTop = input.current.scrollTop
  }
  useLayoutEffect(() => {
    if (afterInsert.current !== null) {
      input.current?.setSelectionRange(afterInsert.current, afterInsert.current)
      afterInsert.current = null
    }
    syncScroll()
  }, [value, menu])
  const suggest = (node: HTMLTextAreaElement, manual: boolean) => {
    setMenu({ source: node.value, caret: node.selectionStart, end: node.selectionEnd, manual, index: 0 })
  }
  const pick = (item: Completion) => {
    const next = value.slice(0, item.start) + item.insert + value.slice(item.end)
    if (next.length > queryLimit) return
    afterInsert.current = item.start + item.insert.length - (item.back ?? 0)
    setMenu(null)
    input.current?.focus()
    onChange(next)
  }
  const keyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if ((e.ctrlKey || e.metaKey) && e.key === ' ') {
      e.preventDefault()
      suggest(e.currentTarget, true)
      return
    }
    if (!open || !menu) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setMenu({ ...menu, index: (active + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length })
    } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault()
      pick(items[active])
    } else if (['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) setMenu(null)
  }
  return (
    <div className="min-w-0 space-y-1 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label className="font-medium" htmlFor={id}>
          {label}
        </label>
        <Button
          type="button"
          size="2xs"
          className="touch:min-h-10"
          variant="ghost"
          aria-controls={open ? id + '-list' : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const node = input.current
            if (!node) return
            node.focus()
            if (open) setMenu(null)
            else suggest(node, true)
          }}
        >
          Insert <span className="text-muted-foreground">Ctrl+Space</span>
        </Button>
      </div>
      <div
        className={
          'relative rounded-md border bg-background font-mono text-base leading-6 focus-within:ring-1 focus-within:ring-ring md:text-sm md:leading-5 ' +
          (error ? 'border-danger' : 'border-input')
        }
      >
        <div
          ref={mirror}
          aria-hidden="true"
          className={editorStyle + ' pointer-events-none absolute inset-0 overflow-hidden forced-colors:invisible'}
        >
          {tokens.map((t) => (
            <span
              key={t.start}
              className={
                (queryTokenColor(t, value) ?? '') +
                (error?.offset === t.start ? ' underline decoration-danger decoration-wavy underline-offset-2' : '')
              }
            >
              {t.text}
            </span>
          ))}
          {'\n'}
        </div>
        <textarea
          ref={input}
          id={id}
          rows={2}
          maxLength={queryLimit}
          value={value}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          aria-autocomplete="list"
          aria-controls={open ? id + '-list' : undefined}
          aria-activedescendant={open ? id + '-item-' + active : undefined}
          aria-invalid={!!error}
          aria-describedby={id + '-hint' + (error ? ' ' + id + '-error' : '')}
          className={
            editorStyle +
            ' relative min-h-14 resize-y bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground [scrollbar-width:none] forced-colors:text-foreground'
          }
          placeholder="All rows · type a field or use Insert"
          onScroll={syncScroll}
          onClick={() => setMenu(null)}
          onBlur={() => setMenu(null)}
          onChange={(e) => {
            onChange(e.currentTarget.value)
            if ((e.nativeEvent as InputEvent).isComposing) setMenu(null)
            else suggest(e.currentTarget, false)
          }}
          onKeyDown={keyDown}
        />
      </div>
      <span className="sr-only" id={id + '-hint'}>
        Ctrl+Space opens suggestions. Use arrow keys and Enter or Tab to insert. Escape dismisses. Quote text values and
        join comparisons with AND or OR.
      </span>
      {open && (
        <ul
          ref={list}
          id={id + '-list'}
          role="listbox"
          aria-label="Query suggestions"
          className="relative m-0 max-h-40 list-none overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-sm"
        >
          {items.map((item, i) => (
            <li
              id={id + '-item-' + i}
              role="option"
              aria-selected={active === i}
              key={i}
              className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-2 rounded-sm px-2 py-1.5 hover:bg-muted aria-selected:bg-selected touch:min-h-10"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(item)}
            >
              <span className="min-w-0 break-all font-mono">{item.label}</span>
              <span className="min-w-0 break-words text-2xs text-muted-foreground">{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <div id={id + '-error'} className="break-words text-2xs text-danger" aria-live="polite">
          {error.message}
        </div>
      )}
    </div>
  )
}
