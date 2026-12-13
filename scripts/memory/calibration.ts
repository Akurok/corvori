import { memoryModels, type ModelId } from '@cv/core/memory-model'
import { type Counts, type Encode, evaluate, type Ranked, type Settings } from './autoRecall'
import { contextDevelopment } from './contextDevelopment'
import { contextEvaluation } from './contextEvaluation'
import type { Conversation } from './conversations'
import { development } from './development'
import { evaluation } from './evaluation'
import { questionTrials } from './questionRetry'

type Limits = Omit<Counts, 'positives' | 'negatives' | 'chats'>
type Check = (settings: Settings) => boolean

// Regression limits measured with the pinned profiles on the evaluation bank.
const reference: Record<ModelId, Limits> = {
  harrier: {
    hits: 47,
    noisyAnswers: 3,
    falseRecalls: 44,
    unwantedNotes: 48,
    noisyChats: 2,
  },
  granite: {
    hits: 43,
    noisyAnswers: 11,
    falseRecalls: 34,
    unwantedNotes: 53,
    noisyChats: 1,
  },
}

// Protect the original and context cases separately so one cannot mask drift in the other.
const contextReference: Record<ModelId, Limits> = {
  harrier: {
    hits: 50,
    noisyAnswers: 0,
    falseRecalls: 59,
    unwantedNotes: 60,
    noisyChats: 2,
  },
  granite: {
    hits: 47,
    noisyAnswers: 5,
    falseRecalls: 55,
    unwantedNotes: 68,
    noisyChats: 2,
  },
}

function meetsBaseline(c: Counts, limits: Limits) {
  return c.hits >= limits.hits && c.noisyAnswers <= limits.noisyAnswers
    && c.falseRecalls <= limits.falseRecalls && c.noisyChats <= limits.noisyChats
    && c.unwantedNotes <= limits.unwantedNotes
}

/** Search the development set only. Prefer the pinned settings on exact ties. */
export function sweep(train: Ranked, pinned: Settings, passes: Check) {
  const baseline = evaluate(train, pinned).total
  let best = baseline
  let settings = pinned
  const floors = new Set([
    pinned.floor,
    ...Array.from({ length: 201 }, (_, i) => i / 200),
  ])
  for (const floor of floors) {
    for (let i = 0; i <= 20; i++) {
      const candidate = { floor, spread: i / 100 }
      if (!passes(candidate)) continue
      const result = evaluate(train, candidate).total
      if (!meetsBaseline(result, baseline)) continue
      if (result.hits < best.hits) continue
      const lessNoise = result.unwantedNotes < best.unwantedNotes
      if (result.hits === best.hits && !lessNoise) continue
      settings = candidate
      best = result
    }
  }
  return settings
}

function summary(c: Counts) {
  return {
    hits: c.positives ? c.hits + '/' + c.positives : '-',
    noisyAnswers: c.noisyAnswers,
    falseRecalls: c.negatives ? c.falseRecalls + '/' + c.negatives : '-',
    unwantedNotes: c.unwantedNotes,
  }
}

function report(name: string, ranked: Ranked, settings: Settings) {
  const { groups, total } = evaluate(ranked, settings, process.argv.includes('--details'))
  console.log(name, {
    ...summary(total),
    noisyChats: total.noisyChats + '/' + total.chats,
  })
  console.table(
    Object.fromEntries(Array.from(groups, ([group, c]) => [group, summary(c)])),
  )
  return total
}

function compare(name: string, ranked: Ranked, settings: Settings) {
  const { floor, spread } = settings
  const { groups, total } = evaluate(ranked, settings)
  const chats = groups.get('chat')!
  console.log(name, {
    floor: Number(floor.toFixed(5)),
    spread,
    ...summary(total),
    singleHits: groups.get('single')!.hits,
    overviewHits: groups.get('overview')!.hits,
    chatFalseRecalls: chats.falseRecalls,
    noisyChats: total.noisyChats,
  })
}

function trialSummary(total: Counts, extraSearches: number) {
  return { ...summary(total), noisyChats: total.noisyChats, extraSearches }
}

async function measure(
  name: string,
  cases: Conversation[],
  encode: Encode,
  pinned: Settings,
  limits?: Limits,
) {
  const { full, retry, agreed } = await questionTrials(cases, encode, pinned)
  const total = report(name, full, pinned)
  if (limits && !meetsBaseline(total, limits)) {
    console.error(name + ' regressed against the evaluation baseline', limits)
    process.exitCode = 1
  }

  const results = (trial: typeof retry) =>
    trialSummary(evaluate(trial.ranked, pinned).total, trial.extraSearches)
  console.table({
    'Whole message': trialSummary(total, 0),
    'Retry last question': results(retry),
    'Require final question and agreement': results(agreed),
  })
  return { ranked: full, total }
}

export async function calibrate(model: ModelId, encode: Encode, passes: Check) {
  const pinned = memoryModels[model]
  const run = (name: string, cases: Conversation[], limits?: Limits) =>
    measure(model + ' ' + name, cases, encode, pinned, limits)
  const train = await run('development', development)
  const context = await run('context development', contextDevelopment)
  const combined = [...train.ranked, ...context.ranked]
  const candidate = sweep(combined, pinned, settings =>
    passes(settings)
    && [train, context].every(({ ranked, total }) =>
      meetsBaseline(evaluate(ranked, settings).total, total)
    ))
  compare('Combined development candidate', combined, candidate)

  // Keep the original single-note comparison on the original bank.
  const singles = train.ranked.flat().filter(t => t.group === 'single')
  const floor = Math.min(pinned.floor, ...singles.map(t => t.hits[0]._score))
  const permissive = { floor, spread: pinned.spread }
  compare('Development with lower floor', train.ranked, permissive)

  const test = await run('evaluation', evaluation, reference[model])
  const extra = await run(
    'context evaluation',
    contextEvaluation,
    contextReference[model],
  )
  compare('Combined evaluation candidate', [...test.ranked, ...extra.ranked], candidate)
  compare('Evaluation with lower floor', test.ranked, permissive)
}
