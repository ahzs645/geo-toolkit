import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

const path = '/projects/city-poster'

/** Width and height from a PNG's IHDR chunk. */
async function pngSize(file: string) {
  const bytes = await readFile(file)
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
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

  await page.getByRole('button', { name: /4\. Size/ }).click()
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
})
