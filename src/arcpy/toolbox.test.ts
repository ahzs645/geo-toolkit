// @vitest-environment jsdom
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { compound, hex, modelSteps, parameter, step, text, u32 } from './ole.test.helper.js'
import { checksForm, isToolbox, modelFromCode, modelLines, modelTool, readToolbox, sourceCollector } from './index.js'

const script =
  'import arcpy\nimport spacing\narcpy.analysis.Buffer(arcpy.GetParameterAsText(0), "rows", spacing.of(4))\n'
async function orchard(link?: string) {
  const zip = new JSZip()
  zip.file(
    'toolbox.content',
    JSON.stringify({ displayname: '$rc:title', toolsets: { '<root>': { tools: ['PlantRows'] } } }),
  )
  zip.file('toolbox.content.rc', JSON.stringify({ map: { title: 'Orchard Planner' } }))
  zip.file(
    'PlantRows.tool/tool.content',
    JSON.stringify({
      type: 'ScriptTool',
      displayname: 'Plant Rows',
      description: '<p>Lay out <b>tree rows</b>.</p>',
      params: {
        Blocks: { displayname: 'Field blocks', datatype: { type: 'GPFeatureLayer' } },
        Kind: { displayname: 'Kind', datatype: { type: 'Field' }, depends: ['blocks'], type: 'optional' },
        Token: { displayname: 'Token', datatype: { type: 'GPStringHidden' }, value: 'do-not-keep' },
        Count: { displayname: 'Count', datatype: { type: 'GPLong' }, type: 'derived', direction: 'out' },
      },
    }),
  )
  if (link) zip.file('PlantRows.tool/tool.script.execute.link', link)
  else zip.file('PlantRows.tool/tool.script.execute.py', script)
  return zip.generateAsync({ type: 'uint8array' })
}

it('reads the forms of an .atbx, without hidden values', async () => {
  const box = await readToolbox(await orchard(), 'a/Orchard.atbx')
  expect(box).toMatchObject({ title: 'Orchard Planner', problems: [] })
  const [tool] = box.sections[0].tools
  expect(tool).toMatchObject({ name: 'PlantRows', title: 'Plant Rows', tip: 'Lay out tree rows.' })
  expect(tool.params?.[0]).toMatchObject({ id: 'Blocks', label: 'Field blocks', type: 'Feature Layer', required: true })
  expect(tool.params?.[1]).toMatchObject({ id: 'Kind', required: false, depends: 'Blocks' })
  // A derived output has no field, but a place in the order.
  expect(tool.params?.map((p) => p.id)).not.toContain('Count')
  expect(tool.code?.params.map((p) => p.name)).toEqual(['Blocks', 'Kind', 'Token', 'Count'])
  expect(JSON.stringify(box)).not.toContain('do-not-keep')
})

it('finds a script the toolbox points to on its author’s drive, and what it imports', async () => {
  const link = 'Q:\\office\\tools\\plant.py'
  const bytes = (value: string) => async () => new TextEncoder().encode(value)
  const files = new Map([
    ['kit/Orchard.atbx', async () => orchard(link)],
    ['kit/scripts/plant.py', bytes(script)],
    ['kit/scripts/spacing.py', bytes('def of(n): return n * 2\n')],
    ['kit/scripts/other.py', bytes('x = 1\n')],
  ])
  expect([...files.keys()].filter(isToolbox)).toEqual(['kit/Orchard.atbx'])
  const box = await readToolbox(await files.get('kit/Orchard.atbx')!(), 'kit/Orchard.atbx')
  const python = sourceCollector(files)
  const code = await python.resolve('kit/Orchard.atbx', box.sections[0].tools[0].code!)
  expect(code).toMatchObject({ main: 'kit/scripts/plant.py', repaired: 'kit/scripts/plant.py' })
  expect(Object.keys(python.sources)).toEqual(['kit/scripts/plant.py', 'kit/scripts/spacing.py'])
  // Its author's path goes nowhere.
  expect(JSON.stringify([code, python.sources])).not.toContain('office')
})

it('keeps the scripts and small text files that the code names, and no others', async () => {
  const bytes = (value: string) => async () => new TextEncoder().encode(value)
  const files = new Map([
    ['kit/Box.pyt', bytes('FOLDER = "Classes"\nopen("notes.txt")\nload("own.py")\n')],
    ['kit/lib/own.py', bytes('import near\n')],
    ['kit/lib/near.py', bytes('')],
    ['kit/Classes/Forest.xml', bytes('<classes/>')],
    ['kit/Classes/big.csv', bytes('1,'.repeat(200_000))],
    ['kit/notes.txt', bytes('a')],
    ['kit/other/readme.txt', bytes('b')],
    ['kit/Classes/map.png', bytes('c')],
  ])
  const python = sourceCollector(files)
  await python.resolve('kit/Box.pyt', { params: [], script: { link: '' } })
  expect(Object.keys(python.sources).sort()).toEqual([
    'kit/Box.pyt',
    'kit/Classes/Forest.xml',
    'kit/lib/near.py',
    'kit/lib/own.py',
    'kit/notes.txt',
  ])
})

