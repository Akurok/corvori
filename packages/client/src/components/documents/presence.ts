import { useAccountId } from '@/hooks/account-scope'
import { api } from '@cv/convex/_generated/api'
import type { Editor } from '@tiptap/core'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useMutation, useQuery } from 'convex/react'
import { useEffect } from 'react'
import { cursors } from './decorations'
import { positionOf } from './synchronization'
import type { Details } from './types'

export function usePresence(editor: Editor | null, data: Details) {
  const user = useAccountId()
  const documentId = data.page._id
  const cursor = useMutation(api.documents.cursor)
  const presence = useQuery(api.documents.presence, { documentId })
  useEffect(() => {
    if (!editor) return
    let timeout: ReturnType<typeof setTimeout>
    function send() {
      if (!editor?.isFocused || editor.isDestroyed) return
      const { $from } = editor.state.selection
      if (!$from.depth) return
      const uid = $from.node(1).attrs.uid
      if (uid) void cursor({ documentId, uid, offset: $from.pos - $from.before(1) })
    }
    function schedule() {
      clearTimeout(timeout)
      timeout = setTimeout(send, 300)
    }
    editor.on('selectionUpdate', schedule)
    const interval = setInterval(send, 12000)
    return () => {
      clearInterval(interval)
      clearTimeout(timeout)
      editor.off('selectionUpdate', schedule)
    }
  }, [editor, documentId, cursor])
  useEffect(() => {
    if (!editor || !presence) return
    const widgets: Decoration[] = []
    for (const item of presence) {
      if (item.userId === user || item.time < Date.now() - 30000) continue
      const pos = positionOf(editor.state.doc, item.uid, item.offset)
      if (pos === undefined) continue
      widgets.push(Decoration.widget(pos, () => {
        const el = document.createElement('span')
        el.className = 'border-l-2 border-primary text-xs text-primary'
        el.textContent = data.people.find(person => person.userId === item.userId)?.name
          ?? 'Editor'
        return el
      }))
    }
    editor.view.dispatch(
      editor.state.tr.setMeta(cursors, DecorationSet.create(editor.state.doc, widgets)),
    )
  }, [editor, presence, user, data.people])
}
