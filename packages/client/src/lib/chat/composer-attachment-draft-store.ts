import { attachmentKind } from '@cv/core/attachment-analysis'
import { canEmbedAttachmentClip, canEmbedAttachmentText, fitsAttachmentImageDimensions } from '@cv/core/attachment-embedding'
import { APP_ID, ATTACHMENT_IMAGE_HARD_LIMIT_BYTES } from '@cv/core/const'

import type { PendingFilePart, SharedAttachment } from './types'

const DATABASE_NAME = `${APP_ID}-composer-drafts`
const STORE_NAME = 'attachments'

/** Retains pasted attachments and files moved into a new session. */
export type ComposerAttachmentDraft =
  | { id?: string; file: File; pastePosition?: number }
  | { id: string; share: SharedAttachment; pastePosition?: never }

export function sharedFilePart(share: SharedAttachment): PendingFilePart {
  return {
    type: 'file',
    id: share.fileId,
    filename: share.filename,
    mediaType: share.mediaType,
    url: `attachment:${share.fileId}`,
    share,
    canEmbed: canEmbedSharedFile(share),
  }
}

function canEmbedSharedFile(share: SharedAttachment) {
  const { mediaType, byteLength, previewUrl, imageDimensions } = share
  if (attachmentKind(mediaType) === 'image' && mediaType !== 'image/svg+xml') {
    // The server stores only previews that passed its byte limit.
    return !!previewUrl || (
      byteLength < ATTACHMENT_IMAGE_HARD_LIMIT_BYTES
      && (!imageDimensions || fitsAttachmentImageDimensions(imageDimensions))
    )
  }
  return canEmbedAttachmentClip(mediaType, byteLength)
    || canEmbedAttachmentText(share)
}

type DraftRecord = {
  key: string
  attachments: ComposerAttachmentDraft[]
}

const unsavedMoves = new Map<string, ComposerAttachmentDraft[]>()

export async function readComposerAttachmentDraft(
  key: string,
): Promise<ComposerAttachmentDraft[]> {
  const moved = unsavedMoves.get(key)
  if (moved) return moved
  let db: IDBDatabase | undefined
  try {
    db = await openDatabase()
    const transaction = db.transaction(STORE_NAME, 'readonly')
    const record = await request<DraftRecord | undefined>(
      transaction.objectStore(STORE_NAME).get(key),
    )
    return record?.attachments ?? []
  } catch {
    return []
  } finally {
    db?.close()
  }
}

export async function writeComposerAttachmentDraft(
  key: string,
  attachments: ComposerAttachmentDraft[],
  options?: { retainOnFailure: boolean },
): Promise<void> {
  let db: IDBDatabase | undefined
  try {
    db = await openDatabase()
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    const store = transaction.objectStore(STORE_NAME)
    if (attachments.length > 0) {
      store.put({ key, attachments } satisfies DraftRecord)
    } else store.delete(key)
    await transactionDone(transaction)
    unsavedMoves.delete(key)
  } catch {
    if (!attachments.length) unsavedMoves.delete(key)
    else if (options?.retainOnFailure || unsavedMoves.has(key)) {
      unsavedMoves.set(key, attachments)
      if (unsavedMoves.size > 20) {
        const oldest = unsavedMoves.keys().next().value
        if (oldest) unsavedMoves.delete(oldest)
      }
    }
  } finally {
    db?.close()
  }
}

export function clearComposerAttachmentDraft(key: string): Promise<void> {
  return writeComposerAttachmentDraft(key, [])
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable'))
  }
  return new Promise((resolve, reject) => {
    const pending = indexedDB.open(DATABASE_NAME, 1)
    pending.onupgradeneeded = () => {
      if (!pending.result.objectStoreNames.contains(STORE_NAME)) {
        pending.result.createObjectStore(STORE_NAME, { keyPath: 'key' })
      }
    }
    pending.onsuccess = () => resolve(pending.result)
    pending.onerror = () => reject(pending.error)
  })
}

function request<T>(pending: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    pending.onsuccess = () => resolve(pending.result)
    pending.onerror = () => reject(pending.error)
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}
