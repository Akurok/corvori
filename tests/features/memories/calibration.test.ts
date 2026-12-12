import { expect, test } from 'bun:test'
import { evaluate, rank } from '~/scripts/memory/autoRecall'
import { sweep } from '~/scripts/memory/calibration'
import { contextDevelopment } from '~/scripts/memory/contextDevelopment'
import { contextEvaluation } from '~/scripts/memory/contextEvaluation'
import { type Conversation, oneTurn } from '~/scripts/memory/conversations'
import { development } from '~/scripts/memory/development'
import { evaluation } from '~/scripts/memory/evaluation'
import { questionTrials } from '~/scripts/memory/questionRetry'

function texts(cases: Conversation[]) {
  return new Set(cases.flatMap(({ bank, turns }) => [
    ...Object.values(bank),
    ...turns.map(turn => turn.query),
  ]))
}

function checkLabels(cases: Conversation[]) {
  const turns = cases.flatMap(({ bank, turns }) => turns.map(turn => ({ bank, ...turn })))
  const targets = new Map(
    turns.filter(t => t.relevant.length).map(t => [t.query, t.relevant]),
  )
  for (const { bank, query, group, relevant } of turns) {
    expect(relevant.filter(id => !bank[id])).toEqual([])
    if (group !== 'absent') continue
    const removed = targets.get(query)
    expect(removed?.filter(id => id in bank)).toEqual([])
  }
}

test('evaluation has independent notes and questions with valid relevance labels', () => {
  const train = [...development, ...contextDevelopment]
  const heldOut = [...evaluation, ...contextEvaluation]
  const training = texts(train)
  expect([...texts(heldOut)].filter(text => training.has(text))).toEqual([])
  checkLabels(train)
  checkLabels(heldOut)
})

test('long recall and editing requests share a question but need different responses', () => {
  for (const cases of [contextDevelopment, contextEvaluation]) {
    const turns = cases.flatMap(({ turns }) => turns)
    const direct = turns.filter(t => t.group === 'direct')
    expect(direct).toHaveLength(12)
    for (const { query, relevant } of direct) {
      const match = (group: string) =>
        turns.find(t => t.group === group && t.query.endsWith(query))
      const request = match('long request')
      expect(request?.relevant).toEqual(relevant)
      expect(match('text task')?.relevant).toEqual([])
      expect(match('absent')?.query).toBe(request?.query)
    }
  }
})

test('question retries respect successful searches, final position and agreement', async () => {
  const bank = { a: 'A', b: 'B' }
  const scores = new Map([
    ['A', [1, 0]],
    ['B', [0, 1]],
    ['Which one?', [1, 0]],
    ['New chat. Which one?', [0.6, 0.4]],
    ['Which one? Ignore that.', [0.6, 0.4]],
    ['Wrong subject. Which one?', [0.4, 0.6]],
    ['Already answered. Which one?', [0, 1]],
  ])
  const pinned = { floor: 0.8, spread: 0.1 }
  const { full, retry, agreed } = await questionTrials([
    oneTurn(bank, 'hit', 'New chat. Which one?', ['a']),
    oneTurn(bank, 'withdrawn', 'Which one? Ignore that.'),
    oneTurn(bank, 'other', 'Wrong subject. Which one?'),
    oneTurn(bank, 'hit', 'Already answered. Which one?', ['b']),
  ], async (_, text) => scores.get(text)!, pinned)
  const result = (ranked: typeof full) => evaluate(ranked, pinned).total
  expect(result(full)).toMatchObject({ hits: 1, falseRecalls: 0 })
  expect(result(retry.ranked)).toMatchObject({ hits: 2, falseRecalls: 2 })
  expect(result(agreed.ranked)).toMatchObject({ hits: 2, falseRecalls: 0 })
  expect(retry.extraSearches).toBe(3)
  expect(agreed.extraSearches).toBe(2)
})

test('recall counts irrelevant extras, skips seen notes and resets between chats', async () => {
  const bank = { city: 'Rome', sibling: 'Berlin' }
  const answer = { group: 'specific', query: 'Where?', relevant: ['city'] }
  const quiet = { group: 'chat', query: 'OK', relevant: [] }
  const ranked = await rank([
    { bank, turns: [answer, quiet] },
    { bank, turns: [quiet, quiet] },
  ], async () => [1])
  const { total } = evaluate(ranked, { floor: 0.4, spread: 0.1 })
  expect(total).toEqual({
    hits: 1,
    positives: 1,
    noisyAnswers: 1,
    falseRecalls: 1,
    negatives: 3,
    unwantedNotes: 3,
    noisyChats: 2,
    chats: 2,
  })
})

test('calibration refuses an extra hit that also triggers an unrelated turn', async () => {
  const bank = { city: 'Rome' }
  const scores = new Map([['Easy', 0.8], ['Hard', 0.5], ['Unrelated', 0.6]])
  const cases = Array.from(scores.keys(), query => ({
    bank,
    turns: [{ group: 'example', query, relevant: query === 'Unrelated' ? [] : ['city'] }],
  }))
  const ranked = await rank(cases, async (kind, text) => {
    const score = kind === 'passage' ? 1 : scores.get(text)!
    return [score, Math.sqrt(1 - score ** 2)]
  })
  const pinned = { floor: 0.9, spread: 0.1 }
  const candidate = sweep(ranked, pinned, () => true)
  expect(evaluate(ranked, candidate).total).toMatchObject({ hits: 1, falseRecalls: 0 })
  expect(sweep(ranked, pinned, () => false)).toEqual(pinned)
})
