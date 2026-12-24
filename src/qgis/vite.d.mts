import type { Plugin } from 'vite'

/**
 * Serves the application's own copy of Pyodide (its `pyodide` package) beside it, for `pyodideUrl: '/pyodide/'`. Not
 * needed for the default, Pyodide's public server.
 */
export function pyodideFiles(options?: { folder?: string }): Plugin
