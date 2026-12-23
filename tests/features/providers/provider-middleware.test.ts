import type { LanguageModelV3 } from '@ai-sdk/provider'
import type { ModelMessage } from '@ai-sdk/provider-utils'
import { getProviderOptions } from '@cv/convex/model/provider/options'
import { serializePayloadLog } from '@cv/convex/model/stream/payloadLog'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { jsonSchema, readUIMessageStream, streamText, tool, toUIMessageStream, type UIMessage } from 'ai'
import { describe, expect, test } from 'bun:test'
import { captureQwenReasoningFetch, captureStreamRequests } from '~/tests/helpers/provider-middleware'

describe('provider model middleware', () => {
  test.each([
    ['openrouter', undefined, 'https://openrouter.ai/api/v1/chat/completions'],
    [
      OPENAI_COMPATIBLE_PROVIDER_KEY,
      'https://custom.example/v1/chat/completions',
      'https://custom.example/v1/chat/completions',
    ],
    [
      OPENAI_COMPATIBLE_PROVIDER_KEY,
      'https://custom.example/v1/responses/',
      'https://custom.example/v1/responses',
    ],
  ])('sends mixed media directly through %s at %s', async (providerId, baseURL, url) => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    let loggedRequest: Record<string, unknown> | undefined
    const options = await getProviderOptions(
      'media-model',
      'none',
      {
        providerId,
        apiKey: 'test-key',
        baseURL,
        model: { id: 'media-model' },
      },
      {
        fetch: captureStreamRequests(requests),
        onRequest: (body) => {
          loggedRequest = JSON.parse(serializePayloadLog(body))
        },
      },
    )
    const result = streamText({
      model: options.languageModel,
      messages: mixedMediaPrompt(),
      providerOptions: options.providerOptions,
      tools: {
        lookup: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }) }),
      },
      maxRetries: 0,
    })
    expect(await result.finishReason).toBe('stop')

    expect(requests[0]?.url).toBe(url)
    const body = requests[0]?.body
    const responses = url.endsWith('/responses')
    const loggedMessages =
      (responses ? loggedRequest?.input : loggedRequest?.messages) as Array<
        { content: unknown[] }
      >
    const loggedMedia = JSON.stringify(loggedMessages[0].content.slice(0, 2))
    expect(loggedMedia).not.toContain('AQID')
    expect(loggedMedia).toContain('[omitted binary data 4 chars]')
    const messages = (responses ? body.input : body.messages) as Array<{
      content: Array<Record<string, unknown>>
    }>
    expect(messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'AQID', format: 'mp3' } },
      responses
        ? { type: 'input_video', video_url: 'data:video/mp4;base64,AQID' }
        : { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AQID' } },
      expect.objectContaining({ type: responses ? 'input_file' : 'file' }),
    ])
    if (responses) {
      expect(body.store).toBe(false)
      expect(body.tools).toContainEqual(expect.objectContaining({ name: 'lookup' }))
      expect(body.input).toContainEqual(expect.objectContaining({
        type: 'function_call_output',
        call_id: 'lookup-1',
        output: 'found',
      }))
    }
  })

  test('requires Qwen endpoints to be configured explicitly', async () => {
    expect(
      getProviderOptions('qwen-model', 'none', {
        providerId: 'qwen',
        apiKey: 'test-key',
        model: { id: 'qwen-model' },
      }),
    ).rejects.toThrow('Provider URL not specified')
  })

  test('decodes Qwen reasoning_content into reasoning stream parts', async () => {
    const bodies: Record<string, unknown>[] = []
    const urls: string[] = []
    const fetch = captureQwenReasoningFetch(bodies, urls)
    const options = await getProviderOptions(
      'model-latest',
      'auto',
      {
        providerId: 'qwen',
        apiKey: 'test-key',
        baseURL: 'https://qwen.example/v1',
        model: {
          id: 'model-latest',
          reasoning: { type: 'binary', parameter: 'enable_thinking' },
        },
      },
      { fetch },
    )

    const result = await (
      options.languageModel as unknown as LanguageModelV3
    ).doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Why?' }] }],
    } as never)
    const chunks = []
    for await (const chunk of result.stream) chunks.push(chunk)

    expect(urls[0]).toBe('https://qwen.example/v1/chat/completions')
    expect(bodies[0].enable_thinking).toBe(true)
    expect(bodies[0]).not.toHaveProperty('reasoning_effort')
    expect(chunks).toContainEqual({
      type: 'reasoning-start',
      id: 'reasoning-0',
    })
    expect(chunks).toContainEqual({
      type: 'reasoning-delta',
      id: 'reasoning-0',
      delta: 'because',
    })
    expect(chunks).toContainEqual({ type: 'reasoning-end', id: 'reasoning-0' })
    expect(chunks).toContainEqual({ type: 'text-delta', id: '0', delta: 'Answer' }) // prettier-ignore
  })

  test('preserves Qwen reasoning in the final UI message', async () => {
    const options = await getProviderOptions(
      'qwen3.8-max',
      'auto',
      {
        providerId: 'qwen',
        apiKey: 'test-key',
        baseURL: 'https://qwen.example/v1',
        model: {
          id: 'qwen3.8-max',
          reasoning: { type: 'binary', parameter: 'enable_thinking' },
        },
      },
      { fetch: captureQwenReasoningFetch([], []) },
    )
    const result = streamText({
      model: options.languageModel,
      prompt: 'Why?',
      reasoning: options.reasoning,
    })
    let message: UIMessage | undefined
    for await (const update of readUIMessageStream({
      message: { id: 'assistant', role: 'assistant', parts: [] },
      stream: toUIMessageStream({ stream: result.stream }),
    })) {
      message = update
    }

    expect(message?.parts).toContainEqual({
      type: 'reasoning',
      id: 'reasoning-0',
      text: 'because',
      state: 'done',
    })
  })
})

function mixedMediaPrompt(): ModelMessage[] {
  const parts = [
    ['audio/mpeg', 'audio.mp3'],
    ['video/mp4', 'video.mp4'],
    ['application/pdf', 'document.pdf'],
  ]
  return [
    {
      role: 'user',
      content: parts.map(([mediaType, filename]) => ({
        type: 'file',
        mediaType,
        filename,
        data: { type: 'url', url: new URL(`data:${mediaType};base64,AQID`) },
      })),
    },
    {
      role: 'assistant',
      content: [{
        type: 'tool-call',
        toolName: 'lookup',
        toolCallId: 'lookup-1',
        input: {},
      }],
    },
    {
      role: 'tool',
      content: [{
        type: 'tool-result',
        toolName: 'lookup',
        toolCallId: 'lookup-1',
        output: { type: 'text', value: 'found' },
      }],
    },
  ]
}
