import { AccountScope } from '@/hooks/account-scope'
import { useComposerEditor } from '@/hooks/chat/composer-editor'
import { composerDraftStore } from '@/lib/chat/composer-draft-store'
import { editorKit } from '@/lib/tiptap/kit'
import { Editor } from '@tiptap/core'
import { afterEach, expect, test } from 'bun:test'
import { act, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

const USER_ID = 'composer-switch-user'
let root: Root | null = null
let editor: Editor | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  editor?.destroy()
  editor = null
  composerDraftStore(USER_ID).clear('session-a')
  composerDraftStore(USER_ID).clear('session-b')
  document.body.innerHTML = ''
})

test('switching draftKey reuses the TipTap editor, swaps drafts, and resets undo history', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  editor = new Editor({
    element: host,
    extensions: editorKit(),
  })
  const initialEditor = editor

  let latest!: ReturnType<typeof useComposerEditor>
  let readyCalls = 0

  function Harness({ draftKey }: { draftKey: string }) {
    const editorRef = useRef<Editor | null>(null)
    const state = useComposerEditor({
      draftKey,
      editorRef,
      onRestoreMessage: () => {},
    })
    latest = state

    useEffect(() => {
      if (!editor) return
      readyCalls++
      state.handleEditorReady(editor)
      // Mount once to simulate a persistent ComposerEditor across switches.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return null
  }

  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  const renderDraft = async (draftKey: string) => {
    await act(async () => {
      root!.render(
        <AccountScope userId={USER_ID}>
          <Harness draftKey={draftKey} />
        </AccountScope>,
      )
    })
  }

  await renderDraft('session-a')
  expect(readyCalls).toBe(1)
  expect(latest.isReady).toBe(true)

  // Type in session A (without waiting for the 300ms autosave debounce).
  act(() => {
    editor!.commands.insertContent('Draft in A')
  })
  expect(latest.message).toBe('Draft in A')

  // Switch to session B: editor instance stays mounted, content clears, undo cannot leak A.
  await renderDraft('session-b')
  expect(readyCalls).toBe(1)
  expect(editor).toBe(initialEditor)
  expect(latest.isReady).toBe(true)
  expect(latest.message).toBe('')
  act(() => {
    editor!.commands.undo()
  })
  expect(editor!.state.doc.textContent).toBe('')

  // Type in session B, then return to session A to confirm synchronous draft flush & restore.
  act(() => {
    editor!.commands.insertContent('Draft in B')
  })
  expect(latest.message).toBe('Draft in B')

  await renderDraft('session-a')
  expect(latest.message).toBe('Draft in A')

  await renderDraft('session-b')
  expect(latest.message).toBe('Draft in B')
})
