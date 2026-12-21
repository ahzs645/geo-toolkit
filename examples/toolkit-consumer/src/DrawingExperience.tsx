import { useEffect, useState } from 'react'
import {
  Map,
  MapDrawingLayer,
  MapReveal,
  createPlanarCoordinates,
  createLabelLayout,
  drawLabel,
  playMapStory,
  storyPath,
  useMap,
  useMapAssets,
  type DrawingPoint,
} from '@pgmaps/geo-toolkit/map'
import { styles } from './mapStyles'

const sheet = createPlanarCoordinates([0, 0, 800, 480], 2048)
const path: DrawingPoint[] = [
  [280, 250],
  [340, 180],
  [460, 240],
  [520, 215],
]
async function load() {
  await document.fonts.ready
  return path
}

function Trail({ points, painted }: { points: DrawingPoint[]; painted: () => void }) {
  const { map, isLoaded } = useMap()
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    if (!map || !isLoaded) return
    const player = playMapStory(map, {
      steps: [
        { durationMs: 500, camera: { center: sheet.toLngLat([400, 220]), zoom: sheet.zoom(1.2) } },
        { durationMs: 700, progress: 0.45 },
        { durationMs: 400 },
        { durationMs: 700, progress: 1 },
      ],
      onFrame: (frame) => setProgress(frame.progress),
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
    return player.cancel
  }, [map, isLoaded])
  return (
    <>
      <MapDrawingLayer
        coordinates={sheet}
        className="trail"
        onFirstPaint={painted}
        draw={({ context: c, project, view }) => {
          const line = storyPath(points, progress).map(project)
          c.beginPath()
          line.forEach(([x, y]) => c.lineTo(x, y))
          c.strokeStyle = '#28604d'
          c.lineWidth = 3
          c.stroke()
          const [x, y] = line[line.length - 1]
          c.beginPath()
          c.arc(x, y, 6, 0, Math.PI * 2)
          c.fillStyle = '#923d19'
          c.fill()
          const layout = createLabelLayout({ width: view.width, height: view.height, zoom: view.scale })
          drawLabel(c, layout, {
            anchors: [
              [x, y - 22],
              [x, y + 22],
            ],
            lines: [{ text: 'Lake walk', height: 18, font: '16px serif' }],
            color: '#144236',
          })
        }}
      />
      <output style={{ position: 'absolute', left: 10, top: 10 }}>{Math.round(progress * 100)}%</output>
    </>
  )
}
export function DrawingExperience() {
  const { phase, resource, onFirstPaint, finish, retry } = useMapAssets(load)
  return (
    <div style={{ width: '100%', height: 480, position: 'relative' }}>
      {resource && (
        <Map
          styles={styles}
          center={sheet.toLngLat([400, 240])}
          zoom={sheet.zoom(1)}
          pixelRatio={1 / 8}
          controls={null}
          showLoadingOverlay={false}
        >
          <Trail points={resource} painted={onFirstPaint} />
        </Map>
      )}
      {phase === 'error' ? (
        <button onClick={retry}>Retry</button>
      ) : (
        phase !== 'ready' && (
          <MapReveal active={phase === 'revealing'} effect="wipe" onComplete={finish}>
            <div style={{ position: 'absolute', inset: 0, background: '#f7f3e8' }}>Loading trail</div>
          </MapReveal>
        )
      )}
    </div>
  )
}
