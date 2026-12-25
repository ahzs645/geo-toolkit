import { describe, expect, it } from 'vitest'
import { readItemMetadata } from './metadata.js'

describe('readItemMetadata', () => {
  it('reads the item description as plain text', () => {
    const xml = `<?xml version="1.0"?><metadata xml:lang="en"><Esri><CreaDate>20240101</CreaDate></Esri><dataIdInfo>
      <idCitation><resTitle>Lamps &amp; poles</resTitle></idCitation>
      <searchKeys><keyword>street</keyword><keyword>light</keyword><keyword>street</keyword></searchKeys>
      <idPurp>Where they are.</idPurp>
      <idAbs>&lt;DIV&gt;&lt;P&gt;First &amp;amp; second.&lt;/P&gt;&lt;P&gt;Third.&lt;/P&gt;&lt;/DIV&gt;</idAbs>
      <idCredit>The city</idCredit>
      <resConst><Consts><useLimit>&lt;p&gt;For practice only.&lt;/p&gt;</useLimit></Consts></resConst></dataIdInfo></metadata>`
    expect(readItemMetadata(xml)).toEqual({
      title: 'Lamps & poles', tags: ['street', 'light'], summary: 'Where they are.', description: 'First & second.\nThird.',
      credits: 'The city', useLimitations: 'For practice only.',
    }) // prettier-ignore
  })
  it('gives nothing where the document says nothing', () => {
    expect(readItemMetadata('<metadata><Esri/><dataIdInfo><idAbs/></dataIdInfo></metadata>')).toBeNull()
  })
})
