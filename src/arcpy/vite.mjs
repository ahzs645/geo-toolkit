import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const wheels = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wheels/')

/**
 * Serves the Python packages that scripts of toolboxes import and Pyodide lacks (openpyxl, XlsxWriter) beside the
 * application, with their licences, for `wheels: '/python/'` in `serveTools`.
 */
export function toolPackages({ folder = 'python' } = {}) {
  const names = readdirSync(wheels)
  let base = '/'
  return {
    name: 'geo-toolkit-tool-packages',
    configResolved(config) {
      base = config.base
    },
    configureServer(server) {
      server.middlewares.use(`${base.startsWith('/') ? base : '/'}${folder}/`, (request, response, next) => {
        const name = (request.url ?? '').slice(1).split('?')[0]
        if (!names.includes(name)) return next()
        response.setHeader('Content-Type', name.endsWith('.whl') ? 'application/zip' : 'text/plain; charset=utf-8')
        response.end(readFileSync(wheels + name))
      })
    },
    generateBundle() {
      for (const name of names)
        this.emitFile({ type: 'asset', fileName: `${folder}/${name}`, source: readFileSync(wheels + name) })
    },
  }
}
