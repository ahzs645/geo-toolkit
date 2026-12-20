import { it, expect } from 'vitest'
import { Texture } from 'three'
import { vegetationInstances } from './vegetation.js'
import { createVegetationLayer } from './vegetationLayer.js'
import { parsePreference, rendererOrder } from './rendererPreference.js'
it('batches measured crowns separately from lower cover, anchored to the terrain', () => {
  const options = {
    terrain: () => 90,
    inShadow: (_x: number, _z: number, top: number) => top < 100,
    variants: 8,
    random: () => 0.25,
    coverWidth: () => 1.5,
  }
  const tree = { x: 8, z: 3, height: 21, area: Math.PI * 4 }
  const result = vegetationInstances([tree], [{ x: 4, z: 2, height: 6 }], options)
  expect(result.peaks).toEqual([{ ...tree, y: 90, width: 4, variant: 2, shaded: false }])
  expect(result.cover[0]).toMatchObject({ width: 1.5, shaded: true })
  const layer = createVegetationLayer(result.peaks, new Texture(), 8)
  expect(layer.object.geometry.instanceCount).toBe(1)
  expect(Array.from(layer.object.geometry.getAttribute('root').array)).toEqual([8, 90, 3])
  layer.dispose()
  expect(() => vegetationInstances([{ ...tree, area: -1 }], [], options)).toThrow()
})
it('preserves the shared renderer preference vocabulary and host order', () => {
  const choices = ['gpu', 'cpu']
  expect(rendererOrder(choices, parsePreference('missing', choices))).toEqual(choices)
  expect(rendererOrder(choices, 'own')).toEqual([])
  expect(rendererOrder(choices, 'cpu')).toEqual(['cpu'])
})

it('accepts a padded hemisphere of views while preserving placement and texture ownership', () => {
  const texture = new Texture()
  const layout = { headings: 8, elevations: 6, columns: 2, span: 1.25 }
  const trees = [{ x: 2, z: 4, y: 1, height: 21, width: 4, variant: 7, shaded: false }]
  const layer = createVegetationLayer(trees, texture, 8, layout)
  expect(layer.object.material.uniforms.layoutInfo.value.toArray()).toEqual([8, 6, 2, 1.25])
  expect(Array.from(layer.object.geometry.getAttribute('shape').array)).toEqual([4, 21, 7, 0])
  let disposed = false
  texture.addEventListener('dispose', () => {
    disposed = true
  })
  layer.dispose()
  expect(disposed).toBe(false)
  texture.dispose()
  for (const bad of [{ headings: 0 }, { columns: 1.5 }, { elevations: 1 }, { span: 0.8 }]) {
    expect(() => createVegetationLayer(trees, texture, 8, { ...layout, ...bad })).toThrow(RangeError)
  }
})
