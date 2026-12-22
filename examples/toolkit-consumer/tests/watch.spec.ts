import { expect, test } from '@playwright/test'

test('one clock drives the reading, the chart and the matrix', async ({ page }) => {
  await page.goto('/watch')
  const slider = page.getByRole('slider', { name: 'Watch time' })
  const flow = page.getByLabel('Flow', { exact: true })
  await expect(slider).toHaveAttribute('aria-valuenow', '0')
  await expect(flow).toHaveText(/low risk|medium risk/)

  await page.getByRole('button', { name: /High flow/ }).click()
  await expect(flow).toHaveText('160 m³/s, high risk')

  await page
    .getByRole('radio', { name: '24 h' })
    .or(page.getByRole('button', { name: '24 h' }))
    .click()
  await expect(slider).toHaveAttribute('aria-valuenow', '24')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => Number(await slider.getAttribute('aria-valuenow'))).toBeGreaterThan(25)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
})

test('the moving drawings sit above the map, take no clicks and stand still on request', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/watch')
  const canvas = page.locator('.maplibregl-canvas + canvas')
  await expect(canvas).toHaveCSS('pointer-events', 'none')
  const drawn = () =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const { data } = element.getContext('2d')!.getImageData(0, 0, element.width, element.height)
      let sum = 0
      for (let i = 3; i < data.length; i += 4) sum += data[i]
      return sum
    })
  await expect.poll(drawn).toBeGreaterThan(0)
  const first = await drawn()
  await page.waitForTimeout(500)
  expect(await drawn()).toBe(first)
})
