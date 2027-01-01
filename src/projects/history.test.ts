import { describe, expect, it } from 'vitest'
import { commitEdit, editHistory, redoEdit, undoEdit, type EditHistory } from './index.js'

describe('immutable edit histories', () => {
  it('holds independent snapshots and can traverse them in both directions', () => {
    const initial = editHistory({ width: 6 })
    const other = editHistory(initial.current)
    const first = commitEdit(initial, { width: 7 })
    const second = commitEdit(first, { width: 8 })
    const restored = undoEdit(undoEdit(second))
    expect(restored.current).toBe(initial.current)
    expect(restored.future).toEqual([first.current, second.current])
    expect(redoEdit(restored).current).toBe(first.current)
    expect(redoEdit(redoEdit(restored))).toEqual(second)
    expect(initial.past).toEqual([])
    expect(first.past).toEqual([initial.current])
    expect(first.future).toEqual([])
    expect(other).toEqual(initial)
    expect(other.past).not.toBe(initial.past)
  })

  it('coalesces drag updates into one undo step without mutating the old state', () => {
    const start = editHistory({ width: 3 })
    const drag = commitEdit(start, { width: 4 })
    Object.freeze(drag.current)
    Object.freeze(drag.past)
    Object.freeze(drag.future)
    Object.freeze(drag)
    const finish = commitEdit(drag, { width: 5 }, { coalesce: true })
    expect(drag.current.width).toBe(4)
    expect(finish.past).toBe(drag.past)
    expect(undoEdit(finish).current).toBe(start.current)
    expect(redoEdit(undoEdit(finish)).current).toBe(finish.current)
    expect(commitEdit(start, finish.current, { coalesce: true }).past).toEqual([])
  })

  it('preserves identity on no-ops, including after undo, and discards redo on new changes', () => {
    const start = editHistory(1)
    expect(undoEdit(start)).toBe(start)
    expect(redoEdit(start)).toBe(start)
    const undone = undoEdit(commitEdit(start, 2))
    expect(commitEdit(undone, 1)).toBe(undone)
    expect(redoEdit(undone).current).toBe(2)
    expect(commitEdit(undone, 3).future).toEqual([])
    expect(commitEdit(undone, 3, { coalesce: true }).future).toEqual([])
    const unknown = editHistory(NaN)
    expect(commitEdit(unknown, NaN)).toBe(unknown)
  })

  it('preserves falsy and undefined snapshots', () => {
    let history: EditHistory<number | undefined> = editHistory<number | undefined>(undefined)
    history = commitEdit(history, 0)
    history = commitEdit(history, 1)
    expect(undoEdit(history).current).toBe(0)
    expect(undoEdit(undoEdit(history)).current).toBeUndefined()
    expect(redoEdit(undoEdit(undoEdit(history))).current).toBe(0)
  })

  it('retains the most recent 50 past edits by default and supports a smaller or zero budget', () => {
    let history = editHistory(0)
    for (let next = 1; next <= 100; next++) history = commitEdit(history, next)
    expect(history.past).toHaveLength(50)
    expect(history.past[0]).toBe(50)
    const two = commitEdit(history, 101, { limit: 2 })
    expect(two.past).toEqual([99, 100])
    const trimmed = commitEdit(two, 102, { limit: 1, coalesce: true })
    expect(trimmed.past).toEqual([100])
    const empty = commitEdit(trimmed, 103, { limit: 0 })
    expect(empty).toEqual(editHistory(103))
    expect(undoEdit(empty)).toBe(empty)
  })

  it('rejects a negative, fractional or nonfinite history limit', () => {
    for (const limit of [-1, 1.5, Infinity, NaN]) {
      expect(() => commitEdit(editHistory(1), 2, { limit })).toThrow(RangeError)
    }
  })
})
