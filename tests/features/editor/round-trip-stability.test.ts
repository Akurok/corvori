/// <reference types="bun-types" />
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import type { JSONContent } from '@tiptap/core'
import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

const editors: Editor[] = []

function open(content: string | JSONContent): Editor {
  const editor = new Editor({
    extensions: editorKit(),
    content,
    contentType: 'markdown',
  })
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

/** A list item whose text wraps, indented under a two-character marker. */
const wrapped =
  '1. **The draft** — nothing is persisted anywhere\n   until Save'

describe('round trip stability', () => {
  test('keeps task markers in mixed and nested lists', () => {
    const markdown = '- [x] **Write**\n- Review\n  - [ ] Add images\n  - [X] Publish'
    expect(serializeDocumentToMarkdown(open(markdown))).toBe(markdown)
  })

  test('keeps task markers in loose ordered lists', () => {
    const markdown = '1. [x] Write\n\n2. [ ] Review'
    const saved = serializeDocumentToMarkdown(open(markdown))
    expect(saved).toMatch(/^1\. \[x\] Write\n+2\. \[ \] Review$/)
    expect(serializeDocumentToMarkdown(open(saved))).toBe(saved)
  })

  test('keeps an image destination, alt text, and title', () => {
    const markdown = '![Placeholder image](/sample.png "A placeholder")'
    expect(serializeDocumentToMarkdown(open(markdown))).toBe(markdown)
  })

  test('keeps the destinations and titles of linked and reference images', () => {
    const linked = '[![Sample](/sample.png "Image title")](/preview "Link title")'
    expect(serializeDocumentToMarkdown(open(linked))).toBe(linked)
    const reference = '![Sample][image]\n\n[image]: /sample.png "Image title"'
    expect(serializeDocumentToMarkdown(open(reference))).toBe(
      '![Sample](/sample.png "Image title")',
    )
  })

  test('ordered list continuation lines are stable across edits', () => {
    const first = serializeDocumentToMarkdown(open(wrapped))
    expect(serializeDocumentToMarkdown(open(first))).toBe(first)
  })

  test('a document reopened as itself serializes to the same markdown', () => {
    // What lets a draft be recognised as spent: reopening on the document the
    // editor held, rather than on markdown it would have to parse again, leaves
    // the plan able to reach the state it was saved in.
    const editor = open(wrapped)
    const markdown = serializeDocumentToMarkdown(editor)

    const reopened = open(editor.getJSON())

    expect(serializeDocumentToMarkdown(reopened)).toBe(markdown)
  })
})