it('takes in a package that lies away from the script, and knows which layer a field box goes by', async () => {
  const bytes = (value: string) => async () => new TextEncoder().encode(value)
  const files = new Map([
    ['kit/Box.pyt', bytes('')],
    ['kit/tool.py', bytes('import numpy\nfrom orchard.rows import plant\n')],
    ['kit/src/orchard/__init__.py', bytes('')],
    ['kit/src/orchard/rows.py', bytes('def plant(): pass\n')],
    ['kit/src/numpy/core.py', bytes('x = 1\n')],
  ])
  const python = sourceCollector(files)
  await python.resolve('kit/Box.pyt', { params: [], script: { link: 'tool.py' } })
  expect(Object.keys(python.sources)).toEqual(['kit/tool.py', 'kit/src/orchard/__init__.py', 'kit/src/orchard/rows.py'])

  const source = `
import arcpy
class Toolbox:
    def __init__(self):
        self.tools = [Prune]
class Prune:
    def getParameterInfo(self):
        rows = arcpy.Parameter(name="Rows", datatype="GPFeatureLayer", parameterType="Required", direction="Input")
        plots = arcpy.Parameter(name="plots", datatype="GPFeatureLayer", parameterType="Optional", direction="Input")
        kind = arcpy.Parameter(name="kind", datatype="Field", parameterType="Required", direction="Input")
        kind.parameterDependencies = [rows.name]
        cuts = arcpy.Parameter(name="cuts", datatype="GPString", multiValue=True)
        cuts.values = ["low", "high"]
        classes = arcpy.Parameter(name="classes", datatype="GPSARemap", parameterType="Required", direction="Input")
        return [rows, plots, kind, cuts, classes]
`
  const box = await readToolbox(new TextEncoder().encode(source), 'Prune.pyt')
  const params = box.sections[0].tools[0].params!
  expect(params.map((p) => p.depends)).toEqual([undefined, undefined, 'Rows', undefined, undefined])
  expect(params[3].default).toBe('low;high')
  expect(params[4].type).toBe('Remap')
})

it('reads a Python toolbox through its helpers without running it', async () => {
  const source = `
import arcpy
def layer(name, label):
    return arcpy.Parameter(name=name, displayName=label, datatype="GPFeatureLayer", parameterType="Required", direction="Input")
class Toolbox(object):
    def __init__(self):
        self.label = "Orchard Python"
        self.tools = [Prune]
class Prune(object):
    def __init__(self):
        self.label = "Prune " + "Rows"
    def getParameterInfo(self):
        return [layer(n, n.title()) for n in ["rows", "paths"]]
    def execute(self, parameters, messages):
        raise SystemExit
`
  const box = await readToolbox(new TextEncoder().encode(source), 'Orchard.pyt')
  expect(box.title).toBe('Orchard Python')
  expect(box.sections[0].tools[0]).toMatchObject({
    name: 'Prune',
    title: 'Prune Rows',
    params: [{ label: 'Rows' }, { label: 'Paths' }],
  })
})

it('reads the tools a Python toolbox imports from files beside it, and says when those did not come along', async () => {
  const bytes = (text: string) => async () => new TextEncoder().encode(text)
  const box = `import os, sys
sys.path.append(os.path.join(os.path.dirname(__file__), "lib"))
from tools.pruning import *
from picking import PickRows as Pick
import tools.kinds as kinds
class Toolbox:
    def __init__(self):
        self.label = "Orchard Python"
        self.tools = [Prune, Pick, kinds.Sort]
`
  const files = new Map([
    ['kit/Orchard.pyt', bytes(box)],
    [
      'kit/tools/pruning.py',
      bytes(`import arcpy
from .form import layer, Tool as _Base
class Prune(_Base):
    label = "Prune Rows"
    def execute(self, parameters, messages):
        arcpy.management.CopyFeatures(parameters[0].valueAsText, "rows")
`),
    ],
    ['kit/tools/__init__.py', bytes('')],
    [
      'kit/tools/form.py',
      bytes(`import arcpy
KINDS = ["apple", "pear"]
def layer(name):
    return arcpy.Parameter(name=name, displayName=f"{name} layer", datatype="GPFeatureLayer")
class Tool:
    def getParameterInfo(self):
        return [layer(n) for n in ("Rows", "Paths")]
`),
    ],
    ['kit/tools/kinds.py', bytes('from . import form\nclass Sort(form.Tool):\n    label = "Sort " + form.KINDS[0]\n')],
    ['kit/lib/picking.py', bytes('class PickRows:\n    def getParameterInfo(self): return\n')],
  ])
  const read = await readToolbox(await files.get('kit/Orchard.pyt')!(), 'kit/Orchard.pyt', files)
  expect(read.problems).toEqual([])
  expect(read.sections[0].tools.map((t) => [t.name, t.title, t.params?.map((p) => p.label)])).toEqual([
    ['Prune', 'Prune Rows', ['Rows layer', 'Paths layer']],
    ['PickRows', 'PickRows', []],
    ['Sort', 'Sort apple', ['Rows layer', 'Paths layer']],
  ])
  const alone = await readToolbox(await files.get('kit/Orchard.pyt')!(), 'Orchard.pyt')
  expect(alone.sections).toEqual([])
  expect(alone.problems).toEqual([
    '3 tools are in Python files that did not come with the toolbox. Import the folder or ZIP that holds it and them',
  ])
})

