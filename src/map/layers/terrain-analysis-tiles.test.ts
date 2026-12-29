import { describe, expect, it, vi } from 'vitest'
import {
  SLOPE_ANGLE_CLASSES,
  terrainAnalysisRgba,
  tileCellSizeMeters,
  type TerrainAnalysisKind,
} from '../../terrain/analysis.js'
import { DEFAULT_RELIEF_SETTINGS, reliefLook, type ReliefSettings, type ReliefView } from '../../terrain/relief.js'
import {
  assembleTerrainElevations,
  createDemTileLoader,
  createTerrainAnalysisRenderer,
  createTerrainAnalysisTileHandler,
  createTileTurns,
  decodeDemPixel,
  decodeTerrainAnalysisParams,
  demTileUrl,
  encodeTerrainAnalysisParams,
  measureReliefStretch,
  parseTerrainAnalysisTileUrl,
  renderTerrainAnalysisTile,
  terrainAnalysisMargins,
  terrainAnalysisTilePlan,
  terrainAnalysisTileSun,
  terrainAnalysisTileUrl,
  wrapDemTile,
  type DemTileLoad,
  type TerrainAnalysisDem,
  type TerrainAnalysisTileJob,
} from './terrain-analysis-tiles.js'

const DEM: TerrainAnalysisDem = {
  tiles: ['https://dem.example/{z}/{x}/{y}.webp'],
  encoding: 'terrarium',
  tileSize: 512,
  maxZoom: 15,
}

describe('terrain analysis tile URLs', () => {
  it('keeps only what each kind draws, so an unrelated filter change keeps the tiles', () => {
    const filter = { minElevation: 800, maxElevation: 1600, minSlope: 30, maxSlope: 40, flatMaxSlope: 3 }
    expect(encodeTerrainAnalysisParams({ kind: 'slope', filter })).toBe('k=slope')
    expect(encodeTerrainAnalysisParams({ kind: 'aspect', filter })).toBe('k=aspect')
    expect(encodeTerrainAnalysisParams({ kind: 'elevation', filter })).toBe('k=elevation&e=800,1600')
    expect(encodeTerrainAnalysisParams({ kind: 'flat', filter })).toBe('k=flat&f=3')
    // `custom` takes the defaults for what is not passed, and lists aspects clockwise.
    expect(encodeTerrainAnalysisParams({ kind: 'custom', filter: { maxSlope: 50, aspects: ['E', 'N'] } })).toBe(
      'k=custom&e=500,2000&s=35,50&a=N,E',
    )
    expect(encodeTerrainAnalysisParams({ kind: 'shade', time: 1_700_000_000_123.4 })).toBe('k=shade&t=1700000000123')
    expect(() => encodeTerrainAnalysisParams({ kind: 'shade' })).toThrow(/shade time/)
    expect(() => encodeTerrainAnalysisParams({ kind: 'hills' as TerrainAnalysisKind })).toThrow(/Unknown/)
  })

  it('reads back what it wrote', () => {
    const cases = [
      { kind: 'slope' as const },
      {
        kind: 'slope' as const,
        slopeClasses: [
          { min: 30, max: 45, color: '#ff0000', label: '' },
          { min: 45, color: 'rgb(1, 2, 3)', label: '' },
        ],
      },
      { kind: 'aspect' as const, filter: { aspects: ['N' as const, 'NE' as const] } },
      { kind: 'elevation' as const, filter: { minElevation: -10.5, maxElevation: 3000 } },
      { kind: 'flat' as const, filter: { flatMaxSlope: 2.5 } },
      {
        kind: 'custom' as const,
        filter: {
          minElevation: 500,
          maxElevation: 2000,
          minSlope: 35,
          maxSlope: 45,
          aspects: ['N' as const, 'NE' as const, 'E' as const],
        },
      },
      { kind: 'shade' as const, time: 1_734_567_890_000 },
    ]
    for (const params of cases) expect(decodeTerrainAnalysisParams(encodeTerrainAnalysisParams(params))).toEqual(params)
    expect(() => decodeTerrainAnalysisParams('k=custom&e=1&s=1,2&a=N')).toThrow(/elevation/)
    expect(() => decodeTerrainAnalysisParams('k=aspect&a=N,UP')).toThrow(/aspect/)
  })

  it('names the DEM in the URL without giving MapLibre a second {z}/{x}/{y}', () => {
    const url = terrainAnalysisTileUrl(DEM, 512, { kind: 'slope' })
    expect(url.startsWith('pgmaps-terrain-analysis://tile/512/{z}/{x}/{y}?k=slope&d=')).toBe(true)
    for (const token of ['{z}', '{x}', '{y}']) expect(url.split(token)).toHaveLength(2)
    const filled = url.replace('{z}', '13').replace('{x}', '1301').replace('{y}', '2702')
    expect(parseTerrainAnalysisTileUrl(filled)).toEqual({
      dem: DEM,
      size: 512,
      z: 13,
      x: 1301,
      y: 2702,
      params: { kind: 'slope' },
    })
    expect(parseTerrainAnalysisTileUrl('https://example.com/1/2/3')).toBeNull()
  })
})

