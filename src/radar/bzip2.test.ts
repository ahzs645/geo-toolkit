import { describe, expect, it } from 'vitest'
import { Bzip2Error, bunzip2 } from './bzip2.js'

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
const text = (data: Uint8Array) => new TextDecoder().decode(data)

// Made with Python's bz2 module: two streams one after the other (level 9), with runs of four and more.
const TWO_STREAMS =
  'QlpoOTFBWSZTWYXOSdUAAAZRgAAQQAAGRJCAIAAhJQ2KYgyYjsRIjGFqGI/Xou5IpwoSELnJOqBCWmg5MUFZJlNZWICvyQAAAgkAIAAwACAAISZBmEK4u5IpwoSCxAV+SA=='
// 130 000 bytes at level 1: two blocks.
const TWO_BLOCKS =
  'QlpoMTFBWSZTWR/nHOwAB4KBgD////AwAPgCgAADJkFAAAGTIClVAAAYEYSBVhjIFWSgVZyBVooFWsgVfpAq5qBV0kCrqoFXaQKu6gVeJAq8yBV6UCr3IFXxQKvsgVYKBVjIFWUgVZqBVpIFWqgVfpAq1kCr+YoKyTKayCMSK4ABwwAMAf///4GABsAoAAAyZBQAABkyApVQAAGBGCBGNAjJAjOgRogRrQI/UCOSBHOgR0QI60COyBHegR4oEeUCPVAj2gR8oEfUCMKBGNAjJAjOgRogRrQI1/IEfxdyRThQkDusfKg='

describe('bunzip2', () => {
  it('reads streams written one after another', () => {
    expect(text(bunzip2(bytes(TWO_STREAMS)))).toBe('hello hello hello hello hello world\n' + 'a'.repeat(53) + 'b')
  })

  it('reads a stream of several blocks', () => {
    const out = bunzip2(bytes(TWO_BLOCKS), 10)
    expect(out.length).toBe(130000)
    for (const i of [0, 1, 99_999, 100_000, 129_999]) expect(out[i]).toBe(97 + ((i * 7) % 26))
  })

  it('refuses data that is not bzip2, and data whose CRC fails', () => {
    expect(() => bunzip2(new TextEncoder().encode('not bzip2 at all'))).toThrow(Bzip2Error)
    const damaged = bytes(TWO_STREAMS)
    damaged[40] ^= 0x10
    expect(() => bunzip2(damaged)).toThrow(Bzip2Error)
  })
})
