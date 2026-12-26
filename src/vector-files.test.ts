import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { albersToLngLat, lngLatToAlbers } from './bc-albers'
import { createVectorFiles, detectDatasets, expandZips, layerGeoJson, type GdalDataset } from './vector-files'
import { zipEntryNames } from './zip-entries'

const picked = (path: string) => ({ path, file: new File([], path.split('/').pop()!) })

describe('finding datasets', () => {
  it('finds .gdb folders and shapefiles in a picked folder, skipping other files', () => {
    const datasets = detectDatasets(
      ['a/P.gdb/a00000001.gdbtable', 'a/P.gdb/gdb', 'a/x.xlsx', 'b/D.shp', 'b/D.dbf', 'b/D.shp.sr.lock'].map(picked),
      't',
    )
    expect(datasets.map((d) => [d.kind, d.label, d.files.length])).toEqual([
      ['gdb', 'P.gdb', 2],
      ['shapefile', 'D.shp', 2],
    ])
  })

  it('looks inside a zip by its directory alone', async () => {
    const zip = new JSZip()
    for (const name of ['out/P.gdb/gdb', 'out/P.gdb/a00000001.gdbtable', 'roads é.shp', '__MACOSX/roads.shp'])
      zip.file(name, 'x'.repeat(2000))
    const bytes = await zip.generateAsync({ type: 'uint8array', comment: 'sent by the district' })
    const file = new File([bytes as Uint8Array<ArrayBuffer>], 'in.zip')
    expect(await zipEntryNames(file)).toContain('roads é.shp')
    const found = await expandZips(detectDatasets([{ file, path: 'in.zip' }], 'z'))
    expect(found.map((d) => [d.kind, d.innerPath])).toEqual([
      ['gdb', 'out/P.gdb'],
      ['zip', 'roads é.shp'],
    ])
  })

  it('leaves a file that is not a zip for GDAL to refuse', async () => {
    const broken = new File(['not a zip at all, whatever its name says'], 'in.zip')
    await expect(zipEntryNames(broken)).rejects.toThrow('not a zip')
    expect(await expandZips(detectDatasets([{ file: broken, path: 'in.zip' }], 'z'))).toHaveLength(1)
  })
})

