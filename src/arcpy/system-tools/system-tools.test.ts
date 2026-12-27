// @vitest-environment node
import { loadPyodide } from 'pyodide'
import { describe, expect, it } from 'vitest'
import python from '../python-files.mjs'
import { supportedBy } from '../supported.js'
import type { Geometry } from 'geojson'
import { mapPositions } from '../../editing/shapes.js'
import { topologyRules } from '../../editing/topology-rules.js'
import { packJob, unpackOutcome } from '../shapes.js'
import { cloudsOf, installTools, shapesOf, type ToolPyodide } from '../worker.js'
import type { Job, JobLayer } from '../engine.js'
import {
  applies,
  calculatorParts,
  fieldMapFor,
  fieldMapText,
  filesOf,
  layersIn,
  rastersIn,
  readInterpolation,
  readTopoInputs,
  readWeightedTable,
  systemSettings,
  systemTool,
  systemTools,
  toolDefaults,
  toolJob,
  toolPython,
  writeInterpolation,
  writeTopoInputs,
  writeWeightedTable,
} from './index.js'
import type { SystemTool, ToolParameter, ToolValues } from './index.js'

// The raster functions have functions of the same names, with other parameters.
const sources = Object.entries(python)
  .filter(([file]) => file !== 'arcpy/functions.py')
  .map(([, text]) => text)
  .join('\n')
/** The names the stand-in's own function takes. */
function taken(call: string) {
  const [box, name] = call.split('.')
  const known = `"${call}"`
  const own = sources.indexOf(`def ${name}(`)
  // Those of two rasters are made in a loop, by one function.
  const at =
    /^(sa|ddd)$/.test(box) && !sources.includes(known)
      ? own < 0
        ? sources.indexOf('def run(in_raster_or_constant1')
        : own
      : sources.indexOf(known)
  const args = new RegExp(`def \\w+\\(([^)]*)\\)`).exec(sources.slice(at))![1]
  return args.split(/,\s+/).map((arg) => arg.split('=')[0])
}

