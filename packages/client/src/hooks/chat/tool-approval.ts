import type { ToolApprovalPickerProps } from '@/components/chat/workspace/tool-approval-picker'
import { useAccountId } from '@/hooks/account-scope'
import { useCachedQuery } from '@/hooks/convex-cache'
import { optimisticallyRespondApproval } from '@/lib/chat/approval-optimistic'
import { createTextDraftStore } from '@/lib/chat/text-draft-store'
import { type ApprovalAction, buildApprovalActions } from '@/lib/chat/tool-approval-policy'
import { toastError } from '@/lib/notifications'
import { serializeDocumentToMarkdown, setEditorMarkdown } from '@/lib/tiptap/serialize'
import { debounce } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import { agentApprovalGrant } from '@cv/convex/lib/tool/agentApproval'
import { approvalHold, toolRememberOption } from '@cv/convex/lib/tool/approvalPolicy'
import type { ShellHostReview } from '@cv/convex/lib/tool/shellHostApproval'
import type { ShellPathReview } from '@cv/convex/lib/tool/shellPathApproval'
import { APPROVAL_ACTION_LABELS, type ApprovalGrantDetails, getDescription } from '@cv/core/approval-presentation'
import { APP_ID } from '@cv/core/const'
import { approvalReviewKey } from '@cv/core/notification-actions'
import { requestsHostShell } from '@cv/core/shell/access-request'
import * as ToolNames from '@cv/core/tool-names'
import { isReviewableToolApproval } from '@cv/core/utils/tool-parts'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'
import type { Editor } from '@tiptap/react'
import type { ToolUIPart } from 'ai'
import { useMutation } from 'convex/react'
import type { FunctionArgs } from 'convex/server'
import { useCallback, useEffect, useMemo, useRef } from 'react'

import { useOwnedAgent } from './agent'
import { useChatMessage } from './messages'
import { useActiveSession, useActiveSessionState } from './session'
import { useStreamAgentId, useStreamProcessingMessageId } from './stream'

const accountNotes = createTextDraftStore(`${APP_ID}-approval-note-drafts`)
const NOTE_SAVE_DEBOUNCE_MS = 300

export type PendingToolApproval = {
  key: string
  part: ToolUIPart & {
    approvalRecheckHold?: 'plan'
    approvalPaths?: string[]
    approvalAgentPaths?: string[]
    approvalPathStatus?: PathApprovalStatus
    approvalSessionRoot?: string
    approvalHostReview?: ShellHostReview
    approvalShellReview?: ShellPathReview
    approvalSensitivePaths?: string[]
    approvalWriteDirs?: string[]
  }
}

export type ApprovalMenuOption = {
  label: string
  details: ApprovalGrantDetails
  memory: ApprovalMemory
}

type ApprovalMemory = Pick<
  FunctionArgs<typeof api.chat.approveTool>,
  'remember' | 'rememberAgent'
>

type PendingApprovalOptions = {
  childApproval?: ToolApprovalPickerProps['childApproval']
  awaitingApproval: boolean
  canApproveTools: boolean
  target?: string | null
}

export function usePendingToolApproval({
  childApproval,
  awaitingApproval,
  canApproveTools,
  target,
}: PendingApprovalOptions): PendingToolApproval | undefined {
  const session = useActiveSession()
  const processingMessageId = useStreamProcessingMessageId()
  const { message } = useChatMessage(canApproveTools && awaitingApproval
    ? (processingMessageId ?? '')
    : '')

  if (!canApproveTools || !session) return

  const parts = (childApproval?.parts ?? message?.parts)
    ?.filter(isReviewableToolApproval) as PendingToolApproval['part'][] | undefined
  const matched = target
    ? parts?.find(part => approvalPartKey(part) === target)
    : undefined
  const part = matched ?? parts?.[0]
  if (!part) return

  const sessionId = childApproval?.sessionId ?? session._id
  return { key: JSON.stringify([sessionId, part.toolCallId]), part }
}

/** Identifies the pending approval even if the tool call is later replaced. */
export function approvalPartKey(part: PendingToolApproval['part']) {
  return part.approval && approvalReviewKey(part.toolCallId, part.approval.id)
}

