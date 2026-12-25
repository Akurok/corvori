import { api } from '@cv/convex/_generated/api'
import type { Save } from '@cv/convex/validators/documents'
import { encodeStep } from '@cv/core/document-steps'
import { type Block, CHUNK_BYTES, chunkBlocks, encoder, sameBlock } from '@cv/core/documents'
import { generateId } from '@cv/core/utils/id'
import { useMutation } from 'convex/react'
import { type Ref, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react'

import type { Draft } from './draft'
import type { Details } from './types'

type Range = Pick<Save, 'documentId' | 'start' | 'end' | 'revision'>

type Waiter = { resolve: () => void; reject: (error: unknown) => void }

/** Flush debounced typing and wait for the same saved revision used by inline writing. */
export function useSaveBeforeSend(
  ref: Ref<() => Promise<void>> | undefined,
  prepare: () => number | undefined,
) {
  const waiting = useRef<Waiter[]>([])
  useImperativeHandle(ref, () => async () => {
    if (prepare() !== undefined) return
    return new Promise<void>((resolve, reject) =>
      waiting.current.push({ resolve, reject })
    )
  }, [prepare])

  useLayoutEffect(() => {
    if (!waiting.current.length) return
    try {
      if (prepare() === undefined) return
      for (const waiter of waiting.current.splice(0)) waiter.resolve()
    } catch (error) {
      for (const waiter of waiting.current.splice(0)) waiter.reject(error)
    }
  })

  useLayoutEffect(() => {
    const queue = waiting.current
    return () => {
      for (const waiter of queue.splice(0)) waiter.reject(new Error('Document closed.'))
    }
  }, [])
}

/** Send an incremental step when possible. Publish big pastes as one revision. */
export function useSave() {
  const stage = useMutation(api.documents.stage)
  const save = useMutation(api.documents.save)
  return useCallback(async (range: Range, before: Block[], after: Block[]) => {
    const key = generateId()
    const step = encodeStep(before, after)
    const content = step ?? JSON.stringify(after)
    if (encoder.encode(content).length <= CHUNK_BYTES * 3) {
      return save({ ...range, key, content, step: !!step })
    }
    const { documentId, revision } = range
    const stages = []
    for (const group of chunkBlocks(after)) {
      const id = await stage({
        documentId,
        revision,
        key,
        sequence: stages.length,
        content: JSON.stringify(group),
      })
      if (!id) return null
      stages.push(id)
    }
    return save({ ...range, key, content: '', stages })
  }, [stage, save])
}

/** Leave unchanged edge chunks out of the write, even if the block count changed. */
export function changedRange(chunks: Details['chunks'], draft: Draft) {
  const { base, blocks } = draft
  let { start, end } = draft
  let first = 0
  let last = base.length
  const delta = blocks.length - last
  const matches = (offset: number, count: number, shift = 0) =>
    base.slice(offset, offset + count).every((block, i) =>
      sameBlock(block, blocks[offset + shift + i])
    )
  while (start + 1 < end) {
    const count = chunks[start].count
    if (!matches(first, count)) break
    first += count
    start++
  }
  while (start + 1 < end) {
    const count = chunks[end - 1].count
    if (!matches(last - count, count, delta)) break
    last -= count
    end--
  }
  return {
    start,
    end,
    before: base.slice(first, last),
    after: blocks.slice(first, last + delta),
  }
}
