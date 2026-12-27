import { describe, expect, it } from 'vitest'
import { createIndoorTracker, type IndoorFix } from './tracker.js'
const site = {
  vertices: [
    [0, 0],
    [15, 0],
    [15, 15],
    [15, 15],
    [15, 0],
    [30, 0],
  ],
  levels: ['1', '1', '1', '2', '2', '2'],
} as const
const trip = { nodes: [0, 1, 2, 3, 4, 5], connector: 'elevator' }
const steps = trip.nodes.map((at) => ({ at }))
const tracker = () => createIndoorTracker(site, trip, steps)
const fix = (x: number, z: number, time: number, floor = '1', accuracy = 1): IndoorFix => ({
  x,
  z,
  floor,
  time,
  accuracy,
})

describe('phone route matching', () => {
  it('snaps to the active leg, correcting lateral noise and allowing backtracking', () => {
    const t = tracker()
    expect(t.update(fix(0, 1.5, 0), 0)).toMatchObject({ point: [0, 0], step: 0, remaining: 65 })
    expect(t.update(fix(7, -1, 5000), 5000)).toMatchObject({
      status: 'tracking',
      point: [7, 0],
      step: 0,
      remaining: 58,
    })
    expect(t.update(fix(15.3, 2, 12000), 12000)).toMatchObject({ point: [15, 2], step: 1, at: 1 })
    expect(t.update(fix(9, 0, 18000), 18000)).toMatchObject({ step: 0, at: 0 })
  })
  it('hides stale, invalid, low-confidence, implausible and off-route fixes without losing progress', () => {
    const t = tracker()
    const initial = t.update(fix(3, 1, 1000), 1000)
    for (const [sample, now, status] of [
      [fix(3, 0, 1000), 6100, 'stale'],
      [fix(3, 0, 900), 1000, 'stale'],
      [fix(3, 0, 1200), 1100, 'invalid'],
      [fix(NaN, 0, 1200), 1200, 'invalid'],
      [fix(4, 0, 1200, '1', -1), 1200, 'invalid'],
      [fix(4, 0, 1200, '1', 10), 1200, 'coarse'],
      [fix(4, 7, 1200), 1200, 'off-route'],
      [fix(15, 12, 1200), 1200, 'off-route'],
      [fix(15, 15, 22000, '2'), 22000, 'wrong-floor'],
    ] as const) {
      expect(t.update(sample, now)).toEqual({ ...initial, status, point: null })
    }
    expect(t.update(fix(6, 0, 23000), 23000)).toMatchObject({ point: [6, 0], status: 'tracking' })
  })
  it('expires a quiet source and refuses duplicate sensor timestamps', () => {
    const t = tracker()
    const first = t.update(fix(0, 0, 0), 0)
    expect(t.current(3000)).toEqual(first)
    expect(t.current(5001)).toMatchObject({ status: 'stale', point: null })
    expect(t.update(fix(4, 0, 6000), 6000).point).toEqual([4, 0])
    expect(t.update(fix(8, 0, 6000), 6000)).toMatchObject({ status: 'stale', point: null })
    expect(t.current(6001).point).toBeNull()
  })
  it('keeps the current approach near a tight switchback despite lateral noise', () => {
    const t = createIndoorTracker(
      {
        vertices: [
          [0, 0],
          [8, 0],
          [0, 0.4],
        ],
        levels: ['1', '1', '1'],
      },
      { nodes: [0, 1, 2] },
      [{ at: 0 }, { at: 1 }, { at: 2 }],
    )
    t.update(fix(0, 0, 0), 0)
    t.update(fix(5, 0, 3300), 3300)
    expect(t.update(fix(6, 0.1, 4000), 4000)).toMatchObject({ step: 0, point: [6, 0] })
  })
  it('requires both landings before moving between floors and rejects distant exit fixes', () => {
    const t = tracker()
    expect(t.update(fix(15, 15, 0, '2'), 0).status).toBe('wrong-floor')
    t.update(fix(0, 0, 0), 0)
    expect(t.update(fix(15, 15, 20000), 20000)).toMatchObject({ step: 2, at: 2 })
    expect(t.update(fix(15, 0, 33000, '2'), 33000).status).toBe('wrong-floor')
    expect(t.update(fix(15, 15, 34000, '2'), 34000)).toMatchObject({ step: 3, at: 3, floor: '2' })
    expect(t.update(fix(15, 15, 35000, '1'), 35000).status).toBe('wrong-floor')
    expect(t.update(fix(30, 0, 55000, '2', 4), 55000).status).toBe('coarse')
    expect(t.update(fix(33, 0, 55500, '2'), 55500)).toMatchObject({
      status: 'coarse',
      point: null,
      remaining: 30,
    })
    expect(t.update(fix(30, 0, 56000, '2'), 56000)).toMatchObject({
      step: 5,
      status: 'arrived',
      progress: 1,
      remaining: 0,
    })
  })
  it('holds the dot at the elevator, then changes floors, including skipped frames', () => {
    const t = tracker()
    expect(t.durationMs).toBe(52000)
    expect(t.replay(5000).z).not.toBe(0)
    expect(t.sample(5000)).toMatchObject({ point: [7.5, 0], status: 'tracking' })
    expect(t.sample(20000)).toMatchObject({ step: 2, floor: '1', point: [15, 15] })
    expect(t.sample(31999)).toMatchObject({ step: 2, floor: '1', point: [15, 15] })
    expect(t.sample(32000)).toMatchObject({ step: 3, floor: '2', point: [15, 15] })
    expect(t.sample(90000)).toMatchObject({ step: 5, status: 'arrived', remaining: 0, point: [30, 0] })
    expect(t.sample(0).status).toBe('stale')
  })
  it('replays a long escalator going down and never interpolates a fix across floors', () => {
    const t = createIndoorTracker(
      {
        ...site,
        vertices: [
          [0, 0],
          [15, 0],
          [15, 15],
          [27, 15],
          [27, 0],
          [42, 0],
        ],
      },
      { nodes: [5, 4, 3, 2, 1, 0], connector: 'escalator' },
      steps,
    )
    expect(t.sample(21000)).toMatchObject({ point: [27, 15], floor: '2' })
    expect(t.sample(29000)).toMatchObject({ point: [15, 15], floor: '1' })
    expect(t.sample(t.durationMs)).toMatchObject({ status: 'arrived', floor: '1' })
  })
  it('handles a shared entrance, invalid node, empty path and invalid steps', () => {
    expect(createIndoorTracker(site, { nodes: [0] }, [{ at: 0 }]).sample(0)).toMatchObject({
      status: 'arrived',
      remaining: 0,
      progress: 1,
    })
    expect(() => createIndoorTracker(site, { nodes: [800] }, [{ at: 0 }])).toThrow(RangeError)
    expect(() => createIndoorTracker(site, { nodes: [] }, [])).toThrow(RangeError)
    expect(() => createIndoorTracker(site, trip, [{ at: 3 }, { at: 1 }])).toThrow(RangeError)
  })
})