/** Owns the decision and note for the request currently under review. */
export function useToolApprovalPicker({
  request,
  onAbort,
  childApproval,
}: Pick<ToolApprovalPickerProps, 'request' | 'onAbort' | 'childApproval'>) {
  const userId = useAccountId()
  const notes = useMemo(() => accountNotes(userId), [userId])

  const debouncedWriteNote = useMemo(
    () =>
      debounce(
        (noteKey: string, readNote: () => string) => notes.write(noteKey, readNote()),
        NOTE_SAVE_DEBOUNCE_MS,
      ),
    [notes],
  )

  useEffect(() => {
    window.addEventListener('pagehide', debouncedWriteNote.flush)
    return () => {
      window.removeEventListener('pagehide', debouncedWriteNote.flush)
      debouncedWriteNote.flush()
    }
  }, [debouncedWriteNote])

  const session = useActiveSession()
  const state = useActiveSessionState()
  const { part, key } = request
  const approvals = childApproval?.toolApprovals ?? state?.toolApprovals
  const approveTool = useMutation(api.chat.approveTool)
    .withOptimisticUpdate(optimisticallyRespondApproval)
  const noteEditorRef = useRef<Editor | null>(null)
  const responding = useRef(false)

  const toolName = part.type.replace('tool-', '')
  const hostRequest = toolName === ToolNames.SHELL_TOOL_NAME
    && requestsHostShell(part.input)
  const streamAgentId = useStreamAgentId()
  const agent = useOwnedAgent(childApproval ? childApproval.agentId : streamAgentId)
  const parentId = session?.parent?.sessionId
  const parent = useCachedQuery(
    api.sessions.get,
    parentId ? { sessionId: parentId } : 'skip',
  )
  const description = getDescription(
    part.input,
    toolName === ToolNames.SHELL_TOOL_NAME ? 'desc' : 'description',
  )
  const hold = session
    ? part.approvalRecheckHold ?? approvalHold(
      toolName,
      part.input,
      childApproval ? childApproval.mode : session.mode,
      part.approvalPathStatus,
    )
    : null
  const mode = parentId ? parent?.mode : session?.mode
  const prefixes = hold === 'paths' && mode !== 'plan' && (!parentId || parent)
    ? part.approvalShellReview?.prefixes ?? []
    : []
  const sensitive = !!part.approvalSensitivePaths?.length
  const remembered = !sensitive && session && (!hostRequest || !parentId || parent)
    && toolRememberOption({
      toolName,
      input: part.input,
      approvals,
      hold,
      mode,
      paths: part.approvalPaths?.map(path =>
        aliasSessionPath(path, part.approvalSessionRoot)
      ),
      hostReview: part.approvalHostReview,
    })
  const permanent = !sensitive && !part.approvalWriteDirs?.length
      && agent && part.approval?.id
      && session && (!parentId || parent)
    ? agentApprovalGrant({
      toolName,
      input: part.input,
      hold,
      mode,
      paths: part.approvalAgentPaths,
      sessionRoot: part.approvalSessionRoot,
    }, agent.autoApprove)
    : undefined

  async function respond(
    approved: boolean,
    memory?: ApprovalMemory,
    shellPrefixes: string[] = [],
  ) {
    if (!session || responding.current) return
    responding.current = true
    try {
      const editor = noteEditorRef.current
      const note = (editor ? serializeDocumentToMarkdown(editor) : notes.read(key)).trim()
      const childSessionId = childApproval?.sessionId
        ?? (session.parent ? session._id : undefined)
      await approveTool({
        sessionId: session.parent?.sessionId ?? session._id,
        ...(childSessionId ? { childSessionId } : {}),
        toolCallId: part.toolCallId,
        approvalId: part.approval?.id,
        approved,
        ...memory,
        ...(approved && shellPrefixes.length && { shellPrefixes }),
        ...(!approved ? { reason: 'Declined by user.' } : {}),
        ...(note ? { note } : {}),
      })
      debouncedWriteNote.cancel()
      notes.clear(key)
    } catch (err) {
      toastError(err)
    } finally {
      responding.current = false
    }
  }

  function selectAction(action: ApprovalAction) {
    if (action.abort) onAbort?.()
    else void respond(action.approved)
  }

  const handleNoteReady = useCallback(
    (editor: Editor) => {
      if (noteEditorRef.current === editor) return
      noteEditorRef.current = editor
      const saved = notes.read(key)
      if (saved) setEditorMarkdown(editor, saved)
      editor.on('update', () => {
        const { doc } = editor.state
        debouncedWriteNote(key, () => serializeDocumentToMarkdown(editor, doc))
      })
    },
    [debouncedWriteNote, key, notes],
  )

  const options: ApprovalMenuOption[] = []
  if (remembered) {
    options.push({
      label: APPROVAL_ACTION_LABELS.session,
      details: remembered.details,
      memory: { remember: remembered.remember },
    })
  }
  if (agent && permanent) {
    options.push({
      label: 'Always allow this agent',
      details: {
        description: '',
        values: permanent.values,
      },
      memory: {
        rememberAgent: {
          agentId: agent._id,
          list: permanent.list,
          values: permanent.values,
        },
      },
    })
  }

  return {
    hostRequest,
    prefixes,
    toolName,
    description,
    hold,
    actions: buildApprovalActions(Boolean(session), !!onAbort),
    options,
    selectAction,
    selectOption: (option: ApprovalMenuOption | undefined, selected: string[]) =>
      void respond(true, option?.memory,
        prefixes.filter(prefix => selected.includes(prefix))),
    handleNoteReady,
  }
}
