/**
 * Whether the 3D ground a map draws is still the ground it drew before.
 *
 * What stands on the ground reads its height with `queryTerrainElevation`, and reads it again whenever the map is
 * `idle`, because every zoom draws the ground from other tiles. But a map is also idle after a hover, a fade, or a
 * repaint that those very readings asked for, with the same ground as before: the UNBC campus map read 20,000 heights
 * twice within 70 ms at the end of each zoom.
 *
 * MapLibre keeps an index of the ground tiles it draws, and drops it when those tiles or their heights change. While it
 * is the same object, every height is the same too.
 */
interface Terrain {
  getCoverageIndex?(): object | null
}

/**
 * Answers true when the ground may differ from the last time this was asked, and always the first time. Each reader
 * makes its own. It also answers true where MapLibre can't tell: with no terrain, before the first tile is here, and in
 * a version without the index.
 */
export function groundChanges(map: object): () => boolean {
  let last: object | null | undefined
  return () => {
    const now = (map as { terrain?: Terrain | null }).terrain?.getCoverageIndex?.()
    const same = !!now && now === last
    last = now
    return !same
  }
}
