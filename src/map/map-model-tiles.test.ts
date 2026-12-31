import { expect, it, vi } from 'vitest'
import { modelTiles } from '../model3d/tileset.js'
import { modelTileReader } from './map-model-tiles.js'

it('encodes a requested GLB on demand, keeps response locations and refuses foreign URIs', async () => {
  const tiles = modelTiles(
    {
      name: 'Triangle',
      origin: { kind: 'lonlat', longitude: 0, latitude: 0, elevation: 0 },
      notes: [],
      parts: [{ name: 'roof', positions: [0, 0, 0, 10, 0, 0, 0, 10, 1], indices: [0, 1, 2], color: [1, 0, 0] }],
    },
    {
      anchor: [0, 0, 0],
      geographic: (x, y, z) => [x / 1e5, y / 1e5, z],
      objectId: (p) => p.name,
      placement: 'Example local geometry.',
      cellMetres: 100,
    },
  )
  const name = tiles.tileset.root.children[0].content.uri
  const encode = vi.fn(tiles.files.get(name)!)
  tiles.files.set(name, encode)
  const { url, read } = modelTileReader(tiles)
  const root = await read(url)
  expect(root.url).toBe(url)
  expect((await root.json()).root.children[0].content.uri).toBe(name)
  expect(encode).not.toHaveBeenCalled()
  const leafUrl = new URL(name, url).href
  const leaf = await read(leafUrl)
  expect(encode).toHaveBeenCalledTimes(1)
  expect(leaf.url).toBe(leafUrl)
  expect(new DataView(await leaf.arrayBuffer()).getUint32(0, true)).toBe(0x46546c67)
  await expect(read('https://other.invalid/' + name)).rejects.toThrow(/Unknown/)
  await expect(read(new URL('outside.glb', url).href)).rejects.toThrow(/Unknown/)
})
