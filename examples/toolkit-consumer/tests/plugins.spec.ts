import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import JSZip from 'jszip'

const python = path.dirname(createRequire(import.meta.url).resolve('pyodide/package.json'))
/** Written for this test: adds a road, marks the selected one and opens a window. */
const code = `
from qgis.core import QgsFeature, QgsGeometry, QgsProject, QgsVectorLayer
from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtWidgets import QAction, QDialog, QDockWidget, QLabel, QPushButton, QVBoxLayout, QWidget

class Plugin:
    def __init__(self, iface):
        self.iface = iface

    def initGui(self):
        self.action = QAction('About roads', self.iface.mainWindow())
        self.action.triggered.connect(self.tell)
        self.iface.addToolBarIcon(self.action)
        self.dock = QDockWidget('Road tools', self.iface.mainWindow())
        body = QWidget()
        rows = QVBoxLayout(body)
        self.said = QLabel('Nothing marked')
        mark = QPushButton('Mark selected')
        mark.clicked.connect(self.mark)
        new = QPushButton('Add a road')
        new.clicked.connect(self.add)
        for w in (self.said, mark, new):
            rows.addWidget(w)
        self.dock.setWidget(body)
        self.iface.addDockWidget(Qt.RightDockWidgetArea, self.dock)

    def roads(self):
        return QgsProject.instance().mapLayersByName('Roads')[0]

    def mark(self):
        made = QgsVectorLayer('Point?crs=EPSG:3005&field=name:string', 'Marks', 'memory')
        found = []
        for road in self.roads().selectedFeatures():
            point = QgsFeature(made.fields())
            point.setGeometry(QgsGeometry.fromWkt('POINT(1200000 1000000)'))
            point.setAttributes([road['name']])
            found.append(point)
        made.dataProvider().addFeatures(found)
        QgsProject.instance().addMapLayer(made)
        self.said.setText('Marked ' + ', '.join(f['name'] for f in found))

    def add(self):
        roads = self.roads()
        roads.startEditing()
        road = QgsFeature(roads.fields())
        road.setGeometry(QgsGeometry.fromWkt('LINESTRING(-123 54, -122.9 54)'))
        road.setAttributes(['New Road'])
        roads.addFeature(road)
        roads.commitChanges()

    def tell(self):
        self.window = QDialog(self.iface.mainWindow())
        self.window.setWindowTitle('About roads')
        QVBoxLayout(self.window).addWidget(QLabel('Written for a test'))
        self.window.show()

    def unload(self):
        self.iface.removeToolBarIcon(self.action)
        self.iface.removeDockWidget(self.dock)

def classFactory(iface):
    return Plugin(iface)
`

test('an application gets QGIS plugins from the package alone', async ({ page }) => {
  test.setTimeout(90_000)
  const asked: string[] = []
  // Pyodide's public server, answered with the same files.
  await page.route('https://**', (route) => {
    const url = route.request().url()
    asked.push(url)
    const name = url.split('/').pop()!
    if (!url.startsWith('https://cdn.jsdelivr.net/pyodide/')) return route.abort()
    return route.fulfill({
      body: readFileSync(path.join(python, name)),
      contentType: name.endsWith('mjs') ? 'text/javascript' : name.endsWith('wasm') ? 'application/wasm' : 'application/octet-stream', // prettier-ignore
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.goto('/plugins')
  const panel = page.getByRole('region', { name: 'QGIS plugins' })
  await expect(panel).toContainText('Forestry Road Planner')
  await expect(panel).toContainText('Only add plugins you trust')
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
  expect(asked).toEqual([])
  // It doesn't matter whether the map has finished loading: a plugin waits for it.

  const zip = new JSZip()
  zip.file('roads/__init__.py', code)
  zip.file('roads/metadata.txt', '[general]\nname=Road tools\nversion=1.0\nlicense=MIT\ndescription=For a test.\n')
  await panel.getByLabel('Plugin file').setInputFiles({ name: 'roads.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) }) // prettier-ignore
  const listed = panel.locator('[data-plugin=roads]')
  await expect(listed).toHaveAttribute('data-status', 'running', { timeout: 60_000 })

  const status = page.locator('.plugin-sidebar > output')
  const tools = panel.getByRole('group', { name: 'Plugin panels', exact: true })
  await tools.getByRole('button', { name: 'Mark selected' }).click()
  await expect(tools).toContainText('Marked Harbour Road')
  await panel.getByRole('button', { name: 'Keep Marks' }).click()
  await expect(status).toHaveText('2 roads; kept: Marks (EPSG:4326)')
  await expect(panel.getByRole('checkbox', { name: 'Marks' })).not.toBeChecked()
  // A plugin's edits reach the application's own rows.
  await tools.getByRole('button', { name: 'Add a road' }).click()
  await expect(status).toContainText('3 roads')

  // Plugins' windows take the workspace's theme, though they lie outside it.
  await panel.getByRole('button', { name: 'About roads' }).click()
  const about = page.locator('.qt-window')
  await expect(about).toContainText('Written for a test')
  await expect(about).toBeInViewport({ ratio: 1 })
  expect((await about.boundingBox())!.y).toBeLessThan(400)
  // The toolkit's own look for buttons leaves the plugins' alone.
  await expect(tools.getByRole('button', { name: 'Mark selected' })).toHaveCSS('border-top-width', '1px')
  const colour = () => about.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(await colour()).toBe('rgb(255, 255, 255)')
  await page.getByRole('button', { name: 'Change theme' }).click()
  await expect.poll(colour).not.toBe('rgb(255, 255, 255)')
  await about.locator('.qt-close').click()
  await expect(about).toHaveCount(0)

  await listed.getByRole('button', { name: 'Stop' }).click()
  await expect(listed).toContainText('Not running')
  await expect(tools).not.toContainText('Marked')
  // Kept for the next visit, where it doesn't start by itself.
  await page.reload()
  await expect(listed).toContainText('Not running')
  await listed.getByRole('button', { name: 'Remove Road tools' }).click()
  await expect(listed).toHaveCount(0)
})
