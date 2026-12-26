import { flag, given, many, number, one, text, texts, type Cim } from './cim.js'
import { colorOf, type ProjectColor } from './colors.js'
import type { Lookup, ProjectTable } from './layers.js'

/** A unit of heights by its number: 9001 is the metre, 9002 the foot and 9003 the US survey foot. */
type Unit = number
/** A height for each feature. Fields of an expression that is not Arcade are in square brackets. */
export type ProjectHeight = { expression: string; arcade: boolean }
/** How the features of a layer stand in a scene. */
export type ProjectHeights = {
  /** The surface they are on or over: `ground.id` of the scene for its ground. Without one, heights are over the sea. */
  surface?: string
  /** What is added to the surface, or the height itself. Left out where the features lie on the surface. */
  by?: ProjectHeight | 'z'
  offset?: number
  unit?: Unit
  exaggeration?: number
}
export type ProjectExtrusion = ProjectHeight & { type: 'min' | 'max' | 'base' | 'absolute'; unit?: Unit }
/** What only a scene has. */
export type ProjectScene = {
  /** Shown as a globe, not as a flat piece of land. */
  global: boolean
  ground?: {
    id: string
    visible: boolean
    exaggeration?: number
    color?: ProjectColor
    /** Shaded by where the light comes from. */
    shaded: boolean
    /** Where its heights come from, the first on top. */
    sources: (ProjectTable & { visible: boolean; unit?: Unit })[]
  }
  /** The light, in degrees from north and over the horizon, where it was set by hand. */
  sun?: { azimuth: number; altitude: number }
}

const unitOf = (value: unknown): Unit | undefined => number(one(value)?.uwkid)
const heightOf = (plain: unknown, info: unknown): ProjectHeight | undefined => {
  const arcade = text(one(info)?.expression)
  const expression = arcade ?? text(plain)
  return expression ? { expression, arcade: !!arcade } : undefined
}
const surfaceOf = (value: unknown) => {
  const on = one(value)
  return on && (text(on.elevationSurfaceLayerURI)?.replace(/^CIMPATH=/i, '') ?? text(on.mapElevationID))
}
/** Undefined where nothing was said of heights, as for a layer that was only ever on a map. */
export function heightsOf(cim: Cim): ProjectHeights | undefined {
  const look = one(cim.layer3DProperties)
  const by = heightOf(cim.featureElevationExpression, cim.featureElevationExpressionInfo)
  const surface = surfaceOf(cim.layerElevation)
  if (!by && !surface) return
  const zero = by && !by.arcade && Number(by.expression) === 0
  return given<ProjectHeights>({
    surface,
    by: !by || zero ? undefined : /^\[?shape\.z\]?$/i.test(by.expression.trim()) ? 'z' : by,
    offset: number(one(cim.layerElevation)?.offsetZ) || undefined,
    unit: unitOf(look?.verticalUnit),
    exaggeration: number(look?.verticalExaggeration),
  })
}
const extrusionTypes = { MinZ: 'min', MaxZ: 'max', Base: 'base', Absolute: 'absolute' } as const
export function extrusionOf(value: unknown): ProjectExtrusion | undefined {
  const cim = one(value)
  const type = extrusionTypes[text(cim?.extrusionType) as keyof typeof extrusionTypes]
  const by = heightOf(cim?.extrusionExpression, cim?.extrusionExpressionInfo)
  return type && by && given({ ...by, type, unit: unitOf(cim?.extrusionUnit) })
}

export function sceneOf(cim: Cim, find: Lookup, rows: (id: string, cim: Cim) => ProjectTable): ProjectScene {
  const document = (address: unknown) => (text(address) ? find(text(address)!) : undefined)
  // Before ArcGIS Pro 3 a map had its surfaces in itself; since then the ground is a layer with layers.
  const older = many(cim.elevationSurfaces).find((surface) => surface.elevationMode === 'BaseGlobeSurface')
  const ground = document(cim.groundElevationSurfaceLayer) ?? older
  const from: Cim[] = older
    ? many(older.baseSources)
    : texts(ground?.elevationSourceLayers).flatMap((address): Cim[] => {
        const source = document(address)
        return source ? [source] : []
      })
  const light = one(cim.illumination)
  const [azimuth, altitude] = [number(light?.sunAzimuth), number(light?.sunAltitude)]
  const set = light?.illuminationSource === 'AbsoluteSunPosition' && azimuth !== undefined && altitude !== undefined
  return given<ProjectScene>({
    global: /Global/.test(text(cim.defaultViewingMode) ?? ''),
    ground:
      ground &&
      given({
        id: older
          ? (text(older.mapElevationID) ?? '')
          : text(cim.groundElevationSurfaceLayer)!.replace(/^CIMPATH=/i, ''),
        visible: flag(ground.visibility, true),
        exaggeration: number(ground.verticalExaggeration),
        color: colorOf(one(ground.color)),
        shaded: flag(ground.enableSurfaceShading),
        sources: from.map((source, i) =>
          given({
            ...rows(text(source.uRI) ?? `${i}`, source),
            visible: flag(source.visibility, true),
            unit: unitOf(source.verticalUnit) ?? unitOf(one(source.layer3DProperties)?.verticalUnit),
          }),
        ),
      }),
    sun: set ? { azimuth, altitude } : undefined,
  })
}
