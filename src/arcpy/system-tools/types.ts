/** A keyword a parameter takes, with the words a form shows for it. */
export type ToolChoice = {
  value: string
  label: string
  /** Why it cannot be chosen: the stand-in stops at it. */
  missing?: string
}
/** A column of a value table. */
export type ToolColumn = {
  label: string
  /** A field of the layer given to the parameter `from`, one of `choices`, a colour as #rrggbb, a raster, or a layer. */
  type: 'Field' | 'Choice' | 'Text' | 'Color' | 'Raster' | 'Layer'
  /** The kinds of layer it takes. All, when left out. */
  geometry?: ('Point' | 'Polyline' | 'Polygon')[]
  choices?: ToolChoice[]
  /** A name that is not a field yet can be typed. */
  open?: true
}
/** Types as ArcGIS Pro's help names them. */
export type ToolType =
  | 'Feature Layer'
  | 'Table View'
  /** A raster stands for its attribute table. */
  | 'Table View; Raster Layer'
  | 'Raster Layer'
  /** A raster, or one number for every cell. */
  | 'Raster Layer; Constant'
  | 'Raster Layer; Feature Layer'
  /** Lidar points: `clouds` of a job. */
  | 'LAS Dataset Layer'
  | 'Data Element'
  /** Data or a value: only the steps of a model take it. */
  | 'Any Value'
  | 'Feature Class'
  | 'Table'
  | 'Raster Dataset'
  | 'LAS Dataset'
  | 'Workspace'
  | 'Field'
  | 'Value Table'
  | 'Field Mappings'
  | 'SQL Expression'
  | 'Calculator Expression'
  /** Map algebra: rasters by their names in quotes, `rastersIn` finds them. */
  | 'Raster Calculator Expression'
  /** "0 10 1;10 90 2;NODATA NODATA": from, to and the new value, or a value and its new one. */
  | 'Remap'
  /** Rasters with their influence and places on a scale: `readWeightedTable` has it as rows. */
  | 'Weighted Overlay Table'
  /** Layers with the field of their heights and what they are: `readTopoInputs` has it as rows. */
  | 'Topo Features'
  /** "MSLARGE 1 1 # # # #": the function and its settings, `transformations` lists them. */
  | 'Transformation Function'
  /** "VARIABLE 12 500", so many points within a distance, or "FIXED 500 3", those within a distance and at least so many. */
  | 'Search Radius'
  | 'Semivariogram'
  /** "Rectangle 3 3 CELL", "Circle 3 CELL", "Annulus 1 3 MAP". */
  | 'Neighborhood'
  /** "BINNING AVERAGE LINEAR": how points become cells, `readInterpolation` has it in parts. */
  | 'LAS Interpolation'
  /** The colours from one end to the other: "#000000,#ffffff". */
  | 'Color Ramp'
  | 'Python Code'
  | 'Linear Unit'
  /** "5 Hectares", with a unit of `areaUnits`. */
  | 'Areal Unit'
  | 'Coordinate System'
  | 'Extent'
  /** A file of text by its name, with the ending that `ending` says: `filesOf` lists them for a job. */
  | 'File'
  /** A topology of the geodatabase, by its name. */
  | 'Topology Layer'
  /** A subtype, by its name, of the feature class in the parameter `from`. */
  | 'Subtype'
  | 'Boolean'
  | 'String'
  | 'Double'
  | 'Long'
export type ToolParameter = {
  /** The name Python has for it. */
  name: string
  label: string
  type: ToolType
  help: string
  output?: true
  optional?: true
  /** Several values. */
  multiple?: true
  /** What it holds when the tool opens, as text. "true" or "false" for a check box. */
  default?: string
  choices?: ToolChoice[]
  /** What Python says for a check box: on, then off. */
  keywords?: [on: string, off: string]
  /** The parameters whose layers have the fields to choose from. A distance with these can be a field instead. */
  from?: string[]
  /** The kinds of layer it takes. All, when left out. */
  geometry?: ('Point' | 'Polyline' | 'Polygon')[]
  /** The shape itself can be chosen among the fields. */
  shape?: true
  /** A field that the tool only reads, though it changes the table. */
  reads?: true
  /** Only fields with numbers. */
  numbers?: true
  /** A name that is not a field yet can be typed. */
  open?: true
  columns?: ToolColumn[]
  /** What the name of a file ends in, without the dot. */
  ending?: string
  /** The heading it is folded away under. */
  group?: string
  /** Shown only while another parameter has one of these values. */
  when?: { name: string; is: string[] }
  /** Why it stays at its default: the stand-in takes no other value. */
  missing?: string
}
/** A field of an output: what it is called, and where its values come from. */
export type MappedField = {
  name: string
  alias?: string
  /** As a geodatabase names it: "Text", "Double", "Long". */
  type: string
  length?: number
  /** What becomes of several values: "First", "Sum", "Join"... First, when left out. */
  rule?: string
  /** What stands between values that are joined. */
  separator?: string
  sources: { layer: string; field: string }[]
}
/** A value in a form, as plain data: text, several texts, the rows of a value table, or a field map. */
export type ToolValue = string | string[] | string[][] | MappedField[]
/** What a tool does besides making a new layer or table. */
export type ToolEffect = 'rows' | 'selection' | 'join' | 'delete' | 'count'
export type SystemTool = {
  /** As Python calls it, without `arcpy.`: "analysis.SpatialJoin". */
  call: string
  title: string
  toolbox: string
  toolset: string
  /** One line, for a list of tools and the top of its help. */
  about: string
  /** Its page in Esri's tool reference, for a link. */
  page: string
  params: ToolParameter[]
  /** The settings it reads: those the stand-in keeps to, and those a form can only show. */
  settings: string[]
  effect?: ToolEffect
  /** Works with SciPy, though none of its layers may be a raster: `grids` of a job. */
  grids?: true
  /** The stand-in has no function for it: the host runs it, with the module it names. */
  host?: 'editing'
}
