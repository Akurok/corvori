'use node'

import type { WritingAnchor } from '@cv/core/document-writing'
import { sha256 } from '@cv/core/sha256'
import type { Generation } from '../../validators/documents'
import { estimateTokens } from '../context'
import { blockTokens, type ChunkReader, fit, type Section, section, surrounding } from './writingBlocks'
import type { WritingPlan } from './writingSources'

type Source = WritingPlan['page']
type Capacity = { budget: number; window: number; output: number }

async function pages(
  read: ChunkReader,
  pages: Source[],
  budget: number,
  before: boolean,
) {
  const result = section()
  const ordered = before ? pages.slice().reverse() : pages
  for (const page of ordered) {
    const title = '\n## ' + page.title + '\n'
    const cost = await estimateTokens(title) + 1
    const available = budget - result.tokens - cost
    if (available < 2) {
      result.more = true
      break
    }
    const source = await surrounding(read, page, available, before)
    const group = before ? source : await fit(source, available, false)
    const lines = group.lines.map((l, i) => ({
      ...l,
      uid: page.id + '/' + l.uid,
      text: i ? l.text : title + l.text,
      tokens: i ? l.tokens : l.tokens + cost,
    }))
    if (before) result.lines.unshift(...lines)
    else result.lines.push(...lines)
    result.tokens += group.tokens + cost
    if (group.more || group.tokens > available) {
      result.more = true
      break
    }
  }
  return result
}

async function restore(input: Section, anchor: WritingAnchor, budget: number) {
  const index = input.lines.findIndex(l => l.uid === anchor.uid)
  if (index < 0) return
  const lines = input.lines.slice(index)
  const first = lines[0]
  if (anchor.offset) {
    if (anchor.offset >= first.text.length) return
    const text = first.text.slice(anchor.offset)
    if (/^[\uDC00-\uDFFF]/u.test(text)) return
    lines[0] = { ...first, text, tokens: await blockTokens(text) }
  }
  const tokens = lines.reduce((n, l) => n + l.tokens, 0)
  if (tokens <= budget && tokens >= budget * 0.6) {
    return { lines, tokens, more: true }
  }
}

export async function rollover(
  input: Section,
  budget: number,
  fingerprint: string,
  anchor?: WritingAnchor,
) {
  if (!input.more && input.tokens <= budget) return { value: input }
  if (anchor?.fingerprint === fingerprint) {
    const value = await restore(input, anchor, budget)
    if (value) return { value, anchor }
  }
  const value = await fit(input, Math.floor(budget * 0.8), true)
  const first = value.lines[0]
  if (!first) return { value }
  const original = input.lines.find(l => l.uid === first.uid)!
  const offset = original.text.length - first.text.length
  return { value, anchor: { fingerprint, uid: first.uid, offset } }
}

function limits(args: Generation, remaining: number, prior: number, next: number) {
  const cap = (v: Generation['before']) =>
    v === 'full' ? remaining : Math.min(v, remaining)
  const left = cap(args.before)
  const right = cap(args.after)
  const after = Math.min(right,
    Math.max(Math.floor(remaining / 4), remaining - Math.min(prior, left)))
  const before = Math.min(left, remaining - Math.min(after, next))
  return { before, after: Math.min(right, remaining - Math.min(before, prior)) }
}

// A new instruction changes the available space, but an existing anchor can still fit.
async function contextFingerprint(
  plan: WritingPlan,
  args: Generation,
  capacity: Capacity,
) {
  const identify = (p: Source) => [p.id, p.revision]
  return sha256(JSON.stringify([
    args.documentId,
    plan.parent,
    args.modelId,
    args.before,
    args.after,
    capacity.window,
    capacity.output,
    plan.references.map(identify),
    plan.chapters.map(identify),
  ]))
}

export async function assembleWindow(
  read: ChunkReader,
  plan: WritingPlan,
  args: Generation,
  capacity: Capacity,
) {
  const { budget } = capacity
  const cap = (v: Generation['before']) => v === 'full' ? budget : Math.min(v, budget)
  const prior = await surrounding(read, plan.page, cap(args.before), true, plan.start,
    args.from)
  const next = await surrounding(read, plan.page, cap(args.after), false, plan.end,
    args.to)
  const spare = budget - Math.min(prior.tokens, cap(args.before))
    - Math.min(next.tokens, cap(args.after))
  const references = await pages(read, plan.references,
    Math.max(Math.floor(budget / 4), spare), false)
  const room = budget - references.tokens
  const limit = limits(args, room, prior.tokens, next.tokens)
  const after = await fit(next, limit.after, false)
  const fingerprint = await contextFingerprint(plan, args, capacity)
  const old = args.anchor
  const main = await rollover(prior, limit.before, fingerprint, old)
  const before = main.value
  const available = main.anchor ? 0 : limit.before - before.tokens
  const chapters = await pages(read, plan.chapters, available, true)
  const history = await rollover(chapters, available, fingerprint, old)
  const anchor = main.anchor ?? history.anchor
  const sources = [...plan.references, ...plan.chapters].filter(p =>
    [references, history.value].some(group =>
      group.lines.some(l => l.uid.startsWith(p.id + '/'))
    )
  )
  return {
    references,
    before,
    after,
    chapters: history.value,
    anchor,
    sources: sources.map(p => p.id),
    headroom: anchor
      ? Math.max(0, limit.before - before.tokens - history.value.tokens)
      : undefined,
    truncated: references.more || before.more || after.more || chapters.more,
  }
}
