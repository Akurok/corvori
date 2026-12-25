import { useAccountId } from '@/hooks/account-scope'
import { toastError } from '@/lib/notifications'
import { readMarkdownDocument } from '@/lib/tiptap/serialize'
import { api } from '@cv/convex/_generated/api'
import type { Block } from '@cv/core/documents'
import { generateId } from '@cv/core/utils/id'
import type { Editor } from '@tiptap/core'
import { useQuery } from 'convex/react'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Draft, draft, draftPrefix } from './draft'
import { rebaseDraft, reconcile } from './synchronization'
import type { Details } from './types'
import { useManuscriptWindow } from './use-manuscript-window'
import { changedRange, useSave } from './use-save'

type Options = {
  editor: Editor | null
  data: Details
  scroll: RefObject<HTMLDivElement | null>
  pinned: boolean
}

export function useManuscript({ editor, data, scroll, pinned }: Options) {
  const documentId = data.page._id
  const account = useAccountId()
  const [tab] = useState(tabId)
  const key = draftPrefix(account, documentId) + tab
  const save = useSave()
  const pending = useRef<Draft | undefined>(undefined)
  const base = useRef<Draft | undefined>(undefined)
  const [status, setStatus] = useState('Loading…')
  const [retry, setRetry] = useState(0)
  const saving = useRef(false)
  const dirty = useRef(false)
  const [recovered, setRecovered] = useState(false)
  const [conflict, setConflict] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const edits = useRef(0)
  const { range, setRange, active, setActive, top, bottom, locate, loadAll } =
    useManuscriptWindow({
      chunks: data.chunks,
      editor,
      scroll,
      dirty,
      pinned: pinned || status !== 'Saved',
    })
  const result = useQuery(api.documents.read, { documentId, ...range })

  const changed = useCallback(() => {
    if (!editor || !base.current || editor.isDestroyed) return
    const local = {
      ...base.current,
      blocks: readMarkdownDocument(editor).toJSON().content ?? [],
    }
    pending.current = local
    void draft(key, local).catch(error => toastError(error, 'Local recovery unavailable'))
    setRetry(count => count + 1)
  }, [editor, key])

  useEffect(() => {
    let alive = true
    void draft(key).then(local => {
      if (!alive) return
      if (local) {
        pending.current = local
        setRange({ start: local.start, end: local.end })
      }
      setRecovered(true)
    }).catch(() => {
      if (alive) setRecovered(true)
    })
    return () => {
      alive = false
    }
  }, [key, setRange])

  useEffect(() => {
    if (!editor) return
    function update() {
      edits.current++
      pending.current = undefined
      dirty.current = true
      setStatus('Saving…')
      clearTimeout(timer.current)
      timer.current = setTimeout(changed, 240)
    }
    function flush() {
      if (dirty.current) {
        clearTimeout(timer.current)
        changed()
      }
    }
    editor.on('update', update)
    window.addEventListener('pagehide', flush)
    return () => {
      editor.off('update', update)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [editor, changed])

  useLayoutEffect(() => {
    if (
      !editor || !result || !recovered || saving.current || conflict
      || result.revision !== data.revision
    ) return
    if (result.start !== range.start || result.revision < (base.current?.revision ?? 0)) {
      return
    }
    if (dirty.current && !pending.current) return
    if (editor.view.composing) {
      const resume = setTimeout(() => setRetry(n => n + 1), 150)
      return () => clearTimeout(resume)
    }
    if (range.end > data.chunks.length) {
      if (pending.current) {
        setConflict(true)
        setStatus('Conflicting edits')
      } else {
        setRange({ start: Math.max(0, data.chunks.length - 2), end: data.chunks.length })
      }
      return
    }
    const remote: Block[] = JSON.parse(result.content)
    const local = pending.current
    const snapshot = { ...range, base: remote, blocks: remote, revision: result.revision }
    if (local && (local.start !== range.start || local.end !== range.end)) {
      setRange({ start: local.start, end: local.end })
      return
    }
    const blocks = local ? rebaseDraft(local, remote) : remote
    if (!blocks || !blocks.length) {
      setConflict(true)
      setStatus('Conflicting edits')
      return
    }
    const dom = editor.view.dom
    const anchor = Array.from(dom.children).find(el =>
      el.getBoundingClientRect().bottom > 100
    )
    const y = anchor?.getBoundingClientRect().top
    if (!dirty.current || !local || local.revision !== result.revision) {
      reconcile(editor, blocks)
    }
    if (
      anchor?.isConnected && y !== undefined && scroll.current
      && active.start === range.start
    ) {
      scroll.current.scrollBy(0, anchor.getBoundingClientRect().top - y)
    }
    if (!editor.isEditable) editor.setEditable(true, false)
    setActive(range)
    base.current = snapshot
    if (!local) {
      setStatus('Saved')
      return
    }
    const { start, end, before, after } = changedRange(data.chunks, {
      ...snapshot,
      blocks,
    })
    const sequence = edits.current
    pending.current = { ...snapshot, blocks }
    saving.current = true
    setStatus('Saving…')
    void save({ documentId, revision: result.revision, start, end }, before, after).then(
      response => {
        if (!response) return
        const next = { ...range, end: range.end + response.chunks.length - (end - start) }
        base.current = { ...next, base: blocks, blocks, revision: response.revision }
        setRange(next)
        if (sequence !== edits.current) {
          clearTimeout(timer.current)
          changed()
        } else {
          pending.current = undefined
          dirty.current = false
          void draft(key, null)
          setStatus('Saved')
        }
      },
    ).catch(error => {
      setStatus('Save failed')
      setConflict(true)
      toastError(error, 'Could not save your document')
    }).finally(() => {
      saving.current = false
      setRetry(n => n + 1)
    })
  }, [
    editor,
    active.start,
    setActive,
    setRange,
    result,
    recovered,
    range,
    documentId,
    save,
    changed,
    conflict,
    data.revision,
    data.chunks,
    key,
    retry,
    scroll,
  ])

  return {
    prepareWriting() {
      if (conflict) throw new Error('Resolve the save conflict before generating.')
      if (dirty.current && !pending.current && !saving.current) {
        clearTimeout(timer.current)
        changed()
      }
      if (dirty.current || saving.current || status !== 'Saved') return
      if (base.current?.revision === data.revision) return data.revision
    },
    top,
    bottom,
    status,
    conflict,
    loadAll,
    locate,
    active,
    allLoaded: active.start === 0 && active.end === data.chunks.length
      && status === 'Saved',
    recover: (keep: boolean) => {
      if (!keep) {
        pending.current = undefined
        dirty.current = false
        void draft(key, null)
      } else if (pending.current && result) {
        pending.current.base = JSON.parse(result.content)
        pending.current.revision = -1
      }
      setConflict(false)
      setRetry(n => n + 1)
    },
  }
}

function tabId() {
  const id = sessionStorage.getItem('documentTab') || generateId()
  sessionStorage.setItem('documentTab', id)
  return id
}
