interface Size {
  width: number
  height: number
}

/** What `mapSize` reads. A MapLibre map satisfies it, and so does a test's stand-in with a container alone. */
export interface SizedMap {
  getContainer(): { clientWidth: number; clientHeight: number }
}

/**
 * The map's size in CSS pixels, for code that runs on every frame or `move`.
 *
 * Reading `clientWidth` there makes the browser bring its styles up to date in the middle of the frame, because
 * markers and labels have just been moved, and once more at its end if anything moves after that. MapLibre keeps the
 * size it last drew at with its camera, which costs nothing to read. `project`, `unproject` and the WebGL canvas go by
 * that size too, and it has changed by the time `resize` is fired, so a drawing over the map is never a frame out of
 * step with it.
 *
 * MapLibre 6.19 has it in the camera's rendered state, earlier 6 on the camera's transform and 5 on the map's. Where
 * there is none of them, the container is measured.
 */
export function mapSize(map: SizedMap): Size {
  const { transform, _camera } = map as {
    transform?: Size
    _camera?: { renderedState?: Size; transform?: Size }
  }
  const drawn = _camera?.renderedState ?? _camera?.transform ?? transform
  if (drawn && drawn.width > 0 && drawn.height > 0) return { width: drawn.width, height: drawn.height }
  const { clientWidth, clientHeight } = map.getContainer()
  return { width: clientWidth, height: clientHeight }
}