describe('terrain analysis tile plans', () => {
  it('pads by one cell for gradients, none for elevation, and a tile toward the sun for shade', () => {
    expect(terrainAnalysisMargins('elevation', null, 512)).toEqual({ west: 0, east: 0, north: 0, south: 0 })
    expect(terrainAnalysisMargins('slope', null, 512)).toEqual({ west: 1, east: 1, north: 1, south: 1 })
    // Sun due south: shadows come from the south.
    expect(terrainAnalysisMargins('shade', { azimuthDegrees: 180, altitudeDegrees: 20 }, 512)).toEqual({
      west: 1,
      east: 1,
      north: 1,
      south: 512,
    })
    // South-south-east: the whole reach south, its sideways share east.
    expect(terrainAnalysisMargins('shade', { azimuthDegrees: 150, altitudeDegrees: 20 }, 512)).toEqual({
      west: 1,
      east: Math.ceil((512 * 0.5) / Math.cos(Math.PI / 6)),
      north: 1,
      south: 512,
    })
    expect(terrainAnalysisMargins('shade', { azimuthDegrees: 270, altitudeDegrees: -5 }, 512)).toEqual({
      west: 1,
      east: 1,
      north: 1,
      south: 1,
    })
  })

  it('reads the DEM tile under a native tile and its eight neighbours’ edges', () => {
    const plan = terrainAnalysisTilePlan(12, 650, 1350, 512, DEM, terrainAnalysisMargins('slope', null, 512))
    expect(plan).toMatchObject({ demZoom: 12, scale: 1, width: 514, height: 514 })
    expect(plan.originX).toBe(650 * 512 - 1)
    expect(plan.originY).toBe(1350 * 512 - 1)
    expect(plan.tiles).toEqual({ minX: 649, maxX: 651, minY: 1349, maxY: 1351 })
    expect(plan.core).toEqual({ minX: 650, maxX: 650, minY: 1350, maxY: 1350 })
    const flat = terrainAnalysisTilePlan(12, 650, 1350, 512, DEM, terrainAnalysisMargins('elevation', null, 512))
    expect(flat.tiles).toEqual({ minX: 650, maxX: 650, minY: 1350, maxY: 1350 })
  })

  it('reads a finer DEM zoom when its tiles are smaller than the analysis tile', () => {
    const plan = terrainAnalysisTilePlan(
      12,
      650,
      1350,
      512,
      { ...DEM, tileSize: 256 },
      { west: 0, east: 0, north: 0, south: 0 },
    )
    expect(plan).toMatchObject({ demZoom: 13, scale: 1 })
    expect(plan.core).toEqual({ minX: 1300, maxX: 1301, minY: 2700, maxY: 2701 })
  })

  it('cuts a tile past the DEM’s last zoom from its last tile, a quarter of it at two zooms on', () => {
    const plan = terrainAnalysisTilePlan(
      17,
      4 * 9000 + 1,
      4 * 11000 + 3,
      512,
      DEM,
      terrainAnalysisMargins('slope', null, 512),
    )
    expect(plan).toMatchObject({ demZoom: 15, scale: 0.25 })
    // Cell 1 (the tile's first) samples the centre of its quarter's first output pixel.
    expect(plan.originX + plan.scale).toBeCloseTo(9000 * 512 + 128 + 0.125 - 0.5)
    expect(plan.core).toEqual({ minX: 9000, maxX: 9000, minY: 11000, maxY: 11000 })
    // The last quarter's padding reaches into the next DEM tile down.
    expect(plan.tiles).toEqual({ minX: 9000, maxX: 9000, minY: 11000, maxY: 11001 })
  })

  it('wraps across the antimeridian and stops at the poles', () => {
    expect(wrapDemTile(3, -1, 2)).toEqual({ z: 3, x: 7, y: 2 })
    expect(wrapDemTile(3, 8, 2)).toEqual({ z: 3, x: 0, y: 2 })
    expect(wrapDemTile(3, 0, -1)).toBeNull()
    expect(wrapDemTile(3, 0, 8)).toBeNull()
  })
})

