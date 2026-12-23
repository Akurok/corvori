import { semanticMatches } from '@cv/convex/model/memory/ranking'
import { createRanker, type Encode, type Ranked, type RankedTurn, type Settings } from './autoRecall'
import type { Conversation } from './conversations'

const sentences = new Intl.Segmenter('und', { granularity: 'sentence' })

/** Consider at most one extra search, even if a message asks several questions. */
function lastQuestion(text: string) {
  const parts = Array.from(sentences.segment(text), s => s.segment.trim())
  if (parts.length < 2) return
  for (let i = parts.length - 1; i >= 0; i--) {
    if (/[?？؟]$/u.test(parts[i])) {
      return { text: parts[i], final: i === parts.length - 1 }
    }
  }
}

type Trial = { full: RankedTurn; retry?: RankedTurn; agreed?: RankedTurn }

/** Offline only. Both variants leave a successful whole-message search intact. */
export async function questionTrials(
  cases: Conversation[],
  encode: Encode,
  settings: Settings,
) {
  const search = createRanker(encode)
  const chats: Trial[][] = []
  for (const { bank, turns } of cases) {
    const chat: Trial[] = []
    for (const turn of turns) {
      const hits = await search(bank, turn.query)
      const trial: Trial = { full: { ...turn, hits } }
      chat.push(trial)
      if (semanticMatches(hits, settings).length) continue
      const question = lastQuestion(turn.query)
      if (!question) continue

      const retry = await search(bank, question.text)
      trial.retry = { ...turn, hits: retry }
      if (!question.final) continue
      const same = retry.length > 0 && retry[0].id === hits[0]?.id
      trial.agreed = { ...turn, hits: same ? retry.slice(0, 1) : hits }
    }
    chats.push(chat)
  }
  return variants(chats)
}

function variants(chats: Trial[][]) {
  const full = chats.map(chat => chat.map(t => t.full))
  function variant(key: 'retry' | 'agreed') {
    let extraSearches = 0
    const ranked: Ranked = chats.map(chat => chat.map(turn => {
      if (turn[key]) extraSearches++
      return turn[key] ?? turn.full
    }))
    return { ranked, extraSearches }
  }
  return { full, retry: variant('retry'), agreed: variant('agreed') }
}
