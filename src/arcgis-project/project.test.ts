import { describe, expect, it } from 'vitest'
import { stored, writeSevenZip } from '../archives/seven-zip.test.helper'
import { createZip } from '../export/zip'
import {
  filesOfSource,
  isArcgisFile,
  layeredLook,
  plainLook,
  rampColors,
  readArcgisProject,
  resolvePath,
  sourcesNeeded,
  type ProjectLayer,
  type ProjectSymbol,
} from '.'
import { parseCim } from './cim'
import { colorOf, rampOf } from './colors'
import { rendererOf } from './renderers'
import { sourcesOf } from './sources'
import type { MarkerLayer } from '../layout/symbol-layers'
import { symbolOf } from './symbols'

const encode = (text: string) => new TextEncoder().encode(text)
const zip = (files: Record<string, unknown>) =>
  createZip(Object.entries(files).map(([name, data]) => ({ name, data: encode(typeof data === 'string' ? data : JSON.stringify(data)) }))) // prettier-ignore
const rgb = (...values: number[]) => ({ type: 'CIMRGBColor', values })
const reference = (symbol: object) => ({ type: 'CIMSymbolReference', symbol })
const polygon = (...symbolLayers: object[]) => reference({ type: 'CIMPolygonSymbol', symbolLayers })
const stroke = (color: object, width: number, more: object = {}) => ({ type: 'CIMSolidStroke', enable: true, color, width, ...more }) // prettier-ignore
const fill = (color: object, more: object = {}) => ({ type: 'CIMSolidFill', enable: true, color, ...more })
const gdb = (dataset: string, more: object = {}) => ({
  type: 'CIMStandardDataConnection',
  workspaceConnectionString: 'DATABASE=..\\commondata\\town.gdb',
  workspaceFactory: 'FileGDB',
  dataset,
  datasetType: 'esriDTFeatureClass',
  ...more,
})

const project = {
  type: 'CIMGISProject',
  moduleSettings: [
    { type: 'CIMModuleSettings', moduleName: 'esri_mapping' },
    { type: 'CIMModuleSettings', moduleName: 'esri_geoprocessing', settingsXML: '<gp_project_root ver="1">\r\n<gallery/><environments>\r\n<env name="cellSize">30</env><env name="snapRaster">.\\Town &amp; land.gdb\\hills</env></environments></gp_project_root>' }, // prettier-ignore
  ],
  views: [
    { type: 'CIMTableView' },
    { type: 'CIMMapView', viewableObjectPath: 'CIMPATH=Town/Town.json', camera: { type: 'CIMViewCamera', x: 10, y: 20, z: 'NaN', scale: 5000, heading: 30, viewportWidth: 400, viewportHeight: 200 } }, // prettier-ignore
  ],
  projectItems: [
    { type: 'CIMProjectItem', itemType: 'Map', name: 'Hills', catalogPath: 'CIMPATH=hills.json' },
    { type: 'CIMProjectItem', itemType: 'Map', name: 'Town', catalogPath: 'CIMPATH=Town/Town.json' },
    { type: 'CIMProjectItem', itemType: 'Notebook', name: 'Counts.ipynb', catalogPath: 'Counts.ipynb' },
  ],
}
const town = {
  type: 'CIMMap',
  name: 'Town',
  uRI: 'CIMPATH=Town/Town.json',
  mapType: 'Map',
  layers: ['CIMPATH=Town/group.json', 'CIMPATH=Town/base.json'],
  standaloneTables: ['CIMPATH=Town/Counts.json'],
  spatialReference: { wkid: 102100, latestWkid: 3857 },
  bookmarks: [{ type: 'CIMBookmark', name: 'Centre', description: 'The square', camera: { x: 1, y: 2, scale: 2000, viewportWidth: -1 }, location: { xmin: 0, ymin: 0, xmax: 2, ymax: 4, spatialReference: { wkid: 4326 } } }], // prettier-ignore
}
const roads = {
  type: 'CIMFeatureLayer',
  name: 'Roads',
  uRI: 'CIMPATH=Town/roads.json',
  visibility: false,
  transparency: 40,
  minScale: 100000,
  maxScale: 0,
  featureBlendingMode: 'Screen',
  blendingMode: 'Multiply',
  labelVisibility: true,
  featureTable: {
    type: 'CIMFeatureTable',
    displayField: 'NAME',
    editable: true,
    definitionExpression: "KIND = 'main'",
    definitionExpressionName: 'Main',
    definitionFilterChoices: [
      { type: 'CIMDefinitionFilter', name: 'Main', definitionExpression: "KIND = 'main'" },
      { type: 'CIMDefinitionFilter', name: 'Long', definitionExpression: 'LEN > 5' },
    ],
    fieldDescriptions: [
      { type: 'CIMFieldDescription', alias: 'Road name', fieldName: 'NAME', visible: true },
      { type: 'CIMFieldDescription', alias: 'Shape', fieldName: 'SHAPE', visible: false, readOnly: true },
    ],
    dataConnection: gdb('Roads', { featureDataset: 'Transport' }),
  },
  labelClasses: [
    {
      type: 'CIMLabelClass',
      name: 'Names',
      expression: '[NAME]',
      expressionEngine: 'VBScript',
      whereClause: 'LEN > 1',
      minimumScale: 50000,
      visibility: true,
      maplexLabelPlacementProperties: { linePlacementMethod: 'OffsetCurvedFromLine', canStackLabel: true },
      textSymbol: reference({ type: 'CIMTextSymbol', fontFamilyName: 'Tahoma', fontStyleName: 'Bold Italic', height: 9, haloSize: 1, haloSymbol: { type: 'CIMPolygonSymbol', symbolLayers: [fill(rgb(255, 255, 255, 100))] }, symbol: { type: 'CIMPolygonSymbol', symbolLayers: [fill(rgb(10, 20, 30, 100))] } }), // prettier-ignore
    },
  ],
  renderer: {
    type: 'CIMSimpleRenderer',
    symbol: reference({
      type: 'CIMLineSymbol',
      symbolLayers: [
        stroke(rgb(255, 0, 0, 100), 1.5, { effects: [{ type: 'CIMGeometricEffectDashes', dashTemplate: [5, 2] }] }),
        stroke(rgb(0, 0, 0, 100), 3),
      ],
    }),
  },
}
const aprx = {
  'GISProject.json': project,
  'DocumentInfo.xml': `<CIMDocumentInfo xsi:type='typens:CIMDocumentInfo'><Version>3.4.0</Version></CIMDocumentInfo>`,
  'Metadata/1.xml': '<metadata',
  'hills.json': { type: 'CIMMap', name: 'Hills', uRI: 'CIMPATH=hills.json', mapType: 'Scene', layers: [] },
  'town/town.json': town,
  'town/group.json': { type: 'CIMGroupLayer', name: 'Transport', uRI: 'CIMPATH=Town/group.json', visibility: true, expanded: true, layers: ['CIMPATH=Town/roads.json', 'CIMPATH=Town/gone.json'] }, // prettier-ignore
  'town/roads.json': roads,
  'town/base.json': { type: 'CIMTiledServiceLayer', name: 'Topographic', layerType: 'BasemapBackground', visibility: true }, // prettier-ignore
  'town/counts.json': { type: 'CIMStandaloneTable', name: 'counts.csv', dataConnection: gdb('counts.csv', { workspaceFactory: 'DelimitedTextFile', workspaceConnectionString: 'DATABASE=.', datasetType: 'esriDTTable' }) }, // prettier-ignore
}

