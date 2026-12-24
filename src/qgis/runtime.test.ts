// @vitest-environment jsdom
import JSZip from 'jszip'
import { loadPyodide } from 'pyodide'
import { expect, it } from 'vitest'
import type { FeatureCollection } from 'geojson'
import type { PyodideLike } from './python-proxy.js'
import { startQgis, type ProjectLayer } from './runtime.js'

const plugin = `
from qgis.core import QgsProject, QgsVectorLayer
class Plugin:
    def __init__(self, iface):
        self.iface = iface
    def initGui(self):
        road = QgsProject.instance().mapLayersByName('Roads')[0]
        self.found = [f['name'] for f in road.selectedFeatures()]
        made = QgsVectorLayer('Point?crs=EPSG:3005&field=road:string&field=metres:double', 'Made', 'memory')
        QgsProject.instance().addMapLayer(made)
    def unload(self):
        pass
def classFactory(iface):
    return Plugin(iface)
`
const roads: FeatureCollection = {
  type: 'FeatureCollection',
  features: ['Main', 'Spur'].map((name, i) => ({
    type: 'Feature',
    id: i + 1,
    properties: { name },
    geometry: { type: 'LineString', coordinates: [[1200000, 1000000 + i], [1200100, 1000000 + i]] }, // prettier-ignore
  })),
}
const wait = () => new Promise((r) => setTimeout(r, 50))

it('shares layers, their selection and what a plugin makes with the application', async () => {
  let layers: ProjectLayer[] = []
  const qgis = await startQgis({
    pyodide: (await loadPyodide()) as unknown as PyodideLike,
    host: { places: {}, packages: false, layers: (now) => (layers = now) },
  })
  const id = await qgis.addLayer('Roads', { geojson: roads, crs: 'EPSG:3005', drawn: false })
  await qgis.select(id, [2])
  await wait()
  expect(layers).toEqual([{ id, name: 'Roads', kind: 'vector', visible: true, selected: [2], offered: true }])

  const zip = new JSZip()
  zip.file('sample/__init__.py', plugin)
  zip.file('sample/metadata.txt', '[general]\nname=Sample\nversion=1.0\nlicense=MIT\n')
  const facts = await qgis.addPlugin(new Blob([await zip.generateAsync({ type: 'arraybuffer' })]))
  expect(facts).toMatchObject({ id: 'sample', name: 'Sample', licence: 'MIT' })
  expect(await qgis.startPlugin('sample')).toBe(true)
  expect(await qgis.run("from qgis import utils\n','.join(utils.plugins['sample'].found)")).toBe('Spur')
  await wait()
  const made = layers.find((l) => l.name === 'Made')!
  expect(made).toMatchObject({ offered: false, visible: true })
  expect(await qgis.readLayer(made.id)).toMatchObject({
    crs: 'EPSG:3005',
    geometry: 'Point',
    fields: [{ name: 'road' }, { name: 'metres' }],
  })
  await qgis.showLayer(made.id, false)
  await wait()
  expect(layers.find((l) => l.name === 'Made')?.visible).toBe(false)
  await qgis.removeLayer(made.id)
  await wait()
  expect(layers.map((l) => l.name)).toEqual(['Roads'])
  expect(await qgis.readLayer(made.id)).toBeNull()
  await qgis.close()
}, 60_000)

it('keeps widgets that a plugin places by hand inside their group box', async () => {
  const qgis = await startQgis({
    pyodide: (await loadPyodide()) as unknown as PyodideLike,
    host: { places: {}, packages: false },
  })
  const height = await qgis.run(`
from qgis.PyQt.QtCore import QRect
from qgis.PyQt.QtWidgets import QGroupBox, QWidget
box = QGroupBox('Advanced')
for top in (50, 20):
    QWidget(box).setGeometry(QRect(0, top, 601, 22))
box.el.style.minHeight`)
  expect(height).toBe('80px')
  // Escape closes a window that has nothing to type in.
  await qgis.run(`
from qgis.PyQt.QtWidgets import QDialog, QLabel, QVBoxLayout
window = QDialog()
QVBoxLayout(window).addWidget(QLabel('About'))
window.show()`)
  const shown = () => document.querySelectorAll('.qt-window').length
  expect(shown()).toBe(1)
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await wait()
  expect(shown()).toBe(0)
  await qgis.close()
}, 60_000)

it('moves what a plugin attaches to a map marker with the marker', async () => {
  const qgis = await startQgis({
    pyodide: (await loadPyodide()) as unknown as PyodideLike,
    host: { places: {}, packages: false },
  })
  const offsets = await qgis.run(`
from qgis.core import QgsPointXY
from qgis.gui import QgsVertexMarker
from qgis.PyQt.QtWidgets import QGraphicsRectItem
from qgis.utils import iface
marker = QgsVertexMarker(iface.mapCanvas())
box = QGraphicsRectItem(marker)
box.setPos(9, -4)
seen = []
for x, y in ((40, 25), (10, 60)):
    marker.setCenter(QgsPointXY(x, y))
    at = marker.toCanvasCoordinates(marker.center())
    middle = marker.sceneBoundingRect().center()
    seen.append((round(box.scenePos().x() - at.x(), 6), round(box.scenePos().y() - at.y(), 6), round(middle.x() - at.x(), 6), at.x() != 0))
str(seen)`)
  expect(offsets).toBe('[(9.0, -4.0, 0.0, True), (9.0, -4.0, 0.0, True)]')
  await qgis.close()
}, 60_000)
