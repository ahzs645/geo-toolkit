import { useMemo, useRef, useState } from 'react'
import { downloadBlob } from '@pgmaps/geo-toolkit/export'
import { aggregatePointGrid } from '@pgmaps/geo-toolkit/grids'
import { numericDomain, resolveContinuousScale } from '@pgmaps/geo-toolkit/scales'
import { Button, SegmentedControl, Slider } from '@pgmaps/geo-toolkit/ui'
import { PointScene, type PointSceneHandle, type SceneCamera } from '@pgmaps/geo-toolkit/visualizations/react'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import './scene.css'

const initialCamera: SceneCamera = { azimuth: -30, elevation: 28, zoom: 1, panX: 0, panY: 0 }
const hill = (x: number, y: number) => Math.exp(-x * x - y * y)
const labels = { points: 'samples', voxels: 'occupied voxels', columns: 'columns' }
type Mode = keyof typeof labels

/** Two synthetic ridges sampled every half metre, all in local coordinates. */
function createTerrain() {
  const positions = new Float32Array(192 * 88 * 3)
  let summit = 0
  for (let i = 0; i < positions.length / 3; i++) {
    const x = (i % 192) / 2
    const y = Math.floor(i / 192) / 2
    const ridge = y - 24 - 3.5 * Math.sin(x / 9)
    const z =
      1.3 +
      9 * hill((x - 38) / 26, ridge / 11) +
      11 * hill((x - 29) / 9, (ridge - 1.5) / 6) +
      14 * hill((x - 71) / 15, (y - 16 + 0.28 * (x - 71)) / 8) +
      2 * hill((x - 63) / 30, (y - 34) / 6) +
      0.55 * Math.sin(0.43 * x + 0.21 * y) * Math.sin(0.13 * x - 0.48 * y)
    positions.set([x, y, z], i * 3)
    if (z > positions[summit * 3 + 2]) summit = i
  }
  const heights = positions.filter((_, i) => i % 3 === 2)
  const extent = numericDomain(heights)!
  const domain: [number, number] = [Math.floor(extent[0]), Math.ceil(extent[1])]
  const cells = { origin: [0, 0, 0], size: 1 } as const
  const voxels = aggregatePointGrid(positions, { ...cells, dimensions: 3 })
  const columns = aggregatePointGrid(positions, { ...cells, dimensions: 2 })
  // Stand the columns on Z = 0. The renderer takes their centres and full lengths.
  const columnPositions = columns.centers.slice()
  columns.meanZ.forEach((height, i) => (columnPositions[i * 3 + 2] = height / 2))
  return {
    domain,
    summit,
    points: { positions, heights, grid: null },
    voxels: { positions: voxels.centers, heights: voxels.meanZ, grid: voxels },
    columns: { positions: columnPositions, heights: columns.meanZ, grid: columns },
  }
}

