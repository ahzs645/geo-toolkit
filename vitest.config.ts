import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// `npm run build` writes src/qgis/python into one module; the tests take the files as they are.
const python = fileURLToPath(new URL('./src/qgis/python/', import.meta.url))
const pythonFiles = {
  name: 'python-files',
  enforce: 'pre' as const,
  resolveId: (id: string) => (id.endsWith('/python-files.mjs') ? '\0python-files' : undefined),
  load(id: string) {
    if (id !== '\0python-files') return
    const files = readdirSync(python, { recursive: true })
      .map(String)
      .filter((name) => /\.(py|txt)$/.test(name))
    return `export default ${JSON.stringify(Object.fromEntries(files.map((name) => [name, readFileSync(python + name, 'utf8')])))}`
  },
}

export default defineConfig({
  plugins: [pythonFiles],
  test: {
    environment: 'node',
    exclude: ['src/graph-kit/**'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/**/*.test.mjs'],
  },
})
