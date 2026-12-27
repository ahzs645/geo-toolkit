// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { wheelsFor } from './packages'

const read = (name: string) => readFileSync(new URL('./wheels/' + name, import.meta.url))

it('has the packages as PyPI serves them, each with its licence', () => {
  const { packages } = JSON.parse(read('provenance.json').toString()) as {
    packages: { file: string; sha256: string; licenseFiles: string[] }[]
  }
  expect(packages).toHaveLength(3)
  for (const p of packages) {
    expect(createHash('sha256').update(read(p.file)).digest('hex')).toBe(p.sha256)
    for (const licence of p.licenseFiles) expect(read(licence).length).toBeGreaterThan(500)
  }
})

it('are fetched for a tool of a model that reads workbooks', () => {
  const model = JSON.stringify({ steps: [{ call: 'conversion.ExcelToTable' }] })
  expect(wheelsFor(model)).toEqual({
    files: [expect.stringContaining('et_xmlfile'), expect.stringContaining('openpyxl')],
    more: ['xlrd'],
  })
  expect(wheelsFor('import arcpy')).toEqual({ files: [], more: [] })
})
