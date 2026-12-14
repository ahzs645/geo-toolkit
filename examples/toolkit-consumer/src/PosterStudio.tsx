import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { ArrowLeft, Download, Layers3, Map as MapIcon, Orbit, RotateCcw, ChevronDown } from 'lucide-react'
import { downloadBlob } from '@pgmaps/geo-toolkit/export'
import {
  findPosterPreset,
  formatPosterCoordinates,
  LAYER_STACK_MODES,
  POSTER_FONTS,
  POSTER_LAYOUTS,
  POSTER_SIZE_CATEGORIES,
  POSTER_TITLE_POSITIONS,
  posterPresetsIn,
  type LayerStackMode,
  type PosterFontId,
  type PosterLayoutId,
  type PosterSizeCategory,
  type PosterTitlePosition,
} from '@pgmaps/geo-toolkit/poster'
import { POSTER_CITIES } from './poster/cities'
import { buildPosterStyle, POSTER_SLICES, type PosterSlice } from './poster/posterStyle'
import { POSTER_THEMES, posterTheme } from './poster/themes'
import { PosterPreview, MOCKUPS, type Mockup } from './poster/PosterPreview'
import { LayerStage, STACK_DEFAULTS, type StackView } from './poster/LayerStage'
import {
  canvasBlob,
  centreSquare,
  renderPoster,
  renderSlice,
  renderStackPoster,
  type PaintSettings,
} from './poster/posterExport'
import './poster/poster.css'

type TextColour = 'auto' | 'dark' | 'light'

interface Settings {
  cityId: string
  themeId: string
  title: string
  subtitle: string
  showTitle: boolean
  showCoordinates: boolean
  font: PosterFontId
  titlePosition: PosterTitlePosition
  textColour: TextColour
  backdrop: number
  placeLabels: boolean
  roadLabels: boolean
  relief: boolean
  /** 0 standard, 1 fine, 2 finest: see PosterPreview's detail. */
  detail: number
  credit: boolean
  layout: PosterLayoutId
  mockup: Mockup
  category: PosterSizeCategory
  presetId: string
}

const INITIAL: Settings = {
  cityId: 'willow-bay',
  themeId: 'atlas',
  title: '',
  subtitle: '',
  showTitle: true,
  showCoordinates: true,
  font: 'modern-sans',
  titlePosition: 'bc',
  textColour: 'auto',
  backdrop: 0.7,
  placeLabels: false,
  roadLabels: false,
  relief: true,
  detail: 1,
  credit: true,
  layout: 'gallery-mat',
  mockup: 'unframed',
  category: 'print',
  presetId: 'a3',
}

function initialSettings(): Settings {
  const params = new URLSearchParams(window.location.search)
  const city = POSTER_CITIES.find((entry) => entry.id === params.get('city'))
  const theme = POSTER_THEMES.find((entry) => entry.id === params.get('theme'))
  const preset = findPosterPreset(params.get('size') ?? '')
  return {
    ...INITIAL,
    ...(city ? { cityId: city.id } : {}),
    ...(theme ? { themeId: theme.id } : {}),
    ...(preset ? { presetId: preset.id, category: preset.category } : {}),
  }
}

