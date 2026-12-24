type Row = { id: string; zip: Blob }

/** The plugins a person loaded, in this browser's own storage. Where that is refused they last as long as the page. */
export function keptPlugins(name: string) {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const ask = indexedDB.open(name, 1)
      ask.onupgradeneeded = () => ask.result.createObjectStore('plugins', { keyPath: 'id' })
      ask.onsuccess = () => resolve(ask.result)
      ask.onerror = () => reject(ask.error)
    })
  async function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const ask = work(db.transaction('plugins', mode).objectStore('plugins'))
        ask.onsuccess = () => resolve(ask.result)
        ask.onerror = () => reject(ask.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    all: () => inStore<Row[]>('readonly', (store) => store.getAll()).catch((): Row[] => []),
    keep: (id: string, zip: Blob) => inStore('readwrite', (store) => store.put({ id, zip } satisfies Row)).catch(() => null), // prettier-ignore
    forget: (id: string) => inStore('readwrite', (store) => store.delete(id)).catch(() => null),
  }
}
