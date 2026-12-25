import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { coordinateFields, decodeText, delimitedRows, fieldNamesOf, openWorkbook, readTextTable } from './table-files'

describe('delimited text', () => {
  it('splits quoted cells, doubled quotes and line breaks inside them', () => {
    expect(delimitedRows('a,b\r\n"1, 2","say ""hi""\nthere"\n\n3,\n')).toEqual([['a', 'b'], ['1, 2', 'say "hi"\nthere'], ['3', '']]) // prettier-ignore
  })
  it('types each field by all of its values', () => {
    const { fields, rows } = readTextTable(
      '\uFEFFCode,Count,Share,When,Big,Name\n007,1,0.5,2024-05-01,3000000000,Aé\n012,,2,2024-05-02 13:30,1,\n',
    )
    expect(fields).toEqual([
      { name: 'Code', type: 'Text', length: 3 },
      { name: 'Count', type: 'Long' },
      { name: 'Share', type: 'Double' },
      { name: 'When', type: 'Date' },
      { name: 'Big', type: 'Big Integer' },
      { name: 'Name', type: 'Text', length: 2 },
    ])
    expect(rows).toEqual([
      { Code: '007', Count: 1, Share: 0.5, When: '2024-05-01T00:00:00', Big: 3e9, Name: 'Aé' },
      { Code: '012', Count: null, Share: 2, When: '2024-05-02T13:30:00', Big: 1, Name: null },
    ])
  })
  it('keeps zero, decimals under one and negatives as numbers', () => {
    expect(readTextTable('v\n0\n0.25\n-3\n').fields[0].type).toBe('Double')
    expect(readTextTable('v\n0\n-3\n').fields[0].type).toBe('Long')
  })
  it('reads numbers with a comma at every thousand, but not other lists of digits', () => {
    const { fields, rows } = readTextTable('People,Area,Pair\n"4,835,259","1,204.5","12,34"\n950,-3,"1,234"\n')
    expect(fields.map((f) => f.type)).toEqual(['Long', 'Double', 'Text'])
    expect(rows).toEqual([
      { People: 4835259, Area: 1204.5, Pair: '12,34' },
      { People: 950, Area: -3, Pair: '1,234' },
    ])
  })
  it('keeps identifiers too long for a number as text', () => {
    expect(readTextTable('id\n12345678901234567890\n').rows).toEqual([{ id: '12345678901234567890' }])
  })
  it('reads dates written with slashes only where the day and month are certain', () => {
    expect(readTextTable('d\n1/31/2020\n2/1/2020 1:05 PM\n').rows.map((r) => r.d)).toEqual(['2020-01-31T00:00:00', '2020-02-01T13:05:00']) // prettier-ignore
    expect(readTextTable('d\n31/1/2020\n1/2/2020\n').rows[1].d).toBe('2020-02-01T00:00:00')
    expect(readTextTable('d\n3/4/2020\n').fields[0].type).toBe('Text')
  })
  it('finds the separator', () => {
    expect(readTextTable('a;b\n1,5;2\n').fields.map((f) => f.name)).toEqual(['a', 'b'])
    expect(readTextTable('a\tb, c\n1\t2\n').fields).toMatchObject([{ name: 'a' }, { name: 'b_c', alias: 'b, c' }])
  })
  it('names fields as a geodatabase can, and keeps the heading', () => {
    expect(fieldNamesOf(['Current annual average', '2010 pop', '', 'A', 'a', '%'])).toEqual([
      { name: 'Current_annual_average', alias: 'Current annual average' },
      { name: 'F2010_pop', alias: '2010 pop' },
      { name: 'Field3' },
      { name: 'A' },
      { name: 'a_1', alias: 'a' },
      { name: 'F_', alias: '%' },
    ])
  })
  it('reads UTF-8, UTF-16 and Windows text', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0, 0xe9, 0]))).toBe('Aé')
    expect(decodeText(new Uint8Array([0x41, 0xe9]))).toBe('Aé')
    expect(decodeText(new TextEncoder().encode('Aé'))).toBe('Aé')
  })
})

describe('Excel workbooks', () => {
  const book = async (parts: Record<string, string>) => {
    const zip = new JSZip()
    for (const [name, text] of Object.entries(parts)) zip.file(name, text)
    return new Blob([await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })])
  }
  const parts = {
    'xl/workbook.xml':
      '<workbook xmlns:r="x"><sheets><sheet name="Sites &amp; huts" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/styles.xml':
      '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"><alignment/></xf><xf numFmtId="10"/></cellXfs></styleSheet>',
    'xl/sharedStrings.xml':
      '<sst><si><t>Name</t></si><si><r><t>Be</t></r><r><t xml:space="preserve">d s</t></r></si><si><t>Opened</t></si><si><t>007</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c><c r="E1" t="inlineStr"><is><t>Mixed</t></is></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><f>1+1</f><v>2</v></c><c r="D2" s="1"><v>45413.5</v></c><c r="E2"><v>5</v></c></row>' +
      '<row r="3"><c r="A3" t="str"><v>x &lt; y</v></c><c r="D3" s="1"/><c r="E3" t="b"><v>1</v></c></row><row r="4"><c r="A4" s="2"/></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
  }
  it('lists its worksheets and reads one by its first row', async () => {
    const workbook = await openWorkbook(await book(parts))
    expect(workbook.sheets).toEqual(['Sites & huts', 'Empty'])
    const { fields, rows } = await workbook.read('Sites & huts')
    expect(fields).toEqual([
      { name: 'Name', type: 'Text', length: 255 },
      { name: 'Bed_s', alias: 'Bed s', type: 'Double' },
      { name: 'Opened', type: 'Date' },
      { name: 'Mixed', type: 'Text', length: 255 },
    ])
    expect(rows).toEqual([
      { Name: '007', Bed_s: 2, Opened: '2024-05-01T12:00:00', Mixed: '5' },
      { Name: 'x < y', Bed_s: null, Opened: null, Mixed: 'TRUE' },
    ])
    expect(await workbook.read('Empty')).toEqual({ fields: [], rows: [] })
  })
  it('says what to do with an old or locked file', async () => {
    await expect(openWorkbook(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])]))).rejects.toThrow('Save it as .xlsx')
  })
})

it('suggests the coordinate fields', () => {
  const fields = (...names: string[]) => names.map((name) => ({ name, numeric: name !== 'x_note' }))
  expect(coordinateFields(fields('OBJECTID', 'LATITUDE', 'LONGITUDE', 'elevation'))).toEqual({ x: 'LONGITUDE', y: 'LATITUDE', z: 'elevation' }) // prettier-ignore
  expect(coordinateFields(fields('x_note', 'POINT_X', 'POINT_Y'))).toEqual({ x: 'POINT_X', y: 'POINT_Y', z: undefined })
  expect(coordinateFields(fields('Beds'))).toEqual({ x: undefined, y: undefined, z: undefined })
})
