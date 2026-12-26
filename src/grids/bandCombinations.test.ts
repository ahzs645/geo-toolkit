import { describe, expect, it } from 'vitest'
import { bandCombinations, indexBands } from './bandCombinations'

const said = (names: string[]) => bandCombinations(names).map((c) => [c.name, c.red, c.green, c.blue].join(' '))
describe('bandCombinations', () => {
  it('goes by the names of the bands', () => {
    expect(said(['Blue', 'Green', 'Red', 'NIR'])).toEqual(['Natural Color 3 2 1', 'Color Infrared 4 3 2'])
    expect(said(['CoastalAerosol', 'Blue', 'Green', 'Red', 'NearInfrared', 'ShortWaveInfrared_1', 'ShortWaveInfrared_2'])).toEqual([
      'Natural Color 4 3 2', 'Color Infrared 5 4 3', 'Vegetation Analysis 6 5 4', 'Agriculture 6 5 2', 'Healthy Vegetation 5 6 2', 'Land/Water Interface 5 6 4', 'Short-Wave Infrared 7 6 4', 'Bathymetric 4 3 1',
    ]) // prettier-ignore
  })
  it('gives the bands of an index by their names', () => {
    const landsat = [
      'CoastalAerosol',
      'Blue',
      'Green',
      'Red',
      'NearInfrared',
      'ShortWaveInfrared_1',
      'ShortWaveInfrared_2',
    ]
    expect(['NIR SWIR2', 'NIR Red', 'Green SWIR', 'NIR Red L', 'NIR RedEdge', 'Landsat TM bands 1 2'].map((order) => indexBands(order, landsat))).toEqual(['5 7', '5 4', '3 6', '5 4 0.5', undefined, undefined]) // prettier-ignore
    expect(indexBands('NIR Red', ['Band_1', 'Band_2'])).toBeUndefined()
  })
  it('takes three or four unnamed bands as an aerial photo has them, and guesses no others', () => {
    expect(said(['Band_1', 'Band_2', 'Band_3', 'Band_4'])).toEqual(['Natural Color 1 2 3', 'Color Infrared 4 1 2'])
    expect(said(['Band_1', 'Band_2', 'Band_3'])).toEqual(['Natural Color 1 2 3'])
    expect(said(['Band_1', 'Band_2', 'Band_3', 'Band_4', 'Band_5'])).toEqual([])
  })
})
