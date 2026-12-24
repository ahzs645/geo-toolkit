/**
 * Reads the steps of a model in an ArcGIS Desktop toolbox (.tbx) from the drawing ModelBuilder saved with it. The rest of
 * the model is stored in a form that is not published, but the drawing holds what it shows on screen: for every step the
 * box with each parameter and its value, for every variable its value, and an arrow for each connection.
 */
import { arrange, type Kept, type Process, type ReadModel } from './tool-model.js'

export type DrawnStep = { name: string; label: string }
/** The drawing, and what the stream says of settings, which the drawing leaves out. */
export type Drawing = { graph: string; settings: string[] }

/**
 * The tools the stand-in has, by the name ArcGIS Desktop shows, with their parameters as its forms label them and as
 * arcpy names them. "*" marks data that is read and ">" data that is made.
 */
const known = `
management.AddField | Add Field | Input Table=in_table* | Field Name=field_name | Field Type=field_type | Field Precision=field_precision | Field Scale=field_scale | Field Length=field_length | Field Alias=field_alias | Field IsNullable=field_is_nullable | Field IsRequired=field_is_required | Field Domain=field_domain
management.AddJoin | Add Join | Layer Name or Table View=in_layer_or_view* | Input Join Field=in_field | Join Table=join_table* | Output Join Field=join_field | Keep All Target Features=join_type
management.Append | Append | Input Datasets=inputs* | Target Dataset=target* | Schema Type=schema_type | Field Map=field_mapping
analysis.Buffer | Buffer | Input Features=in_features* | Output Feature Class=out_feature_class> | Distance [value or field]=buffer_distance_or_field | Side Type=line_side | End Type=line_end_type | Dissolve Type=dissolve_option | Dissolve Field(s)=dissolve_field
management.CalculateField | Calculate Field | Input Table=in_table* | Field Name=field | Expression=expression | Expression Type=expression_type | Code Block=code_block
analysis.Clip | Clip | Input Features=in_features* | Clip Features=clip_features* | Output Feature Class=out_feature_class> | XY Tolerance=cluster_tolerance
management.CopyFeatures | Copy Features | Input Features=in_features* | Output Feature Class=out_feature_class> | Configuration Keyword=config_keyword | Output Spatial Grid 1=spatial_grid_1 | Output Spatial Grid 2=spatial_grid_2 | Output Spatial Grid 3=spatial_grid_3
management.CreateFileGDB | Create File GDB | File GDB Location=out_folder_path | File GDB Name=out_name | File GDB Version=out_version
management.CreateFolder | Create Folder | Folder Location=out_folder_path | Folder Name=out_name
management.DeleteField | Delete Field | Input Table=in_table* | Drop Field=drop_field
analysis.Erase | Erase | Input Features=in_features* | Erase Features=erase_features* | Output Feature Class=out_feature_class> | XY Tolerance=cluster_tolerance
conversion.FeatureClassToFeatureClass | Feature Class to Feature Class | Input Features=in_features* | Output Location=out_path | Output Feature Class=out_name | Expression=where_clause | Field Map=field_mapping | Configuration Keyword=config_keyword
conversion.FeatureClassToGeodatabase | Feature Class to Geodatabase (multiple) | Input Features=Input_Features* | Output Geodatabase=Output_Geodatabase
conversion.FeatureClassToShapefile | Feature Class To Shapefile (multiple) | Input Features=Input_Features* | Output Folder=Output_Folder
management.FeatureToPoint | Feature To Point | Input Features=in_features* | Output Feature Class=out_feature_class> | Inside=point_location
conversion.GPXtoFeatures | GPX To Features | Input GPX File=Input_GPX_File | Output Feature class=Output_Feature_class>
analysis.Identity | Identity | Input Features=in_features* | Identity Features=identity_features* | Output Feature Class=out_feature_class> | JoinAttributes=join_attributes | XY Tolerance=cluster_tolerance | Keep relationships=relationship
analysis.Intersect | Intersect | Input Features=in_features* | Output Feature Class=out_feature_class> | JoinAttributes=join_attributes | XY Tolerance=cluster_tolerance | Output Type=output_type
conversion.LayerToKML | Layer To KML | Layer=layer* | Output File=out_kmz_file> | Layer Output Scale=layer_output_scale | Return single composite image=is_composite | Extent to Export=boundary_box_extent | Size of returned image (pixels)=image_size | DPI of output image=dpi_of_client
management.MakeFeatureLayer | Make Feature Layer | Input Features=in_features* | Output Layer=out_layer> | Expression=where_clause | Workspace or Feature Dataset=workspace | Field Info=field_info
management.MultipartToSinglepart | Multipart To Singlepart | Input Features=in_features* | Output Feature Class=out_feature_class>
management.PointsToLine | Points To Line | Input Features=Input_Features* | Output Feature Class=Output_Feature_Class> | Line Field=Line_Field | Sort Field=Sort_Field | Close Line=Close_Line
management.Project | Project | Input Dataset or Feature Class=in_dataset* | Output Dataset or Feature Class=out_dataset> | Output Coordinate System=out_coor_system | Geographic Transformation=transform_method | Input Coordinate System=in_coor_system | Preserve Shape=preserve_shape | Maximum Offset Deviation=max_deviation | Vertical=vertical
management.RemoveJoin | Remove Join | Layer Name or Table View=in_layer_or_view* | Join=join_name
analysis.Select | Select | Input Features=in_features* | Output Feature Class=out_feature_class> | Expression=where_clause
management.SelectLayerByAttribute | Select Layer By Attribute | Layer Name or Table View=in_layer_or_view* | Selection type=selection_type | Expression=where_clause
management.SelectLayerByLocation | Select Layer By Location | Input Feature Layer=in_layer* | Relationship=overlap_type | Selecting Features=select_features* | Search Distance=search_distance | Selection type=selection_type
analysis.SpatialJoin | Spatial Join | Target Features=target_features* | Join Features=join_features* | Output Feature Class=out_feature_class> | Join Operation=join_operation | Keep All Target Features=join_type | Field Map of Join Features=field_mapping | Match Option=match_option | Search Radius=search_radius | Distance Field Name=distance_field_name
analysis.Statistics | Summary Statistics | Input Table=in_table* | Output Table=out_table> | Statistics Field(s)=statistics_fields | Case field=case_field
conversion.TableToDBASE | Table to dBASE (multiple) | Input Table=Input_Table* | Output Folder=Output_Folder
sa.FlowDirection | Flow Direction | Input surface raster=in_surface_raster* | Output flow direction raster=out_flow_direction_raster> | Force all edge cells to flow outward=force_flow | Output drop raster=out_drop_raster>
sa.FlowAccumulation | Flow Accumulation | Input flow direction raster=in_flow_direction_raster* | Output accumulation raster=out_accumulation_raster> | Input weight raster=in_weight_raster* | Output data type=data_type
sa.Con | Con | Input conditional raster=in_conditional_raster* | Input true raster or constant value=in_true_raster_or_constant | Output raster=out_raster> | Input false raster or constant value=in_false_raster_or_constant | Expression=where_clause
conversion.RasterToPolyline | Raster to Polyline | Input raster=in_raster* | Output polyline features=out_polyline_features> | Background value=background_value | Minimum dangle length=minimum_dangle_length | Simplify polylines=simplify | Field=raster_field
cartography.SmoothLine | Smooth Line | Input Features=in_features* | Output Feature Class=out_feature_class> | Smoothing Algorithm=algorithm | Smoothing Tolerance=tolerance | Preserve endpoint for closed lines=endpoint_option | Handling Topological Errors=error_option
management.Clip | Clip | Input Raster=in_raster* | Rectangle=rectangle | Output Raster Dataset=out_raster> | Output Extent=in_template_dataset* | NoData Value=nodata_value | Use Input Features for Clipping Geometry=clipping_geometry | Maintain Clipping Extent=maintain_clipping_extent
conversion.RasterToOtherFormat | Raster To Other Format (multiple) | Input Rasters=Input_Rasters* | Output Workspace=Output_Workspace | Raster Format=Raster_Format`
type Slot = { label: string; name: string; reads: boolean; makes: boolean }
type Known = { call: string; title: string; slots: Slot[] }
const plain = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '')
const tools: Known[] = known
  .trim()
  .split('\n')
  .map((line) => {
    const [call, title, ...slots] = line.split(' | ')
    return {
      call,
      title,
      slots: slots.map((slot) => {
        const at = slot.lastIndexOf('=')
        const mark = slot.slice(-1)[0]
        return {
          label: slot.slice(0, at),
          name: slot.slice(at + 1).replace(/[*>]$/, ''),
          reads: mark === '*',
          makes: mark === '>',
        }
      }),
    }
  })
