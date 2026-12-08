import { getProviderOptions } from '@cv/convex/model/provider/options'
import { createProviderErrorFormatter } from '@cv/convex/model/provider/providerErrors'
import { streamText } from 'ai'
import { describe, expect, test } from 'bun:test'

describe('provider error messages', () => {
  const apiKey = 'test-key+/123'
  const headerSecret = 'test-header-secret'

  test.each(['HTTP', 'stream'])(
    'uses upstream details from a provider error over %s',
    async (transport) => {
      const error = {
        code: 400,
        message: 'Provider returned error',
        metadata: {
          provider_name: 'Example Provider',
          raw: JSON.stringify({
            error: {
              message: `Video input is unavailable. Rejected key ${
                encodeURIComponent(apiKey)
              } and token ${headerSecret}.`,
            },
          }),
        },
      }

      const options = await getProviderOptions('example-model', 'none', {
        providerId: 'openrouter',
        apiKey,
        extraHeaders: JSON.stringify({ 'X-Auth-Token': headerSecret }),
        model: { id: 'example-model' },
      }, {
        fetch: (async (_input, init) => {
          const headers = new Headers(init?.headers)
          expect(headers.get('Authorization')).toBe(`Bearer ${apiKey}`)
          expect(headers.get('X-Auth-Token')).toBe(headerSecret)
          if (transport === 'HTTP') {
            return Response.json({ error }, { status: 400 })
          }
          return new Response(
            `data: ${JSON.stringify({ error })}\n\ndata: [DONE]\n\n`,
            {
              headers: { 'Content-Type': 'text/event-stream' },
            },
          )
        }) as typeof fetch,
      })

      const result = streamText({
        model: options.languageModel,
        prompt: 'Test request',
        maxRetries: 0,
        onError: () => {},
      })

      const messages: string[] = []
      for await (const part of result.fullStream) {
        if (part.type === 'error') {
          messages.push(options.formatError(part.error))
        }
      }
      expect(messages).toEqual([
        '[Example Provider] Video input is unavailable. Rejected key ... and token ....\nError code: 400',
      ])
    },
  )

  test('keeps ordinary diagnostic wording and harmless URL parameters', () => {
    const { formatError } = createProviderErrorFormatter()
    const message =
      'Bearer authentication failed. See https://example.com/help?topic=api-keys.'
    expect(formatError(new Error(message))).toBe(message)
  })

  test('redacts identifiable values with minimal changes to the surrounding text', () => {
    const { formatError } = createProviderErrorFormatter()
    const message =
      'Rejected Bearer aa1.bb2.cc3 at https://user:pass@example.com/media?X-Amz-Signature=abc123&size=12. Headers: Authorization: Bearer opaqueletters. Body: {"api_key":"unknown-value"}'
    expect(formatError(new Error(message))).toBe(
      'Rejected Bearer ... at https://...@example.com/media?X-Amz-Signature=...&size=12. Headers: Authorization: Bearer .... Body: {"api_key":"..."}',
    )
  })

  test('uses the status when the SDK message is a raw response dump', () => {
    const { formatError } = createProviderErrorFormatter()
    const error = Object.assign(new Error('<html>Private server output</html>'),
      {
        statusCode: 503,
      })
    expect(formatError(error)).toBe(
      'The provider is temporarily unavailable.\nError code: 503',
    )
  })
})
