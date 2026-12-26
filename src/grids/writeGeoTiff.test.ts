import { describe, expect, it } from 'vitest'
import { systemFromGeoKeys } from '../coordinate-systems'
import { openGeoTiff } from '../qgis/geotiff'
import { writeGeoTiff } from './writeGeoTiff'

const place = { left: 1000, top: 2000, cellX: 10, cellY: 5 }

describe('writing a GeoTIFF', () => {
  it('keeps several bands, their names, place and floating gaps', async () => {
    const [a, b] = [Float32Array.of(1.5, NaN, 3, 4, 5, 6), Float32Array.of(-1, -2, -3, -4, -5, -6)]
    const tiff = await openGeoTiff(await writeGeoTiff({ ...place, width: 3, height: 2, epsg: 26910, bands: [{ values: a, name: 'Red & near' }, { values: b, known: [1, 1, 1, 1, 1, 0] }] })) // prettier-ignore
    expect(tiff).toMatchObject({ width: 3, height: 2, extent: [1000, 1990, 1030, 2000], crs: 'EPSG:26910' })
    const none = Math.fround(-3.4028234663852886e38)
    expect([...(await tiff.read(1, 0, 0, 3, 2))]).toEqual([1.5, none, 3, 4, 5, 6])
    expect([...(await tiff.read(2, 0, 0, 3, 2))]).toEqual([-1, -2, -3, -4, -5, none])
    expect(tiff.bands[0]).toMatchObject({ type: 'float32', nodata: -3.4028234663852886e38, name: 'Red &amp; near' })
  })
  it('takes a wider type when every value of a small one is in use', async () => {
    const values = Uint8Array.from({ length: 512 }, (_, i) => i % 256)
    const known = Array.from({ length: 512 }, (_, i) => (i === 300 ? 0 : 1))
    const tiff = await openGeoTiff(await writeGeoTiff({ ...place, width: 256, height: 2, bands: [{ values, known }] }))
    expect(tiff.bands[0]).toMatchObject({ type: 'uint16', nodata: 65535 })
    expect([...(await tiff.read(1, 43, 1, 3, 1))]).toEqual([43, 65535, 45])
    const plain = await openGeoTiff(await writeGeoTiff({ ...place, width: 256, height: 2, bands: [{ values }] }))
    expect(plain.bands[0]).toMatchObject({ type: 'uint8', nodata: null })
    expect(plain.crs).toBeNull()
  })
  it('spells out a system without a code key by key, or whole where its projection has no keys', async () => {
    const wkt =
      'PROJCS["Own",GEOGCS["GCS_GRS_1980",DATUM["D_GRS_1980",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",1600000.0],PARAMETER["Central_Meridian",173.0],UNIT["Meter",1.0]]'
    const keysOf = async (wkt: string) => {
      const bytes = await writeGeoTiff({ ...place, width: 1, height: 1, wkt, bands: [{ values: Uint8Array.of(1) }] })
      const view = new DataView(bytes.buffer)
      const tag = (id: number) => {
        for (let i = 0; i < view.getUint16(8, true); i++) if (view.getUint16(10 + i * 12, true) === id) return view.getUint32(18 + i * 12, true) // prettier-ignore
        return 0
      }
      const [directory, doubles, text] = [tag(34735), tag(34736), tag(34737)]
      const key = (id: number) => {
        for (let i = 1; i <= view.getUint16(directory + 6, true); i++) {
          const [k, where, count, value] = [0, 2, 4, 6].map((at) => view.getUint16(directory + i * 8 + at, true))
          if (k !== id) continue
          if (where === 34736) return view.getFloat64(doubles + value * 8, true)
          return where ? new TextDecoder().decode(bytes.subarray(text + value, text + value + count - 1)) : value
        }
      }
      return key
    }
    const key = await keysOf(wkt)
    expect([1024, 3075, 3080, 3082, 3076].map(key)).toEqual([1, 1, 173, 1600000, 9001])
    // GDAL takes a whole description beside the keys for the name.
    expect(key(3073)).toBe('PCS Name = Own')
    const other = await keysOf(wkt.replace('Transverse_Mercator', 'Robinson'))
    expect([1024, 3075].map(other)).toEqual([32767, undefined])
    expect(systemFromGeoKeys({ PCSCitation: other(3073) })).toMatchObject({ name: 'Own', kind: 'projected' })
  })
  it('refuses bands that do not match', async () => {
    const bands = [{ values: new Uint8Array(4) }, { values: new Float32Array(4) }]
    await expect(writeGeoTiff({ ...place, width: 2, height: 2, bands })).rejects.toThrow('same type')
  })
})
