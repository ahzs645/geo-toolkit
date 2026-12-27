// @vitest-environment node
import { expect, it as test } from 'vitest'
import type { ToolCode } from './code.js'
import python from './python-files.mjs'
import { databaseTables, scan } from './scan.js'
import { supportedBy } from './supported.js'
import { readModel } from './tool-model.js'

const has = supportedBy(python)
const read = (source: string, more: Record<string, string> = {}, code: Partial<ToolCode> = {}) =>
  scan({ params: [], main: 'box/tool.py', ...code }, { 'box/tool.py': source, ...more }, has)
const names = (s: ReturnType<typeof read>) => s.uses.map((u) => (u.ok ? '' : '!') + u.name.replace('arcpy.', ''))

const outside = (module: string) =>
  `It needs the Python module ${module}, which this app does not have. If ${module}.py is a script of its author’s office, import the folder or ZIP that holds it too.`

test('the tables of a database are found by their schema, only in a script that reads one', () => {
  const code = [
    "db = arcpy.GetParameterAsText(0) + r'\\login.sde'",
    "blocks = os.path.join(db, 'TREES.SV_BLOCK')",
    "roads = db + r'\\TREES.SET\\TREES.ROAD_SHAPE'",
    "fields = ['TREES.SV_BLOCK.OBJECTID', 'SHAPE@']",
    "# old = db + 'TREES.GONE'",
    'arcpy.AddMessage(os.path.join(db, name))',
  ].join('\n')
  // TREES.SET is a feature dataset: only the database can tell.
  expect(databaseTables(code)).toEqual(['TREES.SV_BLOCK', 'TREES.SET', 'TREES.ROAD_SHAPE'])
  expect(databaseTables("x = 'WHSE_CADASTRE.PMBC_PARCELS'")).toEqual(['WHSE_CADASTRE.PMBC_PARCELS'])
  expect(databaseTables("x = r'FOREST.some_dataset\\FOREST.ROAD_SHAPE'")).toEqual(['FOREST.ROAD_SHAPE'])
  expect(databaseTables("x = CONFIG.LAYERS['TREES.SV_BLOCK']")).toEqual([])
})

test('the page reads what the stand-in has from its source', () => {
  for (const tool of [
    'analysis.buffer',
    'analysis.pairwiseerase',
    'management.selectlayerbylocation',
    'conversion.exportfeatures',
    'edit.snap',
  ])
    expect(has.tools).toContain(tool)
  expect(has.tools.size).toBeGreaterThan(60)
  expect(has.names).toContain('GetParameterAsText')
  expect([...has.data]).toEqual([
    'Describe',
    'Editor',
    'ExtendTable',
    'FeatureClassToNumPyArray',
    'InsertCursor',
    'ListDatabaseSequences',
    'ListDomains',
    'NumPyArrayToFeatureClass',
    'NumPyArrayToTable',
    'SearchCursor',
    'TableToNumPyArray',
    'UpdateCursor',
    'Walk',
  ])
  expect(has.settings).toContain('extent')
  expect(has.settings).not.toContain('nonsense')
})

test('calls are found under every name a script can give arcpy', () => {
  const found = read(`
import arcpy, os
import arcpy as ap
from arcpy import env, management as dm
from arcpy.sa import *
import arcpy.da as cursors
env.workspace = "x"
env.nonsense = 1
arcpy.env.overwriteOutput = True
fc = ap.GetParameterAsText(0)
arcpy.Buffer_analysis(fc, "b", "10 Meters")
arcpy.gp.Slope_sa("dem", "s")
dm.Dissolve("b", "d")
r = Con(Raster("dem") > 3, 1)
for row in cursors.SearchCursor(fc, ["A"]): print(row)
arcpy.Buffer_analysis("d", "e", 5)
arcpy.MadeUp_tools("d")
arcpy.mp.ArcGISProject("CURRENT")
Path("x")
`)
  expect(names(found)).toEqual([
    '!env.nonsense',
    'GetParameterAsText',
    'Buffer_analysis',
    'Slope_sa',
    'management.Dissolve',
    'sa.Con',
    'sa.Raster',
    'da.SearchCursor',
    '!MadeUp_tools',
    '!mp.ArcGISProject',
    '!sa.Path',
  ])
  expect(found.uses.find((u) => u.name === 'arcpy.Buffer_analysis')!.lines).toEqual(['11', '16'])
})