describe('reading and writing', () => {
  function recorder() {
    const calls: string[][] = []
    let loads = 0
    const files = createVectorFiles(async () => {
      if (++loads === 1) throw new Error('offline')
      return {
        open: async () => ({ datasets: [{ path: '/input/x' }], errors: [] }),
        close: async () => undefined,
        ogrinfo: async () => ({ layers: [] }),
        ogr2ogr: async (_: GdalDataset, options: string[] = []) => {
          calls.push(options)
          return { local: '', real: '' }
        },
        getFileBytes: async () => new TextEncoder().encode('{"type":"FeatureCollection","features":[]}'),
        getOutputFiles: async () => [],
      }
    })
    return { calls, files }
  }

  it('reads in BC Albers to the millimetre, or in the system asked for, and retries a failed download', async () => {
    const { calls, files } = recorder()
    const all = detectDatasets([picked('a.geojson')], 't')
    await expect(files.readLayer(all, all[0], 'a', { fields: [] })).rejects.toThrow('offline')
    await files.readLayer(all, all[0], 'a', { fields: [] })
    await files.readLayer(all, all[0], 'a', { fields: ['ID'], targetEpsg: 4326 })
    expect(calls[0]).toEqual(expect.arrayContaining(['EPSG:3005', 'COORDINATE_PRECISION=3']))
    expect(calls[1]).toEqual(expect.arrayContaining(['EPSG:4326', 'COORDINATE_PRECISION=9', '-select', 'ID']))
  })

  it('leaves heights out of what it reads unless they are asked for, and writes those that are there', async () => {
    const calls: string[][] = []
    const files = createVectorFiles(async () => ({
      open: async (input) => ({
        datasets: Array.from(input as ArrayLike<{ name: string }>, ({ name }) => ({ path: name })),
        errors: [],
      }),
      close: async () => undefined,
      ogrinfo: async () => ({
        layers: ['3D Point', 'MultiPolygonZ', 'Point'].map((type) => ({
          name: type,
          featureCount: 1,
          fields: [],
          geometryFields: [{ type }],
        })),
      }),
      ogr2ogr: async (_: GdalDataset, options: string[] = []) => {
        calls.push(options)
        return { local: '', real: '' }
      },
      getFileBytes: async () => new TextEncoder().encode('{"type":"FeatureCollection","features":[]}'),
      getOutputFiles: async () => [],
    }))
    const all = detectDatasets([picked('a.geojson')], 't')
    expect((await files.listLayers(all, all[0])).map(({ hasZ }) => hasZ)).toEqual([true, true, undefined])
    await files.readLayer(all, all[0], 'a', { fields: [] })
    await files.readLayer(all, all[0], 'a', { fields: [], heights: true })
    expect(calls.map((options) => options.includes('-dim'))).toEqual([true, false])
    const point = (...coordinates: number[]): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } }) // prettier-ignore
    calls.length = 0
    await files.writeGeodatabase('g', [
      { name: 'High', geometry: 'MULTIPOINT', features: [point(1, 2), point(1, 2, 3)] },
      { name: 'Flat', geometry: 'MULTIPOINT', features: [point(1, 2)] },
      { name: 'Empty', geometry: 'MULTILINESTRING', features: [], heights: true },
    ])
    const after = (options: string[], flag: string) => (options.includes(flag) ? options[options.indexOf(flag) + 1] : null) // prettier-ignore
    expect(calls.map((options) => [after(options, '-nlt'), after(options, '-dim')])).toEqual([
      ['MULTIPOINTZ', 'XYZ'],
      ['MULTIPOINT', null],
      ['MULTILINESTRINGZ', 'XYZ'],
    ])
  })

  it('reads an empty date of a shapefile as no value', async () => {
    const row = { SURVEYED: '0000/00/00', SEEN: '0000-00-00', MADE: '2020-05-01', NOTE: '0000-00-00 or later' }
    const read = JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: row, geometry: null }],
    })
    const files = createVectorFiles(async () => ({
      open: async () => ({ datasets: [{ path: '/input/x' }], errors: [] }),
      close: async () => undefined,
      ogrinfo: async () => ({ layers: [] }),
      ogr2ogr: async () => ({ local: '', real: '' }),
      getFileBytes: async () => new TextEncoder().encode(read),
      getOutputFiles: async () => [],
    }))
    const all = detectDatasets([picked('a.shp'), picked('a.dbf')], 't')
    const { features } = await files.readLayer(all, all[0], 'a', { fields: [] })
    expect(features[0].properties).toEqual({ ...row, SURVEYED: null, SEEN: null })
  })

  it('tells the kinds in a layer without a declared type, and reads one of them', async () => {
    const calls: string[][] = []
    const asked = (options: string[]) => options[options.indexOf('-where') + 1] ?? ''
    const held = { a: { POINT: 1, POLYGON: 4 }, b: { POLYGON: 2 }, c: { LINESTRING: 5 } } as const
    const files = createVectorFiles(async () => ({
      open: async () => ({ datasets: [{ path: '/input/x' }], errors: [] }),
      close: async () => undefined,
      ogrinfo: async (_: GdalDataset, options: string[] = []) => {
        const layer = (name: keyof typeof held, featureCount: number) => ({
          name,
          featureCount,
          fields: [],
          geometryFields: [{ type: name === 'c' ? 'Line String' : 'Geometry' }],
        })
        if (options.includes('-al')) return { layers: [layer('a', 5), layer('b', 2), layer('c', 5)] }
        const name = options.at(-1) as keyof typeof held
        const met = Object.entries(held[name]).filter(([type]) => asked(options).includes(`'${type}'`))
        return { layers: [layer(name, met.length ? met[0][1] : 0)] }
      },
      ogr2ogr: async (_: GdalDataset, options: string[] = []) => {
        calls.push(options)
        return { local: '', real: '' }
      },
      getFileBytes: async () => new TextEncoder().encode('{"type":"FeatureCollection","features":[]}'),
      getOutputFiles: async () => [],
    }))
    const all = detectDatasets([picked('a.geojson')], 't')
    const layers = await files.listLayers(all, all[0])
    expect(layers.map(({ geometryType, kinds }) => [geometryType, kinds])).toEqual([
      [
        'Geometry',
        [
          { dimension: 2, featureCount: 4 },
          { dimension: 0, featureCount: 1 },
        ],
      ],
      // Polygons beside multipolygons are one kind.
      ['MultiPolygon', [{ dimension: 2, featureCount: 2 }]],
      ['Line String', undefined],
    ])
    await files.readLayer(all, all[0], 'a', { fields: [], dimension: 0 })
    expect(calls[0]).toEqual(expect.arrayContaining(['MULTIPOINT', "OGR_GEOMETRY IN ('POINT', 'MULTIPOINT')"]))
  })

  it('types columns from the values, not the first row', () => {
    const row = (properties: object) => ({ type: 'Feature', geometry: null as never, properties }) as GeoJSON.Feature
    const json = layerGeoJson({
      name: 'T',
      integers: ['FID'],
      epsg: 4326,
      features: [row({ FID: 3, VPH: 278, Empty: null }), row({ FID: 4, VPH: 12.5, Empty: null })],
    })
    expect(json).toContain('"FID":3,')
    expect(json).toContain('"VPH":278.0')
    expect(json).toContain('EPSG::4326')
    expect(json).not.toContain('Empty')
  })
})

it('BC Albers goes there and back', () => {
  expect(lngLatToAlbers(-126, 45)[0]).toBeCloseTo(1_000_000, 3)
  const [lng, lat] = albersToLngLat(...lngLatToAlbers(-122.75, 53.92))
  expect(lng).toBeCloseTo(-122.75, 9)
  expect(lat).toBeCloseTo(53.92, 9)
})
