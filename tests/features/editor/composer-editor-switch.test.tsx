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
  expect(latest.hasText).toBe(true)
  expect(editor!.state.doc.textContent).toBe('Draft in A')

  // Switch to session B: editor instance stays mounted, content clears, undo cannot leak A.
  await renderDraft('session-b')
  expect(readyCalls).toBe(1)
  expect(editor).toBe(initialEditor)
  expect(latest.isReady).toBe(true)
  expect(latest.hasText).toBe(false)
  expect(editor!.state.doc.textContent).toBe('')
  act(() => {
    editor!.commands.undo()
  })
  expect(editor!.state.doc.textContent).toBe('')

  // Type in session B, then return to session A to confirm synchronous draft flush & restore.
  act(() => {
    editor!.commands.insertContent('Draft in B')
  })
  expect(latest.hasText).toBe(true)
  expect(editor!.state.doc.textContent).toBe('Draft in B')

  await renderDraft('session-a')
  expect(latest.hasText).toBe(true)
  expect(editor!.state.doc.textContent).toBe('Draft in A')

  await renderDraft('session-b')
  expect(latest.hasText).toBe(true)
  expect(editor!.state.doc.textContent).toBe('Draft in B')
})

test('normal typing and cursor moves do not re-render useComposerEditor consumers', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  editor = new Editor({
    element: host,
    extensions: editorKit(),
  })

  let latest!: ReturnType<typeof useComposerEditor>
  let renders = 0

  function Harness() {
    renders++
    const editorRef = useRef<Editor | null>(null)
    const state = useComposerEditor({
      draftKey: 'session-a',
      editorRef,
      onRestoreMessage: () => {},
    })
    latest = state

    useEffect(() => {
      if (editor) state.handleEditorReady(editor)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return null
  }

  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root!.render(
      <AccountScope userId={USER_ID}>
        <Harness />
      </AccountScope>,
    )
  })

  // First non-empty edit flips hasText from false to true.
  act(() => {
    editor!.commands.insertContent('Hello world')
  })
  expect(latest.hasText).toBe(true)
  expect(latest.commandText).toBeNull()
  expect(latest.activeMention).toBeNull()

  const settledRenders = renders

  // Subsequent prose typing and caret moves outside @mentions or /commands cause 0 renders.
  act(() => {
    editor!.commands.insertContent(' more prose')
    editor!.commands.setTextSelection(3)
    editor!.commands.setTextSelection(8)
  })
  expect(renders).toBe(settledRenders)

  // Typing an @mention updates activeMention with exact PM bounds.
  act(() => {
    editor!.commands.setTextSelection(editor!.state.doc.content.size - 1)
    editor!.commands.insertContent(' @src/app')
  })
  expect(latest.activeMention).toMatchObject({ query: 'src/app' })
  expect(latest.activeMention!.end - latest.activeMention!.start).toBe('@src/app'.length)
})