test('only what the tool reaches counts', () => {
  const source = `
import arcpy
import helper
class Toolbox:
    def __init__(self):
        self.tools = [One, Two]
class One(object):
    def getParameterInfo(self): return []
    def updateMessages(self, p): arcpy.sa.Slope("not run")
    def execute(self, parameters, messages):
        self.work()
        helper.clean()
    def work(self): arcpy.analysis.Clip("a", "b", "c")
class Two(object):
    def execute(self, parameters, messages): arcpy.sa.Hillshade("dem")
`
  const helper = {
    'box/helper.py':
      'import arcpy\ndef clean():\n    arcpy.management.Delete("a")\ndef unused():\n    arcpy.sa.Fill("dem")\n',
  }
  const one = read(source, helper, { tool: 'One' })
  expect(names(one)).toEqual(['analysis.Clip', 'management.Delete'])
  expect(one.uses[1].lines).toEqual(['helper.py 3'])
  expect(names(read(source, helper, { tool: 'Two' }))).toEqual(['sa.Hillshade'])
  expect(read(source, {}, { tool: 'One' }).problems).toEqual([outside('helper')])
})

test('a method of another tool in the toolbox is not this tool’s, though it has the same name', () => {
  const tool = (name: string, call: string) => `
class ${name}:
    def getParameterInfo(self): return []
    def execute(self, parameters, messages): self.work()
    def work(self): arcpy.${call}("a")
`
  const source = 'import arcpy' + tool('One', 'sa.Slope') + tool('Two', 'sa.NoSuch')
  expect(names(read(source, {}, { tool: 'One' }))).toEqual(['sa.Slope'])
  // Unless it is built on that one.
  const built =
    'import arcpy' +
    tool('One', 'sa.Slope') +
    '\nclass Three(One):\n    def getParameterInfo(self): return []\n    def execute(self, p, m): self.work()\n'
  expect(names(read(built, {}, { tool: 'Three' }))).toEqual(['sa.Slope'])
})

test('a star import of arcpy.sa brings arcpy too, and arcpy.mapping in a try holds nothing back', () => {
  expect(names(read('from arcpy.sa import *\narcpy.management.NoSuch("a")\nx = Slope("dem")\n'))).toEqual([
    '!management.NoSuch',
    'sa.Slope',
  ])
  const both = read(
    'import arcpy, ctypes, certifi\ntry:\n    arcpy.mapping.MapDocument("CURRENT")\nexcept Exception:\n    arcpy.glob.glob("*")\n',
  )
  expect(both.problems).toEqual([])
  expect(both.uses[0]).toMatchObject({ name: 'arcpy.mapping.MapDocument', spare: 'branch' })
})

test('modules and Python 2 are named', () => {
  expect(
    read('import numpy, os.path\nimport arcgis\ntry:\n    import fancy\nexcept ImportError:\n    fancy = None\n')
      .problems,
  ).toEqual([outside('arcgis')])
  expect(read('import ConfigParser\n').problems).toEqual(['It is written for Python 2 (it imports ConfigParser).'])
  // The run rewrites the tool's own script, but not what stands beside it.
  expect(read('x = 1\nprint "a"\n').problems).toEqual([])
  expect(read('import helper\n', { 'box/helper.py': 'x = 1\nprint "a"\nprint "b"\n' }).problems).toEqual([
    'It is written for Python 2 (line 2 of helper.py prints without brackets).',
  ])
  expect(read('print("a")\nprint ("b", 1)\nprint()\n').problems).toEqual([])
})

