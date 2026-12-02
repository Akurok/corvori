import { hasToolFailed } from '@/lib/chat/parts'
import { sessionPath } from '@/lib/chat/paths'
import { abbreviateNumber } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { capitalize } from '@cv/core/utils/strings'
import type { ToolUIPart } from 'ai'
import { useQuery } from 'convex/react'
import { ExternalLinkIcon } from 'lucide-react'
import { useLocation } from 'wouter'

import { SessionAvatar } from '../../sessions/session-avatar'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

type TaskInput = { agent_name?: string; prompt?: string; title?: string }

type TaskPart = ToolUIPart & { subagentSessionId?: string }

export type SubagentInfo = {
  input: TaskInput | undefined
  childSessionId: Id<'sessions'> | undefined
  live: ReturnType<typeof useSubagentLive>
  status: string | null
  openSession: (() => void) | undefined
}

/**
 * Parses a `task` tool part and subscribes to its child session, exposing the
 * sub-agent's identity, live status, and a navigation callback. Shared by the
 * single and grouped renderers.
 */
export function useSubagentInfo(
  part: ToolUIPart,
  forceError?: boolean,
): SubagentInfo {
  const [, navigate] = useLocation()
  const input = part.input as TaskInput | undefined
  const childSessionId = (part as TaskPart).subagentSessionId as
    Id<'sessions'> | undefined

  const live = useSubagentLive(childSessionId)

  return {
    input,
    childSessionId,
    live,
    status: hasToolFailed(part, forceError)
      ? 'failed'
      : subagentStatus(part.state, childSessionId, live),
    openSession: childSessionId
      ? () => navigate(sessionPath(childSessionId))
      : undefined,
  }
}

function useSubagentLive(childSessionId: Id<'sessions'> | undefined) {
  return useQuery(
    api.subagents.watch,
    childSessionId ? { sessionId: childSessionId } : 'skip',
  )
}

/**
 * Renders a `task` tool call as a compact label for the sub-agent's background
 * work, showing its identity, live status, and token use. Can be clicked to
 * open the child session.
 */
export function SubagentBlock({
  part,
  messageId,
  forceError,
}: ToolRendererProps) {
  const {
    input,
    childSessionId,
    live,
    status,
    openSession,
  } = useSubagentInfo(part, forceError) // prettier-ignore

  return (
    <ToolShell
      data-slot="subagent-block"
      part={part}
      messageId={messageId}
      forceError={forceError}
      onLabelClick={openSession}
      label={
        <SubagentLabel
          name={live?.agent?.name ?? input?.agent_name}
          avatarId={live?.agent?.avatarId}
          title={input?.title}
          status={status === 'failed' ? null : status}
          tokens={live?.tokens ?? null}
          linked={Boolean(childSessionId)}
        />
      }
    />
  )
}

function subagentStatus(
  state: ToolUIPart['state'],
  childSessionId: string | undefined,
  live: { status: string | null } | null | undefined,
): string | null {
  if (!childSessionId) return state === 'input-available' ? 'starting' : null
  if (live === undefined) return null // subscription still loading
  return live?.status ? 'running' : 'done'
}

type SubagentLabelProps = {
  name: string | undefined
  avatarId?: Id<'avatars'>
  title: string | undefined
  status: string | null
  tokens: number | null
  linked: boolean
}

export function SubagentLabel({
  name,
  avatarId,
  title,
  status,
  tokens,
  linked,
}: SubagentLabelProps) {
  return (
    <span className="text-muted-foreground flex min-w-0 items-start gap-2">
      <SessionAvatar avatarId={avatarId} noHover size="xs" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="chat-tool-list-anchor text-foreground truncate font-semibold">
            {name ?? 'Sub-agent'}
          </span>
          {status && (
            <>
              <span className="shrink-0">•</span>
              <span className="shrink-0 text-xs">{capitalize(status)}</span>
            </>
          )}
          {tokens ? (
            <>
              <span className="shrink-0">•</span>
              <span className="shrink-0 text-xs tabular-nums">
                {abbreviateNumber(tokens)} tokens
              </span>
            </>
          ) : null}
        </span>
        {title && <span className="truncate font-normal">{title}</span>}
      </span>
      {linked && (
        <ExternalLinkIcon className="size-3 shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100" />
      )}
    </span>
  )
}
