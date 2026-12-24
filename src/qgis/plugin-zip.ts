/** A QGIS plugin's zip, as the plugin repository and `pb_tool zip` make them: one folder with `metadata.txt` in it. */
import { unzipEntry, zipEntries } from '../zip-entries.js'

export type PluginFacts = {
  /** The folder's name, which is the Python package. */
  id: string
  name: string
  version: string
  author: string
  description: string
  licence?: string
  /** The oldest QGIS it says it runs in. */
  minimum: string
  experimental: boolean
  /** Whether it adds Processing algorithms. */
  processing: boolean
  /** Other plugins it says it needs. */
  needs: string[]
  /** Compiled libraries inside it, which cannot run in a browser. */
  compiled: string[]
}
export type PluginFiles = { facts: PluginFacts; files: Map<string, Uint8Array> }

export function readMetadata(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  let [inside, last] = [false, '']
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const section = line.match(/^\[(.+)\]\s*$/)
    if (section) inside = section[1].toLowerCase() === 'general'
    else if (!inside || /^\s*[#;]/.test(line)) continue
    else if (/^\s+\S/.test(line) && last) out[last] += `\n${line.trim()}`
    else {
      const pair = line.match(/^([^=:]+?)\s*[=:]\s*(.*)$/)
      if (pair) out[(last = pair[1].trim().toLowerCase())] = pair[2].trim()
    }
  }
  return out
}

export async function readPluginZip(zip: Blob): Promise<PluginFiles> {
  const entries = (await zipEntries(zip)).filter((e) => !e.name.endsWith('/') && !/(^|\/)(__MACOSX|__pycache__|\.git)\//.test(e.name)) // prettier-ignore
  const home = entries.map((e) => e.name.match(/^(?:.*\/)?([^/]+)\/metadata\.txt$/)).filter((m) => m).sort((a, b) => a![0].length - b![0].length)[0] // prettier-ignore
  if (!home) throw new Error('This zip is not a QGIS plugin: it has no folder with a metadata.txt in it.')
  const id = home[1]
  if (!/^[A-Za-z_][\w-]*$/.test(id)) throw new Error(`"${id}" cannot be a plugin's folder: Python cannot import it.`)
  const root = home[0].slice(0, -'metadata.txt'.length)
  const files = new Map<string, Uint8Array>()
  for (const e of entries) {
    if (!e.name.startsWith(root)) continue
    const path = e.name.slice(root.length)
    if (path.split('/').some((p) => p === '..' || p === ''))
      throw new Error(`This zip has a file outside its folder: ${e.name}`)
    files.set(path, new Uint8Array(await (await unzipEntry(zip, e)).arrayBuffer()))
  }
  if (!files.has('__init__.py')) throw new Error(`${id} has no __init__.py, so it is not a plugin that can be started.`)
  const about = readMetadata(new TextDecoder().decode(files.get('metadata.txt')))
  const yes = (v?: string) => /^(true|yes|1)$/i.test(v ?? '')
  return {
    files,
    facts: {
      id,
      name: about.name || id,
      version: about.version ?? '',
      author: about.author ?? '',
      description: about.description ?? '',
      ...(about.license || about.licence ? { licence: about.license || about.licence } : {}),
      minimum: about.qgisminimumversion ?? '',
      experimental: yes(about.experimental),
      processing: yes(about.hasprocessingprovider),
      needs: (about.plugin_dependencies ?? '').split(',').map((s) => s.trim()).filter(Boolean), // prettier-ignore
      compiled: [...files.keys()].filter((f) => /\.(dll|so(\.\d+)*|dylib|pyd|exe)$/i.test(f)),
    },
  }
}
