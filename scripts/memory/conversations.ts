type Bank = Record<string, string>
type Probe = [query: string, answer: string, ...alternatives: string[]]

type Chat = (string | Probe)[]

type Dataset = {
  user: Bank & { profile: string }
  other: Bank
  overview: string[]
  specific: Probe[]
  implicit: Probe[]
  multilingual: Probe[]
  overlap: string[]
  missing: string[]
  // A plain string is a turn that needs no new memory.
  chats: Chat[]
}

export type Turn = { group: string; query: string; relevant: string[] }
export type Conversation = { bank: Bank; turns: Turn[] }

export function oneTurn(
  bank: Bank,
  group: string,
  query: string,
  relevant: string[] = [],
) {
  return { bank, turns: [{ group, query, relevant }] }
}

function without(bank: Bank, ids: string[]) {
  return Object.fromEntries(Object.entries(bank).filter(([id]) => !ids.includes(id)))
}

function chatTurn(input: string | Probe): Turn {
  if (typeof input === 'string') return { group: 'chat', query: input, relevant: [] }
  const [query, ...relevant] = input
  return { group: 'chat', query, relevant }
}

/** Pair a question with the same bank after removing every acceptable answer. */
function withAndWithout(bank: Bank, group: string, query: string, ids: string[]) {
  return [
    oneTurn(bank, group, query, ids),
    oneTurn(without(bank, ids), 'absent', query),
  ]
}

export function conversations(data: Dataset): Conversation[] {
  const bank = { ...data.user, ...data.other }
  const alone = { profile: data.user.profile }
  const result: Conversation[] = []
  for (const query of data.overview) {
    result.push(oneTurn(alone, 'single', query, ['profile']))
    result.push(oneTurn(bank, 'overview', query, Object.keys(data.user)))
    result.push(oneTurn(data.other, 'no profile', query))
  }
  for (const group of ['specific', 'multilingual'] as const) {
    for (const [query, ...ids] of data[group]) {
      result.push(...withAndWithout(bank, group, query, ids))
    }
  }
  for (const [query, ...ids] of data.implicit) {
    result.push(oneTurn(bank, 'implicit', query, ids))
  }
  for (const group of ['overlap', 'missing'] as const) {
    for (const query of data[group]) result.push(oneTurn(bank, group, query))
  }
  for (const chat of data.chats) result.push({ bank, turns: chat.map(chatTurn) })
  return result
}

type Scenario = {
  note: string
  direct: string
  recallLead: string
  editLead: string
  preamble: string
  trailing: string
  quoted: string
  other: string
  withdrawn: string
}

/** Test the same fact with context on either side and with misleading cues. */
export function contextCases(
  facts: Record<string, Scenario>,
  chats: Chat[],
  distractors: Bank = {},
): Conversation[] {
  const entries = Object.entries(facts)
  const bank = { ...distractors }
  for (const [id, scenario] of entries) bank[id] = scenario.note
  const cases: Conversation[] = []
  for (const [id, scenario] of entries) {
    const recall = scenario.recallLead + ' ' + scenario.direct
    const edit = scenario.editLead + ' ' + scenario.direct
    // A broad preamble can invite other personal notes, so only pair specific requests.
    cases.push(
      oneTurn(bank, 'direct', scenario.direct, [id]),
      oneTurn(bank, 'preamble', scenario.preamble, [id]),
      ...withAndWithout(bank, 'trailing', scenario.trailing, [id]),
      ...withAndWithout(bank, 'long request', recall, [id]),
      oneTurn(bank, 'text task', edit),
    )
    for (const group of ['quoted', 'other', 'withdrawn'] as const) {
      cases.push(oneTurn(bank, group, scenario[group]))
    }
  }
  for (const chat of chats) cases.push({ bank, turns: chat.map(chatTurn) })
  return cases
}
