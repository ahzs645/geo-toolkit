import { test, expect } from '@playwright/test'

test('select a gauge over its stream and inspect the stream after toggling arrows', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/hydrology')
  const map = page.locator('.maplibregl-canvas')
  await expect(map).toBeVisible()
  const bounds = await map.boundingBox()
  const click = async (offset: number) =>
    map.click({ position: { x: bounds!.width / 2 + offset, y: bounds!.height / 2 } })
  await expect(async () => {
    await click(0)
    await expect(page.getByRole('heading', { name: 'Mill Bridge' })).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 12000 })
  await expect(page.getByText('0 m³/s', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Flow arrows' }).click()
  await click(110)
  await expect(page.getByRole('heading', { name: 'Willow Brook' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Upstream 103 m to downstream 93 m' })).toBeVisible()
  expect(errors).toEqual([])
})
