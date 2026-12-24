import { readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { loadPyodide } from 'pyodide'
import proj4 from 'proj4'
import { beforeAll, describe, expect, it } from 'vitest'
import { geometry } from './geometry.js'

// The Python side run as it runs in a page, but in Node: the questions of tests/qgis, whose answers real QGIS 3.44 and
// GDAL gave (tests/qgis/real.py writes them down). Raster tools need NumPy, which isn't fetched here.
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
let python: Awaited<ReturnType<typeof loadPyodide>>

function project(from: string, to: string, flat: Float64Array) {
  const c = proj4(from, to)
  const out = new Float64Array(flat.length)
  for (let i = 0; i < flat.length; i += 2) {
    const [x, y] = c.forward([flat[i], flat[i + 1]])
    out[i] = x
    out[i + 1] = y
  }
  return out
}

beforeAll(async () => {
  python = await loadPyodide()
  const put = async (from: string, to: string) => {
    for (const name of await readdir(from, { recursive: true })) {
      if (!/\.(py|txt)$/.test(name)) continue
      const path = `${to}/${name}`
      python.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')))
      python.FS.writeFile(path, await readFile(`${from}/${name}`))
    }
  }
  await put(here('./python'), '/qgis')
  await put(here('../../tests/qgis'), '/cases')
  python.runPython("import sys\nsys.path[:0] = ['/qgis', '/cases']")
  const host = python.pyimport('qgis._host')
  host.bridge = { geometry, project, crs: () => null, later: () => 0, cancel: () => undefined, log: () => undefined }
}, 120_000)

function differing(kind: string): Record<string, string[]> {
  python.globals.set('answers', readFileSync(here(`../../tests/qgis/${kind}.json`), 'utf8'))
  return JSON.parse(python.runPython(`import json, compare\njson.dumps(compare.${kind}(json.loads(answers)))`))
}
/** Leaves out the differences we know of. */
function unexpected(found: Record<string, string[]>, known: Record<string, string[]>) {
  const names = Object.values(known).flat()
  return Object.fromEntries(Object.entries(found).filter(([name]) => !names.some((k) => name.startsWith(k))))
}
const processing = {
  'QGIS gives another answer from run to run': ['203 native:deleteduplicate', '243 qgis:listuniquevalues'],
  'another answer that is as good (equal boxes, other triangles over the same points, vertices snapped in another order)':
    ['7 native:orientedminimumboundingbox', '229 native:delaunaytriangulation', '232 native:snapgeometries'],
  'buffers whose corners differ': ['80 native:buffer', '221 native:singlesidedbuffer'],
  'QGIS fails, this does not': ['86 native:buffer'],
  'QGIS counts an empty value as the text "0"': ['245 native:basicstatisticsforfields'],
  'not built': ['249 native:shortestpath'],
}
const ogr = {
  'projections this side has no definition for, or finds under another name': [
    'srs_codes: ',
    'srs_files: ',
    'srs_inputs: ',
  ],
  'a constant that newer GDALs have': ['constants: '],
  'accepted here, refused by GDAL': [
    'feature_values: (f.GetFieldAsStringList',
    'geom_make: g.Get',
    "memory_layer: ds['pts']",
  ],
  'another kind of error': ['geom_make: ogr.Geometry('],
  'the text encoding is written down beside a shapefile': ['file_shp_types: sorted('],
  'a query sees a column added since': ['gpkg_sql: '],
}

describe('the QGIS layer answers as QGIS does', () => {
  it('expressions, layers, files, projections, geometry and Qt values', () => {
    expect(differing('core')).toEqual({})
  }, 120_000)
  it('processing algorithms', () => {
    expect(unexpected(differing('processing'), processing)).toEqual({})
  }, 120_000)
  it('ogr and osr', () => {
    expect(unexpected(differing('ogr'), ogr)).toEqual({})
  }, 120_000)
})
