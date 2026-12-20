import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { compileReportQuery, fieldReference, queryTokens, ReportQueryError } from './query.js'
import { queryCompletions } from './querySuggestions.js'
import { QueryEditor } from './QueryEditor.js'
import type { ReportField } from './types.js'

const fields: ReportField[] = [
  { key: 'Year', label: 'Year', type: 'number' },
  { key: 'Site', label: 'Location', type: 'string' },
  { key: 'Active', label: 'Active', type: 'boolean' },
  { key: 'Area (ha)', label: 'Area', type: 'number', unit: 'ha' },
]
const row = { Year: 2042, Site: "O'Neil", Active: true, 'Area (ha)': -2.5 }
const compile = (source: string) => compileReportQuery(source, fields)

describe('report queries', () => {
  it('matches every row for empty or commented filters', () => {
    for (const q of ['', '   ', '// comment', '/* two\nlines */ // note']) expect(compile(q)({})).toBe(true)
  })

  it('keeps grouping and NOT, AND, OR precedence across lines', () => {
    expect(compile('year = 2042 OR Year < 2040 AND NOT Active')(row)).toBe(true)
    expect(compile('(Year = 2042 OR Year < 2040) AND NOT Active')(row)).toBe(false)
    expect(compile('Year >= 2040 // optional\n and Year <= 2043 /* multi\nline */ AND Active = true')(row)).toBe(true)
    expect(compile('NOT Year < 2042 AND NOT (Year > 2043)')(row)).toBe(true)
  })

  it('evaluates whitelisted numeric and string functions with strict types and escaped quotes', () => {
    expect(compile('abs([Area (ha)]) = 2.5 AND round(2.5) == 3 AND [Area (ha)] > -3e0')(row)).toBe(true)
    expect(compile(`Site = 'O''Neil' AND upper(Site) <> "Test"`)(row)).toBe(true)
    expect(compile(`startsWith(lower(Site), "o'") AND contains(Site, "Neil")`)(row)).toBe(true)
    expect(compile('Site != "/*comment*/" AND Site != "//"')(row)).toBe(true)
    expect(compile('Site = "double ""quote"""')({ Site: 'double "quote"' })).toBe(true)
  })

  it('validates integer conversion and optional substring boundaries', () => {
    expect(compile('Int(Site) = 42')({ Site: '042.3' })).toBe(true)
    expect(compile('int(Site) IS NULL')(row)).toBe(true)
    expect(compile('int([Area (ha)]) = -2')(row)).toBe(true)
    expect(compile('substring(Site, 2) = "Neil" AND substring(Site, 2, 4) = "Ne"')(row)).toBe(true)
    expect(compile('substring(Site, -1) IS NULL')(row)).toBe(true)
    expect(compile('substring(Site, 0, Year) IS NULL')({ Site: 'ABCDE', Year: null })).toBe(true)
    expect(() => compile('substring(Year, 0) = "2"')).toThrow(/expects a string/)
    expect(() => compile('int(Active) = 1')).toThrow(/number or string/)
  })

  it('matches only true and keeps null distinct from false and zero', () => {
    for (const Year of [null, NaN, Infinity, '0']) {
      expect(compile('NOT Year > 0')({ Year })).toBe(false)
      expect(compile('Year != 0')({ Year })).toBe(false)
      expect(compile('Year IS NULL AND isNull(abs(Year))')({ Year })).toBe(true)
    }
    expect(compile('Year = 0 AND Year IS NOT NULL')({ Year: 0 })).toBe(true)
    expect(compile('NOT Active')({ Active: false })).toBe(true)
    expect(compile('NOT Active')({})).toBe(false)
    expect(compile('Active OR TRUE')({})).toBe(true)
    expect(compile('NOT (Active AND FALSE)')({})).toBe(true)
    expect(compile('NOT (Active OR FALSE)')({})).toBe(false)
    expect(compile('contains(Site, "x") IS NULL')({})).toBe(true)
  })

  it('limits fields to the given schema and own row properties', () => {
    expect(() => compile('constructor = 5')).toThrow(/Unknown field/)
    expect(() => compile('toString()')).toThrow(/Unknown function/)
    for (const key of ['a]]x', 'name.last', 'null', 'and', 'part #', 'référence', 'constructor']) {
      const predicate = compileReportQuery(fieldReference(key) + ' = 0', [{ key, label: key, type: 'number' }])
      expect(predicate({ [key]: 0 })).toBe(true)
      expect(predicate(Object.create({ [key]: 0 }))).toBe(false)
    }
  })

  it('reports a precise location for invalid arguments and comparisons', () => {
    const q = 'Year >= 2020 AND\ncontains(Year, "y")'
    expect(() => compile(q)).toThrow(/contains expects a string for argument 1.*line 2, column 10/)
    expect(() => compile('Year >= "2020"')).toThrow(/Expected a number/)
    expect(() => compile('Year > 1e999')).toThrow(/finite/)
    expect(() => compile('Year = NULL')).toThrow(/IS NULL/)
    expect(() => compile('Active >= true')).toThrow(/booleans/)
  })

  it('rejects malformed, deeply nested or oversized input', () => {
    for (const q of [
      'Site',
      'Site =',
      '(',
      'true true',
      'Year = 0 OR',
      'abs()',
      'round(Year,1)',
      'Unknown',
      'Year //',
      'Year; 3',
      'true /*',
      '/*',
      '[',
      'Site = "name',
      'Site AND Active',
      'Active OR 0',
      'Active && true',
      'NOT '.repeat(64) + 'Active',
      '('.repeat(64) + 'Active' + ')'.repeat(64),
      ' '.repeat(4097),
    ]) {
      expect(() => compile(q), q).toThrow(ReportQueryError)
    }
  })
})

describe('query editor', () => {
  it('offers fields, labels, function arguments and whole-word replacements', () => {
    const suggest = (q: string, caret = q.length) => queryCompletions(q, fields, caret, caret, false)
    expect(suggest('Ye')).toContainEqual(expect.objectContaining({ insert: 'Year', start: 0, end: 2 }))
    expect(suggest('Year', 2)).toContainEqual(expect.objectContaining({ insert: 'Year', start: 0, end: 4 }))
    expect(suggest('locat')[0].insert).toBe('Site')
    expect(suggest('[area')[0].insert).toBe('[Area (ha)]')
    expect(suggest('cont')[0]).toMatchObject({ insert: 'contains()', back: 1, label: 'contains(string, string)' })
    expect(suggest('Year')).toHaveLength(0)
    expect(suggest('// Year')).toHaveLength(0)
    expect(suggest('Site = "Ye')).toHaveLength(0)
    expect(queryCompletions('', fields, 0, 0, true)[0].insert).toBe('Year')
    const operators = queryCompletions('Year', fields, 4, 4, true)
    expect(operators).toContainEqual(expect.objectContaining({ insert: ' >= ', start: 4, end: 4 }))
    expect(operators).toContainEqual(expect.objectContaining({ insert: ' IS NULL ' }))
    expect(queryCompletions('Active ', fields, 7, 7, true).map((c) => c.label)).not.toContain('>')
  })
  it('preserves text for highlighting even in incomplete queries', () => {
    const query = ' /* hint */ \nSite = "<script>" AND Year > 3 // note\nAND [Area'
    expect(
      queryTokens(query)
        .map((t) => t.text)
        .join(''),
    ).toBe(query)
    const html = renderToStaticMarkup(createElement(QueryEditor, { fields, value: query, onChange: () => {} }))
    expect(html).toContain('Filter expression')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('Close the field name')
    expect(html).toContain('decoration-wavy')
    expect(html).not.toContain('<script>')
  })
})
