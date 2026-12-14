import { describe, expect, it } from 'vitest'
import { zipBlob } from './download.js'
import { crc32, createZip } from './zip.js'

/** Read the central directory back: names, sizes and contents. */
function readZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - 22
  expect(view.getUint32(end, true)).toBe(0x06054b50)
  const count = view.getUint16(end + 10, true)
  let offset = view.getUint32(end + 16, true)
  const files: { name: string; text: string; crc: number }[] = []
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(offset, true)).toBe(0x02014b50)
    const size = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const local = view.getUint32(offset + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    const dataStart = local + 30 + view.getUint16(local + 26, true)
    const data = bytes.subarray(dataStart, dataStart + size)
    files.push({ name, text: new TextDecoder().decode(data), crc: view.getUint32(offset + 16, true) })
    offset += 46 + nameLength
  }
  return files
}

describe('zip', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })
  it('stores files with UTF-8 names and reads back', () => {
    const zip = createZip([
      { name: 'layers/01-topography.txt', data: 'land' },
      { name: 'Café map.txt', data: new TextEncoder().encode('crème') },
    ])
    const files = readZip(zip)
    expect(files.map((file) => file.name)).toEqual(['layers/01-topography.txt', 'Café map.txt'])
    expect(files[1].text).toBe('crème')
    expect(files[0].crc).toBe(crc32(new TextEncoder().encode('land')))
  })
  it('refuses duplicate or escaping names', () => {
    expect(() =>
      createZip([
        { name: 'a', data: '' },
        { name: 'a', data: '' },
      ]),
    ).toThrow(/Duplicate/)
    expect(() => createZip([{ name: '../a', data: '' }])).toThrow(/Invalid/)
  })
  it('builds a Blob from blobs and text', async () => {
    const blob = await zipBlob([
      { name: 'a.txt', data: new Blob(['from a blob']) },
      { name: 'b.txt', data: 'text' },
    ])
    expect(blob.type).toBe('application/zip')
    expect(readZip(new Uint8Array(await blob.arrayBuffer()))[0].text).toBe('from a blob')
  })
})
