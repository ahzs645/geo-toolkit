/**
 * The QGIS layer's Python by file name, read from beside this file: for tests, here and in applications that run this
 * package's source. `npm run build` puts one module with the files' text in its place, so a page never sees this.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Not `new URL('./python/', …)`: Vite rewrites that to a web address.
const python = path.join(path.dirname(fileURLToPath(import.meta.url)), 'python/')
const names = readdirSync(python, { recursive: true }).map((name) => String(name).replaceAll('\\', '/'))
export default Object.fromEntries(
  names.filter((name) => /\.(py|txt)$/.test(name)).map((name) => [name, readFileSync(python + name, 'utf8')]),
)