describe('readArcgisProject', () => {
  it('describes a scene with its ground, its light and the heights of its layers, as each version writes them', async () => {
    const ground = { type: 'CIMLayerElevationSurface', elevationSurfaceLayerURI: 'CIMPATH=Hills/ground.json' }
    const layer = (name: string, more: object) => ({ type: 'CIMFeatureLayer', name, uRI: `CIMPATH=Hills/${name}.json`, layer3DProperties: { verticalExaggeration: 1, verticalUnit: { uwkid: 9003 } }, ...more }) // prettier-ignore
    const now = {
      type: 'CIMMapDocument',
      mapDefinition: {
        type: 'CIMMap', name: 'Hills', uRI: 'CIMPATH=Hills/Hills.json', mapType: 'Scene', defaultViewingMode: 'SceneGlobal', groundElevationSurfaceLayer: 'CIMPATH=Hills/ground.json',
        layers: ['houses', 'wires', 'planes'].map((name) => `CIMPATH=Hills/${name}.json`),
        illumination: { illuminationSource: 'AbsoluteSunPosition', sunAzimuth: 200, sunAltitude: 30 },
        defaultCamera: { x: 1, y: 2, z: 300, heading: 10, pitch: -40 },
      },
      layerDefinitions: [
        layer('houses', { layerElevation: ground, featureElevationExpression: '0', extrusion: { extrusionType: 'MaxZ', extrusionExpression: '[HGT]', extrusionUnit: { uwkid: 9002 } } }),
        layer('wires', { layerElevation: { ...ground, offsetZ: 2 }, featureElevationExpression: '0', featureElevationExpressionInfo: { expression: '$feature.UP * 2' } }),
        layer('planes', { featureElevationExpression: 'Shape.Z' }),
      ],
      elevationSurfaceLayerDefinitions: [
        { type: 'CIMElevationSurfaceLayer', name: 'Ground', uRI: 'CIMPATH=Hills/ground.json', elevationMode: 'BaseGlobeSurface', verticalExaggeration: 2, enableSurfaceShading: true, elevationSourceLayers: ['CIMPATH=Hills/dem.json'] },
        { type: 'CIMRasterLayer', name: 'dem', uRI: 'CIMPATH=Hills/dem.json', dataConnection: gdb('dem', { datasetType: 'esriDTRasterDataset' }) },
      ],
    } // prettier-ignore
    const read = await readArcgisProject('Hills.mapx', new Blob([JSON.stringify(now)]))
    const [{ kind, scene, layers, view }] = read.maps
    expect([kind, view]).toEqual(['scene', { x: 1, y: 2, rotation: 10, pitch: -40 }])
    expect(scene).toMatchObject({ global: true, sun: { azimuth: 200, altitude: 30 }, ground: { id: 'Hills/ground.json', visible: true, exaggeration: 2, shaded: true } }) // prettier-ignore
    expect(scene!.ground!.sources).toMatchObject([{ name: 'dem', visible: true, source: { kind: 'file', dataset: 'dem', holds: 'raster' } }]) // prettier-ignore
    expect(layers.map(({ heights, extrusion }) => [heights, extrusion])).toEqual([
      [{ surface: 'Hills/ground.json', unit: 9003, exaggeration: 1 }, { type: 'max', expression: '[HGT]', arcade: false, unit: 9002 }],
      [{ surface: 'Hills/ground.json', by: { expression: '$feature.UP * 2', arcade: true }, offset: 2, unit: 9003, exaggeration: 1 }, undefined],
      [{ by: 'z', unit: 9003, exaggeration: 1 }, undefined],
    ]) // prettier-ignore
    // ArcGIS Pro 2 kept the surfaces in the map.
    const before = { type: 'CIMMapDocument', mapDefinition: { type: 'CIMMap', name: 'Hills', mapType: 'Scene', defaultViewingMode: 'SceneLocal', elevationSurfaces: [{ elevationMode: 'BaseGlobeSurface', mapElevationID: '{8}', baseSources: [{ dataConnection: gdb('dem', { datasetType: 'esriDTRasterDataset' }), verticalUnit: { uwkid: 9002 } }] }] } } // prettier-ignore
    const old = (await readArcgisProject('Hills.mapx', new Blob([JSON.stringify(before)]))).maps[0].scene
    expect(old).toMatchObject({ global: false, ground: { id: '{8}', sources: [{ unit: 9002, source: { dataset: 'dem' } }] } }) // prettier-ignore
  })

  it('describes the maps of a project, their layers in order and where the data lies', async () => {
    const read = await readArcgisProject('Town.aprx', new Blob([zip(aprx)]))
    expect(read).toMatchObject({ kind: 'project', name: 'Town', version: '3.4.0', damaged: [], files: [] })
    expect(read.maps.map(({ name, kind }) => [name, kind])).toEqual([['Hills', 'scene'], ['Town', 'map']]) // prettier-ignore
    expect(read.environments).toEqual({ cellSize: '30', snapRaster: '.\\Town & land.gdb\\hills' })
    expect(read.items).toEqual([{ kind: 'notebook', name: 'Counts.ipynb' }])
    expect(read.activeMap).toBe('Town/Town.json')
    const map = read.maps[1]
    expect(map.crs).toEqual({ wkid: 3857 })
    expect(map.view).toEqual({ x: 10, y: 20, scale: 5000, rotation: 30, width: 400, height: 200 })
    expect(map.bookmarks).toEqual([
      { name: 'Centre', about: 'The square', view: { x: 1, y: 2, scale: 2000, rotation: 0 }, extent: { xmin: 0, ymin: 0, xmax: 2, ymax: 4, crs: { wkid: 4326 } } }, // prettier-ignore
    ])
    expect(map.layers.map(({ name, kind, basemap }) => [name, kind, basemap])).toEqual([['Transport', 'group', false], ['Topographic', 'tiles', true]]) // prettier-ignore
    expect(map.tables[0].source).toMatchObject({ kind: 'file', workspace: '', dataset: 'counts.csv', holds: 'table' })
    const [layer] = map.layers[0].layers!
    expect(layer).toMatchObject({
      name: 'Roads',
      visible: false,
      transparency: 40,
      minScale: 100000,
      blend: 'Multiply',
      featureBlend: 'Screen',
      displayField: 'NAME',
      editable: true,
      activeQuery: 'Main',
      queries: [{ name: 'Main', where: "KIND = 'main'" }, { name: 'Long', where: 'LEN > 5' }], // prettier-ignore
      fields: [{ name: 'NAME', alias: 'Road name', visible: true, readOnly: false }, { name: 'SHAPE', alias: 'Shape', visible: false, readOnly: true }], // prettier-ignore
      source: { kind: 'file', type: 'FileGDB', workspace: '../commondata/town.gdb', dataset: 'Roads', featureDataset: 'Transport', holds: 'features' }, // prettier-ignore
    })
    expect(layer).not.toHaveProperty('maxScale')
    expect(layer.labels).toEqual({
      on: true,
      classes: [
        {
          name: 'Names',
          on: true,
          expression: '[NAME]',
          language: 'VBScript',
          where: 'LEN > 1',
          minScale: 50000,
          font: { family: 'Tahoma', size: 9, bold: true, italic: true, color: { hex: '#0a141e', alpha: 1 }, halo: { color: { hex: '#ffffff', alpha: 1 }, size: 1 } }, // prettier-ignore
          placement: { line: 'OffsetCurvedFromLine' },
          standard: {},
          stack: true,
          outside: false,
          overrun: 0,
        },
      ],
    })
    expect(layer.renderer?.type === 'simple' && plainLook(layer.renderer.symbol!)).toEqual({
      line: { hex: '#ff0000', alpha: 1 },
      width: 1.5,
      dash: [5, 2],
      casing: { color: { hex: '#000000', alpha: 1 }, width: 3 },
      lost: [],
    })
    expect(sourcesNeeded([...map.layers, ...map.tables]).map((s) => s.dataset)).toEqual(['Roads', 'counts.csv'])
  })

  it('opens the newest project of a package, and finds its data', async () => {
    const pack = {
      'p20/Town.aprx': zip({ 'GISProject.json': project }),
      'p30/Town.aprx': zip(aprx),
      'commondata/town.gdb/a00000001.gdbtable': 'x',
      'commondata/userdata/other.lyrx': '{}',
      'p30/counts.csv': 'a\n1',
      'esriinfo/iteminfo.xml': '<ESRI_ItemInformation/>',
    }
    for (const file of [writeSevenZip([stored(pack)]), new Blob([zipOf(pack)])]) {
      const read = await readArcgisProject('download', file)
      expect([read.name, read.path, read.maps.length]).toEqual(['Town', 'p30/Town.aprx', 2])
      expect(read.files.some((f) => f.path.startsWith('esriinfo'))).toBe(false)
      const needed = sourcesNeeded([...read.maps[1].layers, ...read.maps[1].tables])
      expect(needed.map((source) => filesOfSource(source, read.files).map((f) => f.path))).toEqual([
        ['commondata/town.gdb/a00000001.gdbtable'],
        ['p30/counts.csv'],
      ])
    }
  })

  it('reads a layer file and a map file', async () => {
    const layers = await readArcgisProject('Roads.lyrx', new Blob([JSON.stringify({ type: 'CIMLayerDocument', version: '3.0.0', layers: ['CIMPATH=Town/roads.json'], layerDefinitions: [roads] })])) // prettier-ignore
    expect([layers.kind, layers.name, layers.layers.map((l) => l.name)]).toEqual(['layer', 'Roads', ['Roads']])
    const map = await readArcgisProject('Town.mapx', new Blob([JSON.stringify({ type: 'CIMMapDocument', mapDefinition: { ...town, layers: ['CIMPATH=Town/roads.json'] }, layerDefinitions: [roads] })])) // prettier-ignore
    expect([map.kind, map.maps[0].layers[0].name]).toEqual(['map', 'Roads'])
  })

  it('says what is wrong with other files', async () => {
    const read = (blob: Blob) => readArcgisProject('a.ppkx', blob)
    await expect(read(new Blob(['hello']))).rejects.toThrow('not a file of ArcGIS Pro')
    await expect(read(new Blob([zip({ 'a.txt': 'a' })]))).rejects.toThrow('holds no project')
    await expect(read(new Blob([zip({ 'v10/a.mxd': 'a' })]))).rejects.toThrow('ArcMap')
    expect((await read(new Blob([zip({ ...aprx, 'town/roads.json': '{' })]))).damaged).toEqual(['town/roads.json'])
    expect(['a.APRX', 'b.lpkx', 'c.shp'].map(isArcgisFile)).toEqual([true, true, false])
  })
})
const zipOf = (files: Record<string, string | Uint8Array>) =>
  createZip(
    Object.entries(files).map(([name, data]) => ({ name, data: typeof data === 'string' ? encode(data) : data })),
  )

