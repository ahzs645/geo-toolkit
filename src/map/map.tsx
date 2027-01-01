'use client'

import * as MapLibreGL from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useWorkspaceInteractions, useWorkspace, WorkspaceProvider } from '../workspace/workspace-context.js'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type HTMLAttributes,
} from 'react'
import { flushSync } from 'react-dom'

import { cn } from '../utils.js'
import { MapLoader, type MapLoaderVariant } from './map-loader.js'
import { MAP_STYLES } from './map-styles.js'
import { DEFAULT_MAP_CONTROLS } from './map-controls.js'
import { DEFAULT_RTL_TEXT_PLUGIN_URL, ensureRtlTextPlugin } from './map-rtl-text.js'
import { MOBILE_MAP_FEATURE_CLICK_EVENT } from '../workspace/workspace-events.js'
import { useMapLayoutCovers } from '../workspace/map-layout-covers.js'
import { watchContextLoss, type ContextLossWatch } from './map-context-loss.js'
import { resizeMap, setMapCoveredBottom, visibleMapBounds } from './map-resize.js'
import { mapCornerTargets, publishMapCornerHeights } from './map-corners.js'
import {
  MapContext,
  registerMapInteractions,
  dispatchMobileMapBlankClick,
  dispatchMobileMapInteraction,
} from './map-context.js'

const defaultStyles = MAP_STYLES

type Theme = 'light' | 'dark'

/** Map viewport state */
type MapViewport = {
  /** Center coordinates [longitude, latitude] */
  center: [number, number]
  /** Zoom level */
  zoom: number
  /** Bearing (rotation) in degrees */
  bearing: number
  /** Pitch (tilt) in degrees */
  pitch: number
}

type MapStyleOption = string | MapLibreGL.StyleSpecification

/** The settled camera plus the visible west/south/east/north box. */
type MapViewState = MapViewport & {
  bounds: { west: number; south: number; east: number; north: number }
}

type MapProps = {
  children?: ReactNode
  /** Additional CSS classes for the map container */
  className?: string
  /**
   * Theme for the map. Defaults to light; supply the host application theme.
   */
  theme?: Theme
  /** Custom map styles for light and dark themes. Overrides the default Carto styles. */
  styles?: {
    light?: MapStyleOption
    dark?: MapStyleOption
  }
  /**
   * Styles to switch to when the requested basemap fails or has not loaded
   * within `styleTimeoutMs` — for offline or locked-down networks. A
   * tile-free style such as `geojsonBasemapStyle` or a plain background works.
   */
  fallbackStyles?: {
    light?: MapStyleOption
    dark?: MapStyleOption
  }
  /** How long to wait for the requested style before using `fallbackStyles` (default: 8000 ms). */
  styleTimeoutMs?: number
  /** Called when the map switched to a fallback style. */
  onStyleFallback?: () => void
  /** Map projection type. Use `{ type: "globe" }` for 3D globe view. */
  projection?: MapLibreGL.ProjectionSpecification
  /**
   * Controlled viewport. When provided with onViewportChange,
   * the map becomes controlled and viewport is driven by this prop.
   */
  viewport?: Partial<MapViewport>
  /**
   * Callback fired continuously as the viewport changes (pan, zoom, rotate, pitch).
   * Can be used standalone to observe changes, or with `viewport` prop
   * to enable controlled mode where the map viewport is driven by your state.
   */
  onViewportChange?: (viewport: MapViewport) => void
  /**
   * Called once the camera settles (after load and after every pan, zoom or
   * resize) with the viewport and visible bounds. Debounce in the host when
   * the work it triggers is expensive.
   */
  onMoveEnd?: (view: MapViewState) => void
  /**
   * Map controls. Omit for the standard set (see DEFAULT_MAP_CONTROLS); pass
   * your own `<MapControls>` to change them, or `null` for a bare map.
   */
  controls?: ReactNode
  /** Show a loading indicator on the map */
  loading?: boolean
  /** Loading animation to show: the ASCII "globe" (default) or "spinner". */
  loader?: MapLoaderVariant
  /** Render the loading overlay. Disable for embedded story maps that load unobtrusively. */
  showLoadingOverlay?: boolean
  /**
   * Runs once when the map is constructed, before it loads, for a host that manages its
   * own sources and layers. Return a function to release them; it runs before the map is
   * removed. Pass one object as both `styles` so a theme change cannot replace the style
   * and take those layers with it.
   */
  onMapCreate?: (map: MapLibreGL.Map) => void | (() => void)
  /** MapLibre can fail in its constructor, such as with no WebGL. Without this it throws. */
  onCreateError?: (error: unknown) => void
  /** Attributes for the map's own element, such as an accessible label. */
  containerProps?: HTMLAttributes<HTMLDivElement>
  /** Show the loading indicator during style swaps after the initial map load. */
  showStyleLoadingOverlay?: boolean
  /** Keep the current WebGL backing buffer while a surrounding layout is being interactively resized. */
  deferResize?: boolean
  /**
   * Where to load MapLibre's right-to-left text plugin from, so Arabic, Hebrew and other RTL
   * labels are joined and ordered correctly. Fetched only once such a label is on screen.
   * Defaults to a pinned CDN copy; pass a self-hosted URL, or `false` if the host registers the
   * plugin itself or must not load it. One registration applies to every map on the page.
   */
  rtlTextPlugin?: string | false
} & Omit<MapLibreGL.MapOptions, 'container' | 'style' | 'trackResize'>

