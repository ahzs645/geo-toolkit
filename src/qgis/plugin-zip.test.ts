import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { readMetadata, readPluginZip } from './plugin-zip.js'

const ABOUT = `; made up
[general]
name=Tree Tools
version = 1.2
author: Someone
description=First line
  second line
qgisMinimumVersion=3.16
hasProcessingProvider=yes
plugin_dependencies=One, Two
license=GPL-2.0
[other]
name=not this
`
async function zip(files: Record<string, string>) {
  const z = new JSZip()
  for (const [name, text] of Object.entries(files)) z.file(name, text)
  return new Blob([await z.generateAsync({ type: 'arraybuffer' })])
}

describe('plugin zips', () => {
  it('reads what metadata.txt says', () => {
    expect(readMetadata(ABOUT)).toMatchObject({ name: 'Tree Tools', author: 'Someone', description: 'First line\nsecond line' }) // prettier-ignore
  })
  it('takes the plugin out of its folder', async () => {
    const got = await readPluginZip(
      await zip({
        'tree_tools/metadata.txt': ABOUT,
        'tree_tools/__init__.py': 'x = 1',
        'tree_tools/lib/fast.so': '',
        'tree_tools/__pycache__/a.pyc': '',
        '__MACOSX/tree_tools/metadata.txt': '',
      }),
    )
    expect([...got.files.keys()].sort()).toEqual(['__init__.py', 'lib/fast.so', 'metadata.txt'])
    expect(got.facts).toEqual({
      id: 'tree_tools',
      name: 'Tree Tools',
      version: '1.2',
      author: 'Someone',
      description: 'First line\nsecond line',
      licence: 'GPL-2.0',
      minimum: '3.16',
      experimental: false,
      processing: true,
      needs: ['One', 'Two'],
      compiled: ['lib/fast.so'],
    })
  })
  it('refuses what cannot be a plugin', async () => {
    await expect(readPluginZip(await zip({ 'a/readme.txt': '' }))).rejects.toThrow('not a QGIS plugin')
    await expect(readPluginZip(await zip({ 'a b/metadata.txt': ABOUT }))).rejects.toThrow('cannot be a plugin')
    await expect(readPluginZip(await zip({ 'a/metadata.txt': ABOUT }))).rejects.toThrow('no __init__.py')
  })
})
