import type { WorkspaceFileIndex } from '@/hooks/chat/workspace'
import type { MentionEntry } from '@/lib/chat/file-mentions'
import { filterMentions } from '@/lib/chat/file-mentions'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type ActiveMention, mentionToken } from '@cv/core/mentions/parse'
import type { Editor } from '@tiptap/react'
import { useQuery } from 'convex/react'
import type { RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const MENTION_KEYS = new Set(['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'Escape'])

type UseComposerMentionsOptions = {
  activeMention: ActiveMention | null
  editorRef: RefObject<Editor | null>
  enabled: boolean
  documentSessionId?: string
  fileIndex?: WorkspaceFileIndex
  resetKey?: string
}

/** Owns workspace mention matching, navigation, and index refresh effects. */
export function useComposerMentions({
  activeMention: candidate,
  editorRef,
  enabled,
  documentSessionId,
  fileIndex,
  resetKey,
}: UseComposerMentionsOptions) {
  const [dismissedMention, setDismissedMention] = useState<string | null>(null)
  const [activeResetKey, setActiveResetKey] = useState(resetKey)
  if (activeResetKey !== resetKey) {
    setActiveResetKey(resetKey)
    if (dismissedMention !== null) setDismissedMention(null)
  }

  const activeMention = enabled ? candidate : null

  const documentQuery = activeMention?.query.startsWith('doc/')
  const documents = useQuery(api.documents.targets,
    documentQuery && documentSessionId && activeMention
      ? {
        sessionId: documentSessionId as Id<'sessions'>,
        query: activeMention.query.slice(4),
      }
      : 'skip')
  const matches = useMemo(() => {
    if (documentQuery) {
      return (documents ?? []).map(item => ({
        path: item.path,
        documentId: item.documentId,
        isDir: false,
      }))
    }
    return activeMention && fileIndex?.enabled
      ? filterMentions(fileIndex.files, activeMention.query)
      : []
  }, [activeMention, fileIndex, documentQuery, documents])

  const signature = activeMention
    ? `${activeMention.start}:${activeMention.query}`
    : null
  const open = matches.length > 0 && signature !== dismissedMention

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [previousMatches, setPreviousMatches] = useState(matches)
  if (previousMatches !== matches) {
    setPreviousMatches(matches)
    setSelectedIndex(0)
  }

  const ensureFiles = fileIndex?.ensureLoaded
  const refreshFiles = fileIndex?.refresh
  const mentionStart = activeMention?.start ?? null
  const lastRefreshedMentionStart = useRef<number | null>(null)

  useEffect(() => {
    lastRefreshedMentionStart.current = null
  }, [resetKey])

  useEffect(() => {
    if (mentionStart === null) {
      lastRefreshedMentionStart.current = null
      return
    }
    if (!ensureFiles && !refreshFiles) return
    if (lastRefreshedMentionStart.current === mentionStart) return

    lastRefreshedMentionStart.current = mentionStart
    ensureFiles?.()
    refreshFiles?.()
  }, [ensureFiles, mentionStart, refreshFiles])

  const select = useCallback(
    (entry: MentionEntry) => {
      const editor = editorRef.current
      if (!activeMention || !editor) return
      const token = entry.documentId
        ? location.origin + '/documents/' + entry.documentId
        : mentionToken(entry.path)
      const insert = entry.isDir ? token : `${token} `
      const to = editor.state.selection.from
      const from = to - (activeMention.end - activeMention.start)
      editor.chain().insertContentAt({ from, to }, insert).focus().run()
    },
    [activeMention, editorRef],
  )

  const handleKey = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!open) return false
      if (!MENTION_KEYS.has(event.key)) return false
      if (event.key === 'Enter' && event.shiftKey) return false

      const count = matches.length
      if (event.key === 'ArrowDown') {
        setSelectedIndex((index) => (index + 1) % count)
      } else if (event.key === 'ArrowUp') {
        setSelectedIndex((index) => (index - 1 + count) % count)
      } else if (event.key === 'Tab' || event.key === 'Enter') {
        select(matches[selectedIndex] ?? matches[0]!)
      } else if (event.key === 'Escape') {
        setDismissedMention(signature)
      }
      return true
    },
    [matches, open, select, selectedIndex, signature],
  )

  return { handleKey, matches, open, select, selectedIndex, setSelectedIndex }
}
