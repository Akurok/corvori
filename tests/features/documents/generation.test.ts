import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { generate } from '@cv/convex/model/documents/generate'
import { overlapText } from '@cv/convex/model/documents/writingPrompt'
import type { Generation } from '@cv/convex/validators/documents'
import { reconcileOverlap } from '@cv/core/document-writing'
import { paragraph } from '@cv/core/documents'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'

const documentId = 'chapter' as Id<'documents'>
const point = { uid: 'active', offset: 13 }
const args: Generation = {
  documentId,
  operation: 'continue',
  from: point,
  to: point,
  key: 'test',
  revision: 1,
  modelId: 'test-model',
  selection: '',
  prompt: '',
  before: 'full',
  after: 'full',
}
const credentials = {
  providerId: OPENAI_COMPATIBLE_PROVIDER_KEY,
  apiKey: 'fixture',
  baseURL: 'https://test.example/v1/chat/completions',
  model: {
    id: args.modelId,
    contextWindow: 16384,
    outputTokens: 9000,
    inference: { temperature: 0.65, frequencyPenalty: 0.2 },
  },
}

function response(parts: string[], finish = 'stop') {
  const events = parts.map((content, i) => ({
    id: 'test',
    choices: [{
      index: 0,
      delta: { content },
      finish_reason: i === parts.length - 1 ? finish : null,
    }],
  }))
  const usage = {
    prompt_tokens: 120,
    completion_tokens: 12,
    total_tokens: 132,
    prompt_tokens_details: { cached_tokens: 100 },
  }
  const body = [...events, { id: 'test', choices: [], usage }]
    .map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n'
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

async function simulate(responses: Response[], input = args, connection = credentials) {
  const requests: Record<string, unknown>[] = []
  const partials: string[] = []
  const blocks = [
    paragraph('Early chapter', 'first'),
    paragraph('Alice Liddel at home', 'active'),
  ]
  const context = {
    auth: { getUserIdentity: async () => ({ subject: 'writer' }) },
    runQuery: async (ref: Parameters<typeof getFunctionName>[0]) => {
      switch (getFunctionName(ref)) {
        case 'documents:_writingContext':
          return {
            userId: 'writer',
            credentials: connection,
            instructions: 'Use past tense.',
          }
        case 'documents:_writingPlan':
          return {
            start: 0,
            end: 0,
            references: [],
            chapters: [],
            unavailable: false,
            page: { id: documentId, revision: 1, chunks: ['gen-test-1'] },
          }
        case 'documents:_writingChunk':
          return { body: JSON.stringify(blocks), more: false }
        case 'documents:_checkSources':
          return null
        default:
          throw new Error('Unexpected query')
      }
    },
    runMutation: async (_ref: unknown, args: { text: string }) =>
      partials.push(args.text),
  } as unknown as ActionCtx
  const fetch = globalThis.fetch
  try {
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return responses.shift()!
    }) as typeof fetch
    const result = await generate(context, input)
    return { result, requests, partials }
  } finally {
    globalThis.fetch = fetch
  }
}

test('reconciles at every stream boundary without normalizing Unicode or spacing', async () => {
  for (const [prefix, addition] of [
    ['Alice Lid', 'del was curious'],
    ['Alice Liddel', ' was curious'],
    ['Alice', "'s adventure"],
    ['你好', '，世界'],
    ['e\u0301🦋', '!'],
    ['Alice  ', 'wondered'],
    ['sun', 'light'],
  ]) {
    for (let i = 0; i < prefix.length; i++) {
      expect(reconcileOverlap(prefix.slice(0, i), prefix)).toEqual({
        text: '',
        mismatch: false,
      })
    }
    expect(reconcileOverlap(prefix + addition, prefix, true).text).toBe(addition)
  }
  expect(await overlapText('previous\n')).toBe('')
  expect(await overlapText('previous\nAlice Lid')).toBe('Alice Lid')
})

test('streams only new text and forwards configured sampling and output above half the window', async () => {
  const { result, partials, requests } = await simulate([
    response(['Ali', 'ce Liddel', ' was', ' curious']),
  ])
  expect(partials[0]).toBe(' was')
  expect(result.text).toBe(' was curious')
  expect(result.report.cache?.readTokens).toBe(100)
  expect(requests[0]).toMatchObject({
    temperature: 0.65,
    frequency_penalty: 0.2,
    max_tokens: 9000,
    stream: true,
  })
  const prompt = JSON.stringify(requests[0].messages)
  expect(prompt).toContain(' at home')
  expect(prompt.indexOf('Early chapter')).toBeLessThan(prompt.indexOf('Alice Liddel'))
})

test('Insert and Reword share the manuscript prefix and never request an echo', async () => {
  const inserted = await simulate([response([' stayed'])], {
    ...args,
    operation: 'insert',
    prompt: 'Add a verb',
  })
  const rewritten = await simulate([response([' indoors'])], {
    ...args,
    operation: 'reword',
    selection: ' at home',
    to: { ...point, offset: 21 },
    prompt: 'Shorten this',
  })
  const prefix = (request: Record<string, unknown>) =>
    (request.messages as unknown[]).slice(0, -1)
  expect(prefix(inserted.requests[0])).toEqual(prefix(rewritten.requests[0]))
  expect(inserted.result.text).toBe(' stayed')
  for (const { requests } of [inserted, rewritten]) {
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0].messages)).not.toContain(
      'copying this exact prefix',
    )
  }
})

test('a mismatch retries once without echo, reports both requests and flags repetition', async () => {
  const { result, requests, partials } = await simulate([
    response(['Bad prefix']),
    response(['Alice Liddel smiled.']),
  ])
  expect(requests).toHaveLength(2)
  expect(partials).not.toContain('Bad prefix')
  expect(result.correction).toBe(true)
  expect(result.report).toMatchObject({ attempts: 2, inputTokens: 240, outputTokens: 24 })
  expect(JSON.stringify(requests[1].messages)).not.toContain('copying this exact prefix')
})

test('turns overlap off for excluded context and leaves an unset limit to the provider', async () => {
  const connection = structuredClone(credentials)
  Reflect.deleteProperty(connection.model, 'outputTokens')
  const { requests, result } = await simulate([response([' incomplete'], 'length')], {
    ...args,
    before: 0,
  }, connection)
  expect(requests[0].max_tokens).toBeUndefined()
  expect(JSON.stringify(requests[0].messages)).not.toContain('Alice')
  expect(result.truncated).toBe(true)
  expect(result.text).toBe(' incomplete')
})

test('fails closed on a truncated rewrite and incompatible configured output', async () => {
  await expect(
    simulate([response(['Incomplete'], 'length')], {
      ...args,
      operation: 'reword',
      selection: 'A',
    }),
  ).rejects.toThrow('output limit')
  await expect(
    simulate([], args, {
      ...credentials,
      model: { ...credentials.model, outputTokens: 16384 },
    }),
  ).rejects.toThrow('exceed')
})
