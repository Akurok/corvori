import { APP_ID } from '@cv/core/const'
import type { Block } from '@cv/core/documents'
import type { PageId } from './types'

export type Draft = {
  base: Block[]
  blocks: Block[]
  start: number
  end: number
  revision: number
}

let connection: Promise<IDBDatabase> | undefined
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`${APP_ID}-document-drafts`, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function draftPrefix(account: string, documentId: PageId) {
  return account + ':' + documentId + ':'
}

/** Clear recovery data for all local tabs belonging to the deleting account. */
export async function clearDrafts(account: string, pages: PageId[]) {
  const db = await database()
  const tx = db.transaction('drafts', 'readwrite')
  const store = tx.objectStore('drafts')
  for (const id of pages) {
    const prefix = draftPrefix(account, id)
    store.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'))
  }
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}

export async function draft(key: string, value?: Draft | null) {
  const db = await database()
  const tx = db.transaction('drafts', value === undefined ? 'readonly' : 'readwrite')
  const store = tx.objectStore('drafts')
  const request = value === undefined
    ? store.get(key)
    : value === null
    ? store.delete(key)
    : store.put(value, key)
  return new Promise<Draft | undefined>((resolve, reject) => {
    tx.oncomplete = () => resolve(value === undefined ? request.result : undefined)
    tx.onabort = () => reject(tx.error)
  })
}
