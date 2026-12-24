import { visualizeInput } from '@cv/core/types/visualize'
import { expect, test } from 'bun:test'

test('limits the entire serialized visual to 64 KiB of UTF-8', () => {
  const input = { title: 'Gráfico', html: '文"'.repeat(1000) }
  const remaining = 64 * 1024 - new TextEncoder().encode(JSON.stringify(input)).length
  input.html += 'x'.repeat(remaining)
  expect(visualizeInput.safeParse(input).success).toBe(true)
  expect(visualizeInput.safeParse({ ...input, html: input.html + 'x' }).success).toBe(
    false,
  )
})

test.each([
  { title: ' ', html: '<svg/>' },
  { title: 'Graph', html: '  ' },
  { title: 'x'.repeat(121), html: '<svg/>' },
])('requires a short title and nonempty fragment', input => {
  expect(visualizeInput.safeParse(input).success).toBe(false)
})

test('only mounts a graph for a completed publication', async () => {
  const { VisualizeBlock } = await import(
    '@/components/chat/messages/tools/visualize-block'
  )
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const part = {
    type: 'tool-visualize',
    toolCallId: 'graph',
    input: { title: 'Graph', html: '<svg/>' },
    state: 'output-available',
    output: { published: true },
  } as const
  const render = (overrides = {}, forceError = false) =>
    renderToStaticMarkup(
      createElement(VisualizeBlock, {
        part: { ...part, ...overrides },
        messageId: 'message',
        forceError,
      }),
    )
  expect(render()).toContain('<iframe')
  for (const change of [
    { preliminary: true },
    { state: 'input-streaming' },
    { state: 'output-denied' },
    { state: 'output-error', errorText: 'Interrupted' },
    { output: {} },
    { input: { title: '', html: ' ' } },
  ]) {
    expect(render(change)).not.toContain('<iframe')
  }
  expect(render({}, true)).not.toContain('<iframe')
})
