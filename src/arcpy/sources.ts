import JSZip from 'jszip'
import type { Sources, ToolCode } from './code.js'
import { packages, standard } from './modules.js'
import { sourceText, type FoundCode } from './toolbox.js'

export type ToolFiles = Map<string, () => Promise<Uint8Array>>
/** Installed add-ins are kept in this browser and exported as one file, so scripts have a limit. */
const largest = 1_000_000
const largestTogether = 8_000_000

/** "a/./b/../c" as "a/c". What leads out of the import keeps its "..", so it fits nothing in it. */
function tidy(path: string) {
  const out: string[] = []
  for (const part of path.split(/[\\/]+/))
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop()
    else if (part && part !== '.') out.push(part)
  return out.join('/')
}
const isAbsolute = (path: string) => /^([a-z]:|[\\/])/i.test(path)
const nameIn = (path: string) => path.split('/').slice(-1)[0]
const folderOf = (path: string) => path.split('/').slice(0, -1)
/** How many folders lie between two files. */
export function apart(a: string, b: string) {
  const [x, y] = [folderOf(a), folderOf(b)].map((path) => path.map((v) => v.toLowerCase()))
  const shared = [...x, ''].findIndex((name, i) => name !== y[i] || i === x.length)
  return x.length + y.length - 2 * shared
}
export type Linked = { exact: string } | { found: string[] }
/**
 * The script a toolbox links to. Toolboxes often keep the full path of an office drive, or were moved away from their
 * scripts, so a file of the same name anywhere in the import counts, the nearest first and copies once.
 */
