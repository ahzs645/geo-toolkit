// @vitest-environment jsdom
import type { FeatureCollection } from 'geojson'
import JSZip from 'jszip'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { loadPyodide } from 'pyodide'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchKnownPlugin, type KnownPlugin } from './known-plugins.js'
import { createQgisPlugins, type SharedLayer } from './plugins.js'
import type { PyodideLike } from './python-proxy.js'

/** Written for this test. */
const plugin = `
from qgis.core import QgsCoordinateReferenceSystem, QgsFeature, QgsGeometry, QgsProject, QgsVectorLayer
class Plugin:
    def __init__(self, iface):
        self.iface = iface
    def initGui(self):
        roads = QgsProject.instance().mapLayersByName('Roads')[0]
        self.found = [f['name'] for f in roads.selectedFeatures()]
        made = QgsVectorLayer('Point?crs=EPSG:3005&field=road:string', 'Made', 'memory')
        point = QgsFeature(made.fields())
        point.setGeometry(QgsGeometry.fromWkt('POINT(1200000 1000000)'))
        point.setAttributes(['x'])
        made.dataProvider().addFeatures([point])
        QgsProject.instance().addMapLayer(made)
    def edit(self):
        roads = QgsProject.instance().mapLayersByName('Roads')[0]
        roads.startEditing()
        new = QgsFeature(roads.fields())
        new.setGeometry(QgsGeometry.fromWkt('LINESTRING(0 0, 1 1)'))
        new.setAttributes(['New'])
        roads.addFeature(new)
        roads.commitChanges()
    def unload(self):
        pass
def classFactory(iface):
    return Plugin(iface)
`
const roads: FeatureCollection = {
  type: 'FeatureCollection',
  features: ['Main', 'Spur'].map((name) => ({
    type: 'Feature',
    id: 'road-' + name,
    properties: { name },
    geometry: { type: 'LineString', coordinates: [[0, 0], [1, 0]] }, // prettier-ignore
  })),
}
async function zipOf(files: Record<string, string>) {
  const zip = new JSZip()
  for (const [name, text] of Object.entries(files)) zip.file(name, text)
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })])
}
/** A map that is there but never finishes loading: nothing is drawn. */
const map = {
  isStyleLoaded: () => false,
  on() {},
  off() {},
  once() {},
  getCenter: () => ({ lng: -122, lat: 54 }),
  getZoom: () => 10,
  getBearing: () => 0,
  getContainer: () => document.body,
  getCanvasContainer: () => document.body.firstElementChild ?? document.body.appendChild(document.createElement('div')),
  getCanvas: () => document.createElement('canvas'),
  getStyle: () => ({ layers: [] }),
} as unknown as MapLibreMap
const settled = () => new Promise((r) => setTimeout(r, 200))
afterEach(() => vi.unstubAllGlobals())

it('runs plugins on an application’s layers under the application’s own feature ids', async () => {
  let layers: SharedLayer[] = []
  const give = (rows: FeatureCollection, selected: string[]) => {
    layers = [{ name: 'Roads', selected, layer: { geojson: rows, save: (edited) => give(edited, selected) } }]
    plugins.share(layers, 'Roads')
  }
  const selected = vi.fn()
  const python = (await loadPyodide()) as unknown as PyodideLike
  const ask = (code: string) =>
    python.runPythonAsync(`from qgis import utils\nfrom qgis.core import QgsProject\n${code}`)
  const plugins = createQgisPlugins({
    name: 'test',
    loadPyodide: async () => python,
    host: { packages: false },
  })
  give(roads, ['road-Spur'])
  const { id } = await plugins.add(await zipOf({ 'sample/__init__.py': plugin, 'sample/metadata.txt': '[general]\nname=Sample\nversion=1.0\n' })) // prettier-ignore
  expect(plugins.getState().plugins).toMatchObject([{ facts: { name: 'Sample' }, status: 'stopped' }])
  // Added while the map is still loading: it starts once there is a map.
  const started = plugins.start(id)
  await settled()
  expect(plugins.getState()).toMatchObject({ problem: null, busy: 'Waiting for the map…', plugins: [{ status: 'starting' }] }) // prettier-ignore
  const disconnect = plugins.connect({ map: () => map, selected })
  await started
  expect(plugins.getState()).toMatchObject({ problem: null, busy: '', plugins: [{ status: 'running' }] })
  await settled()

  const [made] = plugins.getState().made
  expect(made).toMatchObject({ name: 'Made', kind: 'vector' })
  const at = async (crs?: string) => {
    const rows = await plugins.readMade(made.id, crs)
    return [rows?.crs, (rows!.geojson.features[0].geometry as { coordinates: number[] }).coordinates.map(Math.round)]
  }
  expect(await at()).toEqual(['EPSG:3005', [1200000, 1000000]])
  expect(await at('EPSG:4326')).toEqual(['EPSG:4326', [-123, 54]])

  expect(await ask("','.join(utils.plugins['sample'].found)")).toBe('Spur')

  // An edit comes back with the ids the application gave, and the layer isn't given a second time for it.
  const same = "QgsProject.instance().mapLayersByName('Roads')[0].id()"
  const before = await ask(same)
  await ask("utils.plugins['sample'].edit()")
  await settled()
  const rows = (layers[0] as { layer: { geojson: FeatureCollection } }).layer.geojson
  expect(rows.features.map((f) => [f.id, f.properties!.name])).toEqual([['road-Main', 'Main'], ['road-Spur', 'Spur'], [3, 'New']]) // prettier-ignore
  expect(await ask(same)).toBe(before)
  // What a plugin selects comes back by those ids too.
  await ask("QgsProject.instance().mapLayersByName('Roads')[0].selectByIds([1, 3])")
  await settled()
  expect(selected).toHaveBeenLastCalledWith('Roads', ['road-Main', 3])
  // Rows that changed elsewhere are given anew.
  give({ ...roads, features: roads.features.slice(1) }, [])
  await settled()
  expect(await ask("QgsProject.instance().mapLayersByName('Roads')[0].featureCount()")).toBe(1)

  await plugins.stop(id)
  expect(plugins.getState().plugins[0].status).toBe('stopped')
  await plugins.remove(id)
  disconnect()
  await settled()
  expect(plugins.getState()).toMatchObject({ plugins: [], made: [] })
}, 60_000)

it('starts a known plugin only when the download is the version that was checked', async () => {
  const known: KnownPlugin = {
    id: 'sample', name: 'Sample', version: '1', author: '', licence: 'MIT', description: '', page: '',
    source: { repository: 'a/b', commit: 'c', files: ['metadata.txt'], sha256: 'b1ff8a1d6d0d9ee93d5ae6e8a1b2c3d4' },
  } // prettier-ignore
  const asked = vi.fn(async () => new Response('[general]\nname=Sample\n'))
  vi.stubGlobal('fetch', asked)
  await expect(fetchKnownPlugin(known)).rejects.toThrow('was not started')
  expect(asked).toHaveBeenCalledWith('https://raw.githubusercontent.com/a/b/c/metadata.txt', expect.objectContaining({ credentials: 'omit' })) // prettier-ignore
  const text = new TextEncoder().encode('metadata.txt\0[general]\nname=Sample\n')
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', text)), (b) => b.toString(16).padStart(2, '0')).join('') // prettier-ignore
  const zip = await JSZip.loadAsync(await (await fetchKnownPlugin({ ...known, source: { ...known.source, sha256: digest } })).arrayBuffer()) // prettier-ignore
  expect(Object.keys(zip.files)).toContain('sample/metadata.txt')
})
