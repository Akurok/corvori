import { recallExcerpts, semanticMatches } from '@cv/convex/model/memory/ranking'
import type { MemoryExcerpt } from '@cv/convex/validators/memories'
import type { Conversation, Turn } from './conversations'

export type Encode = (kind: 'query' | 'passage', text: string) => Promise<number[]>
type Hit = MemoryExcerpt & { _score: number }
export type RankedTurn = Turn & { hits: Hit[] }
export type Ranked = RankedTurn[][]
export type Settings = { floor: number; spread: number }

/** Embed each distinct input once. Prompts can differ between the two roles. */
function cached(encode: Encode) {
  const cache = new Map<string, Promise<number[]>>()
  return (kind: 'query' | 'passage', text: string) => {
    const key = kind + ':' + text
    const vector = cache.get(key) ?? encode(kind, text)
    cache.set(key, vector)
    return vector
  }
}

/** Rank a single query with the same ten-candidate limit as automatic recall. */
export function createRanker(encode: Encode) {
  const vector = cached(encode)
  return async (bank: Conversation['bank'], prompt: string) => {
    const query = await vector('query', prompt)
    const hits: Hit[] = []
    for (const [key, text] of Object.entries(bank)) {
      const id = key as MemoryExcerpt['id']
      const note = await vector('passage', text)
      const cosine = note.reduce((sum, n, i) => sum + n * query[i], 0)
      hits.push({ id, text, revision: 1, _score: cosine })
    }
    hits.sort((a, b) => b._score - a._score)
    return hits.slice(0, 10)
  }
}

export async function rank(conversations: Conversation[], encode: Encode) {
  const hitsFor = createRanker(encode)
  const ranked: Ranked = []
  for (const { bank, turns } of conversations) {
    const chat: RankedTurn[] = []
    for (const turn of turns) {
      chat.push({ ...turn, hits: await hitsFor(bank, turn.query) })
    }
    ranked.push(chat)
  }
  return ranked
}

function counts() {
  return {
    hits: 0,
    positives: 0,
    noisyAnswers: 0,
    falseRecalls: 0,
    negatives: 0,
    unwantedNotes: 0,
    noisyChats: 0,
    chats: 0,
  }
}

export type Counts = ReturnType<typeof counts>

function record(bucket: Counts, positive: boolean, hit: boolean, wrong: number) {
  if (positive) {
    bucket.positives++
    if (hit) bucket.hits++
    if (wrong) bucket.noisyAnswers++
  } else {
    bucket.negatives++
    if (wrong) bucket.falseRecalls++
  }
  bucket.unwantedNotes += wrong
}

type OnTurn = (turn: RankedTurn, ids: string[]) => void

/** Use the live ranking and excerpt limits, assuming the full chat stays in context. */
function replay(chat: RankedTurn[], settings: Settings, onTurn: OnTurn) {
  const seen = new Set<string>()
  for (const turn of chat) {
    const matches = semanticMatches(turn.hits, settings).slice(0, 5)
    const fresh = matches.filter(hit => !seen.has(hit.id))
    const ids = recallExcerpts(fresh).map(hit => hit.id)
    for (const id of ids) seen.add(id)
    onTurn(turn, ids)
  }
}

function describeError(turn: RankedTurn, ids: string[]) {
  const { group, query, hits, relevant } = turn
  const top = hits.slice(0, 3).map(h => h.id + ' ' + h._score.toFixed(4))
  console.log({ group, query, relevant, ids, top })
}

export function evaluate(ranked: Ranked, settings: Settings, details = false) {
  const total = counts()
  const groups = new Map<string, Counts>()
  for (const chat of ranked) {
    const before = total.unwantedNotes
    replay(chat, settings, (turn, ids) => {
      const { group, relevant } = turn
      const positive = relevant.length > 0
      const wrong = ids.filter(id => !relevant.includes(id)).length
      const hit = wrong < ids.length
      const bucket = groups.get(group) ?? counts()
      groups.set(group, bucket)
      record(bucket, positive, hit, wrong)
      record(total, positive, hit, wrong)
      if (details && (wrong || (positive && !hit))) {
        describeError(turn, ids)
      }
    })
    if (chat.length > 1) {
      total.chats++
      if (total.unwantedNotes > before) total.noisyChats++
    }
  }
  return { total, groups }
}
