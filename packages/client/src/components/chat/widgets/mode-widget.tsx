import { Dialog } from '@/components/ui/dialog'
import { LightbulbIcon, LockKeyholeIcon, LockKeyholeOpenIcon } from '@/components/ui/icons'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { RippleButton } from '@/components/ui/ripple-button'
import { Result } from '@/lib/result'
import { cn } from '@/lib/utils'
import type { ApprovalMode } from '@cv/convex/validators/approvals'

type ModeWidgetProps = {
  onDisable: () => void | Promise<void>
}

export function ModeWidget({ onDisable }: ModeWidgetProps) {
  return (
    <QuickTooltip text='Plan mode is active'>
      <RippleButton
        onClick={() => void Result.from(onDisable).catch()}
        variant='stealth'
        size='icon'
        className='text-m3-primary size-10'
        aria-label='Disable plan mode'
      >
        <LightbulbIcon />
      </RippleButton>
    </QuickTooltip>
  )
}

type ApprovalModeWidgetProps = {
  mode: ApprovalMode
  unsupported?: string
  onToggle: () => void | Promise<void>
}

export function ApprovalModeWidget({
  mode,
  unsupported,
  onToggle,
}: ApprovalModeWidgetProps) {
  const unrestricted = !!unsupported || mode === 'unrestricted'
  const label = unsupported
    ? 'Sandboxing unavailable. Unrestricted access is active.'
    : unrestricted
    ? 'Unrestricted access is active. Click to require approvals.'
    : 'Sandboxing is on. Click to allow unrestricted access.'
  const Icon = unrestricted ? LockKeyholeOpenIcon : LockKeyholeIcon

  const button = (
    <RippleButton
      onClick={unsupported ? undefined : () => void Result.from(onToggle).catch()}
      variant='stealth'
      size='icon'
      className={cn(
        'text-muted-foreground size-10',
        unrestricted && 'text-orange-500 dark:text-orange-400',
      )}
      aria-label={label}
      aria-pressed={unrestricted}
    >
      <Icon />
    </RippleButton>
  )
  if (!unsupported) {
    return <QuickTooltip text={label} className='max-w-dvw'>{button}</QuickTooltip>
  }
  return (
    <Dialog>
      <QuickTooltip text={label} className='max-w-dvw'>
        <Dialog.Trigger render={button} />
      </QuickTooltip>
      <Dialog.Content showCloseButton={false}>
        <Dialog.Title>Sandboxing unavailable</Dialog.Title>
        <Dialog.Description>
          This system cannot run the sandbox. Unrestricted access is active for this chat.
          Agents can run commands and change files anywhere your account permits.
        </Dialog.Description>
        <p className='text-muted-foreground text-sm'>{unsupported}</p>
        <Dialog.Footer>
          <Dialog.Close render={<RippleButton />}>Close</Dialog.Close>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}
