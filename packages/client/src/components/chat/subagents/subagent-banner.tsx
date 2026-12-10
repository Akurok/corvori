import { RippleButton } from '@/components/ui'
import { sessionPath } from '@/lib/chat/paths'
import { isOngoingStream } from '@/lib/chat/stream'
import type { Doc } from '@cv/convex/_generated/dataModel'
import type { ChatStatus } from 'ai'
import { ArrowDownIcon, ArrowLeftIcon, SquareIcon } from '@/components/ui/icons'
import { useLocation } from 'wouter'

import { TokenWidget } from '../widgets/token-widget'

/** Replaces the composer in sub-agent sessions. */
export function SubagentBanner({
  parent,
  title,
  status,
  onStop,
  onScrollToBottom,
}: {
  parent: NonNullable<Doc<'sessions'>['parent']>
  title?: string
  status: ChatStatus
  onStop: () => void
  onScrollToBottom: () => void
}) {
  const [, navigate] = useLocation()

  return (
    <div
      data-slot="subagent-banner"
      className="bg-m3-surface-container-low pointer-events-auto flex w-full items-center gap-3 rounded-xl border px-4 py-3 shadow-lg"
    >
      <span className="text-muted-foreground pointer-events-none truncate text-xs">
        {title ?? 'Sub-agent session'}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {isOngoingStream(status) && (
          <RippleButton variant="input" size="sm" onClick={onStop}>
            <SquareIcon /> Stop
          </RippleButton>
        )}
        <RippleButton
          variant="surface"
          size="sm"
          onClick={() => navigate(sessionPath(parent.sessionId))}
        >
          <ArrowLeftIcon /> Back to parent
        </RippleButton>
        <div className="bg-border/80 h-7 w-px shrink-0" />
        <TokenWidget className="h-8" />
        <RippleButton
          variant="input"
          size="icon-sm"
          title="Scroll to bottom"
          aria-label="Scroll to bottom"
          onClick={onScrollToBottom}
        >
          <ArrowDownIcon />
        </RippleButton>
      </div>
    </div>
  )
}
