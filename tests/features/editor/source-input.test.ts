/// <reference types="bun-types" />
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor } from '@tiptap/core'
import { afterEach, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()
let editor: Editor | undefined
afterEach(() => editor?.destroy())

test.each(['**', '__', '*', '_', '~~', '`'])('typing %s source finishes as native formatting', (marker) => {
  const current = editor = new Editor({ extensions: editorKit() })
  const raw = marker + 'word' + marker
  for (const char of raw) current.view.dispatch(current.state.tr.insertText(char))
  expect(current.state.doc.textContent).toBe('word')
  expect(current.state.doc.firstChild?.firstChild?.marks).toHaveLength(1)
  expect(serializeDocumentToMarkdown(current)).toBe(raw)
  current.view.dispatch(current.state.tr.insertText(' next').setStoredMarks([]))
  // The keyboard exit itself is covered with the native browser selection.
  expect(current.state.doc.textContent).toBe('word next')
})