function Section({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string
  summary?: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section className={`studio-section${open ? ' is-open' : ''}`}>
      <button type="button" className="studio-section-head" aria-expanded={open} onClick={onToggle}>
        <span>{title}</span>
        {summary && <small>{summary}</small>}
        <ChevronDown size={15} aria-hidden />
      </button>
      {open && <div className="studio-section-body">{children}</div>}
    </section>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="studio-toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  )
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly { id: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="studio-choice" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={value === option.id} onClick={() => onChange(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

export default function PosterStudio() {
  const [settings, setSettings] = useState(initialSettings)
  const update = useCallback((patch: Partial<Settings>) => setSettings((current) => ({ ...current, ...patch })), [])
  const [open, setOpen] = useState<string>('style')
  const [mode, setMode] = useState<'poster' | 'layers'>('poster')
  const [map, setMap] = useState<MapLibreMap | null>(null)
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 })
  const city = POSTER_CITIES.find((entry) => entry.id === settings.cityId) ?? POSTER_CITIES[0]
  const [view, setView] = useState({ center: city.center, zoom: city.zoom })
  const initialView = useRef({ center: city.center, zoom: city.zoom + INITIAL.detail })
  const theme = posterTheme(settings.themeId)
  const preset = findPosterPreset(settings.presetId) ?? posterPresetsIn(settings.category)[0]
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  // Deconstruct state.
  const [stack, setStack] = useState<StackView>(STACK_DEFAULTS)
  const [visible, setVisible] = useState<Set<PosterSlice['id']>>(() => new Set(POSTER_SLICES.map((slice) => slice.id)))
  const [images, setImages] = useState<Partial<Record<PosterSlice['id'], string>>>({})
  const [captureStatus, setCaptureStatus] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<PosterSlice['id'] | null>(null)
  const [stackLabels, setStackLabels] = useState(true)

  const style = useMemo(
    () =>
      buildPosterStyle({
        source: city.source,
        theme,
        placeLabels: settings.placeLabels,
        roadLabels: settings.roadLabels,
        relief: settings.relief,
      }),
    [city.source, theme, settings.placeLabels, settings.roadLabels, settings.relief],
  )

  const coordinates = formatPosterCoordinates(view.center[1], view.center[0])
  const title = settings.showTitle ? settings.title.trim() || city.name : ''
  const subtitle = settings.showTitle ? settings.subtitle.trim() || city.subtitle : ''
  const credit = settings.credit
    ? city.source === 'openfreemap'
      ? '© OpenStreetMap contributors'
      : 'Willow Bay · fictional'
    : ''
  const framed = settings.layout === 'gallery-mat' || settings.layout === 'fine-art'
  const textColour =
    settings.textColour === 'dark' ? '#1b1d20' : settings.textColour === 'light' ? '#f5f3ee' : theme.text
  const paperForText =
    settings.textColour === 'dark' && !framed
      ? '#f7f5f0'
      : settings.textColour === 'light' && !framed
        ? '#15171a'
        : theme.paper
  const paint: PaintSettings = useMemo(
    () => ({
      layout: settings.layout,
      colors: {
        paper: framed || settings.layout === 'minimal-fade' ? theme.paper : paperForText,
        text: textColour,
        muted: settings.textColour === 'auto' ? theme.muted : textColour,
      },
      content: { title, subtitle, coordinates: settings.showCoordinates ? coordinates : '', signature: credit },
      font: settings.font,
      titlePosition: settings.titlePosition,
      backdrop: settings.backdrop,
    }),
    [
      settings.layout,
      settings.font,
      settings.titlePosition,
      settings.backdrop,
      settings.showCoordinates,
      settings.textColour,
      framed,
      theme,
      paperForText,
      textColour,
      title,
      subtitle,
      coordinates,
      credit,
    ],
  )

  // Switching city moves the live map.
  const previousCity = useRef(city.id)
  useEffect(() => {
    if (!map || previousCity.current === city.id) return
    previousCity.current = city.id
    map.jumpTo({ center: city.center, zoom: city.zoom + settings.detail, bearing: 0, pitch: 0 })
    setView({ center: city.center, zoom: city.zoom + settings.detail })
  }, [city, map]) // eslint-disable-line react-hooks/exhaustive-deps

  const onMoveEnd = useCallback((center: [number, number], zoom: number) => setView({ center, zoom }), [])

  const waitForStyle = useCallback(async (target: MapLibreMap) => {
    if (target.isStyleLoaded() && target.areTilesLoaded()) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 15_000)
      target.once('idle', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }, [])

  // Capture the six slices whenever the layers view opens or what they show changes.
  const framing = `${view.center[0]},${view.center[1]},${view.zoom}`
  const plateShape = stack.shape
  useEffect(() => {
    if (mode !== 'layers' || !map || mapSize.width < 2) return
    const controller = new AbortController()
    const urls: string[] = []
    let cancelled = false
    void (async () => {
      try {
        setCaptureStatus('Preparing the city layers…')
        await waitForStyle(map)
        const scale = Math.min(2, 1400 / mapSize.width)
        const width = Math.round(mapSize.width * scale)
        const height = Math.round(mapSize.height * scale)
        for (const [index, slice] of POSTER_SLICES.entries()) {
          setCaptureStatus(`Slicing layer ${index + 1} of ${POSTER_SLICES.length}: ${slice.title}`)
          const canvas = await renderSlice(map, slice.id, width, height, mapSize.width, controller.signal)
          const url = URL.createObjectURL(await canvasBlob(plateShape === 'circle' ? centreSquare(canvas) : canvas))
          urls.push(url)
          if (cancelled) return
          setImages((current) => ({ ...current, [slice.id]: url }))
        }
        setCaptureStatus(null)
      } catch (error) {
        if (!cancelled) setCaptureStatus(error instanceof Error ? error.message : 'Could not prepare the city layers')
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
      // Keep showing the old plates until the new ones arrive, then release them.
      setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 30_000)
    }
    // The slices also depend on the map's style and framing.
  }, [mode, map, style, framing, mapSize.width, mapSize.height, plateShape, waitForStyle])

  const slices = POSTER_SLICES.filter((slice) => visible.has(slice.id))

  const exportPng = async () => {
    if (!map || busy) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setMessage(null)
    const filename = `${city.id}-${theme.id}-${mode === 'layers' ? `layers-${stack.mode}-` : ''}${preset.id}.png`
    try {
      let canvas: HTMLCanvasElement
      if (mode === 'layers') {
        if (!slices.length) throw new Error('Select at least one layer to export')
        canvas = await renderStackPoster(
          map,
          preset,
          {
            mode: stack.mode,
            shape: stack.shape,
            spread: stack.spread,
            tilt: stack.tilt,
            rotate: stack.rotate,
            slices,
            theme,
            title,
            subtitle,
            coordinates: settings.showCoordinates ? coordinates : '',
            signature: credit,
            font: settings.font,
            labels: stackLabels,
          },
          mapSize.width,
          mapSize.height,
          (done, total) => setBusy(done < total ? `Rendering layer ${done + 1} of ${total}…` : 'Composing…'),
          controller.signal,
        )
      } else {
        setBusy(`Rendering ${preset.width} × ${preset.height} px…`)
        const result = await renderPoster(map, preset, paint, theme.grain ?? 0, mapSize.width, controller.signal)
        canvas = result.canvas
        if (!result.complete) setMessage('Some map tiles were slow; the export used what had loaded.')
      }
      setBusy('Encoding PNG…')
      const blob = await canvasBlob(canvas)
      downloadBlob(blob, filename)
      setMessage((current) => current ?? `Saved ${filename} (${preset.width} × ${preset.height} px)`)
      document.body.dataset.posterExport = JSON.stringify({
        filename,
        width: canvas.width,
        height: canvas.height,
        bytes: blob.size,
      })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        setMessage(error instanceof Error ? error.message : 'Export failed')
    } finally {
      setBusy(null)
    }
  }

  const presets = posterPresetsIn(settings.category)
  const tallScreen = settings.category === 'wallpaper' && preset.width / preset.height < 0.6

  return (
    <div className="studio" data-theme-dark={theme.dark || undefined}>
      <aside className="studio-panel" aria-label="Poster settings">
        <header className="studio-head">
          <a href="/" className="studio-back">
            <ArrowLeft size={15} aria-hidden /> Atlas
          </a>
          <h1>City poster studio</h1>
          <p>Frame a city, style it, export prints, wallpapers and social images, or pull it apart into six layers.</p>
        </header>

        <div className="studio-mode" role="tablist" aria-label="Studio view">
          <button type="button" role="tab" aria-selected={mode === 'poster'} onClick={() => setMode('poster')}>
            <MapIcon size={14} aria-hidden /> Poster
          </button>
          <button type="button" role="tab" aria-selected={mode === 'layers'} onClick={() => setMode('layers')}>
            <Layers3 size={14} aria-hidden /> 6 layers
          </button>
        </div>

        <Section
          title="1. City & theme"
          summary={`${city.name} · ${theme.label}`}
          open={open === 'style'}
          onToggle={() => setOpen(open === 'style' ? '' : 'style')}
        >
          <label className="studio-field">
            <span>City</span>
            <select value={city.id} onChange={(event) => update({ cityId: event.target.value })} aria-label="City">
              {POSTER_CITIES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                  {entry.source === 'willow-bay' ? ' (offline sample)' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="theme-grid" role="group" aria-label="Theme">
            {POSTER_THEMES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={entry.id === theme.id}
                onClick={() => update({ themeId: entry.id })}
                className="theme-card"
              >
                <span className="theme-swatches" aria-hidden>
                  {[entry.land, entry.water, entry.roadMajor, entry.roadMotorway].map((colour, index) => (
                    <i key={index} style={{ background: colour }} />
                  ))}
                </span>
                <strong>{entry.label}</strong>
                <small>{entry.tagline}</small>
              </button>
            ))}
          </div>
          <Choice<'0' | '1' | '2'>
            label="Street detail"
            value={String(settings.detail) as '0' | '1' | '2'}
            options={[
              { id: '0', label: 'Standard' },
              { id: '1', label: 'Fine' },
              { id: '2', label: 'Finest' },
            ]}
            onChange={(value) => {
              const detail = Number(value)
              // Keep the same area in the frame: twice the layout size is one zoom level more.
              map?.setZoom(map.getZoom() + detail - settings.detail)
              update({ detail })
            }}
          />
          <Toggle label="Relief shading" checked={settings.relief} onChange={(relief) => update({ relief })} />
          <Toggle
            label="Place names"
            checked={settings.placeLabels}
            onChange={(placeLabels) => update({ placeLabels })}
          />
          <Toggle label="Road names" checked={settings.roadLabels} onChange={(roadLabels) => update({ roadLabels })} />
        </Section>

        <Section
          title="2. Title"
          summary={title || 'No title'}
          open={open === 'title'}
          onToggle={() => setOpen(open === 'title' ? '' : 'title')}
        >
          <Toggle label="Show title" checked={settings.showTitle} onChange={(showTitle) => update({ showTitle })} />
          <label className="studio-field">
            <span>Title</span>
            <input
              value={settings.title}
              maxLength={60}
              placeholder={city.name}
              onChange={(event) => update({ title: event.target.value })}
            />
          </label>
          <label className="studio-field">
            <span>Subtitle or dedication</span>
            <input
              value={settings.subtitle}
              maxLength={80}
              placeholder={city.subtitle}
              onChange={(event) => update({ subtitle: event.target.value })}
            />
          </label>
          <Toggle
            label="Coordinates"
            checked={settings.showCoordinates}
            onChange={(showCoordinates) => update({ showCoordinates })}
          />
          <Choice label="Font" value={settings.font} options={POSTER_FONTS} onChange={(font) => update({ font })} />
          {settings.layout === 'full-bleed' && (
            <>
              <div className="title-grid" role="group" aria-label="Title position">
                {POSTER_TITLE_POSITIONS.map((position) => (
                  <button
                    key={position.id}
                    type="button"
                    title={position.label}
                    aria-label={position.label}
                    aria-pressed={settings.titlePosition === position.id}
                    onClick={() => update({ titlePosition: position.id })}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <Choice<TextColour>
                label="Text colour"
                value={settings.textColour}
                options={[
                  { id: 'auto', label: 'Auto' },
                  { id: 'dark', label: 'Dark' },
                  { id: 'light', label: 'Light' },
                ]}
                onChange={(textColour) => update({ textColour })}
              />
              <label className="studio-field">
                <span>Backdrop {Math.round(settings.backdrop * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(settings.backdrop * 100)}
                  onChange={(event) => update({ backdrop: Number(event.target.value) / 100 })}
                  aria-label="Backdrop strength"
                />
              </label>
            </>
          )}
          <Toggle label="Map credit" checked={settings.credit} onChange={(credit) => update({ credit })} />
        </Section>

        {mode === 'poster' ? (
          <Section
            title="3. Layout & frame"
            summary={POSTER_LAYOUTS.find((entry) => entry.id === settings.layout)?.label}
            open={open === 'layout'}
            onToggle={() => setOpen(open === 'layout' ? '' : 'layout')}
          >
            <div className="layout-grid" role="group" aria-label="Poster layout">
              {POSTER_LAYOUTS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={settings.layout === entry.id}
                  onClick={() =>
                    update({
                      layout: entry.id,
                      ...(entry.id === 'fine-art' ? { font: 'editorial-serif' as const } : {}),
                    })
                  }
                >
                  <strong>{entry.label}</strong>
                  <small>{entry.description}</small>
                </button>
              ))}
            </div>
            <Choice
              label="Frame preview"
              value={settings.mockup}
              options={MOCKUPS}
              onChange={(mockup) => update({ mockup })}
            />
          </Section>
        ) : (
          <Section
            title="3. Layers"
            summary={`${LAYER_STACK_MODES.find((entry) => entry.id === stack.mode)?.label} · ${slices.length}/6`}
            open={open === 'layout'}
            onToggle={() => setOpen(open === 'layout' ? '' : 'layout')}
          >
            <Choice<LayerStackMode>
              label="Arrangement"
              value={stack.mode}
              options={LAYER_STACK_MODES}
              onChange={(mode) => setStack((current) => ({ ...current, mode }))}
            />
            <Choice<'plate' | 'circle'>
              label="Plate shape"
              value={stack.shape}
              options={[
                { id: 'plate', label: 'Plate' },
                { id: 'circle', label: 'Circle' },
              ]}
              onChange={(shape) => setStack((current) => ({ ...current, shape }))}
            />
            <label className="studio-field">
              <span>Spread {Math.round(stack.spread * 100)}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(stack.spread * 100)}
                onChange={(event) => setStack((current) => ({ ...current, spread: Number(event.target.value) / 100 }))}
                aria-label="Layer spread"
              />
            </label>
            <div className="stack-actions">
              <button
                type="button"
                aria-pressed={stack.spin}
                disabled={stack.mode === 'unfold'}
                onClick={() => setStack((current) => ({ ...current, spin: !current.spin }))}
              >
                <Orbit size={14} aria-hidden /> Spin
              </button>
              <button
                type="button"
                onClick={() => setStack((current) => ({ ...STACK_DEFAULTS, mode: current.mode, shape: current.shape }))}
              >
                <RotateCcw size={14} aria-hidden /> Reset angle
              </button>
            </div>
            <ul className="slice-list" aria-label="Layers">
              {[...POSTER_SLICES].reverse().map((slice) => (
                <li key={slice.id} onMouseEnter={() => setHighlight(slice.id)} onMouseLeave={() => setHighlight(null)}>
                  <label>
                    <input
                      type="checkbox"
                      checked={visible.has(slice.id)}
                      onChange={(event) =>
                        setVisible((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(slice.id)
                          else next.delete(slice.id)
                          return next
                        })
                      }
                    />
                    <b>{slice.index}</b>
                    <span>
                      {slice.title}
                      <small>{slice.summary}</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <Toggle label="Layer captions" checked={stackLabels} onChange={setStackLabels} />
          </Section>
        )}

        <Section
          title="4. Size & export"
          summary={`${preset.label} · ${preset.width} × ${preset.height}`}
          open={open === 'export'}
          onToggle={() => setOpen(open === 'export' ? '' : 'export')}
        >
          <Choice<PosterSizeCategory>
            label="Export category"
            value={settings.category}
            options={POSTER_SIZE_CATEGORIES}
            onChange={(category) => update({ category, presetId: posterPresetsIn(category)[0].id })}
          />
          <div className="preset-list" role="radiogroup" aria-label="Output size">
            {presets.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={entry.id === preset.id}
                onClick={() => update({ presetId: entry.id })}
              >
                <span
                  className="preset-shape"
                  style={{ aspectRatio: `${entry.width} / ${entry.height}` }}
                  aria-hidden
                />
                <span>
                  <strong>{entry.label}</strong>
                  <small>
                    {entry.spec} · {entry.width} × {entry.height}
                  </small>
                </span>
              </button>
            ))}
          </div>
        </Section>

        <footer className="studio-export">
          <button
            type="button"
            className="studio-export-button"
            onClick={() => void exportPng()}
            disabled={!map || !!busy || mapSize.width < 2}
          >
            <Download size={15} aria-hidden />{' '}
            {busy ?? `Export ${mode === 'layers' ? 'layers poster' : 'PNG'} · ${preset.width} × ${preset.height}`}
          </button>
          {message && (
            <p className="studio-message" role="status">
              {message}
            </p>
          )}
        </footer>
      </aside>

      <main className="studio-main">
        <PosterPreview
          preset={preset}
          settings={paint}
          grain={theme.grain ?? 0}
          mockup={mode === 'layers' ? 'unframed' : settings.mockup}
          style={style}
          center={initialView.current.center}
          zoom={initialView.current.zoom}
          detail={settings.detail}
          attribution={
            city.source === 'openfreemap' ? (
              <>
                <a href="https://openfreemap.org" target="_blank" rel="noreferrer">
                  OpenFreeMap
                </a>{' '}
                ©{' '}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                  OpenStreetMap contributors
                </a>
                {settings.relief ? ' · Terrain: Mapzen, AWS Open Data' : ''}
              </>
            ) : (
              'Willow Bay is fictional, generated in the browser'
            )
          }
          showWallpaperGuides={tallScreen}
          hidden={mode === 'layers'}
          onMap={setMap}
          onMapSize={setMapSize}
          onMoveEnd={onMoveEnd}
        />
        {mode === 'layers' && (
          <LayerStage
            slices={slices}
            images={images}
            plateWidth={mapSize.width}
            plateHeight={mapSize.height}
            theme={theme}
            view={stack}
            onView={setStack}
            highlight={highlight}
            status={captureStatus}
          />
        )}
      </main>
    </div>
  )
}
