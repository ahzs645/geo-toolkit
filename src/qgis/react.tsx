import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronRight, Play, Plus, Square, Trash2, X } from 'lucide-react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { Button } from '../ui/button.js'
import { FileButton } from '../ui/file-button.js'
import { cn } from '../utils.js'
import { useWorkspace } from '../workspace/workspace-context.js'
import { fetchKnownPlugin, knownPlugins, type KnownPlugin } from './known-plugins.js'
import type { PluginFacts } from './plugin-zip.js'
import type { QgisPlaceName, QgisPlugins, QgisPluginsHost, SharedLayer } from './plugins.js'
import type { LayerRows } from './runtime.js'

export function useQgisPlugins(plugins: QgisPlugins) {
  return useSyncExternalStore(plugins.subscribe, plugins.getState, plugins.getState)
}

/**
 * Keeps plugins in step with a map and its layers. Use it beside the map, not in the panel: plugins stop when it goes.
 * `layers` are top first; build them with `useMemo`, since each new array is compared with what plugins have.
 */
export function useQgisProject(
  plugins: QgisPlugins,
  {
    map,
    layers,
    active = null,
    onSelect,
    onOpen,
  }: {
    map: MapLibreMap | null
    layers: readonly SharedLayer[]
    /** The chosen layer: its `id`, or its name. */
    active?: string | null
    onSelect?: QgisPluginsHost['selected']
    onOpen?: QgisPluginsHost['opened']
  },
) {
  const latest = useRef({ onSelect, onOpen })
  useLayoutEffect(() => {
    latest.current = { onSelect, onOpen }
  })
  useEffect(() => {
    if (!map) return
    return plugins.connect({
      map: () => map,
      selected: (layer, ids) => latest.current.onSelect?.(layer, ids),
      opened: (place) => latest.current.onOpen?.(place),
    })
  }, [plugins, map])
  useEffect(() => plugins.share(layers, active), [plugins, layers, active])
}

/** Shows one of the places plugins put their tools in. It stays as it was while nothing shows it. */
export function QgisPlace({
  plugins,
  name,
  label,
  className,
}: {
  plugins: QgisPlugins
  name: Exclude<QgisPlaceName, 'windows'>
  label?: string
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = plugins.places[name]
    box.current!.append(el)
    return () => el.remove()
  }, [plugins, name])
  return <div ref={box} className={className} role={label ? 'group' : undefined} aria-label={label} />
}

const states = { stopped: 'Not running', starting: 'Starting…', running: 'Running' }

function Facts({ facts, page }: { facts: Partial<PluginFacts>; page?: string }) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 transition-transform group-open:rotate-90" aria-hidden="true" />
        About
      </summary>
      <p className="m-0 mt-1">{facts.description}</p>
      <dl className="m-0 mt-1 grid grid-cols-[auto_1fr] gap-x-3">
        <dt>Version</dt>
        <dd className="m-0">{facts.version || 'Not given'}</dd>
        <dt>Author</dt>
        <dd className="m-0">{facts.author || 'Not given'}</dd>
        <dt>Licence</dt>
        <dd className="m-0">{facts.licence || 'Not given'}</dd>
      </dl>
      {page && (
        <a className="text-link hover:text-link-hover" href={page} target="_blank" rel="noreferrer">
          Its author’s page
        </a>
      )}
      {!!facts.compiled?.length && <p className="m-0">Cannot run in a browser: {facts.compiled.join(', ')}</p>}
    </details>
  )
}

export interface QgisPluginsPanelProps {
  plugins: QgisPlugins
  /** Plugins offered by name. Default: the ones tried with this package. */
  offered?: readonly KnownPlugin[]
  /** Takes a layer that a plugin made into the application, in longitude and latitude. Without it the button isn't shown. */
  onKeep?(layer: LayerRows): void | Promise<void>
  /** Which places to show here. Leave out the ones shown elsewhere with `QgisPlace`. */
  places?: readonly Exclude<QgisPlaceName, 'windows'>[]
  className?: string
  children?: ReactNode
}
const everything = ['bars', 'messages', 'right', 'bottom', 'status'] as const
const labels: Partial<Record<QgisPlaceName, string>> = { bars: 'Plugin tools', right: 'Plugin panels', bottom: 'More plugin panels' } // prettier-ignore