/** A synthetic DEM of `size` px tiles whose elevation is `f(global pixel x, y)` at `zoom`. */
function syntheticDem(size: number, f: (x: number, y: number) => number) {
  const asked: string[] = []
  const tile = (x: number, y: number) => {
    const data = new Float32Array(size * size)
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) data[r * size + c] = f(x * size + c, y * size + r)
    return data
  }
  const load: DemTileLoad = async (_dem, at) => {
    asked.push(`${at.z}/${at.x}/${at.y}`)
    return tile(at.x, at.y)
  }
  return { tile, load, asked }
}

describe('assembling the padded grid', () => {
  // Linear in both axes, so bilinear sampling reproduces it exactly anywhere.
  const base = { x: 100 * 8, y: 200 * 8 }
  const linear = (x: number, y: number) => x - base.x + 100 * (y - base.y)
  const small = { tileSize: 8, maxZoom: 10 }

  it('copies the tile and its neighbours’ edge cells at the DEM’s own zoom', () => {
    const { tile } = syntheticDem(8, linear)
    const plan = terrainAnalysisTilePlan(10, 100, 200, 8, small, { west: 1, east: 1, north: 1, south: 1 })
    const grid = assembleTerrainElevations(plan, tile)
    expect(grid).toHaveLength(10 * 10)
    for (let r = 0; r < 10; r++)
      for (let c = 0; c < 10; c++) expect(grid[r * 10 + c]).toBe(linear(base.x - 1 + c, base.y - 1 + r))
  })

  it('copies heights kept in another kind of array, and leaves a missing neighbour empty', () => {
    const { tile } = syntheticDem(8, linear)
    const plan = terrainAnalysisTilePlan(10, 100, 200, 8, small, { west: 3, east: 1, north: 1, south: 1 })
    const whole = assembleTerrainElevations(plan, tile)
    expect(assembleTerrainElevations(plan, (x, y) => Array.from(tile(x, y)!))).toEqual(whole)
    const beside = assembleTerrainElevations(plan, (x, y) => (x === 99 ? null : tile(x, y)))
    whole.forEach((value, i) => expect(beside[i]).toBe(i % plan.width < 3 ? NaN : value))
  })

  it('resamples between DEM pixels past the DEM’s last zoom', () => {
    const { tile } = syntheticDem(8, linear)
    const plan = terrainAnalysisTilePlan(11, 201, 400, 8, small, { west: 1, east: 1, north: 1, south: 1 })
    const grid = assembleTerrainElevations(plan, tile)
    for (let r = 0; r < plan.height; r++)
      for (let c = 0; c < plan.width; c++)
        expect(grid[r * plan.width + c]).toBeCloseTo(
          linear(plan.originX + c * plan.scale, plan.originY + r * plan.scale),
          4,
        )
  })

  it('leaves cells over a missing tile empty and blends only the pixels present beside one', () => {
    const { tile } = syntheticDem(8, linear)
    const plan = terrainAnalysisTilePlan(11, 201, 400, 8, small, { west: 1, east: 1, north: 1, south: 1 })
    // The east neighbour (DEM tile 101) is missing; the padding column falls between it and tile 100.
    const grid = assembleTerrainElevations(plan, (x, y) => (x === 101 ? null : tile(x, y)))
    const last = plan.width - 1
    const lastX = plan.originX + last * plan.scale
    expect(lastX).toBeGreaterThan(101 * 8 - 1)
    expect(lastX).toBeLessThan(101 * 8)
    for (let r = 0; r < plan.height; r++) {
      const y = plan.originY + r * plan.scale
      expect(grid[r * plan.width + last]).toBeCloseTo(linear(101 * 8 - 1, y), 4)
    }
    const empty = assembleTerrainElevations(plan, () => null)
    expect(empty.every((value) => Number.isNaN(value))).toBe(true)
  })
})

