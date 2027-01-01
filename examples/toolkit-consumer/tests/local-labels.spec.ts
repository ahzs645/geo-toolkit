import { expect, test } from '@playwright/test'

test('local labels and roads return when a failed style falls back to the original basemap', async ({ page }) => {
  const errors: string[] = []
  const fontRequests: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.resourceType() === 'font' || /\.pbf\b/.test(request.url())) fontRequests.push(request.url())
  })
  await page.route('**/unavailable-style.json', (route) => route.abort())
  await page.goto('/tests/fixtures/local-labels.html')
  const labels = page.getByTestId('labels')
  await expect(labels).toHaveText('above · Orchard Lane')
  await page.getByRole('button', { name: 'Reverse order' }).click()
  await expect(labels).toHaveText('below · Orchard Lane')
  await page.getByRole('button', { name: 'Toggle text' }).click()
  await expect(labels).toHaveText('below · none')
  await page.getByRole('button', { name: 'Request style' }).click()
  await expect(page.getByText('Local fallback')).toBeVisible()
  await expect(labels).toHaveText('below · none')
  await page.getByRole('button', { name: 'Toggle text' }).click()
  await expect(labels).toHaveText('below · Orchard Lane')
  expect(fontRequests).toEqual([])
  expect(errors).toEqual([])
})

test('a late style response cannot remove restored layers after the fallback timeout', async ({ page }) => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/unavailable-style.json', async (route) => {
    await waiting
    await route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'remote', type: 'background' }] } })
  })
  await page.goto('/tests/fixtures/local-labels.html')
  const labels = page.getByTestId('labels')
  await expect(labels).toHaveText('above · Orchard Lane')
  const pending = page.waitForRequest('**/unavailable-style.json')
  await page.getByRole('button', { name: 'Request style' }).click()
  const request = await pending
  await expect(page.getByText('Local fallback')).toBeVisible()
  const toggle = page.getByRole('button', { name: 'Toggle text' })
  await toggle.click()
  await expect(labels).toHaveText('above · none')
  release()
  // Newer MapLibre versions abort the obsolete fetch when the fallback
  // replaces its style. Older versions finish the request and discard it.
  const response = await request.response()
  if (response) {
    expect(response.status()).toBe(200)
    await response.finished()
  } else expect(request.failure()?.errorText).toContain('ABORTED')
  await toggle.click()
  await expect(labels).toHaveText('above · Orchard Lane')
})
