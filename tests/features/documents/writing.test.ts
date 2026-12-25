import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { write } from '@cv/convex/model/documents/writing'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { captureStreamRequests } from '~/tests/helpers/provider-middleware'

test('streams a selection rewrite to the invoking writer without switching to continuation', async () => {
  const requests: { url: string; body: Record<string, unknown> }[] = []
  const partials: unknown[] = []
  const documentId = 'chapter' as Id<'documents'>
  const modelId = 'test-model'
  const ctx = {
    auth: { getUserIdentity: async () => ({ subject: 'writer' }) },
    runQuery: async () => ({
      userId: 'writer',
      instructions: 'Keep the original voice.',
      credentials: {
        providerId: OPENAI_COMPATIBLE_PROVIDER_KEY,
        apiKey: 'fixture',
        baseURL: 'https://test.example/v1/chat/completions',
        model: { id: modelId, contextWindow: 16384, outputTokens: 512 },
      },
    }),
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      partials.push([getFunctionName(ref), args])
    },
  } as unknown as ActionCtx
  const fetch = globalThis.fetch
  try {
    globalThis.fetch = captureStreamRequests(requests)
    const result = await write(ctx, {
      documentId,
      modelId,
      streamKey: 'attempt',
      selection: 'I got it.',
      prompt: 'Shorten this.',
      before: '',
      after: '',
    })
    expect(result).toBe('Received')
    expect(requests[0].body.stream).toBe(true)
    expect(JSON.stringify(requests[0].body.messages)).toContain('Rewrite only')
    expect(partials).toEqual([[
      'documents:_partial',
      { documentId, userId: 'writer', key: 'attempt', text: result },
    ]])
  } finally {
    globalThis.fetch = fetch
  }
})