export async function linkedScript(files: ToolFiles, toolbox: string, link: string): Promise<Linked> {
  const scripts = [...files.keys()].filter((p) => /\.pyw?$/i.test(p))
  if (!isAbsolute(link)) {
    const wanted = tidy(
      (/\.atbx$/i.test(toolbox) ? toolbox + '/' : toolbox.slice(0, toolbox.lastIndexOf('/') + 1)) + link,
    ).toLowerCase()
    const exact = scripts.find((p) => p.toLowerCase() === wanted)
    if (exact) return { exact }
  }
  const name = nameIn(link.replace(/\\/g, '/')).toLowerCase()
  const near = scripts
    .filter((p) => nameIn(p).toLowerCase() === name)
    .sort((a, b) => apart(toolbox, a) - apart(toolbox, b) || a.localeCompare(b))
  const texts = new Set<string>()
  const found: string[] = []
  for (const path of near) {
    const text = sourceText(await files.get(path)!()).replace(/\r\n/g, '\n')
    if (!texts.has(text)) found.push(path)
    texts.add(text)
  }
  return { found }
}
/** An .atbx with its links to scripts made relative to where the import has them; nothing else in it changes. */
async function repairedToolbox(files: ToolFiles, toolbox: string): Promise<Blob | null> {
  const zip = await JSZip.loadAsync(await files.get(toolbox)!())
  let changed = false
  for (const entry of zip.file(/^[^/]+\.tool\/tool\.script\.execute\.link$/)) {
    const link = linkText(await entry.async('string'), entry.name)
    const at = await linkedScript(files, toolbox, link)
    if (!('found' in at) || at.found.length !== 1) continue
    // A link starts from the tool's folder inside the toolbox, so two levels up is the folder the toolbox is in.
    const from = folderOf(toolbox)
    const to = at.found[0].split('/')
    const shared = [...from, ''].findIndex((name, i) => name !== to[i] || i === from.length)
    zip.file(entry.name, ['..', '..', ...from.slice(shared).map(() => '..'), ...to.slice(shared)].join('\\'), {
      date: entry.date,
    })
    changed = true
  }
  return changed ? zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }) : null
}
/** The toolboxes of an import whose links could be put right, as one file to download: the toolbox, or a ZIP of several. */
export async function repairedToolboxes(
  files: ToolFiles,
  paths: string[],
): Promise<{ name: string; blob: Blob } | null> {
  const fixed: { name: string; path: string; blob: Blob }[] = []
  for (const path of paths) {
    const blob = await repairedToolbox(files, path).catch(() => null)
    if (blob) fixed.push({ name: nameIn(path), path, blob })
  }
  if (fixed.length < 2) return fixed[0] ?? null
  const zip = new JSZip()
  for (const { path, blob } of fixed) zip.file(path, blob)
  return { name: 'Repaired toolboxes.zip', blob: await zip.generateAsync({ type: 'blob' }) }
}
/** A link as a path from the toolbox, or the full path it was saved with. */
export function linkText(source: string, entry: string) {
  const link = source.replace(/^\uFEFF/, '').trim()
  return isAbsolute(link) ? link : entry.slice(0, entry.lastIndexOf('/') + 1) + link
}
const imports = (source: string) =>
  [...source.matchAll(/^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+([^\n#;]+))/gm)].flatMap((m) =>
    m[1] ? [m[1]] : m[2].split(',').map((name) => name.trim().split(/\s/)[0]),
  )

/**
 * Whether Python code names a file of its own: a script by its name, or a small text file, such as a table of classes, by
 * its name or its folder's.
 */
export function readsFile(source: string, path: string) {
  const script = /\.pyw?$/i.test(path)
  if (!script && !/\.(xml|json|csv|txt|ini|cfg|lcc)$/i.test(path)) return false
  return [nameIn(path), script ? '' : (folderOf(path).pop() ?? '')].some(
    (name) => name.length > 3 && ['"', "'"].some((mark) => source.includes(mark + name + mark)),
  )
}
/** The largest such file that is kept, in characters. */
const largestData = 200_000

/**
 * Collects the Python the tools of an add-in need: their scripts, the modules beside them that those import, and the
 * small text files that these name.
 */
export function sourceCollector(files: ToolFiles) {
  const scripts = [...files.keys()].filter((p) => /\.pyw?$/i.test(p))
  const sources: Sources = {}
  let size = 0
  function keep(path: string, text: string) {
    if (Object.prototype.hasOwnProperty.call(sources, path)) return
    if (text.length > largest || size + text.length > largestTogether)
      throw Error(nameIn(path) + ' is too large to keep with the add-in')
    size += text.length
    sources[path] = text
  }
  /** The files of a package that lies somewhere else, as a toolbox's validation code can add its folder to sys.path. */
  function packageOf(name: string) {
    if (packages.has(name)) return []
    const folders = new Set(
      scripts.flatMap((p) => {
        const parts = folderOf(p)
        return parts[parts.length - 1] === name ? [parts.join('/') + '/'] : []
      }),
    )
    const [folder, other] = folders
    return folder && !other ? scripts.filter((p) => p.startsWith(folder)) : []
  }
  async function named(of: string) {
    for (const [path, read] of files) {
      if (Object.prototype.hasOwnProperty.call(sources, path) || !readsFile(sources[of], path)) continue
      const text = sourceText(await read())
      // One too many is left out: the tool can do without it, or says itself what it misses.
      if (text.length > largestData || size + text.length > largestTogether) continue
      keep(path, text)
      if (/\.pyw?$/i.test(path)) await helpers(path)
    }
  }
  async function helpers(of: string) {
    await named(of)
    const folder = of.includes('/') ? of.slice(0, of.lastIndexOf('/') + 1) : ''
    for (const name of imports(sources[of])) {
      const [top] = name.split('.')
      if (!top || standard.has(top)) continue
      const beside = scripts.filter((p) => p === folder + top + '.py' || p.startsWith(folder + top + '/'))
      const single = scripts.filter((p) => nameIn(p) === top + '.py')
      for (const path of beside.length ? beside : single.length === 1 ? single : packageOf(top))
        if (!Object.prototype.hasOwnProperty.call(sources, path)) {
          keep(path, sourceText(await files.get(path)!()))
          await helpers(path)
        }
    }
  }
  /** What the manifest keeps of a tool's code, with that of the tools a model runs. */
  async function resolve(toolbox: string, { script, validation, model, at, ...found }: FoundCode): Promise<ToolCode> {
    if (at) toolbox = at
    if (model) {
      const steps: NonNullable<ToolCode['model']>['steps'] = []
      for (const { tool, ...step } of model.steps)
        steps.push(tool ? { ...step, tool: await resolve(toolbox, tool) } : step)
      return { ...found, model: { ...model, steps } }
    }
    const code: ToolCode = found
    if (!script) return code
    const add = async (path: string, text: string) => {
      keep(path, text)
      await helpers(path)
    }
    const read = async (path: string) => add(path, sourceText(await files.get(path)!()))
    try {
      if (validation) {
        await add(toolbox + '/' + validation.name, validation.text)
        code.validation = toolbox + '/' + validation.name
      }
      if ('text' in script) {
        const main = toolbox + '/' + script.name
        await add(main, script.text)
        return { ...code, main }
      }
      if (!script.link) {
        await read(toolbox)
        return { ...code, main: toolbox }
      }
      const at = await linkedScript(files, toolbox, script.link)
      if ('exact' in at) {
        await read(at.exact)
        return { ...code, main: at.exact }
      }
      for (const path of at.found) await read(path)
      if (at.found.length === 1) return { ...code, main: at.found[0], repaired: at.found[0] }
      // Only the name: the path is one of its author's own.
      const name = nameIn(script.link.replace(/\\/g, '/'))
      return { ...code, wanted: { name, ...(at.found.length ? { choices: at.found } : {}) } }
    } catch (error) {
      return {
        ...code,
        missing: [...(code.missing ?? []), error instanceof Error ? error.message : 'its script could not be read'],
      }
    }
  }
  return { resolve, sources }
}
