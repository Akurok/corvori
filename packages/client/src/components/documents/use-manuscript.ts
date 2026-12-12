import { useAccountId } from '@/hooks/account-scope'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { type Block, chunkWindow, sameBlock } from '@cv/core/documents'
import { generateId } from '@cv/core/utils/id'
import type { Editor } from '@tiptap/core'
import { useQuery } from 'convex/react'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Draft, draft, draftPrefix } from './draft'
import { rebaseDraft, reconcile } from './synchronization'
import type { Details } from './types'
import { useSave } from './use-save'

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
  const [range, setRange] = useState({ start: 0, end: Math.min(data.chunks.length, 2) })
  const result = useQuery(api.documents.read, { documentId, ...range })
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
  const [active, setActive] = useState(range)
  const [heights, measure] = useState(() => new Map<string, number>())
  const edits = useRef(0)
  const locate = useCallback(
    (index: number) => setRange(prev =>
      prev.start <= index && prev.end > index
        ? prev
        : { start: Math.max(0, index - 1), end: Math.min(data.chunks.length, index + 2) }
    ),
    [data.chunks.length],
  )
  const loadAll = useCallback(
    () =>
      setRange(prev =>
        prev.start === 0 && prev.end === data.chunks.length
          ? prev
          : { start: 0, end: data.chunks.length }
      ),
    [data.chunks.length],
  )
  const sizes = data.chunks.map(chunk =>
    heights.get(chunk.parts[0])
      ?? Math.max(50, chunk.count * 45 + chunk.characters * 0.36)
  )
  const sum = (start: number, end: number) =>
    sizes.slice(start, end).reduce((a, b) => a + b, 0)
  const top = sum(0, active.start)
  const bottom = sum(active.end, sizes.length)
  const changed = useCallback(() => {
    if (!editor || !base.current || editor.isDestroyed) return
    const local = { ...base.current, blocks: editor.getJSON().content ?? [] }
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
  }, [key])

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
    let first = 0
    let last = remote.length
    let start = range.start
    let end = range.end
    while (start < end - 1) {
      const count = data.chunks[start].count
      if (
        !remote.slice(first, first + count).every((block, i) =>
          sameBlock(block, blocks[first + i])
        )
      ) break
      first += count
      start++
    }
    while (end > start + 1) {
      const count = data.chunks[end - 1].count
      if (
        !remote.slice(last - count, last).every((block, i) =>
          sameBlock(block, blocks[blocks.length - remote.length + last - count + i])
        )
      ) break
      last -= count
      end--
    }
    const changedBlocks = blocks.slice(first, blocks.length - remote.length + last)
    const sequence = edits.current
    pending.current = { ...snapshot, blocks }
    saving.current = true
    setStatus('Saving…')
    void save({ documentId, revision: result.revision, start, end },
      remote.slice(first, last), changedBlocks).then(response => {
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
      }).catch(error => {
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

  useEffect(() => {
    const root = scroll.current
    if (!editor || !root || status !== 'Saved' || pinned) return
    function slide() {
      if (
        !root || !editor || editor.isDestroyed || dirty.current || editor.view.composing
      ) return
      const elements = editor.view.dom.children
      const measured = new Map(heights)
      let offset = 0
      for (const chunk of data.chunks.slice(active.start, active.end)) {
        const first = elements[offset] as HTMLElement
        const last = elements[offset + chunk.count - 1] as HTMLElement
        if (first && last) {
          measured.set(chunk.parts[0],
            last.offsetTop + last.offsetHeight - first.offsetTop + 18)
        }
        offset += chunk.count
      }
      const currentSizes = data.chunks.map((chunk, i) =>
        measured.get(chunk.parts[0]) ?? sizes[i]
      )
      const next = chunkWindow(currentSizes, root.scrollTop, root.clientHeight)
      if (!editor.state.selection.empty) {
        next.start = Math.min(active.start, next.start)
        next.end = Math.max(active.end, next.end)
      }
      if (next.start !== active.start || next.end !== active.end) {
        measure(measured)
        setRange(next)
      }
    }
    root.addEventListener('scroll', slide)
    return () => root.removeEventListener('scroll', slide)
  }, [data.chunks, scroll, active, editor, sizes, pinned, status, heights])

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
