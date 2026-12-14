import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

const path = '/projects/city-poster'

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(file: string) {
  const bytes = await readFile(file)
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/** Entry names from a ZIP's central directory. */
function zipNames(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  expect(end).toBeGreaterThan(0)
  const count = bytes.readUInt16LE(end + 10)
  let at = bytes.readUInt32LE(end + 16)
  const names: string[] = []
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014b50)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extra = bytes.readUInt16LE(at + 30)
    const comment = bytes.readUInt16LE(at + 32)
    names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'))
    at += 46 + nameLength + extra + comment
  }
  return names
}

/** A timed running loop round Willow Bay, as a watch would export it. */
function willowBayRun() {
  const points: string[] = []
  const start = Date.parse('2026-06-21T07:00:00Z')
  for (let i = 0; i <= 80; i++) {
    const angle = (i / 80) * Math.PI * 2
    const lng = -2.8 + 0.012 * Math.cos(angle)
    const lat = 51.0 + 0.007 * Math.sin(angle)
    const time = new Date(start + i * 20_000).toISOString()
    points.push(
      `<trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}"><ele>${20 + 10 * Math.sin(angle * 2)}</ele><time>${time}</time></trkpt>`,
    )
  }
  return Buffer.from(
    `<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><name>Bay loop</name><type>running</type><trkseg>${points.join('')}</trkseg></trk></gpx>`,
  )
}

/** Share of the marks canvas's pixels that have something drawn on them. */
function marksInk(page: Page) {
  return page.getByTestId('poster-marks').evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) ink++
    return ink / (data.length / 4)
  })
}

async function exportPng(page: Page, button: RegExp) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.getByRole('button', { name: button }).click(),
  ])
  const file = await download.path()
  return { name: download.suggestedFilename(), size: await pngSize(file) }
}

test.describe.configure({ timeout: 240_000 })

