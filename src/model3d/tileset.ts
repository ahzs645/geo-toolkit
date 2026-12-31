/** 3D Tiles 1.1 for compact, local models. No network, file system or renderer. */
import { modelBounds, type ModelBounds } from './cityjson.js'
import { writeGlb } from './glb.js'
import { checkPart, type MeshPart, type Model3d } from './model.js'

/** Longitude and latitude in degrees, height above the WGS84 ellipsoid in metres. */
export type GeographicPosition = [number, number, number]

export interface ModelTilesOptions {
  /** Origin for the one local east, north, up frame shared by every tile. */
  anchor: GeographicPosition
  /** Reproject each local vertex. The caller decides how to handle vertical datums. */
  geographic: (x: number, y: number, z: number, part: MeshPart) => GeographicPosition
  /** Group whole objects by the centre of their bounding box in local metres. */
  cellMetres: number
  /** Material groups on the same object must go into the same tile. */
  objectId: (part: MeshPart) => string
  /** How the caller placed the model, including any display-only height offset. */
  placement: string
  generator?: string
}

const radians = Math.PI / 180
function cartesian(position: GeographicPosition) {
  const [longitude, latitude, h] = position
  if (!position.every(Number.isFinite) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90)
    throw Error('Expected a finite WGS84 coordinate and height')
  const lon = longitude * radians,
    lat = latitude * radians
  const sl = Math.sin(lon),
    cl = Math.cos(lon),
    sp = Math.sin(lat),
    cp = Math.cos(lat)
  const f = 1 / 298.257223563,
    e2 = f * (2 - f),
    n = 6378137 / Math.sqrt(1 - e2 * sp * sp)
  return { sl, cl, sp, cp, x: (n + h) * cp * cl, y: (n + h) * cp * sl, z: (n * (1 - e2) + h) * sp }
}

function localFrame(anchor: GeographicPosition) {
  const { sl, cl, sp, cp, x, y, z } = cartesian(anchor)
  // Column-major ENU to Earth-centred, Earth-fixed. The inverse rotation is its transpose.
  const transform = [-sl, cl, 0, 0, -sp * cl, -sp * sl, cp, 0, cp * cl, cp * sl, sp, 0, x, y, z, 1]
  function local(point: GeographicPosition) {
    const p = cartesian(point)
    const dx = p.x - x,
      dy = p.y - y,
      dz = p.z - z
    return [-sl * dx + cl * dy, -sp * cl * dx - sp * sl * dy + cp * dz, cp * cl * dx + cp * sl * dy + sp * dz]
  }
  return { transform, local }
}

function boundingVolume(bounds: ModelBounds) {
  const [x, y, z, X, Y, Z] = bounds
  // A horizontal surface still needs a non-singular box.
  const half = (span: number) => Math.max(0.001, span / 2)
  return { box: [(x + X) / 2, (y + Y) / 2, (z + Z) / 2, half(X - x), 0, 0, 0, half(Y - y), 0, 0, 0, half(Z - z)] }
}

/**
 * A single level of leaf tiles, one GLB per populated cell. Tile boxes come from the
 * actual stored float32 coordinates, including geometry crossing a cell boundary.
 * Only flat-shaded meshes are accepted because a reprojection also changes normals.
 * The returned functions encode just the tile a viewer asks for, or all for an archive.
 */
export function modelTiles(model: Model3d, options: ModelTilesOptions) {
  const { cellMetres, anchor, geographic, objectId, placement } = options
  if (!Number.isFinite(cellMetres) || cellMetres <= 0 || !placement.trim())
    throw Error('Expected a positive cell size and a placement note')
  const { transform, local } = localFrame(anchor)
  const objects = new Map<string, MeshPart[]>()
  for (const part of model.parts) {
    const id = objectId(part)
    if (!id || part.normals || !part.indices.length) throw Error('Expected named objects with flat-shaded triangles')
    checkPart(part)
    const positions = new Float32Array(part.positions.length)
    for (let i = 0; i < positions.length; i += 3)
      positions.set(local(geographic(part.positions[i], part.positions[i + 1], part.positions[i + 2], part)), i)
    const list = objects.get(id) ?? []
    list.push({ ...part, positions })
    objects.set(id, list)
  }
  const cells = new Map<string, MeshPart[]>()
  for (const parts of objects.values()) {
    const [x, y, , X, Y] = modelBounds(parts)
    const key = Math.floor((x + X) / (2 * cellMetres)) + '_' + Math.floor((y + Y) / (2 * cellMetres))
    const group = cells.get(key) ?? []
    group.push(...parts)
    cells.set(key, group)
  }
  const [longitude, latitude, elevation] = anchor
  const origin = { kind: 'lonlat' as const, longitude, latitude, elevation, verticalDatum: 'WGS84 ellipsoid' }
  const files = new Map<string, () => Uint8Array>()
  const extras = { sourceOrigin: model.origin, placement, source: model.extras, notes: model.notes }
  const children = Array.from(cells, ([cell, parts]) => {
    const uri = 'tile_' + cell + '.glb'
    files.set(uri, () =>
      writeGlb(
        {
          origin,
          name: model.name + ' ' + cell,
          parts,
          notes: [...model.notes, placement],
          extras: { sourceOrigin: model.origin, source: model.extras },
        },
        options.generator,
      ),
    )
    return { content: { uri }, boundingVolume: boundingVolume(modelBounds(parts)), geometricError: 0 }
  })
  const bounds = modelBounds(Array.from(cells.values()).flat())
  const geometricError = Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2])
  const tileset = {
    asset: { version: '1.1' },
    geometricError,
    extras,
    root: { transform, boundingVolume: boundingVolume(bounds), geometricError, refine: 'ADD', children },
  }
  return { tileset, files }
}
export type ModelTiles = ReturnType<typeof modelTiles>