/** Smooth hills, in metres, over global DEM pixels. */
const hills = (x: number, y: number) => 800 + 300 * Math.sin(x / 5) * Math.cos(y / 7) + 4 * x

describe('rendering a tile', () => {
  const small: TerrainAnalysisDem = {
    tiles: ['https://dem.example/{z}/{x}/{y}.png'],
    encoding: 'terrarium',
    tileSize: 8,
    maxZoom: 12,
  }
  const job = (kind: TerrainAnalysisKind, x: number, extra: Partial<TerrainAnalysisTileJob['params']> = {}) => ({
    dem: small,
    z: 12,
    x,
    y: 1350,
    size: 8,
    params: { kind, ...extra },
  })
  /** The same analysis over one large grid of DEM tiles `x0..x1`, cropped to tile `x`. */
  function direct(kind: TerrainAnalysisKind, x: number, x0: number, x1: number, options = {}) {
    const { tile } = syntheticDem(8, hills)
    const across = x1 - x0 + 1
    const width = across * 8,
      height = 3 * 8
    const elevations = new Float32Array(width * height)
    for (let ty = 0; ty < 3; ty++)
      for (let tx = 0; tx < across; tx++) {
        const data = tile(x0 + tx, 1349 + ty)
        for (let r = 0; r < 8; r++)
          for (let c = 0; c < 8; c++) elevations[(ty * 8 + r) * width + tx * 8 + c] = data[r * 8 + c]
      }
    const rgba = terrainAnalysisRgba(
      kind,
      { width, height, elevations, cellSizeMeters: tileCellSizeMeters(12, 1350, 8) },
      options,
    )
    const out = new Uint8ClampedArray(8 * 8 * 4)
    for (let r = 0; r < 8; r++) {
      const from = ((8 + r) * width + (x - x0) * 8) * 4
      out.set(rgba.subarray(from, from + 32), r * 32)
    }
    return out
  }

  it('matches the analysis of one large grid, so neighbouring tiles meet without a seam', async () => {
    const { load } = syntheticDem(8, hills)
    const classes = Array.from({ length: 30 }, (_, i) => ({
      min: i * 3,
      max: i * 3 + 3,
      color: `rgb(${i * 8}, 0, 0)`,
      label: '',
    }))
    for (const x of [650, 651]) {
      const slope = await renderTerrainAnalysisTile(job('slope', x, { slopeClasses: classes }), load)
      expect(slope?.data).toEqual(direct('slope', x, 649, 652, { slopeClasses: classes }))
      const aspect = await renderTerrainAnalysisTile(job('aspect', x), load)
      expect(aspect?.data).toEqual(direct('aspect', x, 649, 652))
    }
  })

  it('casts shadows from the neighbouring tile toward the sun', async () => {
    // A late-afternoon sun in the west; a wall in the tile west of tile 650 shades its west edge.
    const time = Date.UTC(2026, 11, 18, 23, 30)
    const sun = terrainAnalysisTileSun(12, 650, 1350, time)
    expect(sun.altitudeDegrees).toBeGreaterThan(0)
    expect(sun.azimuthDegrees).toBeGreaterThan(200)
    const wall = (x: number) => (x >= 649 * 8 + 4 && x < 649 * 8 + 6 ? 2000 : 500)
    const { load, asked } = syntheticDem(8, (x) => wall(x))
    const tile = await renderTerrainAnalysisTile(job('shade', 650, { time }), load)
    expect(asked).toContain('12/649/1350')
    expect(tile).not.toBeNull()
    // The west column is in shadow (full shade alpha); the flat ground far east of the wall is not.
    const alpha = (r: number, c: number) => tile!.data[(r * 8 + c) * 4 + 3]
    expect(alpha(4, 0)).toBe(Math.round(255 * 0.7))
    // Without the neighbour, the same tile would show the flat ground lit.
    const { load: alone } = syntheticDem(8, (x) => (x < 650 * 8 ? 500 : wall(x)))
    const lit = await renderTerrainAnalysisTile(job('shade', 650, { time }), alone)
    expect(lit!.data[4 * 8 * 4 + 3]).toBeLessThan(alpha(4, 0))
  })

  it('reads the DEM’s last zoom for a tile past it', async () => {
    const { load, asked } = syntheticDem(8, hills)
    const slopeClasses = [{ min: 0, color: '#ff0000', label: '' }]
    const tile = await renderTerrainAnalysisTile(
      { ...job('slope', 0, { slopeClasses }), z: 14, x: 4 * 650 + 1, y: 4 * 1350 + 1 },
      load,
    )
    expect(tile).not.toBeNull()
    expect(new Set(asked.map((at) => at.split('/')[0]))).toEqual(new Set(['12']))
    expect(asked).toContain('12/650/1350')
  })

  it('draws nothing without DEM under the tile, and keeps a tile whose neighbour failed', async () => {
    const { load } = syntheticDem(8, hills)
    const none: DemTileLoad = async () => null
    expect(await renderTerrainAnalysisTile(job('slope', 650), none)).toBeNull()
    const flaky: DemTileLoad = (dem, at, signal) =>
      at.x === 651 ? Promise.reject(new Error('503')) : load(dem, at, signal)
    expect(await renderTerrainAnalysisTile(job('aspect', 650), flaky)).not.toBeNull()
    const broken: DemTileLoad = (dem, at, signal) =>
      at.x === 650 ? Promise.reject(new Error('503')) : load(dem, at, signal)
    await expect(renderTerrainAnalysisTile(job('aspect', 650), broken)).rejects.toThrow('503')
    // Every pixel clear (no slope in a class) is no tile at all.
    const { load: plain } = syntheticDem(8, () => 700)
    expect(await renderTerrainAnalysisTile(job('slope', 650), plain)).toBeNull()
  })

  it('stops when aborted', async () => {
    const { load } = syntheticDem(8, hills)
    const abort = new AbortController()
    abort.abort()
    await expect(renderTerrainAnalysisTile(job('slope', 650), load, abort.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('taking turns', () => {
  it('draws one tile a turn and none that was dropped while it waited', async () => {
    const resumes: (() => void)[] = []
    const turns = createTileTurns((resume) => resumes.push(resume))
    const drawn: string[] = []
    const draw = (name: string) => () => {
      drawn.push(name)
      return name
    }
    const old = new AbortController()
    const first = turns(draw('old 1'), old.signal)
    const rest = [turns(draw('old 2'), old.signal), turns(draw('old 3'), old.signal)]
    // Nothing is drawn before the thread has been given back, and it is asked for once.
    expect(drawn).toEqual([])
    expect(resumes).toHaveLength(1)
    resumes.shift()!()
    expect(await first).toBe('old 1')
    old.abort()
    const next = turns(draw('new'))
    const broken = turns(() => {
      throw new Error('no ground')
    })
    resumes.shift()!()
    for (const dropped of rest) await expect(dropped).rejects.toMatchObject({ name: 'AbortError' })
    expect(await next).toBe('new')
    expect(drawn).toEqual(['old 1', 'new'])
    resumes.shift()!()
    await expect(broken).rejects.toThrow('no ground')
    expect(resumes).toHaveLength(0)
  })

  it('leaves a tile dropped before its turn undrawn', async () => {
    const abort = new AbortController()
    let resume!: () => void
    const { load } = syntheticDem(8, () => 5)
    const job = { dem: { ...DEM, tileSize: 8 }, z: 10, x: 3, y: 4, size: 8, params: { kind: 'elevation' as const } }
    const turns = createTileTurns((go) => (resume = go))
    const tile = renderTerrainAnalysisTile(job, load, abort.signal, turns)
    await new Promise((done) => setTimeout(done, 0))
    abort.abort()
    resume()
    await expect(tile).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('relief tiles', () => {
  const dem: TerrainAnalysisDem = {
    tiles: ['https://dem.example/{z}/{x}/{y}.webp'],
    encoding: 'terrarium',
    tileSize: 16,
    maxZoom: 15,
  }
  const params = (view: ReliefView, more: Partial<ReliefSettings> = {}, range?: [number, number]) => ({
    kind: 'relief' as const,
    settings: { ...DEFAULT_RELIEF_SETTINGS, view, ...more },
    look: { ...reliefLook(view), ...(range ? { range } : {}) },
  })
  const job = (tile: ReturnType<typeof params>, x = 5200): TerrainAnalysisTileJob => ({
    dem,
    z: 15,
    x,
    y: 10_700,
    size: 16,
    params: tile,
  })

  it('goes through the tile address and back', () => {
    const tile = params('red-relief', { radius: 25 })
    const url = terrainAnalysisTileUrl({ ...dem, fullPrecisionZoom: 19 }, 16, tile)
    const read = parseTerrainAnalysisTileUrl(url.replace('{z}/{x}/{y}', '15/5200/10700'))
    expect(read.dem.fullPrecisionZoom).toBe(19)
    expect(read.params).toEqual(tile)
  })

  it('reads every tile a view reaches and none when only the colours change', async () => {
    const { load, asked } = syntheticDem(16, hills)
    const first = await renderTerrainAnalysisTile(job(params('local-relief', { radius: 1000 })), load)
    const reads = asked.length
    // Three times a 1 km blur at 45 m a cell: over four 16-cell tiles each way.
    expect(reads).toBeGreaterThanOrEqual(81)
    const again = await renderTerrainAnalysisTile(job(params('local-relief', { radius: 1000 }, [-9, 9])), load)
    expect(asked).toHaveLength(reads)
    expect(again!.data).not.toEqual(first!.data)
  })

  it('measures the contrast of the part of a map shown, from the tiles the map drew', async () => {
    // 1 m up for each 8 cells east: every cell of a zoom 15 tile has the same slope but its own height.
    const { load, asked } = syntheticDem(16, (x) => x / 8)
    const tile = params('hillshade', { radius: 11 })
    const bounds = { west: -122.87, east: -122.85, south: 53.27, north: 53.28 }
    const request = { dem, settings: tile.settings, zoom: 15.2, size: 16, bounds }
    const all = await measureReliefStretch(request, load)
    const reads = asked.length
    expect(all!.range).toBeNull() // One slope everywhere: nothing to stretch.
    expect(all!.demZoom).toBe(15)
    const inside = await measureReliefStretch({ ...request, round: true }, load)
    expect(asked).toHaveLength(reads)
    expect(inside!.ground![0]).toBeGreaterThanOrEqual(all!.ground![0])
    // Without tiles past zoom 13 the answer says so.
    const stops: DemTileLoad = (source, at, signal) => (at.z > 13 ? Promise.resolve(null) : load(source, at, signal))
    const coarse = await measureReliefStretch({ ...request, settings: { ...tile.settings, exaggeration: 4 } }, stops)
    expect(coarse).toMatchObject({ demZoom: 13, wantedZoom: 15 })
    expect(await measureReliefStretch({ ...request, dem: { ...dem, tiles: ['x'] } }, async () => null)).toBeNull()
  })

  it('draws red-cyan tiles that meet without a seam', async () => {
    const { load } = syntheticDem(16, hills)
    const { load: loadWide } = syntheticDem(32, hills)
    const tile = params('slope', { exaggeration: 1 }, [0, 4])
    const look = { ...tile.look, anaglyph: { strength: 2, referenceElevation: 700 } }
    const red = { ...tile, look }
    // The same ground as one 32-pixel tile a zoom out, and as four 16-pixel tiles.
    const whole = await renderTerrainAnalysisTile(
      { dem: { ...dem, tileSize: 32, maxZoom: 14 }, z: 14, x: 2600, y: 5350, size: 32, params: red },
      loadWide,
    )
    const parts = await Promise.all(
      [0, 1, 2, 3].map((i) =>
        renderTerrainAnalysisTile({ dem, z: 15, x: 5200 + (i % 2), y: 10_700 + (i >> 1), size: 16, params: red }, load),
      ),
    )
    const plain = await renderTerrainAnalysisTile(job(tile), load)
    expect(parts[0]!.data).toHaveLength(16 * 16 * 4)
    expect(parts[0]!.data).not.toEqual(plain!.data)
    let worst = 0
    for (let row = 0; row < 32; row++)
      for (let col = 0; col < 32; col++) {
        const part = parts[(row >> 4) * 2 + (col >> 4)]!.data
        for (let k = 0; k < 3; k++)
          worst = Math.max(
            worst,
            Math.abs(whole!.data[(row * 32 + col) * 4 + k] - part[((row % 16) * 16 + (col % 16)) * 4 + k]),
          )
      }
    // Cell sizes differ by a hair between the two (each tile takes its own middle latitude).
    expect(worst).toBeLessThanOrEqual(3)
  })

  it('reads a coarser zoom where the finest has no tile', async () => {
    const { load, asked } = syntheticDem(16, hills)
    const stops: DemTileLoad = (source, at, signal) => (at.z > 13 ? Promise.resolve(null) : load(source, at, signal))
    expect(await renderTerrainAnalysisTile(job(params('slope'), 5300), stops)).not.toBeNull()
    expect(new Set(asked.map((at) => at.split('/')[0]))).toEqual(new Set(['13']))
    expect(await renderTerrainAnalysisTile(job(params('slope'), 5400), async () => null)).toBeNull()
  })
})

describe('loading DEM tiles', () => {
  const dem: TerrainAnalysisDem = {
    tiles: ['https://dem.example/{z}/{x}/{y}.png'],
    encoding: 'terrarium',
    tileSize: 2,
    maxZoom: 12,
  }
  /** Terrarium RGBA for 2 × 2 pixels at `metres`. */
  const pixels = (metres: number) => {
    const v = metres + 32768
    const rgba = []
    for (let i = 0; i < 4; i++) rgba.push(Math.floor(v / 256), Math.floor(v % 256), Math.round((v % 1) * 256), 255)
    return rgba
  }
  function host() {
    const reads: {
      url: string
      signal: AbortSignal
      resolve: (value: ArrayBuffer | null) => void
      reject: (e: Error) => void
    }[] = []
    const fetchTile = (url: string, signal: AbortSignal) =>
      new Promise<ArrayBuffer | null>((resolve, reject) => {
        reads.push({ url, signal, resolve, reject })
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    return { reads, fetchTile }
  }
  const decodeImage = async () => pixels(1234.5)
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('decodes Terrarium and Mapbox pixels', () => {
    expect(decodeDemPixel('terrarium', 128, 0, 0)).toBe(0)
    expect(decodeDemPixel('terrarium', 132, 210, 128)).toBe(1234.5)
    expect(decodeDemPixel('mapbox', 1, 134, 160)).toBeCloseTo(0)
    expect(decodeDemPixel('terrarium', 132, 210, 128, 0)).toBeNaN()
    expect(demTileUrl(dem, { z: 3, x: 1, y: 2 })).toBe('https://dem.example/3/1/2.png')
  })

  it('shares one read between jobs, keeps the tile, and remembers a tile the host lacks', async () => {
    const { reads, fetchTile } = host()
    const load = createDemTileLoader({ fetchTile, decodeImage })
    const a = load(dem, { z: 3, x: 1, y: 2 })
    const b = load(dem, { z: 3, x: 1, y: 2 })
    await flush()
    expect(reads).toHaveLength(1)
    reads[0].resolve(new ArrayBuffer(1))
    expect(Array.from((await a)!)).toEqual([1234.5, 1234.5, 1234.5, 1234.5])
    expect(await b).toBe(await a)
    expect(await load(dem, { z: 3, x: 1, y: 2 })).toBe(await a)
    expect(reads).toHaveLength(1)

    const missing = load(dem, { z: 3, x: 5, y: 5 })
    await flush()
    reads[1].resolve(null)
    expect(await missing).toBeNull()
    expect(await load(dem, { z: 3, x: 5, y: 5 })).toBeNull()
    expect(reads).toHaveLength(2)
    expect(load.requests()).toBe(2)
  })

  it('asks again after a failed read', async () => {
    const { reads, fetchTile } = host()
    const load = createDemTileLoader({ fetchTile, decodeImage })
    const first = load(dem, { z: 3, x: 1, y: 2 })
    await flush()
    reads[0].reject(new Error('503'))
    await expect(first).rejects.toThrow('503')
    const second = load(dem, { z: 3, x: 1, y: 2 })
    await flush()
    expect(reads).toHaveLength(2)
    reads[1].resolve(new ArrayBuffer(1))
    expect(await second).not.toBeNull()
  })

  it('aborts a read only when every job waiting for it has gone', async () => {
    const { reads, fetchTile } = host()
    const load = createDemTileLoader({ fetchTile, decodeImage, lingerMs: 20 })
    const one = new AbortController(),
      two = new AbortController()
    const a = load(dem, { z: 3, x: 1, y: 2 }, one.signal)
    const b = load(dem, { z: 3, x: 1, y: 2 }, two.signal)
    await flush()
    one.abort()
    await expect(a).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads[0].signal.aborted).toBe(false)
    two.abort()
    await expect(b).rejects.toMatchObject({ name: 'AbortError' })
    // Not at once: the next step of a slider asks for the same tile.
    expect(reads[0].signal.aborted).toBe(false)
    await vi.waitFor(() => expect(reads[0].signal.aborted).toBe(true))
  })

  it('keeps at most `maxRequests` reads in flight, and drops a queued read that is aborted', async () => {
    const { reads, fetchTile } = host()
    const load = createDemTileLoader({ fetchTile, decodeImage, maxRequests: 2 })
    const gone = new AbortController()
    const loads = [0, 1, 2, 3].map((x) => load(dem, { z: 3, x, y: 0 }, x === 2 ? gone.signal : undefined))
    await flush()
    expect(reads.map((read) => read.url)).toEqual(['https://dem.example/3/0/0.png', 'https://dem.example/3/1/0.png'])
    gone.abort()
    await expect(loads[2]).rejects.toMatchObject({ name: 'AbortError' })
    reads[0].resolve(new ArrayBuffer(1))
    await loads[0]
    await flush()
    expect(reads.map((read) => read.url)).toEqual([
      'https://dem.example/3/0/0.png',
      'https://dem.example/3/1/0.png',
      'https://dem.example/3/3/0.png',
    ])
    reads[1].resolve(new ArrayBuffer(1))
    reads[2].resolve(new ArrayBuffer(1))
    await Promise.all([loads[1], loads[3]])
  })
})

describe('the protocol handler', () => {
  it('draws a tile from its URL on this thread when there is no worker', async () => {
    const seen: TerrainAnalysisTileJob[] = []
    const renderer = createTerrainAnalysisRenderer(null, {
      renderHere: async (job) => {
        seen.push(job)
        return { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 4]) }
      },
    })
    expect(renderer.mode).toBe('page')
    const handler = createTerrainAnalysisTileHandler({
      renderer: () => renderer,
      toBitmap: async (image) => ({ ...image, width: 99 }),
    })
    const url = terrainAnalysisTileUrl(DEM, 512, { kind: 'custom' })
      .replace('{z}', '12')
      .replace('{x}', '1')
      .replace('{y}', '2')
    const reply = await handler({ url }, new AbortController())
    expect(reply.data).toMatchObject({ width: 99 })
    expect(seen[0]).toMatchObject({ dem: DEM, z: 12, x: 1, y: 2, size: 512, params: { kind: 'custom' } })
    await expect(handler({ url: 'https://example.com/a.png' }, new AbortController())).rejects.toThrow(/Not a terrain/)
  })

  it('cancels a worker job MapLibre aborts, and moves to this thread when the worker fails', async () => {
    const posted: unknown[] = []
    const worker = {
      postMessage: (message: unknown) => posted.push(message),
      terminate: () => posted.push('terminated'),
      onmessage: null as ((event: { data: unknown }) => void) | null,
      onerror: null as ((event: { message: string; preventDefault?: () => void }) => void) | null,
      onmessageerror: null,
    }
    const renderer = createTerrainAnalysisRenderer(worker as unknown as Worker, {
      renderHere: async () => null,
    })
    expect(renderer.mode).toBe('worker')
    const jobAt = (x: number): TerrainAnalysisTileJob => ({
      dem: DEM,
      z: 12,
      x,
      y: 0,
      size: 512,
      params: { kind: 'slope' },
    })
    const abort = new AbortController()
    const first = renderer.render(jobAt(1), abort.signal)
    abort.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(posted[1]).toEqual({ type: 'cancel', id: 1 })

    const second = renderer.render(jobAt(2))
    worker.onmessage!({ data: { id: 2, image: null } })
    expect(await second).toBeNull()

    const reasons: string[] = []
    renderer.subscribe((reason) => reasons.push(reason))
    const third = renderer.render(jobAt(3))
    worker.onerror!({ message: 'boom' })
    await expect(third).rejects.toThrow(/boom/)
    expect(reasons).toEqual(['boom'])
    expect(renderer.mode).toBe('page')
    expect(await renderer.render(jobAt(4))).toBeNull()
  })
})

it('keeps the shared slope classes in the toolkit’s order', () => {
  // The legend and the tiles both read SLOPE_ANGLE_CLASSES; the codec never needs them.
  expect(encodeTerrainAnalysisParams({ kind: 'slope', slopeClasses: SLOPE_ANGLE_CLASSES })).toMatch(/^k=slope&c=/)
})
