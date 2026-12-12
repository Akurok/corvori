import type { Id } from '@cv/convex/_generated/dataModel'
import { recallExcerpts, semanticMatches } from '@cv/convex/model/memory/ranking'
import { memoryModels, type ModelId, modelIds } from '@cv/core/memory-model'
import { forgetInstall, installStatus } from '@cv/sidecar/embeddingInstall'
import { embed, release } from '@cv/sidecar/embeddings'
import { setTimeout as sleep } from 'node:timers/promises'
import { type Encode, rank, type RankedTurn, type Settings } from './autoRecall'
import { calibrate } from './calibration'
import { allergies, bikes, birthdays, books, languages, music, pets, residence } from './cases'
import { type Conversation, oneTurn } from './conversations'

function inference(model: ModelId, kind: 'query' | 'passage', text: string) {
  return embed({
    model,
    revision: memoryModels[model].revision,
    kind,
    text,
    background: kind === 'passage',
  })
}

function examples(rows: string[][]) {
  const cases: Conversation[] = []
  for (const [i, row] of rows.entries()) {
    const pairs = i ? [[row, row], [row, rows[0]], [rows[0], row]] : [[row, row]]
    for (const [q, p] of pairs) {
      const bank = {
        answer: p[0],
        distractor: p[2],
        commute: 'I take the train to work on Tuesdays.',
        colour: 'My favourite colour is blue.',
      }
      cases.push(oneTurn(bank, languages[i], q[1], ['answer']))
      cases.push(oneTurn(bank, languages[i], q[3]))
    }
  }
  return cases
}

function score(cases: RankedTurn[], settings: Settings) {
  let recall = 0, precision = 0, unrelated = 0
  for (const { relevant, hits } of cases) {
    const found = semanticMatches(hits, settings).slice(0, 3)
    if (!relevant.length && found.length) unrelated++
    if (found.some(hit => relevant.includes(hit.id))) {
      recall++
      precision += 1 / found.length
    }
  }
  return { recall, precision, unrelated }
}

function tune(cases: RankedTurn[]) {
  const positives = cases.filter(c => c.relevant.length).map(c =>
    c.hits.find(h => c.relevant.includes(h.id))!._score
  )
  const negatives = cases.filter(c => !c.relevant.length).map(c => c.hits[0]._score)
  // Center the cutoff between the weakest correct hit and the strongest unrelated hit.
  const negative = Math.max(...negatives)
  const positive = Math.min(...positives)
  if (positive <= negative) throw new Error('No common threshold separates these cases')
  const floor = Math.round((positive + negative) * 5000) / 10000
  let best = { floor, spread: 0, recall: 0, precision: 0 }
  for (let n = 1; n <= 100; n++) {
    const settings = { floor, spread: n / 100 }
    const metrics = score(cases, settings)
    if (metrics.unrelated || metrics.recall < best.recall) continue
    if (metrics.recall === best.recall && metrics.precision <= best.precision) continue
    best = { ...settings, ...metrics }
  }
  return best
}

async function prepare(model: ModelId) {
  const id = crypto.randomUUID()
  const request = {
    id,
    model,
    download: process.argv.includes('--download'),
    revision: memoryModels[model].revision,
  }
  try {
    for (;;) {
      const status = installStatus(request)
      if (status.error) throw new Error(status.error)
      if (status.ready) return
      await sleep(500)
    }
  } finally {
    forgetInstall(id)
  }
}

const rss = () => Math.round(process.memoryUsage.rss() / 1e6)
async function measure(model: ModelId) {
  const other = model === 'harrier' ? 'granite' : 'harrier'
  const query = () => inference(model, 'query', residence[0][1])
  const start = performance.now()
  await query()
  const warm = performance.now()
  await query()
  console.log(model, { cold: warm - start, warm: performance.now() - warm, rss: rss() })
  await inference(other, 'passage', allergies[0][0])
  const rebuild = performance.now()
  const indexing = Array.from({ length: 12 },
    (_, i) => inference(other, 'passage', allergies[i % 6][0]))
  await query()
  const during = performance.now() - rebuild
  await Promise.all(indexing)
  console.log({
    rebuilding: other,
    during,
    perSecond: 12000 / (performance.now() - rebuild),
    both: rss(),
  })
  await release(other)
  console.log({ released: rss() })
}

async function longCase(model: ModelId) {
  const fact = allergies[0][0]
  const text = 'My notes on shopping and recipes. '.repeat(116) + fact
  const passage = await inference(model, 'passage', text)
  const query = await inference(model, 'query', allergies[0][1])
  const cosine = passage.reduce((sum, n, i) => sum + n * query[i], 0)
  const long = { id: 'long' as Id<'agentMemories'>, text, revision: 1 }
  const [excerpt] = recallExcerpts([long])
  const multiple = recallExcerpts([long, {
    ...long,
    id: 'second' as Id<'agentMemories'>,
    text: 'I live in Rome.',
  }])
  if (cosine < memoryModels[model].floor) process.exitCode = 1
  console.log({ includedFromTwo: multiple.length })
  console.log({
    length: text.length,
    cosine,
    retrieved: cosine >= memoryModels[model].floor,
    delivered: excerpt.text.includes(fact),
  })
}

for (const model of modelIds) {
  await prepare(model)
}

for (const model of modelIds) {
  await measure(model)
  const encode: Encode = (kind, text) => inference(model, kind, text)
  const topics = [residence, allergies, pets, music, birthdays]
  const training = (await rank(topics.flatMap(examples), encode)).flat()
  const fitted = tune(training)
  console.log('calibration', fitted)
  const check = score(training, memoryModels[model])
  if (check.unrelated || check.recall !== training.length / 2) process.exitCode = 1
  const profile = memoryModels[model]
  if (fitted.floor !== profile.floor || fitted.spread !== profile.spread) {
    console.error('Calibration differs from pinned profile')
    process.exitCode = 1
  }
  const test = (await rank([books, bikes].flatMap(examples), encode)).flat()
  for (const lang of languages) {
    const cases = test.filter(c => c.group === lang)
    const { recall, precision, unrelated } = score(cases, profile)
    const total = cases.filter(c => c.relevant.length).length
    console.log(lang, {
      recall: recall / total,
      precision: precision / total,
      unrelated,
      total,
    })
    if (recall !== total || unrelated) process.exitCode = 1
  }
  await calibrate(model, encode, settings => {
    const metrics = score(training, settings)
    return !metrics.unrelated && metrics.recall === check.recall
      && metrics.precision >= check.precision
  })
  await longCase(model)
  console.log({ peakKB: process.resourceUsage().maxRSS })
  await release(model)
}