/** ModelBuilder tells boxes and variables of one name apart with a number: "Buffer (2)". */
const base = (name: string) => name.replace(/ \(\d+\)$/, '')

/** The drawing keeps this much of what a box or a variable shows. */
const most = 1000
/** The values a box shows, or null when it is not a box of this tool: its labels must all be there, in this order. */
function shown(tip: string, tool: Known): Map<string, string> | null {
  const found = new Map<string, string>()
  let rest = tip.replace(/\r/g, '')
  const cut = () => {
    if (tip.length >= most) found.set([...found.keys()].slice(-1)[0], [...found.values()].slice(-1)[0] + '\n...')
    return found
  }
  for (const [i, { label }] of tool.slots.entries()) {
    if (!rest.trim()) return i ? cut() : null
    if (!rest.startsWith(label + ':')) return null
    rest = rest.slice(label.length + 1).replace(/^ ?\n?/, '')
    // An older box can end before the parameters that later versions added.
    const next = tool.slots[i + 1]
    const end = next ? ('\n\n' + rest).indexOf('\n\n' + next.label + ':') : -1
    found.set(label, (end < 0 ? rest : rest.slice(0, Math.max(0, end - 2))).replace(/\s+$/, ''))
    rest = end < 0 ? '' : rest.slice(end)
  }
  // The last value has taken what follows it. Another label there means a parameter this list does not have.
  return /\n\n[^\n]{2,60}: ?(\n|$)/.test([...found.values()].slice(-1)[0]) ? null : cut()
}

