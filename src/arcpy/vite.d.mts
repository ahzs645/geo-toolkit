import type { Plugin } from 'vite'

/**
 * Serves the Python packages that scripts of toolboxes import and Pyodide lacks (openpyxl, XlsxWriter) beside the
 * application, with their licences, for `wheels: '/python/'` in `serveTools`.
 */
export function toolPackages(options?: { folder?: string }): Plugin
