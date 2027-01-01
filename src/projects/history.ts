/** Snapshots are shared by reference. Treat the values, arrays and history as immutable. */
export interface EditHistory<T> {
  /** Oldest first, with the next undo target at the end. */
  past: T[]
  current: T
  /** The next redo target comes first. */
  future: T[]
}

/** Start a new independent history, including when replacing a project on import. */
export function editHistory<T>(initial: T): EditHistory<T> {
  return { past: [], current: initial, future: [] }
}

/**
 * Commit the first change in a gesture normally. Coalesce subsequent changes
 * to replace its current snapshot while retaining the original undo target.
 */
export function commitEdit<T>(
  history: EditHistory<T>,
  next: T,
  { limit = 50, coalesce = false }: { limit?: number; coalesce?: boolean } = {},
): EditHistory<T> {
  if (Object.is(history.current, next)) return history
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError('Edit history limit must be a non-negative integer.')
  const past = coalesce ? history.past : [...history.past, history.current]
  return { past: past.length > limit ? past.slice(past.length - limit) : past, current: next, future: [] }
}

export function undoEdit<T>(history: EditHistory<T>): EditHistory<T> {
  const { past, current, future } = history
  if (!past.length) return history
  return { past: past.slice(0, -1), current: past[past.length - 1], future: [current, ...future] }
}

export function redoEdit<T>(history: EditHistory<T>): EditHistory<T> {
  const { past, current, future } = history
  if (!future.length) return history
  return { past: [...past, current], current: future[0], future: future.slice(1) }
}
