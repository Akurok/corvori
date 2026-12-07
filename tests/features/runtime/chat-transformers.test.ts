/// <reference types="bun-types" />
import { fileURLToPath } from 'node:url'
import { omitLargeStrings } from '@cv/convex/model/stream/payloadLog'
import {
  formatStreamWarnings,
  normalizeUnsupportedWarnings,
  stripProviderMetadata,
} from '@cv/convex/model/stream/transformers'
import { describe, expect, test } from 'bun:test'
import { collectStream } from '~/tests/helpers/streams'

describe('chat stream transformers', () => {
  test('normalizes unsupported warnings on raw stream starts', async () => {
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue({
          type: 'stream-start',
          warnings: [
            {
              type: 'unsupported',
              feature: 'presencePenalty',
              details: 'Ignored by this provider.',
            },
            { type: 'other', message: 'kept as-is' },
          ],
        })
        controller.close()
      },
    })

    const output = await collectStream(
      input.pipeThrough(normalizeUnsupportedWarnings({ tools: {} }) as never),
    )

    expect(output).toEqual([
      {
        type: 'stream-start',
        warnings: [
          {
            type: 'unsupported-setting',
            setting: 'presencePenalty',
            details: 'Ignored by this provider.',
          },
          { type: 'other', message: 'kept as-is' },
        ],
      },
    ])
  })

  test('normalizes unsupported warnings on generated step starts', async () => {
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue({
          type: 'start-step',
          request: {},
          warnings: [
            { type: 'unsupported', feature: 'frequencyPenalty' },
            { type: 'compatibility', feature: 'presencePenalty' },
          ],
        })
        controller.close()
      },
    })

    const output = await collectStream(
      input.pipeThrough(normalizeUnsupportedWarnings({ tools: {} }) as never),
    )

    expect(output).toEqual([
      {
        type: 'start-step',
        request: {},
        warnings: [
          { type: 'unsupported-setting', setting: 'frequencyPenalty' },
          { type: 'unsupported-setting', setting: 'presencePenalty' },
        ],
      },
    ])
  })

  test('formats and deduplicates warnings for message metadata', () => {
    expect(
      formatStreamWarnings([
        {
          type: 'unsupported-setting',
          setting: 'presencePenalty',
          details: 'Ignored by this provider.',
        },
        {
          type: 'unsupported-setting',
          setting: 'presencePenalty',
          details: 'Ignored by this provider.',
        },
        { type: 'other', message: 'kept as-is' },
        { type: 'unknown', ignored: true },
      ]),
    ).toEqual([
      'The provider does not support "presencePenalty". Ignored by this provider.',
      'kept as-is',
    ])
  })

  test('keeps reasoning and finish metadata but strips the rest', async () => {
    const openaiMeta = { openai: { reasoningEncryptedContent: 'blob' } }
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue({
          type: 'reasoning-start',
          id: 'r1',
          providerMetadata: openaiMeta,
        })
        controller.enqueue({
          type: 'reasoning-delta',
          id: 'r1',
          delta: 'thinking',
          providerMetadata: openaiMeta,
        })
        controller.enqueue({
          type: 'reasoning-end',
          id: 'r1',
          providerMetadata: openaiMeta,
        })
        controller.enqueue({
          type: 'text-start',
          id: 't1',
          providerMetadata: { anthropic: { signature: 'sig' } },
        })
        controller.enqueue({
          type: 'finish',
          finishReason: 'stop',
          providerMetadata: { openai: { cachedInputTokens: 5 } },
        })
        controller.close()
      },
    })

    const output = await collectStream(
      input.pipeThrough(stripProviderMetadata({ tools: {} }) as never),
    )

    expect(output[0]).toEqual({
      type: 'reasoning-start',
      id: 'r1',
      providerMetadata: openaiMeta,
    })
    expect(output[1]).toEqual({
      type: 'reasoning-delta',
      id: 'r1',
      delta: 'thinking',
      providerMetadata: openaiMeta,
    })
    expect(output[2]).toEqual({
      type: 'reasoning-end',
      id: 'r1',
      providerMetadata: openaiMeta,
    })
    expect(output[3]).toEqual({ type: 'text-start', id: 't1' })
    expect(output[4]).toEqual({
      type: 'finish',
      finishReason: 'stop',
      providerMetadata: { openai: { cachedInputTokens: 5 } },
    })
  })
})

describe('omitLargeStrings', () => {
  test('omits binary/base64 strings and keeps siblings intact', () => {
    const data = 'A'.repeat(15000)
    const result = omitLargeStrings({
      messages: [
        {
          role: 'user',
          parts: [
            { type: 'text', text: 'hello' },
            { type: 'file', mediaType: 'image/png', data },
          ],
        },
      ],
    }) as {
      messages: {
        parts: {
          type: string
          text?: string
          mediaType?: string
          data?: string
        }[]
      }[]
    }

    const parts = result.messages[0].parts
    expect(parts[0]).toEqual({ type: 'text', text: 'hello' })
    expect(parts[1]).toEqual({
      type: 'file',
      mediaType: 'image/png',
      data: `[omitted binary data ${data.length} chars]`,
    })
  })

  test('preserves long plain text while redacting embedded base64 payloads', () => {
    const plainText = 'not binary '.repeat(3000)
    const base64 = 'QUJD'.repeat(300)
    const result = omitLargeStrings({
      plainText,
      mixed: `before ${base64} after`,
      dataUrl: `data:image/png;base64,${base64}`,
    }) as {
      plainText: string
      mixed: string
      dataUrl: string
    }

    expect(result.plainText).toBe(plainText)
    expect(result.mixed).toBe(
      `before [omitted binary data ${base64.length} chars] after`,
    )
    expect(result.dataUrl).toBe(
      `data:image/png;base64,[omitted binary data ${base64.length} chars]`,
    )
  })

  test('redacts multi-megabyte base64 runs in the Node runtime', async () => {
    const entrypoint = new URL(
      '../../../packages/convex/src/model/stream/payloadLog.ts',
      import.meta.url,
    )
    const { outputs } = await Bun.build({
      entrypoints: [fileURLToPath(entrypoint)],
      target: 'node',
    })
    const script = new Blob([
      await outputs[0].text(),
      `
      import assert from 'node:assert/strict';
      const base64 = 'A'.repeat(12 * 1024 * 1024) + 'AA==';
      const prefix = 'data:application/octet-stream;name=test;base64,';
      const redacted = '[omitted binary data ' + base64.length + ' chars]';
      assert.equal(omitLargeStrings(prefix + base64), prefix + redacted);
      assert.equal(omitLargeStrings('before ' + base64 + ' after'),
        'before ' + redacted + ' after');
    `,
    ])
    const node = Bun.spawnSync(['node', '--input-type=module'], {
      stdin: script,
    })

    expect(node.stderr.toString()).toBe('')
    expect(node.exitCode).toBe(0)
  })

  test('preserves structure and stays JSON-serializable', () => {
    const input = {
      type: 'stream',
      provider: 'anthropic',
      settings: { temperature: 0.7, topP: null, tools: ['a', 'b'] },
    }
    const result = omitLargeStrings(input)
    expect(result).toEqual(input)
    expect(() => JSON.stringify(result)).not.toThrow()
  })
})
