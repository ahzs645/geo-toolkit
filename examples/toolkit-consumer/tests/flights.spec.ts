import { expect, test } from '@playwright/test'

const path = '/projects/flight-paths'
test('routes stay attached while rotating, unfolding, changing hubs and styling the same globe', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(path)
  const canvas = page.locator('canvas')
  await expect(canvas).toHaveCount(1)
  const original = await canvas.elementHandle()
  const origin = page.locator('.airport.hub')
  await expect(origin).toHaveText('LHR')
  await expect(origin).toHaveCSS('opacity', '1')
  const before = await origin.boundingBox()
  await page.getByRole('img', { name: /London to/ }).press('ArrowRight')
  await expect.poll(async () => (await origin.boundingBox())!.x).toBeGreaterThan(before!.x)
  await page.getByRole('button', { name: 'Pause routes' }).click()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  const slider = page.getByRole('slider', { name: 'Flatten globe' })
  await expect(slider).toHaveValue('1')
  await expect(page.locator('.airport')).toHaveCount(9)
  await expect(page.getByRole('button', { name: 'Auto-rotate' })).toBeDisabled()
  await page.getByRole('button', { name: /Sydney/ }).click()
  await expect(page.locator('.airport')).toHaveCount(2)
  await page.getByRole('combobox', { name: 'Departure airport' }).selectOption('JFK')
  await expect(origin).toHaveText('JFK')
  await page.getByRole('button', { name: 'Customize appearance' }).click()
  await page.getByRole('button', { name: 'Draw' }).click()
  await page.getByLabel('Labels').selectOption('Distances')
  await expect(page.locator('.airport').first()).toContainText('km')
  await page.getByRole('slider', { name: /Line width/ }).press('End')
  await page.getByRole('button', { name: 'Light theme' }).click()
  await page.getByRole('button', { name: 'Globe', exact: true }).click()
  await expect(slider).toHaveValue('0')
  expect(await original!.evaluate((el) => el.isConnected)).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => canvas.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390)
})

test('a phone without WebGL can still explore airport distances', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
      return type.startsWith('webgl') ? null : Reflect.apply(getContext, this, [type, ...args])
    } as typeof getContext
  })
  await page.goto(path)
  await expect(page.getByRole('status')).toContainText('WebGL is unavailable')
  await page.getByRole('button', { name: /New York/ }).click()
  await expect(page.getByRole('button', { name: /New York/ })).toHaveAttribute('aria-pressed', 'true')
})