type Node = { id: string; name: string; tip: string; kind: 'step' | 'variable' | null }
type Edge = { from: string; to: string; label: string; dotted: boolean }
function parse(graph: string): { nodes: Node[]; edges: Edge[] } | null {
  // Control characters are written as references, which XML does not allow.
  const doc = new DOMParser().parseFromString(
    graph.replace(/^\s*<\?xml[^>]*\?>/, '').replace(/&#x(?:0*[0-8BCEF]|0*1[0-9A-F]);/gi, ''),
    'application/xml',
  )
  if (doc.getElementsByTagName('parsererror').length) return null
  const value = (at: Element, path: string) => {
    let here: Element | undefined = at
    for (const tag of path.split('/')) here = Array.from(here?.children ?? []).find((c) => c.tagName === tag)
    return here?.getAttribute('value') ?? ''
  }
  const nodes = Array.from(doc.getElementsByTagName('node'), (n): Node => {
    const shape = value(n, 'graphics/shapeType').toLowerCase()
    const fill = value(n, 'graphics/fillColor').trim()
    const step = /rect/.test(shape) || (!shape && fill === '255 204 51')
    const variable = shape === 'ellipse' || (!shape && ['0 153 204', '102 204 102', '0 204 255'].includes(fill))
    return {
      id: n.getAttribute('id') ?? '',
      name: value(n, 'name'),
      tip: value(n, 'tooltip'),
      kind: step ? 'step' : variable ? 'variable' : null,
    }
  })
  const edges = Array.from(
    doc.getElementsByTagName('edge'),
    (e): Edge => ({
      from: e.getAttribute('source') ?? '',
      to: e.getAttribute('target') ?? '',
      label: value(e, 'tooltip'),
      dotted: /DOT|DASH/i.test(value(e, 'graphics/style')),
    }),
  )
  return { nodes, edges }
}

// Two tools are called Clip, one of them for rasters.
const callOf = (f: DrawnStep) =>
  tools.find((t) => t.title !== 'Clip' && plain(t.title) === plain(f.label))?.call ?? f.name
/** A model of which only the names of its steps are known. */
export const listed = (functions: DrawnStep[], problem: string): ReadModel => ({
  model: { variables: [], steps: functions.map((f) => ({ label: f.label, call: callOf(f), ports: [] })), show: [] },
  problems: [problem],
  asks: [],
})
/** What the drawing shows for one parameter of a step, if it shows all of it. */
export function drawnValue({ graph }: Drawing) {
  const nodes = parse(graph)?.nodes.filter((n) => n.kind === 'step') ?? []
  return (step: string, call: string, port: string) => {
    const tool = tools.find((t) => t.call === call)
    const slot = tool?.slots.find((s) => s.name === port)
    const at = nodes.filter((n) => n.name.trim() === step)
    const text = slot && at.length === 1 ? shown(at[0].tip, tool!)?.get(slot.label)?.trim() : undefined
    return text && !/(^|\n)\.\.\.$/.test(text) ? text : undefined
  }
}
const why = (step: string, label: string) => label + ' of the step ' + step
/**
 * The model behind a drawing. `functions` are the tools its stream names, which every box must agree with, and `params`
 * the tool's own parameters, which ModelBuilder labels with the names of the variables they stand for.
 */
export function readDrawing(
  { graph, settings }: Drawing,
  functions: DrawnStep[],
  params: { name: string; label: string; output: boolean; type: string }[],
): ReadModel {
  const problems = new Set(settings.map((name) => 'the model’s own setting ' + name))
  const drawing = parse(graph)
  if (!drawing?.nodes.some((n) => n.tip)) return listed(functions, 'the values in the drawing of the model')
  const { nodes, edges } = drawing
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const variables = new Map(
    nodes
      .filter((n) => n.kind === 'variable')
      .map((n) => [n.id, { id: n.id, label: n.name.trim(), ...(n.tip.trim() ? { value: n.tip.trim() } : {}) } as Kept]),
  )
  for (const n of nodes)
    if (n.kind === 'variable' && n.tip.length >= most) problems.add('all of the value of ' + n.name.trim())
  for (const n of nodes) if (!n.kind) problems.add('what “' + n.name + '” is in the drawing')
  for (const p of params) {
    const same = [...variables.values()].filter((v) => v.label === p.label.trim())
    if (same.length !== 1) problems.add('the variable behind the parameter ' + p.label)
    else Object.assign(same[0], { param: p.name, type: p.type })
  }

  const left = [...functions]
  const processes = nodes
    .filter((n) => n.kind === 'step')
    .map((n): Process => {
      const name = n.name.trim()
      const into = edges.filter((e) => e.to === n.id)
      const out = edges.filter((e) => e.from === n.id)
      const own = plain(base(name))
      // A box can be given another name, so the tools the stream names decide what it may be.
      const fits = tools
        .filter((t) => left.some((f) => plain(f.label) === plain(t.title)))
        .flatMap((tool) => {
          const values = shown(n.tip, tool)
          return values ? [{ tool, values }] : []
        })
      const found =
        fits.find(({ tool }) => plain(tool.title) === own) ??
        (fits.length === 1 && !functions.some((f) => plain(f.label) === own) ? fits[0] : undefined)
      if (!found) {
        const at = left.findIndex((f) => plain(f.label) === own)
        const [tool] = at < 0 ? [] : left.splice(at, 1)
        problems.add('the settings of the step ' + name)
        return { label: name, call: tool?.name ?? name, ports: [] }
      }
      const { tool, values } = found
      left.splice(
        left.findIndex((f) => plain(f.label) === plain(tool.title)),
        1,
      )
      const lines = (label: string) =>
        (values.get(label) ?? '')
          .split('\n')
          .map((v) => v.trim())
          .filter(Boolean)
      const joined = new Map<Slot, Edge[]>()
      let derived: Edge | undefined
      const after: string[] = []
      for (const e of [...into, ...out]) {
        const makes = e.from === n.id
        const other = byId.get(makes ? e.to : e.from)
        if (other?.kind !== 'variable') problems.add('a connection of the step ' + name)
        else if (e.dotted || /^precondition$/i.test(e.label.trim())) {
          if (makes) problems.add('the feedback of the step ' + name)
          else after.push(e.from)
        } else {
          const holds = (slot: Slot) => lines(slot.label).includes(other.name.trim())
          const sides = tool.slots.filter((s) => s.makes === makes)
          const said = plain(e.label)
          const at = said ? sides.filter((s) => plain(s.label) === said || plain(s.name) === said) : sides.filter(holds)
          // An arrow that names an output is the output, also where the box still shows an earlier name for it.
          if (at.length === 1 && (holds(at[0]) || makes)) joined.set(at[0], [...(joined.get(at[0]) ?? []), e])
          // A step that changes its input, or adds a selection to it, gives it back under a new name.
          else if (makes && !derived && (!said || !at.length) && !sides.some(holds)) derived = e
          else problems.add('the connection between ' + other.name.trim() + ' and the step ' + name)
        }
      }
      const ports = tool.slots.flatMap((slot): Process['ports'] => {
        const values = lines(slot.label)
        const from = (joined.get(slot) ?? []).map((e) => (slot.makes ? e.to : e.from))
        const where = why(name, slot.label)
        if (from.length) {
          const order = values.map((v) => from.find((id) => variables.get(id)?.label === v))
          if (slot.makes) return [{ name: slot.name, out: true, ids: from }]
          if (order.length !== from.length || order.some((id) => !id)) problems.add('some of ' + where)
          if (slot.reads)
            for (const v of from.flatMap((id) => variables.get(id) ?? []))
              Object.assign(
                v,
                { data: true },
                v.type
                  ? {}
                  : {
                      type: / Table/.test(slot.label)
                        ? 'GPTableView'
                        : /raster/i.test(slot.name)
                          ? 'GPRasterLayer'
                          : 'GPFeatureLayer',
                    },
              )
          return [{ name: slot.name, ids: order.filter((id) => id !== undefined) }]
        }
        if (!values.length) return []
        if (slot.makes) problems.add('the output ' + where)
        // A box shows only the first five of a long list, and only the start of a long value.
        if (values[values.length - 1] === '...')
          problems.add('all of ' + where + ', of which the drawing shows only the start')
        else if (slot.reads) problems.add('how ' + where + ' gets its value')
        const list = /^(Drop Field|Dissolve Field|Statistics Field|Case field)/.test(slot.label)
        return [
          {
            name: slot.name,
            value: list ? values.join(';') : values.length > 1 ? found.values.get(slot.label)! : values[0],
          },
        ]
      })
      if (derived) ports.push({ name: 'out_result', out: true, ids: [derived.to] })
      return { label: name, call: tool.call, ports, ...(after.length ? { after } : {}) }
    })
  for (const f of left) problems.add('the step ' + f.label + ', which the drawing does not show')
  for (const e of edges)
    if (byId.get(e.from)?.kind === byId.get(e.to)?.kind)
      problems.add('a connection of ' + (byId.get(e.from)?.name.trim() || 'the drawing'))
  return arrange(
    [...variables.values()],
    processes,
    new Set(params.filter((p) => p.output).map((p) => p.name)),
    problems,
  )
}
