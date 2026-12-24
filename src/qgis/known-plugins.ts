import type { PluginFacts } from './plugin-zip.js'

/**
 * A plugin an application can offer by name. Most are GPL, so no copy is kept here: the person's own browser fetches it
 * from the author's public repository when they ask for it, always the version that was checked.
 */
export type KnownPlugin = Pick<PluginFacts, 'id' | 'name' | 'version' | 'author' | 'licence' | 'description'> & {
  /** The author's page about it. */
  page: string
  source: {
    /** `owner/name` on GitHub. */
    repository: string
    commit: string
    files: string[]
    /** SHA-256 over each file's name, a zero byte and its content, in the order of `files`. */
    sha256: string
  }
}

export const roadPlanner: KnownPlugin = {
  id: 'forestry_road_planner',
  name: 'Forestry Road Planner',
  version: '0.5.7',
  author: 'Forestry Road Planner project',
  licence: 'GPL-2.0-or-later',
  description: 'Grades and side slopes along a road, and switchbacks compared by tie-in grade and cut and fill.',
  page: 'https://github.com/gm00039/forestry_road_planner',
  source: {
    repository: 'gm00039/forestry_road_planner',
    commit: '2ea0dd1c40e4ec7692b16cfad8b03d431038ce3c',
    files: ['LICENSE', 'README.md', '__init__.py', 'curve.py', 'grade_label.py', 'icon.png', 'metadata.txt', 'model.py', 'plugin.py', 'prism.py', 'profile.py', 'sites.py', 'stationing.py', 'switchback.png', 'switchback.py'], // prettier-ignore
    sha256: '8fd1a7ff9a06ea82516c43a05bdc28997d007f7e3bb9feb16911edad2d06218c',
  },
}
/** The plugins tried here, for an application to offer. */
export const knownPlugins: readonly KnownPlugin[] = [roadPlanner]

/** Downloads a known plugin as the zip QGIS would take, or fails when it isn't the version that was checked. */
export async function fetchKnownPlugin({ id, name, source }: KnownPlugin): Promise<Blob> {
  const { repository, commit, files, sha256 } = source
  const places = [`https://raw.githubusercontent.com/${repository}/${commit}/`, `https://cdn.jsdelivr.net/gh/${repository}@${commit}/`] // prettier-ignore
  const read = async (file: string) => {
    for (const place of places) {
      try {
        const answer = await fetch(place + file, { credentials: 'omit', referrerPolicy: 'no-referrer' })
        if (answer.ok) return new Uint8Array(await answer.arrayBuffer())
      } catch {
        // The other place has the same file.
      }
    }
    throw new Error(`The ${name} could not be downloaded from GitHub. Check the connection and try again.`)
  }
  const [{ default: JSZip }, ...contents] = await Promise.all([import('jszip'), ...files.map(read)])
  const parts = files.flatMap((file, i) => [new TextEncoder().encode(file + '\0'), contents[i]])
  const digest = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer())
  const found = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (found !== sha256) throw new Error(`The download is not the version of the ${name} that was checked, so it was not started.`) // prettier-ignore
  const zip = new JSZip()
  files.forEach((file, i) => zip.file(`${id}/${file}`, contents[i]))
  return zip.generateAsync({ type: 'blob' })
}
