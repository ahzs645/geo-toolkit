import type { Derived } from './model-builder/tools.js'
import type { ToolParameter } from './system-tools/index.js'
/** A parameter as the script counts them: derived outputs have no field in the form, but do have a place in the order. */
export type CodeParam = {
  name: string
  /** ArcGIS's own name for the type, such as GPFeatureLayer. Several are joined by "|". */
  type: string
  output?: boolean
  multiple?: boolean
  /** The id of its field in the form. */
  field?: string
}
/** Where a step's parameter gets its value from: variables of the model, or a value kept in the step. */
export type ModelPort = {
  name: string
  out?: boolean
  ids?: string[]
  value?: unknown
  /** What a form calls its type, where one filled it in: numbers and layers are then taken as such. */
  type?: string
  /** What the tool takes for true and false. */
  keywords?: [on: string, off: string]
}
export type ModelVariable = {
  id: string
  label: string
  type?: string
  value?: unknown
  /** The tool parameter it stands for. */
  param?: string
}
/** A tool of a toolbox that a model runs: where the toolbox says it is, "Tool" in itself or "..\\Other.atbx\\Tool". */
export type OwnTool = {
  path: string
  kind: 'ModelTool' | 'ScriptTool'
  /** What its form shows, where that is known. */
  title?: string
  about?: string
  params?: ToolParameter[]
  gives?: Derived[]
}
/** `Code` is how a tool of a toolbox runs that is a step of the model. */
export type ModelOf<Code> = {
  variables: ModelVariable[]
  /** In the order they run. `settings` are those of arcpy.env for this step only. */
  steps: {
    /** The box it is in ModelBuilder. */ id?: string
    label: string
    /** A system tool as Python has it, "analysis.Buffer", or one of ModelBuilder's own, "mb.Stop". */ call: string
    ports: ModelPort[]
    settings?: Record<string, string>
    /** Its preconditions: it runs once they are there, and not at all when one is false, 0 or empty. */ after?: string[]
    /** Set when it is a tool of a toolbox. `call` is then its name. */ own?: OwnTool
    tool?: Code
  }[]
  /** Variables whose data goes on the map. */
  show: string[]
  /** Settings of arcpy.env for all of its steps. */
  settings?: Record<string, string>
}
export type ToolModel = ModelOf<ToolCode>
/** How a tool runs: a script or a model, and its parameters. A tool without this is only a form. */
export type ToolCode = {
  params: CodeParam[]
  /** The script, by its path among the sources. */
  main?: string
  /** The tool's class, in a Python toolbox. */
  tool?: string
  /** The code that checks the parameters before a run, by its path among the sources. A Python toolbox has it in the class. */
  validation?: string
  model?: ToolModel
  /** Set when the toolbox points to a place its script is not: where the import had it instead. */
  repaired?: string
  /** The script the toolbox names, when the import has none by that name, or several that differ (nearest first). */
  wanted?: { name: string; choices?: string[] }
  /** Why it cannot run, where that is known from the import. */
  missing?: string[]
}
/** Python by its path in the import. */
export type Sources = Record<string, string>

/** A field of a tool's form. */
export type Parameter = {
  id: string
  label: string
  type: string
  direction: 'Input' | 'Output'
  required: boolean
  help: string
  default?: string | number | boolean
  choices?: string[]
  geometry?: string[]
  /** The id of the field it goes by: a box for a field lists those of the layer chosen there. */
  depends?: string
}