test('raster tools and the old geoprocessor are known in each of their forms', () => {
  expect(read('import arcpy\narcpy.Buffer_analysis("a", "b", 1)').rasters).toBe(false)
  expect(read('import arcpy\narcpy.cartography.SmoothLine("a", "b", "PAEK", 1)').rasters).toBe(false)
  for (const call of [
    'Raster("a")',
    'Slope_3d("a", "b")',
    'gp.Fill_sa("a", "b")',
    'ddd.InterpolateShape("a", "b", "c")',
    'management.CopyRaster("a", "b")',
    'ia.Con("a", 1)',
  ]) {
    const found = read('import arcpy\narcpy.' + call)
    expect([call, found.rasters, names(found)]).toEqual([call, true, [call.replace(/^gp\./, '').replace(/\(.*/, '')]])
  }
  const old = read(
    'import arcgisscripting\ngp = arcgisscripting.create(9.3)\ngp.OverWriteOutput = 1\ngp.workspace = "x"\nrows = gp.searchcursor("a")\ngp.BUFFER_analysis("a", "b", 1)\ngp.PathDistance_sa("a")\n',
  )
  expect(names(old)).toEqual(['SearchCursor', 'BUFFER_analysis', '!PathDistance_sa'])
  expect(old.problems).toEqual([])
})

test('field names are taken only where they are certain', () => {
  const fields = (source: string, code: Partial<ToolCode> = {}) =>
    read('import arcpy, sys\n' + source, {}, code).fields.map((f) => f.param + ' ' + f.name)
  expect(
    fields(
      'a = arcpy.GetParameterAsText(1)\nwith arcpy.da.SearchCursor(a, ["SHAPE@", "BLOCK", "OBJECTID", name, "VOL"]) as c: pass',
    ),
  ).toEqual(['1 BLOCK', '1 VOL'])
  expect(fields('for r in arcpy.da.UpdateCursor(sys.argv[1], "KIND"): pass')).toEqual(['0 KIND'])
  // Given twice, made by the script, only read in some cases, or from data that is not a parameter.
  expect(fields('a = arcpy.GetParameterAsText(0)\na = "other"\narcpy.da.SearchCursor(a, ["X"])')).toEqual([])
  expect(
    fields(
      'a = arcpy.GetParameterAsText(0)\narcpy.management.AddField(a, "HA", "DOUBLE")\narcpy.da.SearchCursor(a, ["HA", "B"])',
    ),
  ).toEqual(['0 B'])
  expect(
    fields(
      'a = arcpy.GetParameterAsText(0)\nif a:\n    arcpy.da.SearchCursor(a, ["X"])\narcpy.da.SearchCursor("roads", ["Y"])',
    ),
  ).toEqual([])
  expect(
    fields(
      'class T:\n  def execute(self, parameters, messages):\n    layer = parameters[2].valueAsText\n    arcpy.da.SearchCursor(layer, ("X",))\n',
      { tool: 'T' },
    ),
  ).toEqual(['2 X'])
})

test('a call the tool can do without does not hold it back', () => {
  const spare = (source: string) =>
    read('import arcpy, sys\n' + source)
      .uses.filter((u) => u.spare || !u.ok)
      .map((u) => [u.name.replace('arcpy.', ''), u.spare])
  // Colours and maps change no data.
  expect(
    spare(
      'arcpy.ApplySymbologyFromLayer_management("a", "b.lyrx")\narcpy.management.SaveToLayerFile("a", "b")\np = arcpy.mp.ArcGISProject("CURRENT")',
    ),
  ).toEqual([
    ['ApplySymbologyFromLayer_management', 'skipped'],
    ['management.SaveToLayerFile', 'skipped'],
    ['mp.ArcGISProject', 'map'],
  ])
  // Only in some cases, or where it may fail. The question itself is always asked.
  expect(
    spare(
      'if arcpy.Made("a"):\n    arcpy.Up("a")\nelse:\n    arcpy.Other("a")\ntry:\n    arcpy.Tried("a")\nexcept Exception:\n    arcpy.Fallback("a")\nfinally:\n    arcpy.Last("a")\nx = arcpy.One("a") if arcpy.Two("a") else 1',
    ),
  ).toEqual([
    ['Made', undefined],
    ['Up', 'branch'],
    ['Other', 'branch'],
    ['Tried', 'branch'],
    ['Fallback', 'branch'],
    ['Last', undefined],
    ['One', 'branch'],
    ['Two', undefined],
  ])
  expect(spare('if __name__ == "__main__":\n    arcpy.Made("a")')).toEqual([['Made', undefined]])
  // In a function: as its calls stand, and once sure is sure.
  expect(spare('def f(): arcpy.Made("a")\nif sys.argv: f()')).toEqual([['Made', 'branch']])
  expect(spare('def f(): arcpy.Made("a")\nif sys.argv: f()\nf()')).toEqual([['Made', undefined]])
})

test('imports inside a try are looked at as well', () => {
  const of = (source: string) => {
    const found = read(source)
    return [found.problems, found.uses.map((u) => [u.name, u.spare])]
  }
  expect(of('try:\n    import fancy\nexcept ImportError:\n    fancy = None\n')).toEqual([
    [],
    [['import fancy', 'branch']],
  ])
  expect(of('import sys\ntry:\n    import fancy\nexcept ImportError:\n    print("no")\n    sys.exit(1)\n')).toEqual([
    [outside('fancy')],
    [],
  ])
  // Another module takes its place, or cannot.
  expect(of('try:\n    import urllib2\nexcept ImportError:\n    import urllib.request\n')).toEqual([[], []])
  expect(of('try:\n    import fancy\nexcept ImportError:\n    import fancier\n')).toEqual([[outside('fancier')], []])
  // Windows of its own, and ArcMap's maps: what is wrong, and what would help.
  expect(read('try:\n    import Tkinter as tk\nexcept ImportError:\n    import tkinter as tk\n').problems).toEqual([
    expect.stringContaining('opens windows of its own with tkinter, which a script cannot do in a browser'),
  ])
  expect(read('import arcpy\nm = arcpy.mapping.MapDocument("CURRENT")').problems).toEqual([
    expect.stringContaining('ArcGIS Pro does not have it either'),
  ])
})

const variable = (id: string, more: object) => ({ id, title: 'v' + id, connection_type: 'Parameter', ...more })
const model = {
  version: '1.0',
  variables: [
    variable('1', { param_name: 'Plots' }),
    variable('2', { derived: 'true', datatype: { type: 'DEFeatureClass' }, value: '%scratchGDB%\\near' }),
    variable('3', { param_name: 'Out' }),
  ],
  processes: [
    {
      id: '8',
      title: 'Dissolve',
      system_tool: 'management.Dissolve',
      params: { in_features: { element_id: '2' }, out_feature_class: { direction: 'out', element_id: '3' } },
    },
    {
      id: '9',
      title: 'Buffer',
      system_tool: 'Buffer_analysis',
      params: {
        in_features: { element_id: '1' },
        out_feature_class: { direction: 'out', element_id: '2' },
        buffer_distance_or_field: { value: '20 Meters' },
      },
    },
  ],
}
const params = [
  { name: 'Plots', output: false },
  { name: 'Out', output: true },
]
test('a script that needs a package that is not here is not started', () => {
  expect(read('import arcpy, openpyxl, xlwt').problems).toEqual([outside('xlwt')])
  expect(read('import pandas as pd\npd.DataFrame().to_excel("a.xlsx")').problems).toEqual([])
  expect(read('import pandas as pd\npd.DataFrame().to_csv("a.csv")').problems).toEqual([])
})
test('a model runs in the order its data flows', () => {
  const { model: found, problems } = readModel(model, params, String)
  expect(problems).toEqual([])
  expect(found.steps.map((s) => s.call)).toEqual(['analysis.Buffer', 'management.Dissolve'])
  expect(found.show).toEqual(['3'])
  expect(scan({ params: [], model: found }, {}, has).uses.every((u) => u.ok)).toBe(true)
})
test('what a model leaves unsaid is named, never guessed', () => {
  const change = (edit: (m: typeof model & Record<string, unknown>) => void) => {
    const copy = structuredClone(model) as typeof model & Record<string, unknown>
    edit(copy)
    return readModel(copy, params, String).problems.join(' | ')
  }
  expect(
    change((m) => {
      m.environments = { extent: { value: 'C:\\work\\area.shp' }, workspace: { value: 'C:\\work' } }
    }),
  ).toBe('the model’s own setting extent, which is data of its author')
  expect(
    change((m) => {
      Object.assign(m.processes[0], { precondition_id: 'gone' })
    }),
  ).toContain('the precondition of the step Dissolve')
  expect(
    change((m) => {
      Object.assign(m.variables[1], { value: '%Name%_near' })
    }),
  ).toContain('%Name%')
  expect(
    change((m) => {
      Object.assign(m.processes[1].params, { in_features: { element_id: '3' } })
    }),
  ).toContain('wait for each other')
  expect(
    change((m) => {
      Object.assign(m.processes[1], { system_tool: undefined })
    }),
  ).toContain('the tool of the step')
})
test('data beside a toolbox is that of the project', () => {
  const { model: found } = readModel(
    {
      variables: [
        variable('1', { datatype: { type: 'DEFeatureClass' }, value: '.\\Tools Data.gdb\\plots', derived: 'true' }),
        variable('2', { title: 'Code', value: "re.sub(r'.\\d', 'x')" }),
      ],
      processes: [],
    },
    [],
    String,
  )
  expect(found.variables.map((v) => v.value)).toEqual(['Tools Data.gdb/plots', "re.sub(r'.\\d', 'x')"])
})

test('a model’s names between percent signs, and data on its author’s computer', () => {
  const {
    model: found,
    problems,
    asks,
  } = readModel(
    {
      variables: [
        variable('1', { datatype: { type: 'DEFeatureClass' }, value: 'C:\\Users\\someone\\work.gdb\\plots' }),
        variable('2', { title: 'Reach', value: '%Distance% Meters' }),
        variable('3', { title: 'Near', value: 'C:\\Users\\someone\\work.gdb\\near_%Label%' }),
        variable('4', { title: 'Distance', param_name: 'Distance' }),
        variable('5', { title: 'Label', datatype: { type: 'GPString' }, value: 'a' }),
        variable('6', { datatype: { type: 'DEFeatureClass' }, value: 'C:\\Users\\someone\\work.gdb\\plots' }),
        variable('7', { title: 'Both', value: 'D:\\other\\work.gdb\\near_%Label%' }),
      ],
      processes: [
        {
          id: '9',
          title: 'Clip',
          system_tool: 'analysis.Clip',
          precondition_id: '3',
          params: {
            in_features: { element_id: '1' },
            clip_features: { element_id: '6' },
            out_feature_class: { direction: 'out', element_id: '7' },
          },
        },
        {
          id: '8',
          title: 'Buffer',
          system_tool: 'analysis.Buffer',
          params: {
            in_features: { element_id: '1' },
            buffer_distance_or_field: { element_id: '2' },
            out_feature_class: { direction: 'out', element_id: '3' },
          },
        },
      ],
    },
    [{ name: 'Distance', output: false }],
    String,
  )
  expect(problems).toEqual([])
  // The precondition alone puts the buffer first, and one field answers for the layer that is in two places.
  expect(found.steps.map((s) => s.label)).toEqual(['Buffer', 'Clip'])
  expect(asks).toEqual([expect.objectContaining({ name: 'data:1', type: 'DEFeatureClass', label: 'v1' })])
  expect(found.variables.filter((v) => v.param === 'data:1').map((v) => v.id)).toEqual(['1', '6'])
  // Nothing of the author's folders stays, and two outputs do not become one.
  expect(JSON.stringify([found, asks])).not.toMatch(/Users|someone|other/)
  expect(found.variables.filter((v) => ['3', '7'].includes(v.id)).map((v) => v.value)).toEqual([
    'work.gdb/near_%Label%',
    '2/work.gdb/near_%Label%',
  ])
})

test('a tool in a file the toolbox imports is followed there', () => {
  const main = 'from pruning import Prune\nclass Toolbox:\n    def __init__(self): self.tools = [Prune]\n'
  const pruning = `import arcpy
class Prune:
    def execute(self, parameters, messages):
        arcpy.management.CopyFeatures(parameters[0].valueAsText, "rows")
        arcpy.edit.PruneTrees("rows")
class Pick:
    def getParameterInfo(self): return []
    def execute(self, parameters, messages): arcpy.edit.PickTrees("rows")
`
  const s = read(main, { 'box/pruning.py': pruning }, { tool: 'Prune' })
  expect(s.problems).toEqual([])
  expect(names(s)).toEqual(['management.CopyFeatures', '!edit.PruneTrees'])
})

test('a value given to arcpy itself asks for nothing', () => {
  expect(names(read('import arcpy\narcpy.overwriteOutputs = True\nprint(arcpy.overwriteOutputs)'))).toEqual([
    '!overwriteOutputs',
  ])
  expect(names(read('import arcpy\narcpy.overwriteOutput = True\narcpy.Exists("a")'))).toEqual(['Exists'])
})