/** Loads, starts and stops plugins, and holds their tools and panels. */
export function QgisPluginsPanel({
  plugins,
  offered = knownPlugins,
  onKeep,
  places = everything,
  className,
  children,
}: QgisPluginsPanelProps) {
  const { plugins: listed, busy, problem, made, dialogs } = useQgisPlugins(plugins)
  const [adding, setAdding] = useState(false)
  const workspace = useWorkspace()
  const theme = workspace?.theme
  const waiting = adding || !!busy
  // Plugin windows lie outside this panel, so they are told its theme.
  useLayoutEffect(() => {
    const { windows } = plugins.places
    windows.classList.add('geo-toolkit', 'qgis-toolkit')
    windows.classList.toggle('dark', theme === 'dark')
    if (theme) windows.dataset.theme = theme
    return () => {
      windows.classList.remove('geo-toolkit', 'qgis-toolkit', 'dark')
      delete windows.dataset.theme
    }
  }, [plugins, theme])

  const add = async (zip: () => Blob | Promise<Blob>) => {
    plugins.closeProblem()
    setAdding(true)
    try {
      const { id } = await plugins.add(await zip())
      void plugins.start(id)
    } catch (error) {
      plugins.showProblem(error)
    }
    setAdding(false)
  }
  const keep = async (id: string) => {
    try {
      const rows = await plugins.readMade(id, 'EPSG:4326')
      if (!rows) throw new Error('This layer cannot be read.')
      await onKeep!(rows)
      // The application's copy takes its place on the map; the plugin may still need its own.
      await plugins.showMade(id, false)
    } catch (error) {
      plugins.showProblem(error)
    }
  }
  const card = 'rounded-md border border-border bg-background p-2'
  return (
    <section className={cn(!workspace && 'geo-toolkit', 'qgis-toolkit space-y-3 text-sm text-foreground', className)} aria-label="QGIS plugins">
      <ul className="m-0 list-none space-y-2 p-0">
        {listed.map(({ facts, status }) => (
          <li key={facts.id} data-plugin={facts.id} data-status={status} className={card}>
            <div className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{facts.name}</div>
                <div className="text-xs text-muted-foreground">{states[status]}</div>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={waiting}
                onClick={() => void (status === 'running' ? plugins.stop(facts.id) : plugins.start(facts.id))}
              >
                {status === 'running' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                {status === 'running' ? 'Stop' : 'Start'}
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${facts.name}`}
                disabled={waiting}
                onClick={() => void plugins.remove(facts.id)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
            <Facts facts={facts} />
          </li>
        ))}
        {offered
          .filter((known) => !listed.some((p) => p.facts.id === known.id))
          .map((known) => (
            <li key={known.id} className={card}>
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{known.name}</div>
                  <div className="text-xs text-muted-foreground">Downloaded from its author’s GitHub page</div>
                </div>
                <Button size="xs" variant="outline" disabled={waiting} onClick={() => void add(() => fetchKnownPlugin(known))}>
                  <Plus aria-hidden="true" />
                  Add
                </Button>
              </div>
              <Facts facts={known} page={known.page} />
            </li>
          ))}
      </ul>
      <FileButton
        size="xs"
        variant="outline"
        accept=".zip"
        label="Plugin file"
        disabled={waiting}
        onFiles={([zip]) => void add(() => zip)}
      >
        <Plus aria-hidden="true" />
        Plugin file (.zip)…
      </FileButton>
      <p className="m-0 text-xs text-muted-foreground">
        Only add plugins you trust: a plugin runs in this page, can read your layers and can use the network.
      </p>
      {(busy || adding) && (
        <p role="status" className="m-0 text-xs text-muted-foreground">
          {busy || 'Reading the plugin…'}
        </p>
      )}
      {problem && (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-surface p-2 text-xs text-danger-foreground"> 
          <div className="flex items-start gap-1">
            <p className="m-0 min-w-0 flex-1">{problem.message}</p>
            <button type="button" aria-label="Close the message" onClick={plugins.closeProblem}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          {problem.details && (
            <details>
              <summary className="cursor-pointer">Details for the plugin’s author</summary>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{problem.details}</pre>
            </details>
          )}
        </div>
      )}
      {!dialogs && (
        <p className="m-0 text-xs text-muted-foreground">Some plugin windows need a current version of Chrome or Edge.</p>
      )}
      {!!made.length && (
        <div className={card}>
          <h3 className="m-0 text-xs font-semibold">Layers from plugins</h3>
          <ul className="m-0 list-none p-0">
            {made.map((layer) => (
              <li key={layer.id} className="flex items-center gap-1 text-xs">
                <label className="flex min-w-0 flex-1 items-center gap-2 py-1">
                  <input
                    type="checkbox"
                    checked={layer.visible}
                    onChange={(e) => void plugins.showMade(layer.id, e.target.checked)}
                  />
                  <span className="truncate">{layer.name}</span>
                </label>
                {onKeep && layer.kind === 'vector' && (
                  <Button size="2xs" variant="outline" aria-label={`Keep ${layer.name}`} onClick={() => void keep(layer.id)}>
                    Keep
                  </Button>
                )}
                <Button
                  size="icon-2xs"
                  variant="ghost"
                  aria-label={`Remove ${layer.name}`}
                  onClick={() => void plugins.removeMade(layer.id)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
      {places.map((name) => (
        <QgisPlace key={name} plugins={plugins} name={name} label={labels[name]} />
      ))}
    </section>
  )
} // prettier-ignore
