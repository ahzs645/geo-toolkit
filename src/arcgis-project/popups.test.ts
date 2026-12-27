import { describe, expect, it } from 'vitest'
import { popupOf } from './popups.js'
import { plainWords } from './words.js'

describe('pop-ups', () => {
  it('turns markup into plain text, without what it would run', () => {
    expect(plainWords('<p>One &amp; two</p><script>bad()</script><ul><li>three</li></ul>')).toBe('One & two\n• three')
    expect(plainWords(undefined)).toBe('')
  })
  it('reads what a layer of ArcGIS Pro shows on a click', () => {
    expect(popupOf({ showPopups: true })).toBeUndefined()
    expect(popupOf({ showPopups: false })).toMatchObject({ on: false })
    const popup = popupOf({
      showPopups: true,
      popupInfo: {
        type: 'CIMPopupInfo',
        title: '{NAME}',
        fieldDescriptions: [{ fieldName: 'HA', alias: 'Hectares', numberFormat: { roundingValue: 1 } }],
        mediaInfos: [
          { type: 'CIMTextMediaInfo', text: '<b>Block</b> {NAME}' },
          { type: 'CIMTableMediaInfo', fields: ['HA'] },
          { type: 'CIMAttachmentsMediaInfo' },
        ],
        expressionInfos: [{ name: 'expr0', title: 'Double', expression: '$feature.HA * 2' }],
      },
    })
    expect(popup).toEqual({
      on: true,
      title: '{NAME}',
      text: 'Block {NAME}',
      fields: [{ name: 'HA', label: 'Hectares', decimals: 1 }],
      expressions: [{ name: 'expr0', title: 'Double', expression: '$feature.HA * 2' }],
      other: ['Attachments'],
    })
  })
})