export default function SceneExperience() {
  const terrain = useMemo(() => createTerrain(), [])
  const scene = useRef<PointSceneHandle>(null)
  const [camera, setCamera] = useState(initialCamera)
  const [mode, setMode] = useState<Mode>('points')
  const [sample, setSample] = useState<number | null>(null)
  const [domain, setDomain] = useState(terrain.domain)
  const [lighting, setLighting] = useState(false)
  const [pointPerspective, setPointPerspective] = useState(false)
  const [error, setError] = useState('')
  const { positions, heights, grid } = terrain[mode]
  const perspective = !grid && pointPerspective
  const selected = grid && sample !== null ? grid.assignments[sample] : sample
  const scale = useMemo(
    () =>
      resolveContinuousScale({
        domain,
        colors: ['#467ec0', '#22adbc', '#6ad9b2', '#d6e785', '#f6b053', '#fa775d'],
      }),
    [domain],
  )
  const colors = useMemo(() => {
    const rgb = new Uint8Array(heights.length * 3)
    heights.forEach((height, i) => scale.writeRgb(rgb, i * 3, height))
    return rgb
  }, [heights, scale])
  const saveImage = async () => {
    if (!scene.current) return
    setError('')
    try {
      downloadBlob(await scene.current.capture(), 'willow-ridge-' + mode + '.png')
    } catch {
      setError('Could not capture the current view. Check that the terrain is visible and try again.')
    }
  }
  return (
    <main className="scene-example">
      <header className="page-intro">
        <span className="eyebrow">Willow Bay · Synthetic terrain</span>
        <h1>Willow Ridge</h1>
        <p>Pick a point to compare the mean height in its one-metre cube with the mean across its whole square.</p>
      </header>
      <WorkspaceProvider className="terrain-panel">
        <div className="terrain-toolbar">
          <SegmentedControl
            label="Terrain view"
            value={mode}
            onChange={setMode}
            variant="solid"
            fullWidth={false}
            options={[
              { value: 'points', label: 'Points' },
              { value: 'voxels', label: '1 m voxels' },
              { value: 'columns', label: 'Columns' },
            ]}
          />
          <span>
            {heights.length.toLocaleString('en-CA')} {labels[mode]}
          </span>
          <div className="example-actions">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCamera({ ...initialCamera, azimuth: 0, elevation: 90 })}
            >
              Top view
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCamera(initialCamera)
                setPointPerspective(false)
              }}
            >
              Reset view
            </Button>
            <Button size="sm" variant="outline" onClick={saveImage}>
              Save PNG
            </Button>
          </div>
        </div>
        <div className="terrain-stage">
          <PointScene
            ref={scene}
            positions={positions}
            colors={colors}
            label="Willow Ridge terrain"
            bounds={[0, 0, 0, 96, 44, terrain.domain[1]]}
            camera={camera}
            onCameraChange={setCamera}
            fieldOfView={perspective ? 60 : undefined}
            voxelSize={grid ? 1 : undefined}
            columnHeights={mode === 'columns' ? heights : undefined}
            eyeDomeLighting={lighting}
            gesturePreview
            pointSize={3.4}
            background="#0b2431"
            selected={selected}
            onPick={(index) => setSample(grid && index !== null ? grid.firstIndices[index] : index)}
          />
        </div>
        <div className="terrain-toolbar">
          <div className="terrain-scale">
            <div className="terrain-limits">
              <span>{grid ? 'Mean sample height' : 'Sample height'}</span>
              <span>
                {domain[0]}–{domain[1]} m
              </span>
            </div>
            <Slider
              thumbLabels={['Lower colour limit in metres', 'Upper colour limit in metres']}
              value={domain}
              min={terrain.domain[0]}
              max={terrain.domain[1]}
              step={0.5}
              minStepsBetweenThumbs={1}
              onValueChange={([lo, hi]) => setDomain([lo, hi])}
            />
            <div className="terrain-ramp" style={{ background: scale.gradient }} />
          </div>
          <label className="terrain-option" title={grid ? 'Perspective is available in Points' : '60° field of view'}>
            <input
              type="checkbox"
              disabled={!!grid}
              checked={perspective}
              onChange={(e) => setPointPerspective(e.target.checked)}
            />
            Perspective
          </label>
          <label className="terrain-option">
            <input type="checkbox" checked={lighting} onChange={(e) => setLighting(e.target.checked)} />
            Eye-dome lighting
          </label>
          <output aria-label="Terrain selection">
            {selected === null
              ? 'No selection'
              : grid
                ? `${mode === 'voxels' ? 'Voxel' : 'Column'} ${selected + 1} · ${grid.counts[selected]} ${grid.counts[selected] === 1 ? 'sample' : 'samples'} · ${heights[selected].toFixed(2)} m mean`
                : `Point ${selected + 1} · ${heights[selected].toFixed(2)} m high`}
          </output>
          <Button size="sm" variant="outline" onClick={() => setSample(sample === null ? terrain.summit : null)}>
            {sample === null ? 'Inspect summit' : 'Clear selection'}
          </Button>
        </div>
        {error && (
          <div role="alert" className="terrain-toolbar">
            {error}
          </div>
        )}
      </WorkspaceProvider>
      <footer>
        Drag or use the arrow keys to rotate. Press Enter to pick the centre. The slider changes colours only.
      </footer>
    </main>
  )
}
