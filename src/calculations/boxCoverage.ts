import type { BBox } from './geo.js'
import { pointInPolygon, polygonParts, type PolygonGeometry } from './polygon.js'

/**
 * Conservative shortcut before clipping a local, non-wrapping geometry. With
 * no possible ring crossing anywhere in the box, its connected interior and
 * boundary are entirely on the same side. Includes courtyard and island edges.
 * An overlapping edge extent alone cannot prove contact, so return 'unknown'.
 */
export function polygonBoxCoverage(polygon: PolygonGeometry, box: BBox): 'inside' | 'outside' | 'unknown' {
  const [west, south, east, north] = box
  if (!box.every(Number.isFinite) || east < west || north < south) throw new RangeError('Invalid bounding box.')
  for (const rings of polygonParts(polygon)) {
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j]
        const b = ring[i]
        if ((a[0] < west && b[0] < west) || (a[0] > east && b[0] > east)) continue
        if ((a[1] < south && b[1] < south) || (a[1] > north && b[1] > north)) continue
        return 'unknown'
      }
    }
  }
  return pointInPolygon(polygon, west, south) ? 'inside' : 'outside'
}
