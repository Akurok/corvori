import { reserveRetryStream } from '@cv/convex/model/chat/reserve'
import { EmptyProviderResponseError, getAutoCompactRetryDelay, getProviderRateLimitRetryDelay, getProviderRetryDelay, getRateLimitRetryDelay, getTransientRetryDelay, isProviderRequestSizeError, mediaRetryReason } from '@cv/convex/model/stream/retry'
import { describe, expect, test } from 'bun:test'

describe('getRateLimitRetryDelay', () => {
  test('detects a structured 429 and honors retry-after-ms', () => {
    const error = {
      statusCode: 429,
      responseHeaders: { 'retry-after-ms': '2500' },
    }

    expect(getRateLimitRetryDelay(error, 1)).toBe(2500)
  })

  test('finds a rate limit in wrapped retry errors', () => {
    const error = {
      errors: [{ statusCode: 429, responseHeaders: { 'retry-after': '3' } }],
    }

    expect(getRateLimitRetryDelay(error, 2)).toBe(3000)
  })

  test('detects upstream rate limits hidden in response bodies', () => {
    const error = Object.assign(new Error('Provider request failed'), {
      statusCode: 400,
      responseBody: JSON.stringify({
        error: {
          message:
            'Model is temporarily rate-limited upstream. Please retry shortly, or add your own key to accumulate your rate limits.',
        },
      }),
    })

    expect(getRateLimitRetryDelay(error, 1)).toBe(1000)
  })

  test('detects upstream rate limits hidden in provider data', () => {
    const error = Object.assign(new Error('Provider request failed'), {
      data: {
        error: {
          message: 'Model is temporarily rate-limited upstream. Please retry shortly.',
        },
      },
      headers: new Headers({ 'retry-after': '4' }),
    })

    expect(getRateLimitRetryDelay(error, 1)).toBe(4000)
  })

  test('applies exponential backoff when the provider gives no delay', () => {
    expect(getRateLimitRetryDelay(new Error('429 rate limit'), 3)).toBe(1562.5)
  })

  test('does not retry unrelated errors', () => {
    expect(getRateLimitRetryDelay(new Error('Bad request'), 1)).toBeNull()
  })
})

describe('getProviderRateLimitRetryDelay', () => {
  test('retries a 429 when the failing provider step has no output', () => {
    expect(
      getProviderRateLimitRetryDelay({
        error: new Error('429 rate limit'),
        retryAttempt: 1,
        hasOutput: false,
      }),
    ).toBe(1000)
  })

  test('retries rate limits even when the failing provider step has output', () => {
    expect(
      getProviderRateLimitRetryDelay({
        error: new Error('429 rate limit'),
        retryAttempt: 1,
        hasOutput: true,
      }),
    ).toBe(1000)
  })

  test('retries OpenRouter upstream rate limits after tool-loop output', () => {
    expect(
      getProviderRateLimitRetryDelay({
        error: new Error(
          'is temporarily rate-limited upstream. Please retry shortly',
        ),
        retryAttempt: 1,
        hasOutput: true,
      }),
    ).toBe(1000)
  })
})

describe('getTransientRetryDelay', () => {
  test('retries server errors by status code', () => {
    expect(getTransientRetryDelay({ statusCode: 503 }, 1)).toBe(1000)
    expect(getTransientRetryDelay({ statusCode: 500 }, 2)).toBe(1250)
    expect(getTransientRetryDelay({ status: 529 }, 1)).toBe(1000)
  })

  test('retries provider overload and gateway messages', () => {
    expect(
      getTransientRetryDelay(new Error('overloaded_error: try again'), 1),
    ).toBe(1000)
    expect(getTransientRetryDelay(new Error('Bad Gateway'), 1)).toBe(1000)
  })

  test('retries network failures found in the error chain', () => {
    const error = new Error('Request failed', {
      cause: { code: 'ECONNRESET' },
    })

    expect(getTransientRetryDelay(error, 1)).toBe(1000)
  })

  test('retries errors the AI SDK marks retryable', () => {
    expect(getTransientRetryDelay({ isRetryable: true }, 1)).toBe(1000)
  })

  test('does not retry client errors or unknown failures', () => {
    expect(getTransientRetryDelay({ statusCode: 400 }, 1)).toBeNull()
    expect(getTransientRetryDelay(new Error('Invalid API key'), 1)).toBeNull()
    expect(getTransientRetryDelay(new Error('Terminated'), 1)).toBe(1000)
  })
})

describe('isProviderRequestSizeError', () => {
  test('recognizes structured and textual request-size failures', () => {
    expect(isProviderRequestSizeError({ status: 413 })).toBe(true)
    expect(
      isProviderRequestSizeError(
        new Error('Request body exceeds the maximum size'),
      ),
    ).toBe(true)
  })

  test('does not classify ordinary context or provider errors', () => {
    expect(isProviderRequestSizeError(new Error('Invalid API key'))).toBe(false)
    expect(isProviderRequestSizeError({ status: 400 })).toBe(false)
  })
})

test.each([
  ['This model does not support image input', 'Provider does not accept image input'],
  ['This model does not support audio input', 'Provider rejected audio or video input'],
  ['Unexpected content type: input_video', 'Provider rejected audio or video input'],
])('retries explicit media rejection before output only once: %s', (message, reason) => {
  const error = {
    responseBody: JSON.stringify({
      error: { message },
    }),
  }
  const attempt = { error, stepHasOutput: false }
  expect(mediaRetryReason(attempt)).toBe(reason)
  expect(
    mediaRetryReason({ ...attempt, omitActiveMedia: true }),
  ).toBeUndefined()
  expect(mediaRetryReason({ ...attempt, stepHasOutput: true })).toBeUndefined()
  expect(
    mediaRetryReason({ ...attempt, error: new Error('Invalid image data') }),
  ).toBeUndefined()
})