type MapRef = MapLibreGL.Map

function getViewState(map: MapLibreGL.Map): MapViewState {
  // Exclude canvas a docked layout pane covers: it is drawn but not visible.
  return { ...getViewport(map), bounds: visibleMapBounds(map) }
}

function getViewport(map: MapLibreGL.Map): MapViewport {
  const center = map.getCenter()
  return {
    center: [center.lng, center.lat],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  }
}

const MapImplementation = forwardRef<MapRef, MapProps>(function Map(
  {
    children,
    className,
    theme: themeProp,
    styles,
    fallbackStyles,
    styleTimeoutMs = 8000,
    onStyleFallback,
    projection,
    viewport,
    onViewportChange,
    onMoveEnd,
    controls,
    loading = false,
    loader,
    showLoadingOverlay = true,
    showStyleLoadingOverlay = true,
    deferResize = false,
    onMapCreate,
    onCreateError,
    containerProps,
    rtlTextPlugin = DEFAULT_RTL_TEXT_PLUGIN_URL,
    ...props
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [mapInstance, setMapInstance] = useState<MapLibreGL.Map | null>(null)
  const [isLoaded, setIsLoaded] = useState(false)
  const [isStyleLoaded, setIsStyleLoaded] = useState(false)
  const interactionTarget = useWorkspaceInteractions()
  const resolvedTheme = themeProp ?? 'light'
  const currentStyleRef = useRef<MapStyleOption | null>(null)
  const styleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const internalUpdateRef = useRef(false)
  const pointerStartRef = useRef<{ x: number; y: number; dispatched: boolean } | null>(null)
  const lastGestureAtRef = useRef(0)
  const lastFeatureClickAtRef = useRef(0)
  const deferResizeRef = useRef(deferResize)
  deferResizeRef.current = deferResize
  const onMapCreateRef = useRef(onMapCreate)
  onMapCreateRef.current = onMapCreate
  const onCreateErrorRef = useRef(onCreateError)
  onCreateErrorRef.current = onCreateError
  const layoutCovers = useMapLayoutCovers()
  const coveredTarget = layoutCovers?.bottom ?? 0
  // Whether this map fills the layout's content area down to its bottom edge,
  // and so may extend its canvas under a docked pane instead of resizing.
  const [extendsUnderPane, setExtendsUnderPane] = useState(false)

  const isControlled = viewport !== undefined && onViewportChange !== undefined

  const onViewportChangeRef = useRef(onViewportChange)
  onViewportChangeRef.current = onViewportChange
  const onMoveEndRef = useRef(onMoveEnd)
  onMoveEndRef.current = onMoveEnd
  const fallbackRef = useRef({ fallbackStyles, styleTimeoutMs, onStyleFallback, theme: resolvedTheme })
  fallbackRef.current = { fallbackStyles, styleTimeoutMs, onStyleFallback, theme: resolvedTheme }
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const awaitingStyleRef = useRef(false)
  const contextLossRef = useRef<ContextLossWatch | null>(null)

  const mapStyles = useMemo(
    () => ({
      dark: styles?.dark ?? defaultStyles.dark,
      light: styles?.light ?? defaultStyles.light,
    }),
    [styles],
  )
  const requestedStyle = resolvedTheme === 'dark' ? mapStyles.dark : mapStyles.light

  useImperativeHandle(ref, () => mapInstance as MapLibreGL.Map, [mapInstance])

  const clearStyleTimeout = useCallback(() => {
    if (styleTimeoutRef.current) {
      clearTimeout(styleTimeoutRef.current)
      styleTimeoutRef.current = null
    }
  }, [])

  const clearFallbackTimer = useCallback(() => {
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current)
      fallbackTimerRef.current = null
    }
  }, [])

  // Swap in the fallback basemap once; layers re-attach on its style.load.
  const applyFallbackStyle = useCallback(
    (map: MapLibreGL.Map) => {
      clearFallbackTimer()
      if (!awaitingStyleRef.current) return
      const { fallbackStyles: fallbacks, theme, onStyleFallback: notify } = fallbackRef.current
      const fallback = theme === 'dark' ? (fallbacks?.dark ?? fallbacks?.light) : (fallbacks?.light ?? fallbacks?.dark)
      if (!fallback) return
      awaitingStyleRef.current = false
      // A timed-out request can still resolve. Its transform must retain the
      // fallback and its attached layers instead of committing the late style.
      currentStyleRef.current = fallback
      // The failed style may have left this exact basemap in place. A no-op
      // diff emits no style.load, leaving the loader up and child layers detached.
      map.setStyle(fallback, { diff: false })
      notify?.()
    },
    [clearFallbackTimer],
  )

  const armStyleFallback = useCallback(
    (map: MapLibreGL.Map) => {
      clearFallbackTimer()
      const { fallbackStyles: fallbacks, styleTimeoutMs: timeout } = fallbackRef.current
      if (!fallbacks?.light && !fallbacks?.dark) return
      awaitingStyleRef.current = true
      fallbackTimerRef.current = setTimeout(() => applyFallbackStyle(map), timeout)
    },
    [clearFallbackTimer, applyFallbackStyle],
  )

  useEffect(() => {
    if (!containerRef.current) return

    const initialStyle = resolvedTheme === 'dark' ? mapStyles.dark : mapStyles.light
    currentStyleRef.current = initialStyle

    if (rtlTextPlugin) ensureRtlTextPlugin(rtlTextPlugin)

    let map: MapLibreGL.Map
    try {
      map = new MapLibreGL.Map({
        container: containerRef.current,
        style: initialStyle,
        renderWorldCopies: false,
        attributionControl: {
          compact: true,
        },
        ...props,
        // This wrapper owns container resizing below. Keeping MapLibre's internal
        // observer enabled would duplicate resize work and bypass drag deferral.
        trackResize: false,
        ...viewport,
      })
    } catch (error) {
      if (!onCreateErrorRef.current) throw error
      onCreateErrorRef.current(error)
      return
    }

    const unregisterInteractions = registerMapInteractions(map, interactionTarget)

    const contextLoss = watchContextLoss(map, {
      takeLayersOff: () => {
        clearStyleTimeout()
        flushSync(() => setIsStyleLoaded(false))
      },
      style: () => currentStyleRef.current,
    })
    contextLossRef.current = contextLoss
    const styleLoadHandler = () => {
      clearFallbackTimer()
      awaitingStyleRef.current = false
      clearStyleTimeout()
      // Delay to ensure style is fully processed before allowing layer operations
      // This is a workaround to avoid race conditions with the style loading
      styleTimeoutRef.current = setTimeout(() => {
        // Lost again: its event is on the way, and another style.load after that.
        if (contextLoss.isLost()) return
        setIsStyleLoaded(true)
        if (projection) {
          map.setProjection(projection)
        }
      }, 150)
    }
    const loadHandler = () => {
      setIsLoaded(true)
      onMoveEndRef.current?.(getViewState(map))
    }
    const handleMoveEnd = () => onMoveEndRef.current?.(getViewState(map))
    // A style or sprite that cannot be fetched fails before style.load.
    const handleError = () => {
      if (awaitingStyleRef.current && !map.isStyleLoaded()) applyFallbackStyle(map)
    }
    const handleMove = () => {
      if (internalUpdateRef.current) return
      onViewportChangeRef.current?.(getViewport(map))
    }
    const handleFeatureClick = () => {
      lastFeatureClickAtRef.current = Date.now()
    }
    const handleUserMapInteraction = (event?: { originalEvent?: Event; defaultPrevented?: boolean; type?: string }) => {
      if (event && !event.originalEvent) return
      if (event?.defaultPrevented || event?.originalEvent?.defaultPrevented) return
      dispatchMobileMapInteraction(event?.type === 'click' ? 'click' : 'gesture', map)
      if (event?.type === 'click') {
        window.setTimeout(() => {
          if (Date.now() - lastFeatureClickAtRef.current < 250) return
          if (event.defaultPrevented || event.originalEvent?.defaultPrevented) return
          dispatchMobileMapBlankClick(map)
        }, 0)
      }
    }

    map.on('load', loadHandler)
    // styledata also fires for edits to the old style while a replacement URL
    // is downloading. Only the new style's load event can restore child layers.
    map.on('style.load', styleLoadHandler)
    map.on('move', handleMove)
    map.on('moveend', handleMoveEnd)
    map.on('error', handleError)
    map.on('click', handleUserMapInteraction)
    map.on('movestart', handleUserMapInteraction)
    map.on('dragstart', handleUserMapInteraction)
    map.on('rotatestart', handleUserMapInteraction)
    map.on('pitchstart', handleUserMapInteraction)
    map.on('zoomstart', handleUserMapInteraction)
    interactionTarget.addEventListener(MOBILE_MAP_FEATURE_CLICK_EVENT, handleFeatureClick)
    armStyleFallback(map)
    setMapInstance(map)
    const releaseHost = onMapCreateRef.current?.(map)

    return () => {
      releaseHost?.()
      contextLoss.stop()
      contextLossRef.current = null
      clearStyleTimeout()
      clearFallbackTimer()
      map.off('load', loadHandler)
      map.off('style.load', styleLoadHandler)
      map.off('move', handleMove)
      map.off('moveend', handleMoveEnd)
      map.off('error', handleError)
      map.off('click', handleUserMapInteraction)
      map.off('movestart', handleUserMapInteraction)
      map.off('dragstart', handleUserMapInteraction)
      map.off('rotatestart', handleUserMapInteraction)
      map.off('pitchstart', handleUserMapInteraction)
      map.off('zoomstart', handleUserMapInteraction)
      interactionTarget.removeEventListener(MOBILE_MAP_FEATURE_CLICK_EVENT, handleFeatureClick)
      unregisterInteractions()
      map.remove()
      setIsLoaded(false)
      setIsStyleLoaded(false)
      setMapInstance(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Own container resizing here so flex/grid settling, panel changes, and drag
  // deferral all follow one predictable path instead of competing observers.
  useEffect(() => {
    const container = containerRef.current
    if (!mapInstance || !container || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(([entry]) => {
      if (deferResizeRef.current) {
        // Changing the canvas width/height attributes reallocates and clears its
        // WebGL drawing buffer. During a divider drag, scale the existing frame
        // with CSS and perform one real MapLibre resize when the drag finishes.
        const canvas = mapInstance.getCanvas()
        canvas.style.width = `${entry.contentRect.width}px`
        canvas.style.height = `${entry.contentRect.height}px`
        return
      }
      // Observer callbacks run after layout and before paint. Resizing and
      // redrawing here presents the new size in this frame; a frame later the
      // browser would already have shown the cleared canvas.
      resizeMap(mapInstance)
    })
    observer.observe(container)
    // MapLibre does not emit moveend for a resize, but the visible bounds change.
    const handleResize = () => onMoveEndRef.current?.(getViewState(mapInstance))
    mapInstance.on('resize', handleResize)

    return () => {
      observer.disconnect()
      mapInstance.off('resize', handleResize)
    }
  }, [mapInstance])

  // Legends and controls in a bottom corner stack above MapLibre's attribution.
  useEffect(() => {
    const container = containerRef.current
    if (!mapInstance || !container) return
    return publishMapCornerHeights(container, mapCornerTargets(container))
  }, [mapInstance])

  useLayoutEffect(() => {
    if (!mapInstance || deferResize) return
    resizeMap(mapInstance)
  }, [deferResize, mapInstance])

  // A docked layout pane (a feature table) covers the bottom of the content
  // area, like Felt's data table over its map. Rather than shrinking — which
  // reallocates the canvas on every frame of the pane's transition — the main
  // map pads its container by the pane's animated height so the canvas keeps
  // its size, and the overlay chrome stays in the visible part. Decide once per
  // opening; the decision is kept through the closing transition.
  useLayoutEffect(() => {
    if (coveredTarget <= 0) return
    const container = containerRef.current
    const content = container?.closest<HTMLElement>('[data-map-content="true"]')
    if (!container || !content) return setExtendsUnderPane(false)
    // Reopened mid-close, the container still extends by the pane's current height.
    const extension = container.classList.contains('geo-map-under-pane')
      ? parseFloat(getComputedStyle(container).paddingBottom) || 0
      : 0
    const bottom = container.getBoundingClientRect().bottom - extension
    setExtendsUnderPane(Math.abs(content.getBoundingClientRect().bottom - bottom) < 1.5)
  }, [coveredTarget])

  // Move the camera padding with the pane's settled target, keeping the picture
  // still, so selections and fitBounds land above the pane.
  const coveredRef = useRef(0)
  coveredRef.current = extendsUnderPane ? coveredTarget : 0
  useLayoutEffect(() => {
    if (!mapInstance) return
    let waiting = false
    const apply = () => {
      waiting = false
      // Jumping would cancel a flight already heading for the old centre.
      if (mapInstance.isMoving()) {
        waiting = true
        mapInstance.once('moveend', apply)
        return
      }
      setMapCoveredBottom(mapInstance, coveredRef.current)
    }
    apply()
    return () => {
      if (waiting) mapInstance.off('moveend', apply)
    }
  }, [mapInstance, extendsUnderPane, coveredTarget])

  useEffect(() => {
    if (!mapInstance || !isControlled || !viewport) return
    if (mapInstance.isMoving()) return

    const current = getViewport(mapInstance)
    const next = {
      center: viewport.center ?? current.center,
      zoom: viewport.zoom ?? current.zoom,
      bearing: viewport.bearing ?? current.bearing,
      pitch: viewport.pitch ?? current.pitch,
    }

    if (
      next.center[0] === current.center[0] &&
      next.center[1] === current.center[1] &&
      next.zoom === current.zoom &&
      next.bearing === current.bearing &&
      next.pitch === current.pitch
    ) {
      return
    }

    internalUpdateRef.current = true
    mapInstance.jumpTo(next)
    internalUpdateRef.current = false
  }, [mapInstance, isControlled, viewport])

  useEffect(() => {
    if (!mapInstance) return
    const newStyle = requestedStyle

    if (currentStyleRef.current === newStyle) return

    clearStyleTimeout()
    currentStyleRef.current = newStyle
    setIsStyleLoaded(false)

    let cancelled = false
    armStyleFallback(mapInstance)
    mapInstance.setStyle(newStyle, {
      diff: true,
      transformStyle: (previous, next) => {
        if (cancelled || currentStyleRef.current !== newStyle) return previous ?? next
        // A structurally identical style diff emits no style.load. This runs
        // after the requested JSON arrives, including that no-op case.
        clearFallbackTimer()
        awaitingStyleRef.current = false
        queueMicrotask(() => {
          // Preserve style.load's projection setup when it already fired.
          if (cancelled || currentStyleRef.current !== newStyle || styleTimeoutRef.current) return
          styleTimeoutRef.current = setTimeout(() => setIsStyleLoaded(true), 150)
        })
        return next
      },
    })
    return () => {
      cancelled = true
    }
  }, [mapInstance, requestedStyle, clearStyleTimeout, armStyleFallback, clearFallbackTimer])

  // Runs after the effects of the layers below, so their terrain is on the map again.
  useEffect(() => {
    if (isLoaded && isStyleLoaded) contextLossRef.current?.settle()
  }, [isLoaded, isStyleLoaded])

  const isLoading = !isLoaded || (showStyleLoadingOverlay && !isStyleLoaded) || loading

  const contextValue = useMemo(
    () => ({
      map: mapInstance,
      isLoaded: isLoaded && isStyleLoaded,
    }),
    [mapInstance, isLoaded, isStyleLoaded],
  )

  return (
    <MapContext.Provider value={contextValue}>
      <div
        {...containerProps}
        ref={containerRef}
        data-map-layout-root="true"
        data-map-extends-under-pane={extendsUnderPane || undefined}
        className={cn('geo-map relative h-full w-full', className, extendsUnderPane && 'geo-map-under-pane')}
        onPointerDownCapture={(event) => {
          if (!(event.target instanceof Element)) return
          if (!event.target.closest('.maplibregl-canvas-container')) return
          pointerStartRef.current = { x: event.clientX, y: event.clientY, dispatched: false }
        }}
        onPointerMoveCapture={(event) => {
          const start = pointerStartRef.current
          if (!start || start.dispatched) return
          const dx = event.clientX - start.x
          const dy = event.clientY - start.y
          if (Math.hypot(dx, dy) < 8) return
          start.dispatched = true
          lastGestureAtRef.current = Date.now()
          dispatchMobileMapInteraction('gesture', mapInstance)
        }}
        onPointerUpCapture={() => {
          pointerStartRef.current = null
        }}
        onPointerCancelCapture={() => {
          pointerStartRef.current = null
        }}
      >
        {showLoadingOverlay && <MapLoader visible={isLoading} variant={loader} theme={resolvedTheme} />}
        {/* SSR-safe: children render only when map is loaded on client. One
            element either way, so starting to extend under a pane keeps their
            state: without a pane it is display:contents and changes nothing. */}
        {mapInstance && (
          <div className="geo-map-chrome">
            {controls === undefined ? DEFAULT_MAP_CONTROLS : controls}
            {children}
          </div>
        )}
      </div>
    </MapContext.Provider>
  )
})

// A standalone map gets its own interaction scope; embedded workspaces share theirs.
const Map = forwardRef<MapRef, MapProps>(function Map(props, ref) {
  const workspace = useWorkspace()
  const content = <MapImplementation {...props} ref={ref} />
  return workspace ? content : <WorkspaceProvider theme={props.theme}>{content}</WorkspaceProvider>
})

export { Map }

export { MapContext, useMap } from './map-context.js'

export { MapLoader, DEFAULT_MAP_LOADER, type MapLoaderVariant } from './map-loader.js'

export {
  MapMarker,
  MarkerContent,
  MarkerPopup,
  MarkerTooltip,
  markerTooltipContent,
  MarkerLabel,
  MapPopup,
} from './map-markers.js'

export { MapControls, WORKSPACE_MAP_CONTROLS, MapScaleBar, DEFAULT_MAP_CONTROLS } from './map-controls.js'
export {
  MapLayersControl,
  type MapLayersControlProps,
  type MapLayersBasemap,
  type MapLayersOverlay,
} from './map-layers-control.js'

export { MapRoute, MapClusterLayer } from './map-routes.js'

export type { MapRef, MapProps, MapViewport, MapViewState, MapStyleOption, Theme }
