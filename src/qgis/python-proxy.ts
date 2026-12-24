/** What this layer needs of Pyodide (314 or later). The application loads it and hands it in. */
export interface PyodideLike {
  FS: {
    mkdirTree(path: string): void
    writeFile(path: string, data: string | Uint8Array): void
    readFile(path: string): Uint8Array
    readdir(path: string): string[]
    stat(path: string): { mode: number }
    isDir(mode: number): boolean
    analyzePath(path: string): { exists: boolean }
  }
  runPython(code: string): unknown
  runPythonAsync(code: string): Promise<unknown>
  pyimport(name: string): unknown
  loadPackage(names: string[]): Promise<unknown>
  loadPackagesFromImports?(code: string): Promise<unknown>
  toPy(value: unknown): unknown
}

/** A Python function handed to the page. */
export interface PyCall {
  (...args: unknown[]): unknown
  /** Runs it on a stack that may wait: `dialog.exec()` inside it holds that call and nothing else. */
  callPromising?(...args: unknown[]): Promise<unknown>
  destroy?(): void
}

/** True where Python can wait inside a call (WebAssembly stack switching). Plugins that open a dialog need it. */
export const canWait = () => typeof WebAssembly !== 'undefined' && 'Suspending' in WebAssembly

export function call(fn: PyCall, ...args: unknown[]): unknown {
  return fn.callPromising && canWait() ? fn.callPromising(...args) : fn(...args)
}
