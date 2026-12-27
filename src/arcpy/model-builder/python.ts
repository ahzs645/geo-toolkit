import { applies, isEmpty, sentValue, type ToolParameter, type ToolValue } from '../system-tools/index.js'
import { makerOf, needsOf, withNames, type ModelDraft, type ModelToolBox, type ModelVariableBox } from './draft.js'
import { toolOf } from './own.js'
import { helperNames, helpersFor } from './python-helpers.js'
import { modelRun } from './run.js'
import { valueText } from './text.js'
import { derivedOf, type ModelTool } from './tools.js'

/** The models that a model runs, by the paths its steps have for them. */
export type InnerModels = Record<string, { name: string; draft: ModelDraft }>
const reserved = new Set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield arcpy os re fnmatch n int str float bool list range len any all'
    .split(' ')
    .concat(helperNames),
)
/** Names for Python: "Wells Buffer (2)" is Wells_Buffer_2_. No two in a function are the same. */
function namer() {
  const taken = new Map<string, string>()
  return (key: string, label: string) => {
    const known = taken.get(key)
    if (known) return known
    const plain = label.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(?=\p{N})/u, '_') || '_'
    let name = reserved.has(plain) ? plain + '_' : plain
    for (let i = 2; [...taken.values()].includes(name); i++) name = `${plain}_${i}`
    taken.set(key, name)
    return name
  }
}
const literal = (value: string) =>
  /\\/.test(value) && !/["\n]|\\$/.test(value) ? `r"${value}"` : JSON.stringify(value)
const list = (all: string[]) => '[' + all.join(', ') + ']'
/** What stands between percent signs that is no variable of the model. */
const system: Record<string, string> = {
  n: 'n', workspace: 'arcpy.env.workspace', scratchworkspace: 'arcpy.env.scratchWorkspace', scratchgdb: 'arcpy.env.scratchGDB', scratchfolder: 'arcpy.env.scratchFolder',
} // prettier-ignore
const kindName = (type: string) => type.replace(/^(DE|GP)/, '')
const yes = (value: ToolValue | undefined) => (value === 'true' ? 'True' : 'False')

type File = {
  /** Functions of the models inside it, by path. */ inner: Map<string, string>
  names: ReturnType<typeof namer>
  /** Toolboxes with the tools that are not models at hand, by path. */ boxes: Map<string, string>
  models: InnerModels
}

/** What the function of a model asks for: its parameters, and after them with "_path" where a result goes. */
const parametersOf = (m: ModelDraft, nameOf: ReturnType<typeof namer>) =>
  m.variables.filter((v) => v.param).flatMap((v) => {
    const maker = makerOf(m, v.id)
    if (!maker) return [{ v, name: nameOf(v.id, v.label), output: false }]
    const told = toolOf(maker)?.params.some((p) => p.output && maker.outs[p.name] === v.id)
    return told ? [{ v, name: nameOf('path ' + v.id, v.label + '_path'), output: true }] : []
  }).sort((a, b) => Number(a.output) - Number(b.output)) // prettier-ignore
/** One model as a function. */
function functionOf(m: ModelDraft, own: string, title: string, file: File): string[] {
  const nameOf = namer()
  const variable = (id: string) => m.variables.find((v) => v.id === id)!
  const named = (id: string) => nameOf(id, variable(id).label)
  const labelled = (label: string) => m.variables.find((v) => v.label.toLowerCase() === label.toLowerCase())
  /** Text with what stands between percent signs put in. */
  const put = (text: string) => {
    let found = false
    const out = text.replace(/[{}]/g, '$&$&').replace(/%([^%\s][^%]*)%/g, (whole, label: string) => {
      const v = labelled(label)
      const name = v ? named(v.id) : system[label.toLowerCase()]
      if (name) found = true
      return name ? `{${name}}` : whole
    })
    return found ? 'f' + JSON.stringify(out) : literal(text)
  }
  /** A line of Python that somebody wrote, in which a variable stands between percent signs, mostly in quotes. */
  const written = (code: string) =>
    code.replace(/(["']?)%([^%\s][^%]*)%\1/g, (whole, quote: string, label: string) => {
      const v = labelled(label)
      const name = v ? named(v.id) : system[label.toLowerCase()]
      return name ? (quote ? `str(${name})` : name) : whole
    })
  const signature = parametersOf(m, nameOf)
  const results = m.variables.filter((v) => v.param && makerOf(m, v.id))
  const declared = new Set(signature.filter((p) => !p.output).map((p) => p.v.id))
  /** Variables that are None when a step did not run. */
  const maybe = new Set<string>()
  /** Whether a variable can hold several values: those collected, or what a model inside gives. */
  const maybeList = (id: string) => { const maker = makerOf(m, id); return !!maker && (!!maker.own || /^mb\.(CollectValues|MergeBranch)$/.test(maker.call)) } // prettier-ignore
  const lines: string[] = []
  let depth = 1
  const emit = (...all: string[]) => lines.push(...all.map((l) => (l ? '    '.repeat(depth) + l : '')))
  const declare = (v: ModelVariableBox) => {
    if (declared.has(v.id) || makerOf(m, v.id)) return
    declared.add(v.id)
    for (const [, label] of (v.value ?? '').matchAll(/%([^%\s][^%]*)%/g)) { const o = labelled(label); if (o) declare(o) } // prettier-ignore
    emit(`${named(v.id)} = ${put(v.value ?? '')}`)
  }
  const steps = modelRun(m).steps.map((id) => m.tools.find((t) => t.id === id)!)
  const loops = steps.filter((t) => toolOf(t)?.iterator)
  const until = loops.find((t) => t.call === 'mb.IterateCondition')
  const stops = steps.filter((t) => t.call === 'mb.Stop' && loops.length)
  const counts = JSON.stringify([m.variables.map((v) => v.value), m.tools.map((t) => [t.values, t.settings])]).includes('%n%') // prettier-ignore
  for (const t of steps.filter((t) => t.call === 'mb.CollectValues')) emit(`${named(t.outs.out_value)} = []`)
  if (until) {
    for (const v of m.variables) declare(v)
    if (counts) emit('n = -1')
    emit('while True:')
    depth++
    if (counts) emit('n += 1')
  }
  for (const box of steps) {
    const tool = toolOf(box)
    const t = withNames(box, (name) => (labelled(name) ? `%${name}%` : name))
    const needed = needsOf(m, box)
    for (const id of needed) declare(variable(id))
    emit('', `# Process: ${t.label} (${tool?.title ?? t.call}) (${t.own ? t.own.path : t.call.split('.')[0]})`)
    if (!tool) {
      emit(`raise NotImplementedError(${literal(t.call + ' is not known here')})`)
      continue
    }
    // It runs when its preconditions hold, and what it needs was made.
    const holds = [
      ...(t.after ?? []).map((id) => (isFlag(m, id) ? named(id) : `is_true(${named(id)})`)),
      ...(tool.always ? [] : needed.filter((id) => maybe.has(id) && !t.after?.includes(id)).map((id) => `${named(id)} is not None`)), // prettier-ignore
    ]
    const outs = Object.values(t.outs).map(named)
    if (holds.length && t !== until) {
      const kept = t.call === 'mb.CollectValues' ? outs.filter((o) => o !== named(t.outs.out_value)) : outs
      if (kept.length && !tool.iterator) emit(`${kept.join(' = ')} = None`)
      emit(`if ${holds.join(' and ')}:`)
      depth++
      for (const id of Object.values(t.outs)) maybe.add(id)
    }
    stepOf(t, tool)
    // An iterator goes on being open: all steps after it stand inside.
    if (holds.length && t !== until && !tool.iterator) depth--
  }
  if (loops.length) for (const t of stops) emit('', `if ${named(t.outs.continue)} is False:`, '    break')
  if (until) emit('', `if not ${named(until.outs.continue)}:`, '    break')
  depth = 1
  const looped = loops.length > 0 && !until
  if (!lines.some((l) => l.trim() && !l.trim().startsWith('#'))) emit('pass')
  if (results.length) emit('', `return ${results.map((v) => named(v.id)).join(', ')}`)
  // After an iterator without any value, what it repeats was not made.
  const before = looped && results.length ? ['    ' + results.filter((v) => makerOf(m, v.id)?.call !== 'mb.CollectValues').map((v) => named(v.id) + ' = ').join('') + 'None'] : [] // prettier-ignore
  const asks = signature.map(({ v, name, output }) => `${name}=${v.value && !output ? literal(v.value) : 'None'}`)
  return [`def ${own}(${asks.join(', ')}):  # ${title}`, '', ...before.filter((l) => l.trim() !== 'None'), ...lines]

  function stepOf(t: ModelToolBox, tool: ModelTool) {
    const param = (name: string): ToolParameter | undefined => tool.params.find((p) => p.name === name)
    const linked = (name: string) => t.links[name]?.map(named)
    /** One value of its form as Python. */
    const arg = (name: string, none = 'None') => {
      const ids = linked(name)
      if (ids) return ids.length > 1 ? list(ids) : ids[0]
      const text = valueText(param(name) ?? { type: 'String' }, t.values[name])
      return text ? put(text) : none
    }
    const number = (name: string) => { const text = arg(name, '0'); return /^"-?[\d.]+"$/.test(text) ? text.slice(1, -1) : text === '0' ? text : `float(${text})` } // prettier-ignore
    const flag = (name: string) => (linked(name) ? `is_true(${linked(name)![0]})` : yes(t.values[name]))
    const all = (name: string) => {
      const ids = linked(name)
      if (ids) return `several(${list(ids)})`
      const value = t.values[name]
      return list((Array.isArray(value) ? (value as string[]) : value ? [value] : []).map((v) => put(String(v))))
    }
    const word = (name: string) => String(t.values[name] ?? param(name)?.default ?? '')
    const out = (name: string) => (t.outs[name] ? named(t.outs[name]) : '_')
    const as = (value: string) => (/^(GPVariant|Any value|)$/.test(word('data_type')) ? value : `as_type(${value}, "${kindName(word('data_type'))}")`) // prettier-ignore
    const loop = (names: string[], over: string) => {
      const target = names.map(out)
      const one = target.length > 1 ? target.join(', ') : target[0]
      emit(counts ? `for n, ${target.length > 1 ? `(${one})` : one} in enumerate(${over}):` : `for ${one} in ${over}:`)
      depth++
    }
    const branch = (test: string) => {
      emit(`${out('true')} = ${test}`)
      if (t.outs.false) emit(`${out('false')} = not ${out('true')}`)
    }
    const rows = (rule: string, n: string, every: string) => {
      const how = word(rule)
      const more = how === 'IS_BETWEEN' ? `, low=${number('count_min')}, high=${number('count_max')}` : how === 'ALL_SELECTED' ? `, every=${every}` : /^IS_/.test(how) ? `, count=${number('count')}` : '' // prettier-ignore
      branch(`counted("${how}", ${n}${more})`)
    }
    const code = () => { if (t.values.code_block) emit(...String(t.values.code_block).split('\n')) } // prettier-ignore
    const agree = () => { const wanted = word('condition') !== 'FALSE'; return `all(is_true(v)${wanted ? '' : ' is False'} for v in ${list(linked('in_values') ?? [arg('in_values')])})` } // prettier-ignore
    const data = () => ['in_workspace', 'wildcard'].map((name) => arg(name, name === 'wildcard' ? '""' : 'arcpy.env.workspace')) // prettier-ignore
    /** Where a result goes: where the caller of this function says, or what the model has for it. */
    const goes = (id: string) => { const to = signature.find((o) => o.output && o.v.id === id); return (to ? to.name + ' or ' : '') + put(variable(id).value ?? '') } // prettier-ignore
    switch (t.call) {
      case 'mb.IterateCount':
        return loop(['value'], `count_up(${number('from')}, ${number('to')}, ${number('increment')})`)
      case 'mb.IterateMultivalue':
        return loop(['value'], linked('in_values') ? all('in_values') : `several(${all('in_values')})`)
      case 'mb.IterateFeatureSelection':
      case 'mb.IterateRowSelection': {
        const fields = (t.values.fields as string[][] | undefined) ?? []
        return loop(['selection', 'value'], `row_groups(${arg(t.call.includes('Row') ? 'in_table' : 'in_features')}, ${list(fields.map(([f, none]) => `(${put(f)}, ${put(none ?? '')})`))}, ${flag('skip_nulls')})`)
      } // prettier-ignore
      case 'mb.IterateFields':
        return loop(['output_field', 'output_count'], `field_names(${arg('in_table')}, ${all('field_type')}, ${arg('wildcard', '""')}, ${all('input_fields')})`) // prettier-ignore
      case 'mb.IterateFieldValues': {
        const each = `field_values(${arg('in_table')}, ${arg('field')}, ${flag('unique_values')}, ${flag('skip_nulls')}, ${arg('null_value', '""')})` // prettier-ignore
        return loop(['value'], as('v') === 'v' ? each : `[${as('v')} for v in ${each}]`)
      }
      case 'mb.IterateDatasets':
        return loop(['dataset', 'name'], `datasets_in(${data().join(', ')})`)
      case 'mb.IterateFeatureClasses':
      case 'mb.IterateRasters':
      case 'mb.IterateTables': {
        const [first, kind] = t.call.endsWith('Classes') ? ['features', 'FeatureClass'] : t.call.endsWith('Rasters') ? ['raster', 'RasterDataset'] : ['table', 'Table'] // prettier-ignore
        const shape = { POINT: 'Point', LINE: 'Polyline', POLYGON: 'Polygon' }[word('feature_type')] ?? ''
        const [workspace, wildcard] = data()
        return loop([first, 'name'], `data_in(${workspace}, "${kind}", "${shape}", ${wildcard}, ${flag('recursive')})`) // prettier-ignore
      }
      case 'mb.IterateFiles':
        return loop(['file', 'name'], `files_in(${arg('in_folder')}, ${arg('wildcard', '""')}, ${arg('extension', '""')}, ${flag('recursive')})`) // prettier-ignore
      case 'mb.IterateWorkspaces':
        return loop(['workspace', 'name'], `workspaces_in(${arg('in_folder')}, ${arg('wildcard', '""')}, "${word('workspace_type')}", ${flag('recursive')})`) // prettier-ignore
      case 'mb.IterateLayers':
        return loop(['output_layer', 'output_name', 'output_layer_type', 'output_workspace_type'], `map_layers(${arg('input_map')}, ${arg('wildcard', '""')}, ${all('layer_type')}, ${all('feature_type')})`) // prettier-ignore
      case 'mb.IterateCondition':
        return emit(`${out('continue')} = ${agree()}`)
      case 'mb.Stop':
        return emit(`${out('continue')} = not ${agree()}`)
      case 'mb.CalculateValue':
        code()
        return emit(`${out('value')} = ${as(written(word('expression')))}`)
      case 'mb.CollectValues':
        emit(`${out('out_value')} += ${linked('in_value') ? `several(${list(linked('in_value')!)})` : all('in_value')}`)
        if (t.outs.out_table && variable(t.outs.out_table).value) {
          emit(`${out('out_table')} = ${goes(t.outs.out_table)}`, `values_table(${out('out_table')}, ${out('out_value')})`) // prettier-ignore
        }
        return
      case 'mb.GetFieldValue': {
        const none = arg('null_value', '""')
        return emit(`${out('value')} = ${as(`next(iter(field_values(${arg('in_table')}, ${arg('field')}, False, False, ${none})), ${none})`)}`) // prettier-ignore
      }
      case 'mb.ParsePathExt':
        return emit(`${['path', 'name', 'extension_type', 'workspace_name'].map(out).join(', ')} = path_parts(${arg('in_data_element')}, ${flag('format')})`) // prettier-ignore
      case 'mb.SelectData':
        return emit(`${out('out_dataelement_derived')} = ${t.values.out_dataelement || linked('out_dataelement') ? `f"{${arg('in_dataelement')}}/{${arg('out_dataelement')}}"`.replace(/\{"([^"{}]*)"\}/g, '$1') : arg('in_dataelement')}`) // prettier-ignore
      case 'mb.MergeBranch':
        maybe.add(t.outs.out_value)
        return emit(`${out('out_value')} = next((v for v in ${list(linked('in_values') ?? [arg('in_values')])} if v not in (None, "")), None)`) // prettier-ignore
      case 'mb.DataExistsIfThenElse':
      case 'mb.DataTypeIfThenElse': {
        const kinds = linked('data_type') ? all('data_type') : list([t.values.data_type ?? []].flat().filter((k) => k && k !== 'ANY').map((k) => `"${kindName(String(k))}"`)) // prettier-ignore
        return branch(`is_kind(${arg('in_data')}, ${kinds})`)
      }
      case 'mb.FieldExistsIfThenElse':
        return branch(`has_fields(${arg('in_table')}, "${word('field_test_type')}", ${all('field')})`)
      case 'mb.CoordinateSystemIfThenElse':
        return branch(`in_system(${arg('in_data')}, ${all('coordinate_system')})`)
      case 'mb.ExpressionIfThenElse':
        code()
        return branch(`is_true(${written(word('expression'))})`)
      case 'mb.FeatureTypeIfThenElse':
        return branch(`has_shape(${arg('in_features')}, ${all('feature_type')})`)
      case 'mb.SelectionExistsIfThenElse':
        return rows('selection_condition', `selected_in(${arg('in_layer_or_view')})`, `rows_in(arcpy.Describe(${arg('in_layer_or_view')}).catalogPath)`) // prettier-ignore
      case 'mb.RowCountIfThenElse':
        return rows('count_condition', `rows_in(${arg('in_layer_or_view')})`, '0')
      case 'mb.FieldValueIsIfThenElse':
        return rows('selection_condition', `rows_that_fit(${arg('in_data')}, ${arg('where_clause', '""')}, ${flag('invert_where_clause')})`, `rows_in(${arg('in_data')})`) // prettier-ignore
      case 'mb.SpatialRelationshipIfThenElse':
        return rows('selection_condition', `rows_that_lie(${arg('in_features')}, "${word('overlap_type')}", ${arg('select_features')}, ${arg('search_distance')}, ${flag('invert_spatial_relationship')})`, `rows_in(${arg('in_features')})`) // prettier-ignore
      case 'mb.ValueIsIfThenElse': {
        const test = word('value_test')
        const table = (t.values.range_values as string[][] | undefined) ?? []
        const others = /BETWEEN/.test(test) ? list(table.flat().map((v) => put(v))) : /_(ANY|ALL)$/.test(test) ? all('values') : list([arg('comparison_value')]) // prettier-ignore
        return branch(`value_is(${arg('input_value')}, "${test}", "${word('comparison_type')}", ${others})`)
      }
    }
    // A system tool, or one of a toolbox.
    const inner = t.own && file.models[t.own.path]
    const saved = t.call.startsWith('sa.') ? tool.params.find((p) => p.output && p.type === 'Raster Dataset' && !p.optional) : undefined // prettier-ignore
    const args: string[] = []
    const asked = inner && parametersOf(inner.draft, namer())
    const called = (p: ToolParameter) => asked?.find((o) => o.v.param === p.name)?.name ?? p.name
    for (const p of tool.params) {
      if (p.output) {
        const id = t.outs[p.name]
        if (!id) continue
        if (inner) {
          const value = variable(id).value
          if (value) args.push(`${called(p)}=${goes(id)}`)
          continue
        }
        emit(`${named(id)} = ${goes(id)}`)
        if (p !== saved) args.push(`${p.name}=${named(id)}`)
        continue
      }
      const ids = linked(p.name)
      if (ids) {
        args.push(
          `${called(p)}=${!p.multiple ? ids[0] : t.links[p.name].some(maybeList) ? `several(${list(ids)})` : list(ids)}`,
        )
        continue
      }
      if (!applies(p, t.values) || p.missing || isEmpty(t.values[p.name])) continue
      const value = p.keywords ? sentValue(p, t.values) : valueText(p, t.values[p.name])
      if (value) args.push(`${called(p)}=${/^(Double|Long)$/.test(p.type) && /^-?[\d.]+$/.test(String(value)) ? value : put(String(value))}`) // prettier-ignore
    }
    const settings = Object.entries(t.settings ?? {}).filter(([, value]) => value)
    if (settings.length) {
      emit(`with arcpy.EnvManager(${settings.map(([key, value]) => `${key}=${put(labelled(value) ? `%${value}%` : value)}`).join(', ')}):`) // prettier-ignore
      depth++
    }
    const derived = derivedOf(tool).flatMap((d) => t.outs[d.name] ?? [])
    if (inner && t.own) {
      const all = inner.draft.variables.filter((v) => v.param && makerOf(inner.draft, v.id)).map((v) => { const at = t.outs[Object.keys(t.outs).find((name) => name.toLowerCase() === v.param!.toLowerCase()) ?? '']; return at ? named(at) : '_' }) // prettier-ignore
      emit(`${all.length ? all.join(', ') + ' = ' : ''}${innerName(t.own.path, inner, file)}(${args.join(', ')})`)
      // Steps of it may not have run.
      for (const id of Object.values(t.outs)) maybe.add(id)
    } else if (saved && t.outs[saved.name]) {
      const raster = nameOf('raster ' + t.id, t.label)
      emit(`${raster} = arcpy.${t.call}(${args.join(', ')})`, `${raster}.save(${named(t.outs[saved.name])})`)
    } else {
      const call = t.own ? boxName(t.own.path, file) + '.' + t.call : 'arcpy.' + t.call
      emit(`${derived.length ? derived.map(named).join(', ') + ' = ' : ''}${call}(${args.join(', ')})${derived.length === 1 ? '[0]' : ''}`) // prettier-ignore
    }
    if (settings.length) depth--
  }
}
/** Whether a variable is certain to be True or False in Python, and not text that says so. */
const isFlag = (m: ModelDraft, id: string) => /^mb\.(\w+IfThenElse|Stop|IterateCondition)$/.test(makerOf(m, id)?.call ?? '') // prettier-ignore
function innerName(path: string, { name, draft }: InnerModels[string], file: File) {
  const own = file.names(path, name)
  if (!file.inner.has(path)) {
    // Its place is kept first, so that a model that runs itself comes to an end.
    file.inner.set(path, '')
    const text = functionOf(draft, own, name, file).join('\n')
    file.inner.delete(path)
    file.inner.set(path, text)
  }
  return own
}
/** The module that arcpy gives for a toolbox, which is imported once. */
function boxName(path: string, file: File) {
  const box = path.split(/[\\/]/).slice(0, -1).join('\\') || 'Toolbox.atbx'
  const known = file.boxes.get(box)
  if (known) return known
  const name = file.names(
    'box ' + box,
    box
      .split('\\')
      .pop()!
      .replace(/\.\w+$/, ''),
  )
  file.boxes.set(box, name)
  return name
}

/**
 * The model as a Python script, as Export To Python File writes it. What only ModelBuilder has becomes plain Python: a loop
 * for an iterator, `if` for a branch, and a function for a model inside it, when `models` has that.
 */
export function modelPython(m: ModelDraft, name: string, { at = new Date(), models = {} }: { at?: Date; models?: InnerModels } = {}): string {
  const file: File = { inner: new Map(), names: namer(), boxes: new Map(), models }
  const own = file.names('', name)
  const main = functionOf(m, own, name, file)
  const body = [...file.inner.values(), main.join('\n')].join('\n\n\n')
  const helpers = helpersFor(body)
  return [
    '# -*- coding: utf-8 -*-', '"""', `Generated by ModelBuilder on : ${at.toISOString().slice(0, 19).replace('T', ' ')}`, '"""',
    ...helpers.modules.map((module) => 'import ' + module), 'import arcpy', '',
    ...[...file.boxes].map(([path, module]) => `${module} = arcpy.ImportToolbox(${literal(path)})`),
    ...(file.boxes.size ? [''] : []),
    ...helpers.functions.flatMap((text) => ['', text, '']),
    ...(helpers.functions.length || file.boxes.size ? [''] : []),
    body, '', '', "if __name__ == '__main__':",
    '    # To allow overwriting outputs change overwriteOutput option to True.', '    arcpy.env.overwriteOutput = False',
    '    # Global Environment settings', '    with arcpy.EnvManager(workspace="project.gdb"):', `        ${own}()`, '',
  ].join('\n')
} // prettier-ignore