it('reads the forms and model steps of an ArcGIS Desktop .tbx, and names what it could not', async () => {
  const bytes = compound({
    Contents: Buffer.from('<metadata><toolbox name="Old Orchard" alias=""/></metadata>'),
    Tool0: Buffer.concat([
      u32(3, 0),
      text('PruneRows'),
      text('Prune Rows'),
      text('Cuts back tree rows.'),
      text(''),
      parameter('Rows', 'Tree rows', ['GPFeatureLayer', 'DEFeatureClass']),
      parameter('Season', 'Season', ['GPString'], { optional: 1, choices: ['Winter', 'Summer'] }),
      parameter('Pruned', 'Pruned rows', ['DEFeatureClass'], { output: 1 }),
    ]),
    Tool1: Buffer.concat([
      u32(2, 0),
      text('Model1'),
      text('Row Edges'),
      text(''),
      text('Edges'),
      step(1, 'Buffer', 'Buffer'),
      step(2, 'Clip', 'Clip'),
      step(2),
    ]),
    // A script with the style sheet of its own form before it.
    Tool3: Buffer.concat([
      ...[u32(3, 0), text('Weigh'), text('Weigh'), text(''), text(''), u32(7), text('scripts\\Form.xsl')],
      ...[hex('0000ffff000000000000'), text('scripts\\weigh.py')],
    ]),
    Tool4: Buffer.concat([
      ...[u32(3, 0), text('Count'), text('Count'), text(''), text('')],
      ...[u32(7, 0), hex('0000ffff000000000000'), text('scripts\\count.py')],
    ]),
    Tool2: Buffer.concat([u32(1, 0), text('Slope'), text('Slope'), text(''), text('')]),
  })
  const box = await readToolbox(new Uint8Array(bytes), 'Orchard.tbx')
  expect(box.sections.map((s) => [s.title, s.tools.map((t) => t.title)])).toEqual([
    ['Old Orchard', ['Prune Rows', 'Slope', 'Weigh', 'Count']],
    ['Edges', ['Row Edges']],
  ])
  expect(box.sections[0].tools[0].params).toMatchObject([
    { id: 'Rows', type: 'Feature Layer | Feature Class', direction: 'Input', required: true },
    { id: 'Season', required: false, choices: ['Winter', 'Summer'] },
    { id: 'Pruned', direction: 'Output' },
  ])
  expect(box.sections[0].tools.slice(2).map((t) => t.code?.script)).toEqual([
    { link: 'scripts\\weigh.py' },
    { link: 'scripts\\count.py' },
  ])
  expect(box.sections[1].tools[0].tip).toBe('Model steps: Buffer, Clip (2 times).')
})

