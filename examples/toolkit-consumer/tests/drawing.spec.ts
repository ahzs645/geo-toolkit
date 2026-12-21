import { test, expect } from '@playwright/test'

test('draws one resized sheet after the first paint and completes the route', async ({ page }) => {
  await page.goto('/drawing')
  const layer = page.locator('canvas.trail')
  await expect(layer).toHaveCount(1)
  await expect(page.locator('output')).toHaveText('100%')
  await expect(page.getByText('Loading trail')).toHaveCount(0)
  // The solid-colour WebGL layer rounds 420 / 8 to 53 pixels. The trail
  // must still use the 420 CSS pixels MapLibre uses for projection.
  await page.setViewportSize({ width: 420, height: 750 })
  await expect(page.locator('canvas.maplibregl-canvas')).toHaveAttribute('width', '53')
  await expect
    .poll(() =>
      layer.evaluate((el) => {
        const c = el as HTMLCanvasElement
        const pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
        return (
          c.width === Math.round(c.clientWidth * Math.min(2, devicePixelRatio)) &&
          c.clientWidth === 420 &&
          pixels.some((x) => x > 0)
        )
      }),
    )
    .toBe(true)
})
