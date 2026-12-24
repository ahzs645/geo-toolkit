import { describe, expect, it } from 'vitest'
import cases from './geotiff.cases.json'
import { openGeoTiff } from './geotiff.js'

describe('openGeoTiff', () => {
  // The same small grid as GDAL writes it: plain and packed, in strips and tiles, of several types.
  it.each(cases)('reads the $name file as GDAL does', async ({ tif, nodata, bands }) => {
    const r = await openGeoTiff(Uint8Array.from(atob(tif), (c) => c.charCodeAt(0)))
    expect([r.width, r.height, r.crs, r.placed]).toEqual([20, 18, 'EPSG:3005', true])
    expect(r.extent).toEqual([1200000, 1000000 - 18 * 25, 1200000 + 20 * 25, 1000000])
    expect(r.bands.map((b) => b.nodata)).toEqual(bands.map(() => nodata))
    for (const [i, cells] of bands.entries()) expect([...(await r.read(i + 1, 0, 0, 20, 18))]).toEqual(cells)
    const part = await r.read(1, 3, 4, 2, 2)
    expect([...part]).toEqual([83, 84, 103, 104].map((i) => bands[0][i]))
  })
  it('says so when the file is something else', async () => {
    await expect(openGeoTiff(new TextEncoder().encode('not a picture at all'))).rejects.toThrow()
  })
})
