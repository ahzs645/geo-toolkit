/** What the stand-in has, read from its own source: `@tool("analysis.Buffer", …)`, `offer("sa.Raster", …)` and its lists. */
export type Supported = {
  /** "analysis.buffer" */
  tools: ReadonlySet<string>
  /** arcpy's own functions and classes. */
  names: ReadonlySet<string>
  /** Those of arcpy.da. */
  data: ReadonlySet<string>
  settings: ReadonlySet<string>
  /** Tools and functions that work on rasters, which need packages the others do without. */
  rasters: ReadonlySet<string>
  /** Tools that only colour or file away a layer: a run goes on without them. */
  skipped: ReadonlySet<string>
  /** Parts of arcpy about maps, colours and layer files, in lower case. A run lacks them, but no data depends on them. */
  maps: ReadonlySet<string>
}
export function supportedBy(python: Record<string, string>): Supported {
  const tools = new Set<string>()
  const rasters = new Set(['raster', 'numpyarraytoraster', 'rastertonumpyarray'])
  const add = (name: string, file: string) => {
    tools.add(name.toLowerCase())
    if (
      /\/(raster|rasterdata|spatial|heights|topo|weighted|functions|travel|density|patterns|cellwise|rescale|sampling|water|imagery)\.py$/.test(
        file,
      )
    )
      rasters.add(name.toLowerCase())
  }
  for (const [file, source] of Object.entries(python))
    for (const [, names] of source.matchAll(/^(?:@tool|offer)\(\s*((?:"[\w.]+"\s*,?\s*)+)/gm))
      for (const [, name] of names.matchAll(/"([\w.]+)"/g)) add(name, file)
  const spatial = 'arcpy/spatial.py'
  const listed = (name: string) =>
    new RegExp('^' + name + ' = "+([^"]*)"+\\.split', 'm').exec(python[spatial])?.[1].split(/\s+/).filter(Boolean) ?? []
  for (const name of listed('SPATIAL')) for (const box of ['sa', 'ia']) add(box + '.' + name, spatial)
  for (const name of listed('THREE_D')) add('ddd.' + name, spatial)
  const main = python['arcpy/__init__.py']
  const words = (text = '') => new Set(text.split(/\s+/).filter(Boolean))
  const [, fixed = ''] = /^FIXED = \{([\s\S]*?)^class Env/m.exec(python['arcpy/state.py']) ?? []
  return {
    tools,
    rasters,
    skipped: new Set(
      Object.values(python).flatMap((source) =>
        [...source.matchAll(/^@skipped\("([\w.]+)"/gm)].map((m) => m[1].toLowerCase()),
      ),
    ),
    maps: new Set(
      [...words(/^MAPS = "([^"]*)"/m.exec(python['arcpy/state.py'])?.[1])].map((name) => name.toLowerCase()),
    ),
    names: words(/^__all__ = """([\s\S]*?)"""/m.exec(main)?.[1]),
    data: words(/^_DA = "([^"]*)"/m.exec(main)?.[1]),
    settings: new Set([
      'workspace',
      'scratchworkspace',
      'scratchgdb',
      'scratchfolder',
      'overwriteoutput',
      ...[...fixed.matchAll(/"(\w+)":/g)].map((m) => m[1].toLowerCase()),
    ]),
  }
}
