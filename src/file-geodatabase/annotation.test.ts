import { describe, expect, it } from 'vitest'
import { annotationIn, readElement } from './annotation.js'
import { bytes, type Bytes } from './tables.test.helper.js'

const escaped = (json: unknown) => JSON.stringify(json).replace(/"/g, '&quot;')
const property = (key: string, value: string) =>
  `<PropertySetProperty xsi:type='x'><Key>${key}</Key><Value xsi:type='xs:string'>${value}</Value></PropertySetProperty>`
const ink = { type: 'CIMRGBColor', values: [10, 20, 30, 100] }
const symbol = {
  type: 'CIMTextSymbol', fontFamilyName: 'Georgia', fontStyleName: 'Bold', height: 9,
  symbol: { type: 'CIMPolygonSymbol', symbolLayers: [{ type: 'CIMSolidFill', enable: true, color: ink }] },
} // prettier-ignore

const words = (field: number, value: string) => (out: Bytes) => out.varuint(field * 8 + 2).text(value)
const real = (field: number, value: number) => (out: Bytes) => out.varuint(field * 8 + 1).f64(value)
const whole = (field: number, value: number) => (out: Bytes) => out.varuint(field * 8).varuint(value)
const element = (...parts: ((out: Bytes) => Bytes)[]) => {
  const out = bytes()
  parts.forEach((part) => part(out))
  return new Uint8Array(out.out)
}

describe('annotationIn', () => {
  it('reads the reference scale and the symbols', () => {
    const list = [
      { type: 'CIMSymbolIdentifier', name: 'Towns', symbol },
      { type: 'CIMSymbolIdentifier', iD: 3, name: 'Hills', symbol },
    ]
    const design = annotationIn(
      `<X>${property('ReferenceScale', '50000')}${property('SymbolCollection', escaped(list))}</X>`,
    )
    expect(design?.referenceScale).toBe(50000)
    expect(design?.symbols.map(({ id, name }) => [id, name])).toEqual([
      [0, 'Towns'],
      [3, 'Hills'],
    ])
    expect(design?.symbols[0].font).toMatchObject({ family: 'Georgia', size: 9, bold: true, color: { hex: '#0a141e' } })
  })
  it('is null for any other table, and does without damaged symbols', () => {
    expect(annotationIn('<X></X>')).toBeNull()
    expect(annotationIn(`<X>${property('ReferenceScale', '0')}</X>`)).toBeNull()
    expect(annotationIn(`<X>${property('ReferenceScale', '100')}${property('SymbolCollection', '[{')}</X>`)).toEqual({
      referenceScale: 100,
      symbols: [],
    })
  })
})

describe('readElement', () => {
  it('reads the angle, colour and leading', () => {
    const read = readElement(
      element(
        words(1, '1'),
        whole(4, 2),
        words(5, '1,2;3,4'),
        words(6, 'Bay\r\nOne'),
        real(8, 12.5),
        words(17, JSON.stringify({ ...ink, values: [255, 0, 0, 50] })),
        real(21, -3),
      ),
    )
    expect(read).toEqual({ angle: 12.5, color: '#ff0000', opacity: 0.5, leading: -3 })
  })
  it('follows curves and parts, and leaves a straight line out', () => {
    const curve = { gt: 3, g: { curvePaths: [[[0, 0], { b: [[10, 0], [0, 10], [10, 10]] }]] } } // prettier-ignore
    const path = readElement(element(words(1, '1'), words(5, JSON.stringify(curve))))!.path!
    expect(path).toHaveLength(1)
    expect(path[0][6]).toEqual([5, 7.5])
    expect(path[0].at(-1)).toEqual([10, 0])
    const parts = { gt: 17, ga: [{ gt: 2, g: { points: [[0, 0], [1, 0]] } }, { gt: 2, g: { points: [[2, 0], [3, 1]] } }] } // prettier-ignore
    expect(readElement(element(words(1, '1'), words(5, JSON.stringify(parts))))!.path).toEqual([[[0, 0], [1, 0]], [[2, 0], [3, 1]]]) // prettier-ignore
    expect(readElement(element(words(1, '1'), words(5, JSON.stringify({ gt: 2, g: { points: [[0, 0], [1, 0]] } }))))).toEqual({}) // prettier-ignore
  })
  it('reads a symbol kept with the text', () => {
    const graphic = { type: 'CIMTextGraphic', symbol: { type: 'CIMSymbolReference', symbol }, text: 'A' }
    expect(readElement(element(words(1, '1'), words(3, JSON.stringify(graphic))))).toEqual({ color: '#0a141e' })
  })
  it('is null for bytes it does not know', () => {
    expect(readElement(new Uint8Array([10, 200, 1]))).toBeNull()
    expect(readElement(new Uint8Array([7, 7, 7, 7]))).toBeNull()
  })
})
