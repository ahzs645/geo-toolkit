/** How a picture's colours are changed after they are worked out. Every part is from -100 to 100, and 0 leaves it as it is. */
export type ToneAdjustment = { brightness?: number; contrast?: number; saturation?: number }

/**
 * A function that changes a colour given as `0xRRGGBB`, or null when nothing would change. Contrast turns round the middle
 * grey, brightness then moves every channel alike (100 is all white), and a saturation of -100 leaves greys.
 */
export function toneAdjuster({ brightness = 0, contrast = 0, saturation = 0 }: ToneAdjustment) {
  if (!brightness && !contrast && !saturation) return null
  const steepness = ((contrast + 100) / 100) ** 2
  const table = Uint8ClampedArray.from(
    { length: 256 },
    (_, v) => ((v / 255 - 0.5) * steepness + 0.5) * 255 + brightness * 2.55,
  )
  const strength = 1 + saturation / 100
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v))
  return (color: number): number => {
    const [r, g, b] = [table[color >> 16], table[(color >> 8) & 255], table[color & 255]]
    if (strength === 1) return (r << 16) | (g << 8) | b
    const grey = 0.299 * r + 0.587 * g + 0.114 * b
    const pull = (v: number) => clamp(grey + (v - grey) * strength)
    return (pull(r) << 16) | (pull(g) << 8) | pull(b)
  }
}
