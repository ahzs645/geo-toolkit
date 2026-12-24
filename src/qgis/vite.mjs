import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const types = {
  'pyodide.mjs': 'text/javascript',
  'pyodide.asm.mjs': 'text/javascript',
  'pyodide.asm.wasm': 'application/wasm',
  'pyodide-lock.json': 'application/json',
  'python_stdlib.zip': 'application/zip',
}

/**
 * Serves the application's own copy of Pyodide (its `pyodide` package) beside it, for `pyodideUrl: '/pyodide/'`. Not
 * needed for the default, Pyodide's public server.
 */
export function pyodideFiles({ folder = 'pyodide' } = {}) {
  let from = ''
  let base = '/'
  const read = (name) => readFileSync(path.join(from, name))
  return {
    name: 'geo-toolkit-pyodide',
    configResolved(config) {
      base = config.base
      from = path.dirname(createRequire(path.join(config.root, 'package.json')).resolve('pyodide/package.json'))
    },
    configureServer(server) {
      server.middlewares.use(`${base.startsWith('/') ? base : '/'}${folder}/`, (request, response, next) => {
        const name = (request.url ?? '').slice(1).split('?')[0]
        if (!types[name]) return next()
        response.setHeader('Content-Type', types[name])
        response.end(read(name))
      })
    },
    generateBundle() {
      for (const name of Object.keys(types))
        this.emitFile({ type: 'asset', fileName: `${folder}/${name}`, source: read(name) })
    },
  }
}
