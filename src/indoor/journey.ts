/** An explicit gate connects an indoor stop to an outdoor stop. These
 * functions never infer an entrance by snapping to the nearest path. */
export interface IndoorApproach<S, L> {
  stop: S
  metres: number
  entrance?: string
  leg?: L
}
export interface JourneyPart<W> {
  walk: W
  metres: number
  /** Lower numbers take precedence over shorter distances. */
  priority: number
}
export function selectIndoorJourney<S, L, W>(
  starts: readonly IndoorApproach<S, L>[],
  ends: readonly IndoorApproach<S, L>[],
  connect: (a: S, b: S, hasEntrance: boolean) => JourneyPart<W> | null,
) {
  let best:
    | { start: IndoorApproach<S, L>; end: IndoorApproach<S, L>; walk: W; metres: number; priority: number }
    | undefined
  for (const start of starts)
    for (const end of ends) {
      if (start.entrance != null && start.entrance === end.entrance) continue
      const path = connect(start.stop, end.stop, start.entrance != null || end.entrance != null)
      if (!path) continue
      const metres = start.metres + end.metres + path.metres
      if (![start.metres, end.metres, path.metres, metres, path.priority].every((n) => Number.isFinite(n) && n >= 0))
        throw new RangeError('Invalid journey cost')
      if (!best || path.priority < best.priority || (path.priority === best.priority && metres < best.metres))
        best = { start, end, walk: path.walk, metres, priority: path.priority }
    }
  return best
}