it('reads the tables and functions of a raster model, and a tool that it runs twice', async () => {
  const sa = 'Spatial Analyst Tools.tbx'
  const model = modelSteps(
    [['Land cover'], ['Roads', 'Roads'], ['Far', 'C:\\a\\x.gdb\\Far'], ['Far cost'], ['Cover cost'], ['Owner'], ['Owner cost'], ['Total']],
    [
      { label: 'Distance Accumulation', tool: 'DistanceAccumulation', box: sa, ports: [
        ['in_source_data', 'Sources', { variable: 'Roads' }], ['out_distance_accumulation_raster', 'Out', { variable: 'Far' }, true],
        ['vertical_factor', 'Vertical factor', { value: { factor: [1, -30, 30] } }], ['horizontal_factor', 'Horizontal factor', { value: { factor: [1, 45] } }],
      ] },
      { label: 'Rescale by Function', tool: 'RescaleByFunction', box: sa, ports: [
        ['in_raster', 'Input raster', { variable: 'Far' }], ['out_raster', 'Output raster', { variable: 'Far cost' }, true],
        ['transformation_function', 'Transformation function', { value: { large: [0, 223.5] } }],
      ] },
      { label: 'Reclassify', tool: 'Reclassify', box: sa, ports: [
        ['in_raster', 'Input raster', { variable: 'Land cover' }], ['remap', 'Reclassification', { value: { remap: [['Open Water', 10], ['Shrub/Scrub', 3]] } }],
        ['out_raster', 'Output raster', { variable: 'Cover cost' }, true],
      ] },
      { label: 'Reclassify (2)', tool: 'Reclassify', box: sa, after: ['Cover cost'], ports: [
        ['in_raster', 'Input raster', { variable: 'Owner' }], ['remap', 'Reclassification', { value: { remap: [['1 - High', 1]], empty: 10 } }],
        ['out_raster', 'Output raster', { variable: 'Owner cost' }, true],
      ] },
      { label: 'Weighted Sum', tool: 'WeightedSum', box: sa, ports: [
        ['in_rasters', 'Input rasters', { value: { weights: [['Far cost', 1.25], ['Cover cost', 1], ['Owner cost', 2]] } }],
        ['out_raster', 'Output raster', { variable: 'Total' }, true],
      ] },
    ],
  )
  const bytes = compound({
    Contents: Buffer.from('<metadata><toolbox name="Cats" alias=""/></metadata>'),
    Tool0: Buffer.concat([u32(2, 0), text('Cost'), text('Cost'), text(''), text(''), model]),
  })
  const { code } = (await readToolbox(new Uint8Array(bytes), 'Cats.tbx')).sections[0].tools[0]
  expect(code!.missing).toBeUndefined()
  const value = (step: number, port: string) => code!.model!.steps[step].ports.find((p) => p.name === port)!.value
  expect(code!.model!.steps.map((s) => s.call)).toEqual(['sa.DistanceAccumulation', 'sa.RescaleByFunction', 'sa.Reclassify', 'sa.Reclassify', 'sa.WeightedSum'])
  expect([value(0, 'vertical_factor'), value(0, 'horizontal_factor')]).toEqual(['BINARY 1 -30 30', 'BINARY 1 45'])
  expect(value(1, 'transformation_function')).toBe('MSLARGE 1 1 0 # 223.5 #')
  expect([value(2, 'remap'), value(3, 'remap')]).toEqual(["'Open Water' 10;Shrub/Scrub 3", "'1 - High' 1;NODATA 10"])
  expect(value(4, 'in_rasters')).toBe("'%Far cost%' VALUE 1.25;'%Cover cost%' VALUE 1;'%Owner cost%' VALUE 2")
  // ModelBuilder shows the rasters of the table as boxes that go into the tool, and what a step waits for.
  const drawn = modelFromCode(code!.model!, code!.params, {})
  const label = (id: string) => [...drawn.variables, ...drawn.tools].find((b) => b.id === id)!.label
  const into = (tool: string) => modelLines(drawn).filter((l) => label(l.to) === tool).map((l) => [label(l.from), l.kind])
  expect(into('Weighted Sum')).toEqual([['Far cost', 'data'], ['Cover cost', 'data'], ['Owner cost', 'data']])
  // 3D Analyst's Reclassify has the form of Spatial Analyst's.
  expect(modelTool('ddd.Reclassify')?.title).toBe('Reclassify')
  expect(into('Reclassify (2)')).toEqual([['Owner', 'data'], ['Cover cost', 'precondition']])
}) // prettier-ignore

it('says whether a tool has code that looks at its form', () => {
  const tool = (body: string) => ({ 'b/a.pyt': 'class Toolbox:\n    pass\n', 'b/one.py': 'class One(object):\n' + body + '\nclass Two:\n    def updateParameters(self, p):\n        p[0].enabled = False\n' })
  const checks = (body: string) => checksForm({ params: [], main: 'b/a.pyt', tool: 'One' }, tool(body))
  const idle = '    def updateParameters(self, parameters):\n        """Changes\n        the values."""\n        # nothing\n        return\n    def execute(self, p, m):\n        print(1)\n'
  expect(checks(idle)).toBe(false)
  expect(checks(idle.replace('return', 'if parameters[0].value:\n\n            parameters[1].enabled = True\n        return'))).toBe(true)
  expect(checks(idle + '    def updateMessages(self, parameters):\r\n        parameters[0].clearMessage()\r\n        return\r\n')).toBe(true)
  expect(checksForm({ params: [], main: 'c.py', validation: 'v.py' }, {})).toBe(true)
  expect(checksForm({ params: [], main: 'c.py' }, tool(''))).toBe(false)
}) // prettier-ignore
