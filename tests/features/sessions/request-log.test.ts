import { buildRequestLogBody } from '@/lib/request-log'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { saveSessionLog, type SessionRequestLog } from '@cv/convex/model/stream/engineLog'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'

test.each(['messages', 'input'])(
  'puts request details before %s and the response at the end',
  (messageField) => {
    const messages = [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Answer' },
    ]
    const request = {
      model: 'fixture-model',
      [messageField]: messages,
      tools: [{ name: 'lookup' }],
      stream: true,
    }
    const response = { parts: [{ type: 'text', text: 'Latest answer' }] }
    const log = JSON.parse(
      buildRequestLogBody(
        JSON.stringify(request),
        JSON.stringify(response),
      )!,
    )

    expect(Object.keys(log)).toEqual(['request', 'response'])
    expect(Object.keys(log.request)).toEqual([
      'model',
      'tools',
      'stream',
      messageField,
    ])
    expect(log).toEqual({ request, response })
  },
)

test('saveSessionLog stores compact redacted JSON once and becomes a no-op afterward', async () => {
  const stored: string[] = []
  const saved: unknown[] = []
  const ctx = {
    storage: {
      store: async (blob: Blob) => {
        stored.push(await blob.text())
        return 'storage-1'
      },
      delete: async () => {},
    },
    runMutation: async (ref: never, args: unknown) => {
      expect(getFunctionName(ref)).toBe('streams:_saveLog')
      saved.push(args)
      return true
    },
  } as unknown as ActionCtx
  const execution = {
    streamId: 'stream',
    generation: 1,
  } as StreamExecutionArgs
  const requestLog: SessionRequestLog = {
    request: {
      model: 'fixture-model',
      image: `data:image/png;base64,${'A'.repeat(1200)}`,
    },
    response: { finishReason: 'stop', parts: [{ type: 'text', text: 'hi' }] },
  }

  await saveSessionLog(ctx, execution, requestLog)
  await saveSessionLog(ctx, execution, requestLog)

  expect(stored).toHaveLength(1)
  expect(saved).toHaveLength(1)
  expect(stored[0]).not.toContain('\n')
  const parsed = JSON.parse(stored[0]) as {
    requestBody: string
    responseBody: string
  }
  expect(parsed.requestBody).not.toContain('\n')
  expect(parsed.responseBody).not.toContain('\n')
  expect(JSON.parse(parsed.requestBody)).toEqual({
    model: 'fixture-model',
    image: 'data:image/png;base64,[omitted binary data 1200 chars]',
  })
  expect(JSON.parse(parsed.responseBody)).toEqual({
    finishReason: 'stop',
    parts: [{ type: 'text', text: 'hi' }],
  })
})