describe('CIM as XML', () => {
  it('comes out as the JSON does', () => {
    const xml = `<?xml version="1.0"?><CIMMap xsi:type='typens:CIMMap' xmlns:xsi='x'><Name>A &amp; B&#233;</Name><URI>map/map.xml</URI>
      <Layers xsi:type='typens:ArrayOfString'><String>a</String><String>b</String></Layers>
      <DefaultExtent xsi:type='typens:EnvelopeN'><XMin>1</XMin><SpatialReference><LatestWKID>2193</LatestWKID></SpatialReference></DefaultExtent>
      <Empty></Empty><Expanded>true</Expanded><Nothing xsi:nil="true"/></CIMMap>`
    expect(parseCim(xml)).toEqual({
      type: 'CIMMap',
      name: 'A & Bé',
      uRI: 'map/map.xml',
      layers: ['a', 'b'],
      defaultExtent: { type: 'EnvelopeN', xmin: '1', spatialReference: { latestWkid: '2193' } },
      empty: '',
      expanded: 'true',
      nothing: null,
    })
    expect(() => parseCim('<a><b></a>')).toThrow('damaged')
  })
})

describe('colours', () => {
  it('reads every colour model', () => {
    const hex = (type: string, ...values: number[]) => colorOf({ type, values })
    expect(hex('CIMRGBColor', 1, 2, 255, 50)).toEqual({ hex: '#0102ff', alpha: 0.5 })
    expect(hex('CIMRGBColor', 1, 2, 255, 255)?.alpha).toBe(1)
    expect(hex('CIMHSVColor', 120, 100, 50, 100)?.hex).toBe('#008000')
    expect(hex('CIMHSLColor', 240, 100, 75, 100)?.hex).toBe('#8080ff')
    expect(hex('CIMCMYKColor', 0, 100, 0, 50, 100)?.hex).toBe('#800080')
    expect(hex('CIMGrayColor', 128, 25)).toEqual({ hex: '#808080', alpha: 0.25 })
    expect(hex('CIMLABColor', 100, 0, 0, 100)?.hex).toMatch(/^#f[ef]f[ef]f[ef]$/)
  })
  it('runs ramps from stop to stop, the way round the wheel they say', () => {
    const linear = (from: object, to: object) => ({
      type: 'CIMLinearContinuousColorRamp',
      fromColor: from,
      toColor: to,
    })
    const parts = rampOf({ type: 'CIMMultipartColorRamp', weights: [1, 3], colorRamps: [linear(rgb(0, 0, 0, 100), rgb(200, 0, 0, 100)), linear(rgb(200, 0, 0, 100), rgb(200, 200, 0, 100))] })! // prettier-ignore
    expect(parts.stops.map(([at, c]) => [at, c.hex])).toEqual([[0, '#000000'], [0.25, '#c80000'], [1, '#c8c800']]) // prettier-ignore
    expect(rampColors(parts, 3).map((c) => c.hex)).toEqual(['#000000', '#c84300', '#c8c800'])
    const polar = (polarDirection: string) => rampOf({ type: 'CIMPolarContinuousColorRamp', polarDirection, fromColor: { type: 'CIMHSVColor', values: [0, 100, 100, 100] }, toColor: { type: 'CIMHSVColor', values: [120, 100, 100, 100] } })!.stops[4][1].hex // prettier-ignore
    expect([polar('Clockwise'), polar('Counterclockwise'), polar('Auto')]).toEqual(['#ffff00', '#0000ff', '#ffff00'])
  })
})

const box = { xmin: -5, ymin: -5, xmax: 5, ymax: 5 }
const vector = (size: number, geometry: object, symbolLayers: object[], more: object = {}) => ({ type: 'CIMVectorMarker', enable: true, size, frame: box, markerGraphics: [{ type: 'CIMMarkerGraphic', geometry, symbol: { type: 'CIMPolygonSymbol', symbolLayers } }], ...more }) // prettier-ignore
const point = (...symbolLayers: object[]): ProjectSymbol =>
  symbolOf(reference({ type: 'CIMPointSymbol', symbolLayers }))!
const circle = { curveRings: [[[0, 5], { a: [[0, 5], [0, 0], 0, 1] }]] } // prettier-ignore

describe('symbols', () => {
  it('names the usual marker shapes and measures them in points', () => {
    const paint = [stroke(rgb(0, 0, 0, 100), 1), fill(rgb(255, 0, 0, 100))]
    const look = (geometry: object) => plainLook(point(vector(8, geometry, paint)))
    const { parts, ...round } = look(circle)
    expect(round).toEqual({ shape: 'circle', size: expect.closeTo(8, 1) as number, width: 1, fill: { hex: '#ff0000', alpha: 1 }, line: { hex: '#000000', alpha: 1 }, lost: [] }) // prettier-ignore
    expect(parts).toHaveLength(1)
    expect(look({ rings: [[[-5, -5], [-5, 5], [5, 5], [5, -5], [-5, -5]]] }).shape).toBe('square') // prettier-ignore
    expect(look({ rings: [[[0, 5], [5, 0], [0, -5], [-5, 0], [0, 5]]] }).shape).toBe('diamond') // prettier-ignore
    expect(look({ rings: [[[0, 5], [5, -5], [-5, -5], [0, 5]]] }).shape).toBe('triangle') // prettier-ignore
    expect(look({ rings: [[[0, 5], [5, -5], [0, 0], [-5, -5], [0, 5]]] }).shape).toBe('other') // prettier-ignore
  })
  it('stacks markers from the lowest up, moved, turned and scaled', () => {
    const small = vector(4, { rings: [[[0, 0], [5, 0], [5, 5], [0, 0]]] }, [stroke(rgb(0, 0, 0, 100), 2)], { offsetX: 1, rotation: 90, scaleSymbolsProportionally: true }) // prettier-ignore
    const { parts, shape } = plainLook(point(small, vector(10, circle, [fill(rgb(1, 1, 1, 100))])))
    expect(shape).toBe('other')
    expect(parts?.map((part) => part.name)).toEqual(['circle', 'other'])
    expect(parts![1].stroke!.width).toBeCloseTo(0.8)
    const [, corner] = parts![1].shape.rings[0]
    expect(corner[0]).toBeCloseTo(1)
    expect(corner[1]).toBeCloseTo(2)
  })
  it('keeps clear outlines, hatches and pictures apart, and names what it leaves', () => {
    const area = (...layers: object[]) => plainLook(symbolOf(polygon(...layers))!)
    expect(area(stroke(rgb(1, 1, 1, 0), 1), fill(rgb(9, 9, 9, 60)))).toEqual({ fill: { hex: '#090909', alpha: 0.6 }, width: 0, lost: [] }) // prettier-ignore
    expect(area(fill(rgb(9, 9, 9, 100), { effects: [{ type: 'CIMGeometricEffectDonut' }] }))).toEqual({ width: 0, lost: ['Donut effect'] }) // prettier-ignore
    const line = { type: 'CIMLineSymbol', symbolLayers: [stroke(rgb(0, 0, 0, 100), 1)] }
    expect(area({ type: 'CIMHatchFill', enable: true, lineSymbol: line, rotation: 45, separation: 4 }).hatch).toMatchObject({ angle: 45, separation: 4 }) // prettier-ignore
    const picture = area({ type: 'CIMPictureFill', enable: true, url: 'data:x', height: 72, colorSubstitutions: [{ oldColor: rgb(0, 0, 0, 100), newColor: rgb(255, 0, 0, 100) }] }) // prettier-ignore
    expect(picture.picture).toEqual({ kind: 'picture', url: 'data:x', height: 72, swaps: [['#000000', { hex: '#ff0000', alpha: 1 }]] }) // prettier-ignore
    expect(area(fill(rgb(1, 1, 1, 100), { enable: false }), { type: 'CIMWaterFill', enable: true }).lost).toEqual(['WaterFill']) // prettier-ignore
  })
})

describe('symbols layer by layer', () => {
  it('keeps the sizes of effects, ends, corners and dashes', () => {
    const line = symbolOf({ type: 'CIMLineSymbol', effects: [{ type: 'CIMGeometricEffectOffset', offset: 2 }], symbolLayers: [
      stroke(rgb(255, 255, 255, 100), 1, { capStyle: 'Round', joinStyle: 'Miter' }),
      stroke(rgb(0, 0, 0, 50), 3, { capStyle: 'Butt', effects: [{ type: 'CIMGeometricEffectDashes', dashTemplate: [6, 2] }, { type: 'CIMGeometricEffectWave' }] }),
    ] })! // prettier-ignore
    const effects = [{ type: 'offset', offset: 2 }]
    expect(layeredLook(line)).toEqual({
      layers: [
        { kind: 'stroke', color: '#ffffff', width: 1, cap: 'round', join: 'miter', effects },
        { kind: 'stroke', color: '#000000', opacity: 0.5, width: 3, cap: 'butt', dash: [6, 2], effects },
      ],
      lost: ['Wave effect'],
    })
    const sizes = [{ scale: 5000, size: 3 }, { scale: 100000, size: 1 }] // prettier-ignore
    expect(symbolOf({ type: 'CIMSymbolReference', symbol: { type: 'CIMLineSymbol', symbolLayers: [] }, scaleDependentSizeVariation: sizes })?.sizes).toEqual(sizes) // prettier-ignore
    const area = symbolOf(polygon(fill(rgb(9, 9, 9, 100), { effects: [{ type: 'CIMGeometricEffectDonut', width: 6 }] }), fill(rgb(1, 1, 1, 0))))! // prettier-ignore
    expect(layeredLook(area)).toEqual({ layers: [{ kind: 'fill', color: '#090909', effects: [{ type: 'donut', width: 6 }] }], lost: [] }) // prettier-ignore
  })
  it('places markers along lines and in areas, their shapes in shares of the size', () => {
    const place = (markerPlacement: object, type = 'CIMLineSymbol') => layeredLook(symbolOf({ type, symbolLayers: [vector(8, circle, [fill(rgb(255, 0, 0, 100)), stroke(rgb(0, 0, 0, 100), 1)], { markerPlacement })] })!) // prettier-ignore
    const { layers, lost } = place({ type: 'CIMMarkerPlacementAlongLineSameSize', placementTemplate: [10, 20], angleToLine: true }) // prettier-ignore
    expect(lost).toEqual([])
    expect(layers[0]).toMatchObject({ kind: 'marker', shape: 'circle', size: 8, fill: '#ff0000', outline: '#000000', width: 1, placement: { at: 'along', spacing: 15, angled: true } }) // prettier-ignore
    const [piece] = (layers[0] as MarkerLayer).parts!
    expect(piece).toMatchObject({ closed: true, fill: 'fill', stroke: 'outline' })
    expect(Math.max(...piece.rings[0].map(([, y]) => y))).toBeCloseTo(0.5)
    expect(place({ type: 'CIMMarkerPlacementInsidePolygon', gridType: 'Fixed', stepX: 12, stepY: 9, shiftOddRows: true }, 'CIMPolygonSymbol').layers[0]).toMatchObject({ placement: { at: 'fill', stepX: 12, stepY: 9, shifted: true } }) // prettier-ignore
    expect(place({ type: 'CIMMarkerPlacementAtRatioPositions' }).lost).toEqual(['AtRatioPositions markers'])
  })
})

describe('renderers', () => {
  it('reads class breaks from the lowest up', () => {
    const breaks = [30, 10, 20].map((upperBound) => ({ upperBound, label: `to ${upperBound}`, symbol: polygon(fill(rgb(upperBound, 0, 0, 100))) })) // prettier-ignore
    const read = rendererOf({ type: 'CIMClassBreaksRenderer', classBreakType: 'GraduatedColor', field: 'T.POP', classificationMethod: 'Quantile', minimumBreak: 1, normalizationField: 'T.AREA', normalizationType: 'Field', breaks }) // prettier-ignore
    expect(read).toMatchObject({ type: 'breaks', by: 'color', field: 'POP', method: 'Quantile', min: 1, normalization: { by: 'field', field: 'AREA' }, descending: true }) // prettier-ignore
    expect(read?.type === 'breaks' && read.classes.map((c) => [c.upper, c.label])).toEqual([[10, 'to 10'], [20, 'to 20'], [30, 'to 30']]) // prettier-ignore
  })
  it('reads unique values, with those that share a symbol', () => {
    const classes = [
      { label: 'Both', visible: true, values: [{ fieldValues: ['a'] }, { fieldValues: ['b'] }], symbol: polygon() },
    ]
    const read = rendererOf({ type: 'CIMUniqueValueRenderer', fields: ['KIND'], groups: [{ heading: 'Kind', classes }], useDefaultSymbol: true, defaultLabel: 'Rest', defaultSymbol: polygon() }) // prettier-ignore
    expect(read).toMatchObject({ type: 'unique', fields: ['KIND'], groups: [{ heading: 'Kind', classes: [{ label: 'Both', values: [['a'], ['b']], visible: true }] }], others: { label: 'Rest' } }) // prettier-ignore
  })
  it('reads unclassed colours, heat maps and rasters', () => {
    const ramp = {
      type: 'CIMLinearContinuousColorRamp',
      fromColor: rgb(0, 0, 0, 100),
      toColor: rgb(255, 255, 255, 100),
    }
    expect(rendererOf({ type: 'CIMClassBreaksRenderer', classBreakType: 'UnclassedColor', field: 'A', visualVariables: [{ type: 'CIMColorVisualVariable', minValue: 2, maxValue: 9, colorRamp: ramp }], breaks: [{ symbol: polygon() }] })).toMatchObject({ type: 'unclassed', field: 'A', min: 2, max: 9 }) // prettier-ignore
    expect(rendererOf({ type: 'CIMHeatMapRenderer', radius: 12, colorScheme: ramp, autoAdjustPixelIntensity: true })).toMatchObject({ type: 'heat', radius: 12, dynamic: true }) // prettier-ignore
    expect(rendererOf({ type: 'CIMRasterStretchColorizer', stretchType: 'PercentMinimumMaximum', minPercent: 0.5, maxPercent: 2, invert: true, gammaValue: 3, colorRamp: ramp })).toMatchObject({ type: 'stretch', stretch: 'PercentMinimumMaximum', clip: [0.5, 2], invert: true, gamma: 1 }) // prettier-ignore
    expect(rendererOf({ type: 'CIMRasterClassifyColorizer', field: 'Value', classBreaks: [{ upperBound: 5, label: 'low', color: rgb(1, 2, 3, 100) }] })).toMatchObject({ type: 'rasterBreaks', classes: [{ upper: 5, label: 'low', color: { hex: '#010203' } }] }) // prettier-ignore
    expect(rendererOf({ type: 'CIMDotDensityRenderer' })).toEqual({ type: 'other', name: 'DotDensityRenderer' })
  })
})

describe('sources', () => {
  it('works out paths', () => {
    expect(resolvePath('p30', '..\\commondata\\a.gdb')).toBe('commondata/a.gdb')
    expect(resolvePath('', '..\\a.gdb')).toBe('../a.gdb')
    expect(resolvePath('p30', 'C:\\data\\.\\a.gdb')).toBe('C:/data/a.gdb')
    expect(resolvePath('p30', '\\\\server\\share\\a.gdb')).toBe('//server/share/a.gdb')
    expect(resolvePath('', '.')).toBe('')
  })
  it('takes joins and tables of points apart', () => {
    const join = { type: 'CIMRelQueryTableDataConnection', sourceTable: gdb('Towns'), destinationTable: gdb('Counts', { datasetType: 'esriDTTable' }), primaryKey: 'TOWN_ID', foreignKey: 'Towns.ID', joinType: 'esriLeftInnerJoin', joinForward: false, oneToFirst: true } // prettier-ignore
    const read = sourcesOf(join, 'p30')
    expect(read.source?.dataset).toBe('Towns')
    expect(read.joins).toMatchObject([{ table: { dataset: 'Counts', holds: 'table' }, field: 'ID', joinField: 'TOWN_ID', keepAll: false, many: false }]) // prettier-ignore
    const events = sourcesOf({ type: 'CIMXYEventDataConnection', xFieldName: 'LON', yFieldName: 'LAT', xYEventTableDataConnection: gdb('stops.csv', { workspaceFactory: 'DelimitedTextFile' }) }, 'p30').source // prettier-ignore
    expect(events).toMatchObject({ kind: 'events', holds: 'features', events: { x: 'LON', y: 'LAT', table: { dataset: 'stops.csv' } } }) // prettier-ignore
  })
  it('finds data by name where it lies in another folder', () => {
    const files = ['Any/Town.gdb/a1', 'Any/Other.gdb/a1', 'Any/lakes.shp', 'Any/lakes.shp.xml', 'Any/lakes.dbf', 'Any/lakes_2.shp'].map((path) => ({ path })) // prettier-ignore
    const of = (more: object) =>
      filesOfSource(sourcesOf(gdb('Lakes.shp', more), 'p30').source!, files).map((f) => f.path)
    expect(of({})).toEqual(['Any/Town.gdb/a1'])
    const zipped = ['Any/Town.gdb.zip', 'Any/Other.zip'].map((path) => ({ path }))
    expect(filesOfSource(sourcesOf(gdb('Lakes'), 'p30').source!, zipped)).toEqual([zipped[0]])
    expect(of({ workspaceFactory: 'Shapefile', workspaceConnectionString: 'DATABASE=.' })).toEqual(['Any/lakes.shp', 'Any/lakes.shp.xml', 'Any/lakes.dbf']) // prettier-ignore
    expect(of({ workspaceFactory: 'FeatureService', workspaceConnectionString: 'URL=https://x/FeatureServer' })).toEqual([]) // prettier-ignore
  })
})

describe('layouts', () => {
  it('measures a page in points from its upper left corner', async () => {
    const frame = (x0: number, y0: number, x1: number, y1: number) => ({ rings: [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]] }) // prettier-ignore
    const text = { type: 'CIMTextSymbol', height: 24, horizontalAlignment: 'Center', fontFamilyName: 'Arial', symbol: { symbolLayers: [fill(rgb(0, 0, 0, 100))] } } // prettier-ignore
    const layout = {
      type: 'CIMLayout',
      name: 'Page',
      uRI: 'CIMPATH=layout/page.json',
      page: { width: 21, height: 29.7, units: { uwkid: 1033 }, guides: [{ position: 1, orientation: 'Horizontal' }, { position: 10.5, orientation: 'Vertical' }] }, // prettier-ignore
      elements: [
        { type: 'CIMMapFrame', name: 'Map Frame', uRI: 'CIMPATH=Town/Town.json', visible: true, frame: frame(1, 1, 20, 28), view: { camera: { x: 5, y: 6, scale: 1000 } }, graphicFrame: { borderSymbol: reference({ type: 'CIMLineSymbol', symbolLayers: [stroke(rgb(0, 0, 0, 100), 1)] }) } }, // prettier-ignore
        { type: 'CIMGroupElement', elements: [{ type: 'CIMGraphicElement', name: 'Title', graphic: { type: 'CIMTextGraphic', text: 'Town', shape: { x: 10.5, y: 29 }, symbol: reference(text) } }] }, // prettier-ignore
        { type: 'CIMTableFrame', name: 'Table', frame: frame(1, 1, 2, 2) },
      ],
    }
    const read = await readArcgisProject('Page.pagx', new Blob([JSON.stringify({ type: 'CIMLayoutDocument', layoutDefinition: layout })])) // prettier-ignore
    expect(read.kind).toBe('layout')
    const [{ page, guides, elements }] = read.layouts
    expect([page.units, Math.round(page.width), Math.round(page.height)]).toEqual(['cm', 595, 842])
    // Pro measures its guides from the lower left.
    expect(guides.map(({ axis, at }) => [axis, Math.round((at / 72) * 254) / 100])).toEqual([['y', 28.7], ['x', 10.5]]) // prettier-ignore
    expect(elements).toMatchObject([
      { kind: 'map', map: 'Town/Town.json', shape: 'rectangle', view: { scale: 1000 }, frame: { line: { width: 1 } } },
      { kind: 'text', text: 'Town', align: 'center', anchor: 'bottom', font: { size: 24, family: 'Arial' } },
      { kind: 'other', type: 'TableFrame' },
    ])
    expect(elements[0].box.y).toBeCloseTo((1.7 * 72) / 2.54)
    expect(elements[1].box).toMatchObject({ width: 0, height: 0 })
  })
})

it('keeps a layer whole through JSON', async () => {
  const read = await readArcgisProject('Town.aprx', new Blob([zip(aprx)]))
  const layers: ProjectLayer[] = read.maps[1].layers
  expect(JSON.parse(JSON.stringify(layers))).toEqual(layers)
})
