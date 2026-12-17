import { describe, expect, it, vi } from 'vitest'
import {
  createIndoorDrawingProvider,
  createIndoorNetworkRouter,
  runIndoorWorker,
  type IndoorManifest,
} from './index.js'

const venue = { id: 'museum', revision: 'winter' }
const data: IndoorManifest<string> = {
  ...venue,
  schemaVersion: 1,
  units: 'metres',
  axes: 'Y-up',
  outline: 'a'.repeat(64),
  floors: [
    { id: 'G', sha256: 'b'.repeat(64) },
    { id: 'M', sha256: 'c'.repeat(64) },
  ],
  buildings: [{ id: 'annex', initial: 'M', floors: ['M'] }],
}
describe('indoor providers', () => {
  it('selects declared assets and floor defaults and rejects stale results', async () => {
    const read = vi.fn()
    const provider = createIndoorDrawingProvider(venue, data, { read })
    const controller = new AbortController()
    const { signal } = controller
    expect(provider.buildingFloor('annex', 'G')).toBe('M')
    await provider.loadDrawing(null, signal)
    expect(read).toHaveBeenCalledWith(null, data.outline, signal)
    await provider.loadDrawing('G', signal)
    expect(read).toHaveBeenCalledWith('G', data.floors[0].sha256, signal)
    await expect(provider.loadDrawing('roof', signal)).rejects.toThrow()
    const pending = provider.loadDrawing('M', signal)
    controller.abort('changed')
    await expect(pending).rejects.toBe('changed')
    expect(read).toHaveBeenCalledTimes(3)
  })
  it('rejects mismatched or ambiguous venue metadata before loading', () => {
    for (const patch of [
      { id: 'elsewhere' },
      { revision: 'old' },
      { outline: 'bad' },
      { floors: [...data.floors, ...data.floors] },
      { buildings: [{ id: 'annex', initial: 'G', floors: ['M'] }] },
      { floors: [data.floors[0]] },
    ])
      expect(() => createIndoorDrawingProvider(venue, { ...data, ...patch }, { read: vi.fn() })).toThrow()
    const read = vi.fn()
    expect(() =>
      createIndoorNetworkRouter(
        venue,
        { ...venue, revision: 'old', read },
        { strictExclusions: [], maxGradePercent: 6, maxGapMm: 3, minWidthMetres: 1 },
      ),
    ).toThrow()
    expect(read).not.toHaveBeenCalled()
  })
  it('terminates on reply, worker failure, clone error or cancellation', async () => {
    for (const task of ['ok', 'error', 'messageerror', 'abort', 'clone']) {
      const controller = new AbortController()
      const worker = {
        terminate: vi.fn(),
        postMessage() {
          if (task === 'clone') throw Error('clone')
        },
      } as unknown as Worker
      const result = runIndoorWorker(() => worker, {}, controller.signal)
      if (task === 'ok') {
        worker.onmessage!({ data: 4 } as MessageEvent)
        await expect(result).resolves.toBe(4)
      } else {
        if (task === 'abort') controller.abort()
        if (task === 'error') worker.onerror!(new Event('error') as ErrorEvent)
        if (task === 'messageerror') worker.onmessageerror!({} as MessageEvent)
        await expect(result).rejects.toThrow()
      }
      controller.abort()
      expect(worker.terminate).toHaveBeenCalledTimes(1)
      const create = vi.fn()
      await expect(runIndoorWorker(create, {}, controller.signal)).rejects.toThrow()
      expect(create).not.toHaveBeenCalled()
    }
  })
})
