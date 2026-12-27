// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadPyodide } from 'pyodide'
import { expect, it } from 'vitest'
import { wheelsFor } from './packages.js'
import python from './python-files.mjs'
import { installTools, type ToolPyodide } from './worker.js'

const online = await fetch('https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide-lock.json', { method: 'HEAD' }).then(
  (r) => r.ok,
  () => false,
)
const folder = new URL('./checks/', import.meta.url)

// Shapely, pyproj, SciPy and rasterio come from Pyodide's server, and are kept beside the pyodide package.
it.skipIf(!online)(
  'passes the checks of its tools, with numbers worked out by hand',
  async () => {
    const py = await loadPyodide()
    await py.loadPackage(['shapely', 'pyproj', 'scipy', 'rasterio'], { messageCallback: () => {} })
    const { files } = wheelsFor('import openpyxl')
    const wheels = files.map((file) => fileURLToPath(new URL('./wheels/' + file, import.meta.url)))
    await py.loadPackage(wheels, { messageCallback: () => {} })
    const lines: string[] = []
    py.setStdout({ batched: (line) => lines.push(line) })
    py.setStderr({ batched: (line) => lines.push(line) })
    installTools(py as unknown as ToolPyodide, python)
    for (const name of readdirSync(folder).filter((n) => n.endsWith('.py')))
      py.FS.writeFile('/work/' + name, readFileSync(new URL(name, folder), 'utf8'))
    py.FS.mkdirTree('/model-builder')
    py.FS.writeFile(
      '/model-builder/python-helpers.ts',
      readFileSync(new URL('./model-builder/python-helpers.ts', import.meta.url), 'utf8'),
    )
    py.runPython(`import runpy, sys
sys.path.insert(0, "/work")
try:
    runpy.run_path("/work/checks.py", run_name="__main__")
except SystemExit:
    pass`)
    expect(lines.filter((line) => !line.startsWith('ok '))).toEqual([expect.stringMatching(/^all \d+ checks passed$/)])
    expect(lines.length).toBeGreaterThan(100)
  },
  300_000,
)

it('calls the application by its name, without a change to the packed files', () => {
  const written: Record<string, string> = {}
  const py = {
    FS: { mkdirTree: () => {}, writeFile: (path: string, text: string) => void (written[path] = text) },
    runPython: () => {},
  } as unknown as ToolPyodide
  installTools(py, python, 'Atlas "2"')
  expect(written['/arcpy-tools/arcpy/app.py']).toBe('APP = "Atlas \\"2\\""\n')
  expect(Object.keys(written)).toHaveLength(Object.keys(python).length)
  expect(python['arcpy/app.py']).toContain('This app')
})
