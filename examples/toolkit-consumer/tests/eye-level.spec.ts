import { expect, test, type Page } from '@playwright/test'

const number = async (page: Page, testId: string, attribute: string) =>
  Number(await page.getByTestId(testId).getAttribute(attribute))

test('an eye-level camera stands on the road over terrain, shown and moved from the plan', async ({ page }) => {
  // SwiftShader draws 3D terrain slowly.
  test.setTimeout(120_000)
  await page.goto('/eye-level')
  await expect(page.getByTestId('eye-state')).toHaveAttribute('data-loaded', 'true')
  await expect(page.getByTestId('plan-state')).toHaveAttribute('data-loaded', 'true')

  // Assert the maps, not the copy: the eye map has 3D terrain and stands at eye level; the plan stays flat.
  await expect(page.getByTestId('eye-state')).toHaveAttribute('data-terrain', 'true', { timeout: 60_000 })
  await expect.poll(() => number(page, 'eye-state', 'data-zoom'), { timeout: 60_000 }).toBeGreaterThan(18)
  await expect.poll(() => number(page, 'eye-state', 'data-pitch')).toBeGreaterThan(80)
  await expect(page.getByTestId('plan-state')).toHaveAttribute('data-terrain', 'false')
  await expect(page.getByTestId('plan-state')).toHaveAttribute('data-cone', 'true')
  await expect(page.getByTestId('map-heading-indicator')).toHaveAttribute('aria-label', /^Facing /)

  // A click on the plan near the road's far end moves the camera there.
  await expect(page.getByTestId('eye-distance')).toHaveAttribute('data-distance', '0')
  const plan = page.getByRole('region', { name: 'Plan' }).locator('canvas.maplibregl-canvas')
  const box = (await plan.boundingBox())!
  // The plan opens centred on [-122.7, 54.502] at zoom 12.6: place the road's far end in its pixels.
  const world = 512 * 2 ** 12.6
  const mercator = (lng: number, lat: number) => [
    ((lng + 180) / 360) * world,
    ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * world,
  ]
  const [cx, cy] = mercator(-122.7, 54.502)
  const [ex, ey] = mercator(-122.693, 54.5135)
  const target = { x: box.width / 2 + ex - cx, y: box.height / 2 + ey - cy }
  expect(target.x).toBeGreaterThan(0)
  expect(target.y).toBeGreaterThan(0)
  await page.mouse.click(box.x + target.x, box.y + target.y)
  await expect.poll(() => number(page, 'eye-distance', 'data-distance'), { timeout: 30_000 }).toBeGreaterThan(2500)
})
