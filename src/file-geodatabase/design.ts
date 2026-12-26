/** What a geodatabase says of a table besides its fields' types: subtypes, defaults, editor tracking and rules. */
import { each, inside, valueIn } from './domains.js'

type Value = string | number
/** What a new feature of a subtype gets in a field, and which domain holds there instead of the field's own. */
export type SubtypeField = { domain?: string; default?: Value }
export type Subtype = { code: number; name: string; fields: Record<string, SubtypeField> }
export type Subtypes = {
  field: string
  /** The code a new feature gets. */
  default: number | null
  list: Subtype[]
}
/** The fields kept up by the geodatabase: who made and last changed a feature, and when. */
export type EditorTracking = { creator?: string; created?: string; editor?: string; edited?: string; utc: boolean }
export type AttributeRule = {
  name: string
  type: 'calculation' | 'constraint' | 'validation'
  /** The field a calculation fills in. */
  field?: string
  /** The one subtype it is for; every subtype when left out. */
  subtype?: number
  description?: string
  expression: string
  triggers: ('insert' | 'update' | 'delete')[]
  errorNumber?: number
  errorMessage?: string
  /** Of a validation rule: 1 is the most severe, 5 the least. */
  severity?: number
  enabled: boolean
  /** Evaluated when it is asked for, not while editing. */
  batch: boolean
}
export type TableDesign = {
  alias: string | null
  /** By field: the name of its domain, its default value, and `required` where it may not be empty. */
  fields: Map<string, { domain?: string; default?: Value; required?: boolean }>
  subtypes: Subtypes | null
  tracking: EditorTracking | null
  rules: AttributeRule[]
}

export function subtypesIn(xml: string): Subtypes | null {
  const field = inside(xml, 'SubtypeFieldName')
  if (!field) return null
  const code = inside(xml, 'DefaultSubtypeCode')
  const list = each(xml, 'Subtype').map((subtype) => ({
    code: Number(inside(subtype, 'SubtypeCode')),
    name: inside(subtype, 'SubtypeName') ?? '',
    fields: Object.fromEntries(
      each(subtype, 'SubtypeFieldInfo').map((info) => {
        const [domain, value] = [inside(info, 'DomainName'), valueIn(info, 'DefaultValue')]
        return [
          inside(info, 'FieldName') ?? '',
          { ...(domain && { domain }), ...(value !== null && { default: value }) },
        ]
      }),
    ),
  }))
  return { field, default: code ? Number(code) : null, list }
}

const yes = (xml: string, tag: string) => inside(xml, tag) === 'true'
function trackingIn(xml: string): EditorTracking | null {
  if (!yes(xml, 'EditorTrackingEnabled')) return null
  const named = { creator: 'CreatorFieldName', created: 'CreatedAtFieldName', editor: 'EditorFieldName', edited: 'EditedAtFieldName' } // prettier-ignore
  const fields = Object.entries(named).flatMap(([key, tag]) => {
    const field = inside(xml, tag)
    return field ? [[key, field]] : []
  })
  return { ...Object.fromEntries(fields), utc: inside(xml, 'IsTimeInUTC') !== 'false' }
}

function rulesIn(xml: string): AttributeRule[] {
  return each(xml, 'AttributeRule').flatMap((rule): AttributeRule[] => {
    const type = /^esriART(Calculation|Constraint|Validation)$/.exec(inside(rule, 'Type') ?? '')?.[1].toLowerCase()
    const expression = inside(rule, 'ScriptExpression')
    if (!type || !expression) return []
    const [events, subtype, number, severity] = ['TriggeringEvents', 'SubtypeCode', 'ErrorNumber', 'Severity'].map((tag) => inside(rule, tag)) // prettier-ignore
    const optional = { field: inside(rule, 'FieldName'), description: inside(rule, 'Description'), errorMessage: inside(rule, 'ErrorMessage') } // prettier-ignore
    return [
      {
        name: inside(rule, 'Name') ?? '',
        type: type as AttributeRule['type'],
        ...Object.fromEntries(Object.entries(optional).filter(([, text]) => text)),
        // -1 stands for all of them.
        ...(subtype && Number(subtype) >= 0 && { subtype: Number(subtype) }),
        expression,
        triggers: (['insert', 'update', 'delete'] as const).filter((event) => events?.toLowerCase().includes(event)),
        ...(number && Number(number) >= 0 && { errorNumber: Number(number) }),
        ...(severity && Number(severity) > 0 && { severity: Number(severity) }),
        enabled: inside(rule, 'IsEnabled') !== 'false',
        batch: yes(rule, 'Batch') || type === 'validation',
      },
    ]
  })
}

/** Reads a table's own description. An empty text gives an empty design. */
export function designOf(xml: string): TableDesign {
  const fields: TableDesign['fields'] = new Map()
  for (const field of each(xml, 'GPFieldInfoEx')) {
    const name = inside(field, 'Name')
    if (!name) continue
    const [domain, number, text] = ['DomainName', 'DefaultValueNumeric', 'DefaultValueString'].map((tag) => inside(field, tag)) // prettier-ignore
    const value = number ? Number(number) : text
    fields.set(name, {
      ...(domain && { domain }),
      ...(value !== null && value !== '' && { default: value }),
      ...(inside(field, 'IsNullable') === 'false' && { required: true }),
    })
  }
  // The table's own alias comes after those of its fields.
  const own = xml.slice(xml.lastIndexOf('</GPFieldInfoExs>') + 1)
  return { alias: inside(own, 'AliasName') || null, fields, subtypes: subtypesIn(xml), tracking: trackingIn(xml), rules: rulesIn(xml) } // prettier-ignore
}
