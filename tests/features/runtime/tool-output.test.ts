/// <reference types="bun-types" />
import {
  OFFLOAD_THRESHOLD,
  collectToolOutputStorageIds,
  hasOutputRef,
  isOffloadableToolPart,
  makeOutputPreview,
  toolStateSignature,
} from '@cv/convex/model/stream/toolOutput'
import { describe, expect, test } from 'bun:test'

const bigText = 'x'.repeat(OFFLOAD_THRESHOLD + 1)

function shellOutput(text: string, term: string) {
  return {
    jobId: 'job1',
    status: 'done',
    exitCode: 0,
    text,
    term,
    termOffset: 200_000,
  }
}

describe('isOffloadableToolPart', () => {
  test('text parts are never offloadable', () => {
    expect(isOffloadableToolPart({ type: 'text', text: bigText })).toBe(false)
  })

  test('finalized tool output with a call id is offloadable', () => {
    expect(
      isOffloadableToolPart({
        type: 'tool-shell',
        state: 'output-available',
        toolCallId: 'c1',
        output: shellOutput(bigText, bigText),
      }),
    ).toBe(true)
  })

  test('preliminary (still-running) outputs are skipped', () => {
    expect(
      isOffloadableToolPart({
        type: 'tool-shell',
        state: 'output-available',
        toolCallId: 'c1',
        preliminary: true,
        output: shellOutput('', bigText),
      }),
    ).toBe(false)
  })

  test('already-offloaded parts are skipped', () => {
    expect(
      isOffloadableToolPart({
        type: 'tool-shell',
        state: 'output-available',
        toolCallId: 'c1',
        output: shellOutput(bigText, bigText),
        outputRef: 'storage123',
      }),
    ).toBe(false)
  })

  test('input-streaming tool parts are skipped', () => {
    expect(
      isOffloadableToolPart({
        type: 'tool-shell',
        state: 'input-streaming',
        toolCallId: 'c1',
        output: undefined,
      }),
    ).toBe(false)
  })
})

describe('makeOutputPreview', () => {
  test('keeps only the result count inline for stored memory searches', () => {
    const results = [{ text: bigText }, { text: 'Short memory' }]
    expect(makeOutputPreview(results, 'tool-search_memories')).toEqual({
      count: 2,
      truncated: true,
    })
  })

  test('truncates term tail and keeps termOffset consistent with the kept tail', () => {
    const term = 'a'.repeat(200_000)
    const output = shellOutput(bigText, term)
    const preview = makeOutputPreview(output) as {
      text: string
      term: string
      termOffset: number
      truncated: boolean
    }

    expect(preview.truncated).toBe(true)
    expect(preview.term.length).toBeLessThan(term.length)
    expect(preview.text.length).toBeLessThan(bigText.length)
    // termOffset + kept term length must still point at the original end
    expect(preview.termOffset + preview.term.length).toBe(
      output.termOffset + term.length,
    )
  })

  test('truncates plain string outputs', () => {
    const preview = makeOutputPreview(bigText) as string
    expect(typeof preview).toBe('string')
    expect(preview.length).toBeLessThan(bigText.length)
  })

  test('truncates arbitrary large string fields (e.g. read_file content)', () => {
    const preview = makeOutputPreview({
      path: 'src/a.ts',
      content: bigText,
    }) as { path: string; content: string; truncated: boolean }

    expect(preview.path).toBe('src/a.ts')
    expect(preview.content.length).toBeLessThan(bigText.length)
    expect(preview.truncated).toBe(true)
  })
})

describe('collectToolOutputStorageIds / hasOutputRef', () => {
  test('collects only parts carrying an outputRef', () => {
    const parts = [
      { type: 'text', text: 'hi' },
      { type: 'tool-shell', state: 'output-available', outputRef: 's1' },
      { type: 'tool-read_file', state: 'output-available' },
      { type: 'tool-web_fetch', state: 'output-available', outputRef: 's2' },
    ]

    expect(hasOutputRef(parts[1])).toBe(true)
    expect(hasOutputRef(parts[2])).toBe(false)
    expect(collectToolOutputStorageIds(parts)).toEqual(['s1', 's2'] as never)
  })
})

describe('toolStateSignature', () => {
  const runningShell = {
    type: 'tool-shell',
    state: 'output-available',
    toolCallId: 'c1',
    preliminary: true,
    output: shellOutput('', 'partial'),
  }

  test('stable across content growth of the same state', () => {
    const before = [{ type: 'text', text: 'a' }, runningShell]
    const after = [
      { type: 'text', text: 'ab' },
      { ...runningShell, output: shellOutput('', 'partial more') },
    ]
    expect(toolStateSignature(after)).toBe(toolStateSignature(before))
  })

  test('changes when a preliminary output finalizes', () => {
    const before = [runningShell]
    const after = [
      {
        ...runningShell,
        preliminary: undefined,
        output: shellOutput('done', 'done'),
      },
    ]
    expect(toolStateSignature(after)).not.toBe(toolStateSignature(before))
  })

  test('changes on per-call state transitions', () => {
    const before = [
      runningShell,
      { type: 'tool-read_file', state: 'input-streaming', toolCallId: 'c2' },
    ]
    const after = [
      runningShell,
      { type: 'tool-read_file', state: 'input-available', toolCallId: 'c2' },
    ]
    expect(toolStateSignature(after)).not.toBe(toolStateSignature(before))
  })

  test('ignores non-tool parts', () => {
    expect(
      toolStateSignature([
        { type: 'text', text: 'a' },
        { type: 'reasoning', text: 'r' },
      ]),
    ).toBe('')
  })
})
