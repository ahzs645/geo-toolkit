import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIndoorVisitor, type IndoorVisitorOptions } from './controls.js'

type Floor = '1' | '2'

describe('the visitor', () => {
  // It only makes a style element and marks its host.
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ remove() {} }) }))
  afterEach(() => vi.unstubAllGlobals())

  it('draws a walk the host planned, and follows its steps between floors', () => {
    const view = { setBearing: vi.fn(), follow: vi.fn(), setRoute: vi.fn(), setFloor: vi.fn(), focusStep: vi.fn() }
    const options = {
      directory: { get: () => undefined, search: () => [], pick: () => undefined },
      initial: '1',
      floors: ['1', '2'],
      projection: { floorOf: (level: number) => (level === 20 ? '2' : '1') },
      label: () => '',
      createView: () => view,
      directions: () => Promise.reject(new Error('The host plans')),
    } as unknown as IndoorVisitorOptions<Floor>
    const host = { classList: { add() {}, remove() {} } } as unknown as HTMLElement
    const onFloor = vi.fn()
    const visitor = createIndoorVisitor(options).mount(host, vi.fn(), vi.fn(), onFloor)
    const path = { nodes: [{ levelId: 10 }, { levelId: 20 }], edges: [{}] } as never
    const steps = [
      { levelId: 10, pointsFeet: [[0, 0]] },
      { levelId: 20, pointsFeet: [[9, 9]] },
    ]
    const walk = visitor.drawRoute(path, steps)
    walk.show()
    expect(view.setRoute).toHaveBeenCalledWith(path)
    expect(view.focusStep).not.toHaveBeenCalled()
    visitor.setBearing(90)
    expect(view.setBearing).toHaveBeenCalledWith(90)
    walk.show(0, { plan: true, bearing: 90 })
    expect(view.focusStep).toHaveBeenCalledWith(steps[0], { plan: true, bearing: 90 })
    walk.show(1)
    expect(onFloor).toHaveBeenCalledWith('2')
    expect(view.focusStep).toHaveBeenCalledWith(steps[1], undefined)
    expect(() => visitor.drawRoute({ nodes: [], edges: [] } as never, [])).toThrow(/route shape/)
  })
})