describe('getProviderRetryDelay', () => {
  test('retries an empty successful response twice, then surfaces it', () => {
    const error = new EmptyProviderResponseError('stop')
    const options = { error, hasOutput: false }

    expect(getProviderRetryDelay({ ...options, retryAttempt: 1 })).toBe(1000)
    expect(getProviderRetryDelay({ ...options, retryAttempt: 2 })).toBe(1250)
    expect(getProviderRetryDelay({ ...options, retryAttempt: 3 })).toBeNull()
  })

  test('does not retry an empty response after the user stops the turn', () => {
    expect(
      getProviderRetryDelay({
        error: new EmptyProviderResponseError(),
        retryAttempt: 1,
        hasOutput: false,
        aborted: true,
      }),
    ).toBeNull()
  })

  test('retries transient network errors mid-turn', () => {
    expect(
      getProviderRetryDelay({
        error: new Error('fetch failed'),
        retryAttempt: 1,
        hasOutput: false,
      }),
    ).toBe(1000)
  })

  test('never retries once the user stopped the stream', () => {
    expect(
      getProviderRetryDelay({
        error: new Error('socket hang up'),
        retryAttempt: 1,
        hasOutput: true,
        aborted: true,
      }),
    ).toBeNull()
  })

  test('prefers the rate limit delay when both classes match', () => {
    expect(
      getProviderRetryDelay({
        error: {
          statusCode: 429,
          responseHeaders: { 'retry-after': '7' },
          data: { error: { message: 'internal server error' } },
        },
        retryAttempt: 1,
        hasOutput: false,
      }),
    ).toBe(7000)
  })
})

describe('getAutoCompactRetryDelay', () => {
  test('retries any failure three times before giving up', () => {
    const options = {
      error: new Error('Invalid provider response'),
      hasOutput: false,
    }

    expect(getAutoCompactRetryDelay({ ...options, retryAttempt: 1 })).toBe(1000)
    expect(getAutoCompactRetryDelay({ ...options, retryAttempt: 2 })).toBe(1250)
    expect(getAutoCompactRetryDelay({ ...options, retryAttempt: 3 })).toBe(
      1562.5,
    )
    expect(getAutoCompactRetryDelay({ ...options, retryAttempt: 4 })).toBeNull()
  })

  test('does not retry an aborted compaction', () => {
    expect(
      getAutoCompactRetryDelay({
        error: new Error('aborted'),
        retryAttempt: 1,
        hasOutput: false,
        aborted: true,
      }),
    ).toBeNull()
  })
})

describe('reserveRetryStream', () => {
  test('regenerates a multi-segment turn as a fresh (v+1, seg0) row', async () => {
    const session = { _id: 'session_1', settings: {}, metadata: {} }
    const agent = { _id: 'agent_1', name: 'Agent', ownerId: 'owner_1' }
    // A turn that was split into two segments by the byte cap
    const message = {
      _id: 'm_target',
      _creationTime: 100,
      sessionId: 'session_1',
      status: 'done',
      role: 'assistant',
      sender: { type: 'agent', id: 'agent_1' },
      selectedVersion: 1,
      versionCount: 1,
    }
    const docs = new Map<string, Record<string, unknown>>([
      [session._id, session],
      [agent._id, agent],
      [message._id, message],
    ])
    const patches: Array<{ id: string; patch: Record<string, unknown> }> = []
    const inserts: Array<{ table: string; fields: Record<string, unknown> }> = []
    const ctx = {
      userId: 'user_1',
      db: {
        get: async (id: string) => docs.get(id) ?? null,
        patch: async (id: string, patch: Record<string, unknown>) => {
          patches.push({ id, patch })
          const doc = docs.get(id)
          if (doc) Object.assign(doc, patch)
        },
        insert: async (table: string, fields: Record<string, unknown>) => {
          inserts.push({ table, fields })
          const id = `inserted_${inserts.length}`
          docs.set(id, { _id: id, ...fields })
          return id
        },
        query: (table: string) => ({
          withIndex: () => ({
            unique: async () =>
              table === 'sessionAgents'
                ? { _id: 'link_1' }
                : table === 'settings'
                ? { _id: 'settings_1', ownerId: 'owner_1' }
                : null,
            first: async () => null, // no active stream
            order: () => ({ first: async () => null }),
            collect: async () => [],
          }),
        }),
      },
      scheduler: {
        runAfter: async () => 'job_1',
      },
    } as never

    const streamId = await reserveRetryStream(ctx, {
      sessionId: 'session_1' as never,
      agentId: 'agent_1' as never,
      invokedBy: 'user_1' as never,
      messageId: 'm_target' as never,
    })

    expect(streamId).not.toBeNull()

    // A fresh version starts over as a single segment-0 row
    const contentRow = inserts.find(({ table }) => table === 'messageContents')
    expect(contentRow?.fields).toMatchObject({
      messageId: 'm_target',
      version: 2,
      segmentIndex: 0,
      parts: [],
    })
    expect(patches).toContainEqual({
      id: 'm_target',
      patch: expect.objectContaining({ selectedVersion: 2, versionCount: 2 }),
    })

    // The retry stream writes into the new segment row
    const stream = inserts.find(({ table }) => table === 'streams')
    expect(stream?.fields).toMatchObject({
      suppressFollowUp: true,
      command: { kind: 'retry', previousVersion: 1 },
      state: {
        processingMessageId: 'm_target',
        processingContentId: 'inserted_1',
      },
    })
  })
})
