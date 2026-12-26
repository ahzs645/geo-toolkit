import { describe, expect, it } from 'vitest'
import { auxiliaryBands, auxiliaryValues, dbfValues, hillshadeGrid, rasterValueTable, tiffColorMap } from './index'

describe('tiffColorMap', () => {
  it('takes 16-bit channels, and 8-bit ones written in their place', () => {
    expect(tiffColorMap([0, 65535, 32896, 0, 0, 65535])).toEqual(['#008000', '#ff00ff'])
    expect(tiffColorMap([0, 255, 128, 0, 0, 255])).toEqual(['#008000', '#ff00ff'])
  })
})

const field = (name: string, type: number, usage: number) =>
  `<FieldDefn index="0"><Name>${name}</Name><Type>${type}</Type><Usage>${usage}</Usage></FieldDefn>`
const row = (...cells: (string | number)[]) => `<Row index="0">${cells.map((c) => `<F>${c}</F>`).join('')}</Row>`
describe('rasterValueTable', () => {
  it('gives a value without colours none, not black', () => {
    const columns = ['Value', 'ClassName', 'Red', 'Green', 'Blue']
    const rows = [
      [1, 'Low', 0, 128, 255],
      [2, null, null, null, null],
    ]
    expect(rasterValueTable(columns, rows)?.rows).toEqual([
      { value: 1, color: '#0080ff', names: { ClassName: 'Low' } },
      { value: 2, names: { ClassName: '' } },
    ])
  })
})
describe('auxiliaryBands', () => {
  it('names the bands that have a description', () => {
    const band = (at: number, text: string) => `<PAMRasterBand band="${at}">${text}</PAMRasterBand>`
    expect(auxiliaryBands(`<PAMDataset>${band(1, '<Description>Red</Description>')}${band(2, '<Metadata/>')}${band(3, '<Description>Near &amp; far</Description>')}</PAMDataset>`)).toEqual(['Red', undefined, 'Near & far']) // prettier-ignore
    expect(auxiliaryBands('<PAMDataset/>')).toEqual([])
  })
})
describe('auxiliaryValues', () => {
  it('reads an attribute table with names and colours', () => {
    const xml = `<PAMDataset><PAMRasterBand band="1"><GDALRasterAttributeTable tableType="thematic">${field('Value', 0, 5)}${field('Count', 1, 1)}${field('Land', 2, 2)}${field('R', 0, 6)}${field('G', 0, 7)}${field('B', 0, 8)}
      ${row(11, 40, 'Water &amp; ice', 70, 107, 159)}${row(42, 60, 'Forest', 28, 95, 44)}</GDALRasterAttributeTable></PAMRasterBand></PAMDataset>`
    expect(auxiliaryValues(xml)).toEqual({
      fields: ['Land'],
      rows: [
        { value: 11, count: 40, color: '#466b9f', names: { Land: 'Water & ice' } },
        { value: 42, count: 60, color: '#1c5f2c', names: { Land: 'Forest' } },
      ],
    })
  })
  it('reads category names with the colour table', () => {
    const xml = `<PAMRasterBand band="1"><ColorInterp>Palette</ColorInterp><ColorTable><Entry c1="0" c2="0" c3="0" c4="0"/><Entry c1="255" c2="0" c3="16" c4="255"/></ColorTable><CategoryNames><Category/><Category>Built</Category></CategoryNames></PAMRasterBand>`
    expect(auxiliaryValues(xml)).toEqual({
      fields: ['Category'],
      rows: [{ value: 1, color: '#ff0010', names: { Category: 'Built' } }],
    })
  })
  it('has nothing to say of statistics alone', () => {
    expect(
      auxiliaryValues(
        '<PAMDataset><PAMRasterBand band="1"><Metadata><MDI key="STATISTICS_MEAN">4</MDI></Metadata></PAMRasterBand></PAMDataset>',
      ),
    ).toBeNull()
  })
})

describe('dbfValues', () => {
  it('reads the value table of ArcGIS, colours as shares of 1', () => {
    const columns: [string, string, number][] = [['Value', 'N', 5], ['Count', 'N', 6], ['Class', 'C', 8], ['Red', 'F', 5], ['Green', 'F', 5], ['Blue', 'F', 5]] // prettier-ignore
    const rows = [[1, 12, 'Forêt', '0.5', '1', '0'], [7, 3, 'Water', '0', '0', '1']] // prettier-ignore
    const start = 33 + 32 * columns.length
    const width = 1 + columns.reduce((sum, [, , size]) => sum + size, 0)
    const out = new Uint8Array(start + width * rows.length).fill(32)
    out.fill(0, 0, start)
    const view = new DataView(out.buffer)
    view.setUint32(4, rows.length, true)
    view.setUint16(8, start, true)
    view.setUint16(10, width, true)
    const latin = (text: string, at: number) => [...text].forEach((c, i) => (out[at + i] = c.charCodeAt(0)))
    columns.forEach(([name, type, size], i) => {
      latin(name, 32 + i * 32)
      latin(type, 32 + i * 32 + 11)
      out[32 + i * 32 + 16] = size
    })
    out[start - 1] = 0x0d
    rows.forEach((cells, r) => {
      let at = start + r * width + 1
      cells.forEach((cell, i) => {
        latin(String(cell), at)
        at += columns[i][2]
      })
    })
    expect(dbfValues(out)).toEqual({
      fields: ['Class'],
      rows: [
        { value: 1, count: 12, color: '#80ff00', names: { Class: 'Forêt' } },
        { value: 7, count: 3, color: '#0000ff', names: { Class: 'Water' } },
      ],
    })
  })
})

describe('hillshadeGrid', () => {
  // The worked example of Esri's "How Hillshade works": cells of 5, light from 315 at 45, the middle is 154.
  const example = [2450, 2461, 2483, 2452, 2461, 2483, 2447, 2455, 2477]
  it('gives the answer of the worked example', () => {
    expect(hillshadeGrid(example, 3, 3, { cellX: 5, cellY: 5 })[4]).toBe(154)
  })
  it('lights flat ground by the height of the light alone, and leaves no data dark', () => {
    const flat = hillshadeGrid([5, 5, 5, 5, NaN, 5, 5, 5, 5], 3, 3, { cellX: 1, cellY: 1 })
    expect([flat[0], flat[4]]).toEqual([180, 0])
  })
})