test('the offline sample frames, styles and exports a poster at the preset size', async ({ page }) => {
  // Willow Bay is generated in the page: nothing may leave it.
  const external: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) &&
      !url.protocol.startsWith('data') &&
      !url.protocol.startsWith('blob')
    )
      external.push(request.url())
  })
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(`${path}?size=a3`)
  const sheet = page.getByTestId('poster-sheet')
  await expect(sheet).toBeVisible()
  const ratio = await sheet.evaluate((el) => Number(el.dataset.width) / Number(el.dataset.height))
  expect(ratio).toBeCloseTo(3508 / 4961, 2)
  await expect(page.locator('.poster-map canvas.maplibregl-canvas')).toHaveCount(1)
  // The sheet is the print: no zoom buttons, compass or attribution box drawn on it.
  await expect(sheet.locator('.maplibregl-ctrl, button')).toHaveCount(0)

  await page.getByRole('button', { name: 'Noir & gold' }).click()
  await page.getByRole('button', { name: /3\. Layout/ }).click()
  await page.getByRole('button', { name: /Full bleed/ }).click()
  await page.getByRole('button', { name: /2\. Title/ }).click()
  await page.getByRole('button', { name: 'Top left' }).click()
  await expect(page.getByRole('button', { name: 'Top left' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Title', { exact: true }).fill('Our harbour')

  await page.getByRole('button', { name: /6\. Size & export/ }).click()
  await page.getByRole('button', { name: 'Social' }).click()
  await page.getByRole('radio', { name: /Square post/ }).click()
  await expect
    .poll(() => sheet.evaluate((el) => Number(el.dataset.width) / Number(el.dataset.height)))
    .toBeCloseTo(1, 2)
  const poster = await exportPng(page, /Export PNG · 1080 × 1080/)
  expect(poster.name).toBe('willow-bay-noir-gold-social-square.png')
  expect(poster.size).toEqual({ width: 1080, height: 1080 })

  await page.getByRole('button', { name: 'Wallpaper' }).click()
  await page.getByRole('radio', { name: /^Phone Lock screen/ }).click()
  await expect(page.getByLabel('Lock screen safe area guides')).toBeVisible()
  expect(external).toEqual([])
})

test('the city comes apart into six layers, stacked, cascaded and unfolded, and exports as a poster', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(`${path}?size=social-portrait`)
  await expect(page.locator('.poster-map canvas.maplibregl-canvas')).toHaveCount(1)
  await page.getByRole('tab', { name: '6 layers' }).click()
  const stage = page.getByTestId('layer-stage')
  await expect(stage).toBeVisible()
  await expect(page.locator('.layer-plate img')).toHaveCount(6, { timeout: 180_000 })
  await expect(page.locator('.layer-status')).toHaveCount(0, { timeout: 60_000 })

  // The streets plate is drawn on a transparent background over the plates below it.
  const transparent = await page
    .locator('.layer-plate[data-slice="mobility"] img')
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data
      let clear = 0
      let ink = 0
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] === 0) clear++
        else ink++
      }
      return { clear, ink }
    })
  expect(transparent.clear).toBeGreaterThan(transparent.ink)
  expect(transparent.ink).toBeGreaterThan(0)

  const topBefore = await page.locator('.layer-plate[data-slice="mobility"]').boundingBox()
  await page.getByRole('button', { name: /3\. Layers/ }).click()
  await page.getByRole('button', { name: 'Cascade' }).click()
  await expect(stage).toHaveAttribute('data-mode', 'cascade')
  await expect
    .poll(async () => (await page.locator('.layer-plate[data-slice="mobility"]').boundingBox())!.x)
    .toBeGreaterThan(topBefore!.x + 20)

  await page.getByRole('button', { name: 'Unfold' }).click()
  await expect(stage).toHaveAttribute('data-mode', 'unfold')
  await expect
    .poll(() =>
      page
        .locator('.layer-plate')
        .first()
        .evaluate((el) => getComputedStyle(el).transform),
    )
    .toMatch(/^matrix\(1, 0, 0, 1,/)

  // Turning one layer off leaves five plates.
  await page.getByRole('checkbox', { name: /Building mass/ }).uncheck()
  await expect(page.locator('.layer-plate')).toHaveCount(5)

  const layers = await exportPng(page, /Export layers poster · 1080 × 1350/)
  expect(layers.name).toBe('willow-bay-atlas-layers-unfold-social-portrait.png')
  expect(layers.size).toEqual({ width: 1080, height: 1350 })

  // The ZIP holds each layer still selected as its own PNG, plus two compositions.
  await page.getByRole('button', { name: /4\. Size & export/ }).click()
  const [zip] = await Promise.all([
    page.waitForEvent('download', { timeout: 200_000 }),
    page.getByRole('button', { name: 'Download 6-layer ZIP' }).click(),
  ])
  expect(zip.suggestedFilename()).toBe('willow-bay-atlas-layers.zip')
  const names = zipNames(await readFile(await zip.path()))
  expect(names.filter((name) => name.startsWith('layers/'))).toEqual([
    'layers/01-topography.png',
    'layers/02-hydrology.png',
    'layers/03-green.png',
    'layers/04-zones.png',
    'layers/06-mobility.png',
  ])
  expect(names.filter((name) => /^willow-bay-atlas-(unfold|stack)-social-portrait\.png$/.test(name))).toHaveLength(2)
})

