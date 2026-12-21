/**
 * What the studio draws over the map, in the same order on the live preview and in exports:
 * time-of-day light, weather, journeys and the pin.
 */
import { trackProgress } from '@pgmaps/geo-toolkit/calculations'
import {
  paintAtmosphere,
  paintMarker,
  paintRoute,
  paintWeather,
  type PosterMarkerStyle,
  type PosterRect,
  type PosterRouteStyle,
  type PosterWeather,
} from '@pgmaps/geo-toolkit/poster'
import type { Journey } from './journeys'

export interface PinSettings {
  lngLat: [number, number]
  style: PosterMarkerStyle
  label: string
  color: string
}

export interface MarkSettings {
  pin: PinSettings | null
  /** Journeys to draw (already limited to the visible ones). */
  journeys: readonly Journey[]
  routeStyle: PosterRouteStyle
  /** Line width in preview pixels. */
  routeWidth: number
  /** A journey drawn up to `fraction` of its time or length, with a playhead. */
  replay: { journeyId: string; fraction: number } | null
  /** The sun for time-of-day light; null for none. */
  sun: { altitude: number; azimuth: number } | null
  lightStrength: number
  weather: PosterWeather
  weatherStrength: number
  /** Paper colour, for casings and outlines. */
  paper: string
}

export const NO_MARKS: MarkSettings = {
  pin: null,
  journeys: [],
  routeStyle: 'solid',
  routeWidth: 3,
  replay: null,
  sun: null,
  lightStrength: 0.8,
  weather: 'clear',
  weatherStrength: 0.6,
  paper: '#ffffff',
}

export function hasMarks(settings: MarkSettings) {
  return !!(settings.pin || settings.journeys.length || settings.sun || settings.weather !== 'clear')
}

export interface PaintMarksOptions {
  /** The map's rectangle on this canvas. */
  rect: PosterRect
  /** [lng, lat] to this canvas's pixels. */
  project: (lngLat: [number, number]) => [number, number]
  /** Canvas pixels per preview pixel, so strokes and patterns keep their look at print size. */
  scale: number
  bearing: number
  /** Seconds, to animate the weather in a clip. */
  time?: number
}

export function paintMarks(context: CanvasRenderingContext2D, settings: MarkSettings, options: PaintMarksOptions) {
  const { rect, project, scale } = options
  if (settings.sun)
    paintAtmosphere(context, rect, {
      sunAltitude: settings.sun.altitude,
      sunAzimuth: settings.sun.azimuth,
      bearing: options.bearing,
      strength: settings.lightStrength,
    })
  if (settings.weather !== 'clear')
    paintWeather(context, rect, {
      weather: settings.weather,
      strength: settings.weatherStrength,
      scale,
      time: options.time ?? 0,
    })
  context.save()
  context.beginPath()
  context.rect(rect.x, rect.y, rect.width, rect.height)
  context.clip()
  for (const journey of settings.journeys) {
    const replaying = settings.replay?.journeyId === journey.id
    const coordinates = replaying
      ? trackProgress(journey.track, settings.replay!.fraction).coordinates
      : journey.track.points.map((point): [number, number] => [point.lng, point.lat])
    if (coordinates.length < 2) {
      if (replaying && coordinates.length) {
        const [x, y] = project(coordinates[0])
        paintMarker(context, {
          x,
          y,
          size: settings.routeWidth * scale * 4,
          style: 'dot',
          color: journey.color,
          outline: settings.paper,
        })
      }
      continue
    }
    paintRoute(context, {
      points: coordinates.map(project),
      color: journey.color,
      width: settings.routeWidth * scale,
      style: settings.routeStyle,
      casing: settings.paper,
      endpoints: true,
      head: replaying && settings.replay!.fraction < 1,
    })
  }
  if (settings.pin) {
    const [x, y] = project(settings.pin.lngLat)
    paintMarker(context, {
      x,
      y,
      size: 26 * scale,
      style: settings.pin.style,
      color: settings.pin.color,
      outline: settings.paper,
      label: settings.pin.label,
      labelFamily: '"Montserrat", "Helvetica Neue", Arial, sans-serif',
    })
  }
  context.restore()
}
