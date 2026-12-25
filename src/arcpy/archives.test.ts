import JSZip from 'jszip'
import { describe, expect, it, vi } from 'vitest'
import { withGeodatabases } from './archives.js'
import type { Made } from './engine.js'

const marker = 'geo-toolkit: the files of a geodatabase'
const zipped = async (files: Record<string, string>) => {
  const zip = new JSZip()
  for (const [name, text] of Object.entries(files)) zip.file(name, text)
  return zip.generateAsync({ type: 'base64' })
}
const made = (name: string, place: string): Made => ({
  name,
  place,
  shape: 'Point',
  epsg: 4326,
  crs: 'WGS 84',
  edited: false,
  fields: [{ name: 'N', type: 'Integer', length: 4 }],
  features: [{ type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [1, 2] }, properties: { N: 1 } }],
})

describe('withGeodatabases', () => {
  it('puts a written geodatabase where the run left its place', async () => {
    const write = vi.fn(async (name: string) => {
      const zip = new JSZip()
      zip.file(`${name}.gdb/a001.gdbtable`, 'table')
      return zip.generateAsync({ type: 'blob' })
    })
    const file = {
      name: 'out.zip',
      data: await zipped({ 'City.gdb/gdb': marker, 'readme.txt': 'read' }),
      working: true as const,
    }
    const [done] = await withGeodatabases([file], [made('stops', 'City.gdb'), made('other', 'project.gdb')], write)
    const zip = await JSZip.loadAsync(done.data, { base64: true })
    expect(
      Object.values(zip.files)
        .filter((f) => !f.dir)
        .map((f) => f.name)
        .sort(),
    ).toEqual(['City.gdb/a001.gdbtable', 'readme.txt'])
    expect(done.working).toBe(true)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]).toMatchObject(['City', [{ name: 'stops', geometry: 'MULTIPOINT', integers: ['N'] }]])
  })

  it('leaves every other file as it was', async () => {
    const files = [
      { name: 'a.csv', data: btoa('a') },
      { name: 'b.zip', data: await zipped({ 'City.gdb/gdb': 'someone’s own file' }) },
      { name: 'c.zip', data: btoa('not an archive') },
    ]
    expect(
      await withGeodatabases(files, [made('stops', 'City.gdb')], () => Promise.reject(Error('not asked'))),
    ).toEqual(files)
  })
})