describe('systemTools', () => {
  const supported = supportedBy(python)
  it.each(systemTools.filter((tool) => !tool.host).map((tool) => [tool.call, tool] as const))(
    '%s is declared as the stand-in runs it',
    (call, tool) => {
      expect(supported.tools).toContain(call.toLowerCase())
      const names = tool.params.map((p) => p.name)
      expect(new Set(names).size).toBe(names.length)
      // A raster tool of map algebra has no output in Python, but one in its form.
      const args = taken(call)
      const own = (p: ToolParameter) => /^(sa\.|ddd\.CutFill)/.test(call) && p.output && !p.optional
      expect(tool.params.filter((p) => !p.missing && !own(p) && !args.includes(p.name)).map((p) => p.name)).toEqual([])
      for (const p of tool.params) {
        for (const from of [...(p.from ?? []), ...(p.when ? [p.when.name] : [])]) expect(names).toContain(from)
        if (p.choices && p.default !== undefined)
          expect(p.choices.find((c) => c.value === p.default)).toMatchObject({ value: p.default })
        if (p.type === 'Boolean')
          expect([p.keywords?.length, p.default]).toEqual([2, expect.stringMatching(/^(true|false)$/)])
        if (p.missing) expect(p.optional).toBe(true)
        expect(p.help).not.toBe('')
      }
    },
  )
  it('leaves topologies and attribute rules to the host, and has every rule that can be checked', () => {
    const host = systemTools.filter((tool) => tool.host)
    expect(host.map((tool) => tool.title)).toEqual([
      'Add Feature Class To Topology',
      'Add Rule To Topology',
      'Create Topology',
      'Evaluate Rules',
      'Validate Topology',
    ])
    expect(host.filter((tool) => supported.tools.has(tool.call.toLowerCase()))).toEqual([])
    const [, add] = host
    const [, type, , , other] = add.params
    expect(type.choices!.map((c) => c.value)).toEqual(Object.values(topologyRules).map((rule) => rule.label))
    // Only a rule of two feature classes asks for the second.
    expect(applies(other, { rule_type: 'Must Not Overlap (Area)' })).toBe(false)
    expect(applies(other, { rule_type: 'Must Be Properly Inside (Point-Area)' })).toBe(true)
  })
  it('writes Python that ArcGIS runs as well', () => {
    const select = systemTool('Analysis.Select')!
    expect(
      toolPython(select, { in_features: 'Roads', out_feature_class: 'memory\\big', where_clause: "KIND = 'A'" }),
    ).toBe(
      `arcpy.analysis.Select(
    in_features="Roads",
    out_feature_class=r"memory\\big",
    where_clause="KIND = 'A'"
)`,
    )
    const rings = systemTool('analysis.MultipleRingBuffer')!
    const text = toolPython(
      rings,
      { ...toolDefaults(rings), Input_Features: 'Old roads', Distances: ['1', '2.5'] },
      { extent: '0 0 1 1' },
    )
    expect(text).toMatch(/^with arcpy\.EnvManager\(extent="0 0 1 1"\):\n {4}arcpy\.analysis\.MultipleRingBuffer\(\n/)
    expect(toolPython(rings, toolDefaults(rings), { outputCoordinateSystem: '3005', extent: '' })).toMatch(
      /^with arcpy\.EnvManager\(outputCoordinateSystem=arcpy\.SpatialReference\(3005\)\):\n/,
    )
    expect(text).toContain('Distances=[1, 2.5],')
    expect(text).toContain('Outside_Polygons_Only="FULL",')
    const table = systemTool('analysis.Statistics')!
    expect(toolPython(table, { statistics_fields: [['POP', 'SUM']], case_field: ['A', 'B'] })).toContain(
      'statistics_fields=[["POP", "SUM"]],\n    case_field="A;B"',
    )
  })
  it('writes map algebra that ArcGIS runs as well', () => {
    const slope = systemTool('sa.Slope')!
    expect(toolPython(slope, { in_raster: 'dem', out_raster: 'steep', z_factor: '1' }, { mask: 'area' })).toBe(
      `with arcpy.EnvManager(mask="area"):
    out_raster = arcpy.sa.Slope(
        in_raster="dem",
        output_measurement=None,
        z_factor=1,
        method=None
    )
    out_raster.save("steep")`,
    )
    expect(toolPython(systemTool('sa.ZonalStatisticsAsTable')!, { out_table: 'sums' })).toMatch(
      /^arcpy\.sa\.ZonalStatisticsAsTable\(/,
    )
  })
  it('names the files a tool reads', () => {
    const classify = systemTool('sa.ClassifyRaster')!
    expect(filesOf(classify, { in_raster: 'photo', in_classifier_definition: 'land.ecd' })).toEqual(['land.ecd'])
    expect(filesOf(classify, {})).toEqual([])
    expect(filesOf(systemTool('sa.IsoCluster')!, { out_signature_file: 'new.gsg' })).toEqual([])
  })
  it('finds the rasters of an expression', () => {
    expect(rastersIn(`Con("slope" <= 10, "my dem", "slope") + Con("dem", 1, 0, 'VALUE > 5')`)).toEqual([
      'slope',
      'my dem',
      'dem',
      'VALUE > 5',
    ])
    for (const { items } of calculatorParts)
      for (const { label } of items.filter((i) => i.tool))
        expect(supported.tools).toContain('sa.' + label.toLowerCase())
  })
  it('keeps the tables of layers as text', () => {
    const text = "('my slope' 60 'Value' (1 9; 2 5; NODATA NODATA); 'land' 40 'Kind' ('open field' Restricted));1 9 1"
    const table = readWeightedTable(text)
    expect(table).toEqual({
      rasters: [
        {
          raster: 'my slope',
          influence: '60',
          field: 'Value',
          remap: [
            ['1', '9'],
            ['2', '5'],
            ['NODATA', 'NODATA'],
          ],
        },
        { raster: 'land', influence: '40', field: 'Kind', remap: [['open field', 'Restricted']] },
      ],
      scale: ['1', '9', '1'],
    })
    expect(writeWeightedTable(table)).toBe(text)
    expect(readWeightedTable("('new' 0 'Value' ());1 5 1")).toEqual({
      rasters: [{ raster: 'new', influence: '0', field: 'Value', remap: [] }],
      scale: ['1', '5', '1'],
    })
    expect([readWeightedTable(''), writeWeightedTable(readWeightedTable(''))]).toEqual([
      { rasters: [], scale: ['1', '9', '1'] },
      '',
    ])
    const inputs = "'spot heights' elev PointElevation;'rivers' # Stream"
    expect(readTopoInputs(inputs)).toEqual([
      { layer: 'spot heights', field: 'elev', type: 'PointElevation' },
      { layer: 'rivers', field: '', type: 'Stream' },
    ])
    expect(writeTopoInputs(readTopoInputs(inputs))).toBe(inputs)
    const of = (call: string) => systemTool(call)!.params[0]
    expect(layersIn(of('sa.WeightedOverlay'), text)).toEqual(['my slope', 'land'])
    expect(layersIn(of('sa.TopoToRaster'), inputs)).toEqual(['spot heights', 'rivers'])
  })
  it('has the parts of an interpolation type', () => {
    for (const text of [
      'BINNING MAXIMUM NONE',
      'BINNING AVERAGE LINEAR',
      'TRIANGULATION LINEAR NO_THINNING',
      'TRIANGULATION LINEAR WINDOW_SIZE CLOSEST_TO_MEAN 2.5',
    ])
      expect(writeInterpolation(readInterpolation(text))).toBe(text)
    expect(readInterpolation('binning')).toMatchObject({ type: 'BINNING', cells: 'AVERAGE', voids: 'LINEAR' })
    expect(readInterpolation('TRIANGULATION NATURAL_NEIGHBOR').method).toBe('NATURAL_NEIGHBOR')
    expect(readInterpolation('BINNING IDW NATURAL_NEIGHBOR')).toMatchObject({ cells: 'IDW', voids: 'NATURAL_NEIGHBOR' })
  })
  it('declares each tool once', () => {
    expect(new Set(systemTools.map((tool) => tool.call.toLowerCase())).size).toBe(systemTools.length)
    expect(new Set(systemTools.map((tool) => tool.title)).size).toBe(systemTools.length)
  })
  it('says which runs need SciPy, though they read no raster', () => {
    const needs = (call: string) => !!toolJob(systemTool(call)!, {}).grids
    expect(['stats.DensityBasedClustering', 'sa.KernelDensity', 'conversion.PolygonToRaster'].map(needs)).toEqual([
      true,
      true,
      true,
    ])
    expect(needs('analysis.Buffer')).toBe(false)
  })
  it('leaves out what does not count', () => {
    const near = systemTool('analysis.SpatialJoin')!
    const values = { ...toolDefaults(near), search_radius: '5 Meters', match_option: 'WITHIN' }
    const value = (name: string, given: ToolValues) => toolJob(near, given).params.find((p) => p.name === name)!.value
    expect(applies(near.params.find((p) => p.name === 'search_radius')!, values)).toBe(false)
    expect(value('search_radius', values)).toBeNull()
    expect(value('search_radius', { ...values, match_option: 'CLOSEST' })).toBe('5 Meters')
    expect(value('join_type', { ...values, join_type: 'false' })).toBe('KEEP_COMMON')
  })
  it('has a form for each setting it lists', () => {
    const known = systemSettings.map((s) => s.name)
    const listed = new Set(systemTools.flatMap((tool) => tool.settings))
    expect([...listed].filter((name) => !known.includes(name))).toEqual([])
    for (const s of systemSettings.filter((s) => !s.missing)) expect(supported.settings).toContain(s.name.toLowerCase())
  })
  it('starts a field map from the inputs', () => {
    const fields: Record<string, { name: string; type: string }[]> = {
      A: [
        { name: 'ID', type: 'Long' },
        { name: 'KIND', type: 'Text' },
      ],
      B: [
        { name: 'id', type: 'Long' },
        { name: 'AREA', type: 'Double' },
      ],
    }
    const names = (call: string, name: string, values: ToolValues) => {
      const tool = systemTool(call)!
      const p = tool.params.find((one) => one.name === name)!
      return fieldMapFor(tool, p, values, (layer) => fields[layer]).map((f) =>
        [f.name, ...f.sources.map((s) => s.layer + '.' + s.field)].join(' '),
      )
    }
    expect(names('analysis.SpatialJoin', 'field_mapping', { target_features: 'A', join_features: 'B' })).toEqual([
      'ID A.ID',
      'KIND A.KIND',
      'id_1 B.id',
      'AREA B.AREA',
    ])
    expect(names('management.Merge', 'field_mappings', { inputs: ['A', 'B'] })).toEqual([
      'ID A.ID B.id',
      'KIND A.KIND',
      'AREA B.AREA',
    ])
    expect(names('management.Append', 'field_mapping', { target: 'A', inputs: ['B'] })).toEqual(['ID B.id', 'KIND'])
  })
  it('writes a field map as ArcGIS keeps it', () => {
    const risk = {
      name: 'RISK',
      alias: 'Liquefaction Risk',
      type: 'Text',
      length: 50,
      sources: [{ layer: 'My zones', field: 'CATEGORY' }],
    }
    expect(fieldMapText([risk])).toBe(
      'RISK "Liquefaction Risk" true true false 50 Text 0 0,First,#,"My zones",CATEGORY,-1,-1',
    )
  })
})

const online = await fetch('https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide-lock.json', { method: 'HEAD' }).then(
  (r) => r.ok,
  () => false,
)
const [x, y] = [1_000_000, 500_000]
const box = (left: number, low: number, size = 100) => ({
  type: 'Polygon',
  coordinates: [
    [
      [x + left, y + low],
      [x + left + size, y + low],
      [x + left + size, y + low + size],
      [x + left, y + low + size],
      [x + left, y + low],
    ],
  ],
})
const layer = (name: string, shape: JobLayer['shape'], shapes: unknown[]): JobLayer => ({
  name,
  epsg: 3005,
  shape,
  table: !shape,
  fields: [
    { name: 'KIND', type: 'Text' },
    { name: 'VOL', type: 'Double' },
  ],
  features: shapes.map((geometry, i) => ({
    id: i + 1,
    geometry,
    properties: { KIND: 'AB'[i % 2], VOL: 10 * (i + 1) },
  })),
})
const areas = layer('Areas', 'Polygon', [box(0, 0), box(100, 0)])
const zones = layer('Zones', 'Polygon', [box(50, 50), box(150, 50)])
const lines = layer('Lines', 'Polyline', [
  {
    type: 'LineString',
    coordinates: [
      [x, y + 10],
      [x + 90, y + 10],
    ],
  },
  {
    type: 'LineString',
    coordinates: [
      [x + 20, y],
      [x + 20, y + 90],
    ],
  },
])
const paths = layer('Paths', 'Polyline', [
  {
    type: 'LineString',
    coordinates: [
      [x + 50, y],
      [x + 50, y + 50],
    ],
  },
  {
    type: 'LineString',
    coordinates: [
      [x, y + 50],
      [x + 90, y + 50],
    ],
  },
])
const points = layer('Points', 'Point', [
  { type: 'Point', coordinates: [x + 10, y + 10] },
  { type: 'Point', coordinates: [x + 160, y + 60] },
])
const rows = layer('Rows', undefined, [null, null])
const withFields = (of: ReturnType<typeof layer>, name: string, values: (i: number) => Record<string, unknown>) => ({
  ...of,
  name,
  fields: Object.entries(values(0)).map(([name, v]) => ({ name, type: typeof v === 'number' ? 'Long' : 'Text' })),
  features: of.features.map((f, i) => ({ ...f, properties: values(i) })),
})
/** The same layer on a slope: each corner as high as it lies east. */
const raised = (of: JobLayer): JobLayer => ({
  ...of,
  hasZ: true,
  features: of.features.map((f) => ({
    ...f,
    geometry: f.geometry && mapPositions(f.geometry as Geometry, ([px, py]) => [px, py, (px - x) / 10] as never),
  })),
})
const known = withFields(areas, 'Known', (i) => ({ Classname: 'AB'[i], Classvalue: 10 * (i + 1) }))
const checked = withFields(points, 'Checked', (i) => ({ Classified: i + 1, GrndTruth: 1 }))
/** The properties of a shape that the tool takes from points or lines only. */
const layersFor = (tool: SystemTool, choice = '') =>
  /Near/.test(tool.call) && choice === 'GEODESIC'
    ? 'Points'
    : /Intersect$/.test(tool.call) && /^(LINE|POINT)$/.test(choice)
      ? 'Lines'
      : ofShape(tool, choice)
const ofShape = (tool: SystemTool, choice: string) =>
  (/^LINE|^LENGTH/.test(choice) && tool.call.endsWith('Attributes')) ||
  choice === 'SURFACE_LENGTH' ||
  /^(PER_ENCLOSED_LINE|DANGLE)$/.test(choice) ||
  tool.params.find((p) => p.type === 'Feature Layer')?.geometry?.[0] === 'Polyline'
    ? 'Lines'
    : /^POINT_[XY]$/.test(choice) || (choice === 'Z' && tool.call.startsWith('ddd.'))
      ? 'Points'
      : 'Areas'
/** Lidar on the areas: the ground every 5 m, and 8 m above it, in the west, a crown that half of each pulse stops at. */
const cloud = ((): NonNullable<Job['clouds']>[number] => {
  const all = Array.from({ length: 1200 }, (_, i) => [(i % 40) * 5 + 2, Math.floor(i / 40) * 5 + 2]).flatMap(([a, b]) =>
    a < 50 ? [[a, b, 28, 5, 0x21], [a, b, 20, 2, 0x22]] : [[a, b, 20, 2, 0x11]],
  ) // prettier-ignore
  const column = <T>(of: { from(list: number[]): T }, c: number, by = 1) => of.from(all.map((point) => point[c] * by))
  const scale: [number, number, number] = [0.01, 0.01, 0.01]
  const min: [number, number, number] = [x + 2, y + 2, 20]
  const max: [number, number, number] = [x + 197, y + 147, 28]
  return {
    name: 'Cloud',
    epsg: 3005,
    points: {
      count: all.length, scale, offset: [x, y, 0], system: { epsg: 3005 },
      x: column(Int32Array, 0, 100), y: column(Int32Array, 1, 100), z: column(Int32Array, 2, 100),
      intensity: new Uint16Array(all.length).fill(7), classes: column(Uint8Array, 3), returns: column(Uint8Array, 4), flags: new Uint8Array(all.length).fill(2),
      rgb: new Uint8Array(all.length * 3).fill(99),
      files: [{ name: 'cloud.las', version: '1.4', format: 7, count: all.length, min, max }],
    },
  } // prettier-ignore
})()
const kept = 'NO_CHANGE'
/** What a tool needs beside what it asks for. */
const train = { in_training_features: 'Known', out_classifier_definition: 'made.ecd' }
const wanted: Record<string, ToolValues> = {
  'management.CreateLasDataset': { in_surface_constraints: [['Zones', '<None>', 'Hard_Clip']] },
  'ddd.ClassifyLasByHeight': {
    height_classification: [
      ['3', '2'],
      ['5', '30'],
    ],
    in_surface: 'Classes',
  },
  'ddd.ChangeLasClassCodes': { class_codes: [['5', '1', kept, kept, kept, kept]] },
  'ddd.SetLasClassCodesUsingFeatures': { feature_class: [['Zones', '2 Meters', '9', kept, kept, kept, kept]] },
  'ddd.ClassifyLasGround': { minimum_depth_below_ground: '3 Meters', minimum_height_above_ground: '20 Meters' },
  'sa.TrainMaximumLikelihoodClassifier': train,
  'sa.TrainRandomTreesClassifier': train,
  'sa.TrainSupportVectorMachineClassifier': train,
  'sa.TrainKNearestNeighborClassifier': train,
  'sa.TrainIsoClusterClassifier': { ...train, skip_factor: '1' },
  'sa.ClassifyRaster': { in_classifier_definition: 'made.ecd' },
  'sa.CreateAccuracyAssessmentPoints': { in_class_data: 'Known' },
  'sa.UpdateAccuracyAssessmentPoints': { in_class_data: 'Known', in_points: 'Checked' },
  'sa.ComputeConfusionMatrix': { in_accuracy_assessment_points: 'Checked' },
  'sa.IsoCluster': { out_signature_file: 'made.gsg', sample_interval: '1' },
  'sa.IsoClusterUnsupervisedClassification': { Sample_interval: '1' },
  'sa.CreateSignatures': { in_samples: 'Classes', out_signature_file: 'made.gsg' },
  'sa.MLClassify': { in_signature_file: 'made.gsg' },
  'ddd.AddSurfaceInformation': { out_property: ['Z_MIN'] },
  'ddd.AddZInformation': { out_property: ['Z_MIN'] },
  'management.CreateRandomPoints': { constraining_feature_class: 'Zones' },
  'management.TransposeFields': { in_value_field_name: 'VALUE' },
  'management.CreateFishnet': { template: 'Zones', cell_width: '10', cell_height: '10' },
  'management.ConvertTimeField': { input_time_format: 'yyyy', output_time_format: 'yyyy' },
  'management.GeneratePointsAlongLines': { Distance: '20 Meters', Percentage: '40', Distance_Field: 'VOL' },
  'management.ReclassifyField': { field: 'VOL', interval: '2', reclass_table: [['100', '1']] },
}
function filled(tool: SystemTool, first: string): ToolValues {
  const values = toolDefaults(tool)
  for (const p of tool.params)
    if (/^Raster Layer(; Constant)?$/.test(p.type)) values[p.name] = p.optional ? '' : 'Classes'
  const inputs = tool.params.filter(
    (p) => /Layer|View|Element/.test(p.type) && !p.optional && !/^Raster Layer(; Constant)?$/.test(p.type),
  )
  inputs.forEach((p, i) => {
    const name = p.geometry?.[0] === 'Point' ? 'Points' : i && first !== 'Points' ? 'Zones' : first
    values[p.name] = p.multiple
      ? p.name === 'inputs' || p.name === 'in_features'
        ? [first, first === 'Areas' ? 'Zones' : first === 'Lines' ? 'Paths' : first]
        : [name]
      : name
  })
  for (const p of tool.params) if (p.type === 'LAS Dataset Layer') values[p.name] = p.multiple ? ['Cloud'] : 'Cloud'
  for (const [name, value] of Object.entries(wanted[tool.call] ?? {})) values[name] = value
  for (const p of tool.params) {
    if (p.name === 'in_template_dataset') values[p.name] = 'Zones'
    if (p.name in values || (p.optional && p.type !== 'Value Table')) continue
    const field = p.numbers || p.type === 'Calculator Expression' ? 'VOL' : 'KIND'
    if (p.output) values[p.name] = 'made'
    else if (p.columns)
      values[p.name] = [
        p.columns.map((c) =>
          c.type === 'Raster'
            ? 'Classes'
            : c.type === 'Text'
              ? ''
              : c.type === 'Field'
                ? c.open
                  ? 'NEW'
                  : 'VOL'
                : c.choices![0].value,
        ),
      ]
    else if (p.type === 'Field') values[p.name] = p.multiple ? [field] : field
    else if (p.type === 'Linear Unit') values[p.name] = '20 Meters'
    else if (p.type === 'Extent') values[p.name] = 'Zones'
    else if (p.type === 'Coordinate System') values[p.name] = '3005'
    else if (p.type === 'Workspace') values[p.name] = 'project.gdb'
    else if (p.type === 'Long') values[p.name] = '2'
    else if (p.type === 'Remap') values[p.name] = '1 5;2 7'
    else if (p.type === 'Weighted Overlay Table')
      values[p.name] = "('Classes' 100 'Value' (1 5; 2 Restricted; NODATA NODATA));1 9 1"
    else if (p.type === 'Topo Features') values[p.name] = "'Points' VOL PointElevation;'Zones' # Boundary"
    else if (p.type === 'Raster Calculator Expression') values[p.name] = 'Con("Classes" > 1, "Classes" * 2)'
    else if (p.type === 'SQL Expression') values[p.name] = 'VALUE > 1'
    else if (p.type === 'Double') values[p.name] = p.multiple ? ['10', '20'] : '10'
    else if (p.type === 'Calculator Expression') values[p.name] = '1'
    else if (p.type === 'String') values[p.name] = 'NEW'
  }
  return values
}
/** Every choice a form offers, each with the others at their default. */
const picks = (tool: SystemTool) =>
  tool.params.flatMap((p: ToolParameter): [string, ToolValues][] => {
    if (p.missing) return []
    const of = (value: string | string[][]): ToolValues => ({
      ...(p.when ? { [p.when.name]: p.when.is[0] } : {}),
      [p.name]: value,
    })
    if (p.keywords)
      return [
        [p.name + ' off', of('false')],
        [p.name + ' on', of('true')],
      ]
    const each = (p.choices ?? []).filter((c) => !c.missing).map((c): [string, ToolValues] => [c.value, of(c.value)])
    const last = p.columns?.at(-1)?.choices ?? []
    const rows = wanted[tool.call]?.[p.name] as string[][] | undefined
    const cells = last
      .filter((c) => !c.missing)
      .map((c): [string, ToolValues] => [
        c.value,
        of(
          rows
            ? [[...rows[0].slice(0, -1), c.value]]
            : [p.columns!.length > 1 && p.columns![0].open ? ['NEW', c.value] : ['VOL', c.value]],
        ),
      ])
    return [...each, ...cells]
  })
/** A distance in degrees needs data in degrees, a unit of length lines, and a count of points features of several. */
const other = (tool: SystemTool, name: string) =>
  name === 'DecimalDegrees' ||
  name === 'POINT_COUNT' ||
  (tool.call.endsWith('TabulateIntersection') && /^(KILO|MET|MILES_|FEET_)/.test(name))
/** What a choice needs of the other parameters. */
const needs: Record<string, ToolValues> = {
  LIST: { dissolve_field: ['KIND'], group_field: ['KIND'] },
  WITHIN_A_DISTANCE: { search_radius: '5 Meters', search_distance: '5 Meters' },
  UNSPLIT_LINES: { statistics_fields: [] },
  'unsplit_lines on': { statistics_fields: [] },
  'multi_part off': { statistics_fields: [] },
}

it.skipIf(!online)(
  'runs each tool with every choice its form offers',
  async () => {
    const py = (await loadPyodide()) as unknown as ToolPyodide
    await py.loadPackage(['shapely', 'pyproj', 'scipy', 'rasterio'], { messageCallback: () => {} })
    installTools(py, python)
    const run = py.pyimport('run')
    const failed: string[] = []
    let count = 0
    // 40 by 30 cells of 5 m on the areas, 1 in the west and 2 in the east.
    const data = py.runPython(`
import base64
from arcpy import raster
base64.b64encode(raster.geotiff(raster.load("Classes", ([[1] * 20 + [2] * 20] * 30, ${x}, ${y}, 5), 3005))).decode()`) as string
    const trained: Record<string, string> = {}
    const first = ['sa.TrainRandomTreesClassifier', 'sa.CreateSignatures']
    for (const tool of [...first.map((call) => systemTool(call)!), ...systemTools.filter((one) => !one.host)]) {
      const onCells = tool.params.some((p) => /Raster/.test(p.type + p.columns?.map((c) => c.type)))
      const opens: [string, ToolValues][] = [
        ['as it opens', {}],
        ['with heights', {}],
      ]
      for (const [name, pick] of [...opens, ...picks(tool)]) {
        if (other(tool, name)) continue
        const values = {
          ...filled(tool, name.startsWith('unsplit') ? 'Lines' : layersFor(tool, name)),
          ...pick,
          ...needs[name],
        }
        for (const key of Object.keys(values)) if (!tool.params.some((p) => p.name === key)) delete values[key]
        const job: Job = {
          files: Object.fromEntries(filesOf(tool, values).map((name) => [name, trained[name]])),
          epsg: 3005,
          layers: [areas, zones, lines, paths, points, rows, known, checked].map((layer) =>
            (name === 'with heights' || tool.call === 'ddd.AddZInformation') && layer !== rows ? raised(layer) : layer,
          ),
          ...(tool.params.some((p) => p.type === 'LAS Dataset Layer') && { clouds: [cloud] }),
          ...(onCells ? { rasters: [{ name: 'Classes', data }], grids: true } : {}),
          ...toolJob(tool, values),
        }
        // The way they go between the page and its worker.
        const { job: text, shapes, clouds } = packJob(job)
        const outcome = unpackOutcome(
          run.start(text, () => {}, [shapes.ends, shapes.bytes], clouds ?? []),
          shapesOf(run),
          cloudsOf(run),
        )
        for (const file of outcome.files) trained[file.name] ??= atob(file.data)
        count++
        // Columns that changed come back in the place of the old ones, and new points with all of theirs.
        if (tool.call === 'ddd.ChangeLasClassCodes' && name === 'as it opens')
          expect(outcome.changes![0].cloud!.classes.slice(0, 4)).toEqual(new Uint8Array([1, 2, 1, 2]))
        if (tool.call === 'ddd.ExtractLas' && name === 'as it opens')
          expect(outcome.outputs[0].cloud!.points).toMatchObject({
            count: 1500,
            z: cloud.points.z,
            rgb: cloud.points.rgb,
          })
        if (!outcome.ok) failed.push(`${tool.call} ${name}: ${outcome.messages.at(-1)?.[1].split('\n')[0]}`)
      }
    }
    run.destroy()
    expect(failed).toEqual([])
    expect(count).toBeGreaterThan(400)
  },
  600_000,
)
