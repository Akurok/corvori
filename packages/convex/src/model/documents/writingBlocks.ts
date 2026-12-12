'use node'

import { caretText } from '@cv/core/document-steps'
import type { WritingPoint } from '@cv/core/document-writing'
import { type Block, blockId } from '@cv/core/documents'
import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { estimateTokens, headTokens, tailTokens } from '../context'
import type { UserId } from './access'
import { manuscriptText } from './manuscriptText'
import type { WritingPlan } from './writingSources'

type Source = WritingPlan['page']
type Line = { uid: string; text: string; tokens: number; caret?: string }
export type Section = { lines: Line[]; tokens: number; more: boolean }
export type ChunkReader = ReturnType<typeof chunkReader>

// Bound tokenizer work on very long words, repeated Unicode and source blocks.
const stride = 2048
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function pieces(text: string) {
  if (text.length <= stride) return [text]
  const parts: string[] = []
  const boundaries = segments.segment(text)
  let start = 0
  while (start + stride < text.length) {
    const hit = boundaries.containing(start + stride)!
    const end = hit.index > start ? hit.index : hit.index + hit.segment.length
    parts.push(text.slice(start, end))
    start = end
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}

export async function blockTokens(text: string) {
  let total = 0
  for (const piece of pieces(text)) total += await estimateTokens(piece)
  return total + 1
}

async function clipText(text: string, budget: number, before: boolean) {
  const parts = pieces(text)
  if (before) parts.reverse()
  const kept: string[] = []
  for (const piece of parts) {
    const size = await estimateTokens(piece)
    if (size > budget) {
      const fragment = await (before ? tailTokens : headTokens)(piece, budget)
      const boundary = before ? piece.length - fragment.length : fragment.length
      const hit = segments.segment(piece).containing(boundary)
      if (hit && hit.index !== boundary) {
        kept.push(
          before
            ? piece.slice(hit.index + hit.segment.length)
            : piece.slice(0, hit.index),
        )
      } else kept.push(fragment)
      break
    }
    kept.push(piece)
    budget -= size
    if (budget <= 0) break
  }
  return (before ? kept.reverse() : kept).join('')
}

async function line(uid: string, text: string): Promise<Line> {
  return { uid, text, tokens: await blockTokens(text) }
}

async function prepare(blocks: Block[]) {
  const lines = await Promise.all(blocks.map(b => line(blockId(b), manuscriptText(b))))
  return { blocks, lines }
}

// Chunk index IDs are immutable. Reuse only after a fresh authorized plan.
const cache = new Map<string, Awaited<ReturnType<typeof prepare>>>()

export function chunkReader(ctx: ActionCtx, userId: UserId, plan: WritingPlan) {
  return async (source: Source, index: number) => {
    const id = source.chunks[index]
    const cached = cache.get(id)
    if (cached) return cached
    let body = ''
    for (let part = 0;; part++) {
      const fragment = await ctx.runQuery(internal.documents._writingChunk, {
        documentId: plan.page.id,
        userId,
        source: source.id,
        index,
        revision: source.revision,
        part,
      })
      body += fragment.body
      if (!fragment.more) break
    }
    const result = await prepare(JSON.parse(body))
    if (body.length <= 160_000) {
      if (cache.size >= 24) cache.delete(cache.keys().next().value!)
      cache.set(id, result)
    }
    return result
  }
}

export function section(): Section {
  return { lines: [], tokens: 0, more: false }
}

export function sectionText(value: Section) {
  return value.lines.map(item => item.text).join('\n')
}

/** Collect adjacent blocks nearest first, stopping as soon as the budget is filled. */
export async function surrounding(
  read: ChunkReader,
  source: Source,
  budget: number,
  before: boolean,
  start = before ? source.chunks.length - 1 : 0,
  point?: WritingPoint,
) {
  const result = section()
  const direction = before ? -1 : 1
  for (let i = start; i >= 0 && i < source.chunks.length; i += direction) {
    if (result.tokens >= budget) {
      result.more = true
      break
    }
    const { blocks, lines } = await read(source, i)
    let j = before ? lines.length - 1 : 0
    const target = point && i === start ? point : undefined
    if (target) {
      j = lines.findIndex(item => item.uid === target.uid)
      if (j === -1) error('Passage changed', 409)
    }
    const first = j
    for (; j >= 0 && j < lines.length; j += direction) {
      if (result.tokens >= budget) {
        result.more = true
        break
      }
      let value = lines[j]
      if (target && j === first) {
        const text = before
          ? manuscriptText(blocks[j], 0, target.offset)
          : manuscriptText(blocks[j], target.offset)
        value = await line(value.uid, text)
        if (before) value.caret = caretText(blocks[j], target.offset)
      }
      result.lines.push(value)
      result.tokens += value.tokens
    }
    if (result.more) break
  }
  if (before) result.lines.reverse()
  return result
}

/** Prefer whole blocks. Slice within a single oversized boundary only when necessary. */
export async function fit(input: Section, limit: number, before: boolean) {
  if (input.tokens <= limit) return input
  const result = section()
  result.more = true
  const lines = before ? input.lines.slice().reverse() : input.lines
  for (const item of lines) {
    const remaining = limit - result.tokens
    if (remaining <= 1) break
    if (item.tokens > remaining) {
      if (result.tokens < limit * 0.9) {
        const part = await line(item.uid,
          await clipText(item.text, remaining - 1, before))
        if (part.text) part.caret = item.caret?.slice(-part.text.length)
        result.lines.push(part)
        result.tokens += part.tokens
      }
      break
    }
    result.lines.push(item)
    result.tokens += item.tokens
  }
  if (before) result.lines.reverse()
  return result
}
