/** Python packages that Pyodide lacks and this package has in wheels/ (see provenance.json there). */
const wheels = {
  openpyxl: ['et_xmlfile-2.0.0-py3-none-any.whl', 'openpyxl-3.1.5-py2.py3-none-any.whl'],
  xlsxwriter: ['xlsxwriter-3.3.4-py3-none-any.whl'],
}
/** What a script needs fetched before it runs, besides the packages Pyodide finds in its imports by itself. */
export function wheelsFor(source: string): { files: string[]; more: string[] } {
  const imports = (name: string) =>
    new RegExp(`^[ \\t]*(?:from[ \\t]+${name}\\b|import[ \\t][^#\\n]*\\b${name}\\b)`, 'm').test(source)
  // pandas looks for these only when it meets a workbook, by the name the script may give as its engine.
  const reads = imports('pandas') && /\bread_excel\b|\bExcelFile\b/.test(source)
  // This one of arcpy reads workbooks itself.
  const converts = /\bExcelToTable\b/.test(source)
  const excel = reads || converts || (imports('pandas') && /\bto_excel\b|\bExcelWriter\b/.test(source))
  return {
    files: [
      ...(imports('openpyxl') || excel ? wheels.openpyxl : []),
      ...(imports('xlsxwriter') || (excel && /['"]xlsxwriter['"]/.test(source)) ? wheels.xlsxwriter : []),
    ],
    more: reads || converts ? ['xlrd'] : [],
  }
}