test('an activity, a pin, the sun and the weather go on the poster, replay, and export as a clip', async ({ page }) => {
  const external: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !/^(data|blob):/.test(url.protocol))
      external.push(request.url())
  })
  const errors: string[] = []
  page.on('console', (message) => {
    const where = message.location().url
    // The browser's own favicon request is not the studio's.
    if (
      (message.type() === 'error' || /Cannot update a component/.test(message.text())) &&
      !where.endsWith('/favicon.ico')
    )
      errors.push(`${message.text()} ${where}`)
  })
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(`${path}?size=social-portrait`)
  await expect(page.locator('.poster-map canvas.maplibregl-canvas')).toHaveCount(1)

  await page.getByRole('button', { name: /4\. Pins & journeys/ }).click()
  await page.getByRole('button', { name: 'Pin center' }).click()
  await page.getByPlaceholder('Our home · We met · I am here').fill('Home')
  await page.getByLabel('Import activity file').setInputFiles({
    name: 'bay-loop.gpx',
    mimeType: 'application/gpx+xml',
    buffer: willowBayRun(),
  })
  await expect(page.getByLabel('Activity title')).toHaveValue('Bay loop')
  await expect.poll(() => marksInk(page)).toBeGreaterThan(0.002)

  // Halfway through the replay the readout is about half the distance and time.
  await page.getByRole('button', { name: 'Replay Bay loop' }).click()
  await page.getByRole('button', { name: 'Pause activity replay' }).click()
  await page.getByLabel('Current replay time').fill('500')
  await expect(page.getByTestId('replay-readout')).toContainText('13 min')

  await page.getByRole('group', { name: 'Clip duration' }).getByRole('button', { name: '5 s' }).click()
  const [clip] = await Promise.all([
    page.waitForEvent('download', { timeout: 180_000 }),
    page.getByRole('button', { name: 'Export activity clip' }).click(),
  ])
  expect(clip.suggestedFilename()).toMatch(/^willow-bay-atlas-bay-loop-poster\.(webm|mp4)$/)
  const video = await readFile(await clip.path())
  expect(video.length).toBeGreaterThan(20_000)

  // Golden hour on midsummer's evening in Willow Bay's zone, under snow.
  await page.getByRole('button', { name: /5\. Sun, moon & weather/ }).click()
  await page.getByLabel('Preview date').fill('2026-06-21')
  await page.getByRole('button', { name: 'Golden hour', exact: true }).click()
  await expect(page.getByTestId('sun-readout')).toContainText('Golden hour')
  await page.getByRole('group', { name: 'Weather' }).getByRole('button', { name: 'Snow' }).click()
  const poster = await exportPng(page, /Export PNG · 1080 × 1350/)
  expect(poster.size).toEqual({ width: 1080, height: 1350 })

  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('a holiday card, the HD pack, a share link and My maps', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(`${path}?size=social-portrait&layout=holiday-card`)
  await expect(page.locator('.poster-map canvas.maplibregl-canvas')).toHaveCount(1)
  await page.getByRole('button', { name: /3\. Layout & frame/ }).click()
  await page.getByLabel('Holiday card greeting').fill('Season’s greetings')
  await page.getByRole('group', { name: 'Gift ornament' }).getByRole('button', { name: 'Star' }).click()
  const card = await exportPng(page, /Export PNG · 1080 × 1350/)
  expect(card.name).toBe('willow-bay-atlas-social-portrait.png')

  await page.getByRole('button', { name: /1\. City & theme/ }).click()
  await page.getByLabel('Map tilt').fill('40')
  await page.getByRole('button', { name: /6\. Size & export/ }).click()
  const [pack] = await Promise.all([
    page.waitForEvent('download', { timeout: 200_000 }),
    page.getByRole('button', { name: 'Download HD pack (ZIP)' }).click(),
  ])
  expect(pack.suggestedFilename()).toBe('willow-bay-atlas-hd-pack.zip')
  const names = zipNames(await readFile(await pack.path()))
  expect(names).toContain('README.txt')
  expect(names.some((name) => /-master-\d+x4096\.png$/.test(name))).toBe(true)
  expect(names.filter((name) => name.startsWith('social/'))).toHaveLength(4)
  expect(names.filter((name) => name.startsWith('wallpaper/'))).toHaveLength(2)

  await page.getByRole('button', { name: 'Share link' }).click()
  const link = await page.getByLabel('Viewing link').inputValue()
  expect(link).toContain('?s=')
  await page.getByRole('button', { name: 'Save to My maps' }).click()
  await expect(page.getByRole('list', { name: 'My maps' }).getByRole('listitem')).toHaveCount(1)

  const shared = await context.newPage()
  await shared.goto(link)
  await shared.getByRole('button', { name: /3\. Layout & frame/ }).click()
  await expect(shared.getByLabel('Holiday card greeting')).toHaveValue('Season’s greetings')
  await shared.getByRole('button', { name: /1\. City & theme/ }).click()
  await expect(shared.getByLabel('Map tilt')).toHaveValue('40')
  await shared.close()
})
