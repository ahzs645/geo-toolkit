import { expect, test } from '@playwright/test'

test('building dimensions update site measures and the rendered 3D height on one map', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/planning')
  const state = page.getByTestId('map-state')
  await expect(state).toHaveAttribute('data-visible-fill-layers', '2')
  const surface = page.locator('canvas.maplibregl-canvas')
  const canvas = await surface.elementHandle()
  const inspection = page.getByRole('combobox', { name: 'Inspect building' })
  await expect(page.getByText('20%', { exact: true })).toBeVisible()
  await expect(page.getByText('0.80', { exact: true })).toBeVisible()

  // In plan, the open strip 20 m east of the centre is inside the lot but
  // outside the house. The lot is a backdrop and must not take the pointer.
  const bounds = (await surface.boundingBox())!
  await surface.hover({ position: { x: bounds.width / 2 + 150, y: bounds.height / 2 } })
  await expect(surface).not.toHaveCSS('cursor', 'pointer')

  await page.getByRole('button', { name: '3D', exact: true }).click()
  await expect(state).toHaveAttribute('data-rendered-height', '12')
  await expect.poll(async () => Number(await state.getAttribute('data-map-pitch'))).toBeCloseTo(50)
  const tooltip = page.locator('.mapcn-tooltip')
  await surface.hover()
  await expect(tooltip).toContainText('Orchard Lane')
  await expect(tooltip).toContainText('12 m')
  await surface.click()
  await expect(inspection).toHaveValue('proposal')
  // Selection dismisses the hover card. Move over the same building to inspect it again.
  await expect(tooltip).toHaveCount(0)
  await surface.hover({ position: { x: bounds.width / 2 + 2, y: bounds.height / 2 } })
  await expect(tooltip).toContainText('12 m')
  await page.getByRole('slider', { name: 'Floors' }).press('ArrowRight')
  await expect(state).toHaveAttribute('data-rendered-height', '15')
  await expect(page.getByText('1.00', { exact: true })).toBeVisible()
  // A keyboard edit replaces the data under a stationary pointer.
  await expect(tooltip).toHaveCount(0)
  await expect(inspection.locator('option:checked')).toHaveText('Orchard Lane · 15 m')

  // Keyboard selection can also locate a neighbour beyond the current viewport.
  await inspection.selectOption({ label: 'Neighbour 1 · 9 m' })
  await expect(state).toHaveAttribute('data-rendered-height', '')
  await page.getByRole('button', { name: 'Centre on site' }).click()
  await expect(state).toHaveAttribute('data-rendered-height', '15')
  await inspection.selectOption('proposal')

  await page.getByRole('slider', { name: 'Width' }).press('ArrowRight')
  await expect(page.getByText('21.7%', { exact: true })).toBeVisible()
  await expect(page.getByText('2,600 m²', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '2D', exact: true }).click()
  await expect(state).toHaveAttribute('data-rendered-height', '')
  await expect(state).toHaveAttribute('data-map-pitch', '0')
  await expect(state).toHaveAttribute('data-visible-fill-layers', '2')
  await expect(inspection).toHaveValue('proposal')
  await inspection.selectOption('')
  await surface.click()
  await expect(inspection).toHaveValue('proposal')
  expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true)
  expect(errors).toEqual([])
})
