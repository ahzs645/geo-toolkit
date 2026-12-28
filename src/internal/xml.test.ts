import { expect, it } from 'vitest'
import { escapeXml } from './xml.js'

it('escapes the five marks, for text and for either kind of quoted attribute', () => {
  expect(escapeXml(`<a href="x">Tom & Jo's</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;Tom &amp; Jo&apos;s&lt;/a&gt;')
})

it('leaves out what XML cannot hold, and keeps line breaks and pictures', () => {
  expect(escapeXml('Block\u000b 12\u0000\n🌲\ud83c')).toBe('Block 12\n🌲')
})

it('takes nothing as nothing', () =>
  expect([escapeXml(null), escapeXml(undefined), escapeXml(0)]).toEqual(['', '', '0']))
