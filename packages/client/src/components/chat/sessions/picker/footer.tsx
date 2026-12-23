import { BrainIcon, FoldHorizontalIcon, LockKeyholeIcon, UnfoldHorizontalIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { ToggleGroup } from '@/components/ui/toggle-group'
import type { ActiveModelSettingsState } from '@/hooks/chat/model-settings'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { defaultModelReasoning, normalizeReasoningEffort } from '@cv/core/model-reasoning'

import { reasoningEffortOptions } from '../../models/reasoning-options'

type PickerFooterProps = {
  settings?: ActiveModelSettingsState
  disabled: boolean
  expanded: boolean
  mobile: boolean
  onToggleLayout?: () => void
}

export function PickerFooter({
  settings,
  disabled,
  expanded,
  mobile,
  onToggleLayout,
}: PickerFooterProps) {
  const hasReasoning = settings?.model && settings.model.reasoning?.type !== 'none'
  if (!hasReasoning && !onToggleLayout) return null
  const LayoutIcon = expanded ? FoldHorizontalIcon : UnfoldHorizontalIcon
  const layoutLabel = expanded ? 'Collapse to one panel' : 'Expand to two panels'

  return (
    <footer className='border-border flex shrink-0 items-end justify-end gap-2 border-t px-2.5 py-2'>
      {hasReasoning && (
        <ReasoningButtons
          settings={settings}
          disabled={disabled}
          size={mobile ? undefined : 'sm'}
        />
      )}
      {onToggleLayout && (
        <RippleButton
          aria-label={layoutLabel}
          title={layoutLabel}
          size='icon-sm'
          variant='stealth'
          onClick={onToggleLayout}
        >
          <LayoutIcon />
        </RippleButton>
      )}
    </footer>
  )
}

type ReasoningButtonsProps = {
  settings: ActiveModelSettingsState
  disabled: boolean
  size?: React.ComponentProps<typeof ToggleGroup.Item>['size']
}

function ReasoningButtons({ settings, disabled, size }: ReasoningButtonsProps) {
  const { model, reasoningEffort, reasoningOverridden, editable, setReasoningEffort } =
    settings
  const reasoning = model?.reasoning ?? defaultModelReasoning()
  const binary = reasoning.type === 'binary'

  const options = binary
    ? [{ value: 'auto', label: 'On' }, { value: 'none', label: 'Off' }] as const
    : reasoningEffortOptions(model)
  const value = normalizeReasoningEffort(reasoningEffort, reasoning)
  // Leave room for the gap and the press spring in the full-width binary row.
  const restingWidth = binary ? 'min(10rem, 50cqw - 0.5rem)' : 'clamp(3rem, 13cqw, 6rem)'

  return (
    <div className='flex min-w-0 flex-1 items-start gap-2'>
      <span
        aria-hidden
        title={reasoningOverridden ? 'Reasoning (Overridden)' : 'Reasoning'}
        className={cn(
          'text-muted-foreground flex shrink-0 items-center gap-0.5 pl-1',
          size === 'sm' ? 'h-8' : 'h-11',
        )}
      >
        <BrainIcon className='size-4.5' />
        {reasoningOverridden && <LockKeyholeIcon className='size-3' />}
      </span>
      <ToggleGroup
        wrap={!binary}
        className='@container w-full min-w-0'
        aria-label='Reasoning'
        aria-description={reasoningOverridden ? 'Overridden by agent' : undefined}
        disabled={disabled || !editable || reasoningOverridden}
        onValueChange={([next]) => {
          const option = options.find((option) => option.value === next)
          if (!option) return
          void setReasoningEffort(option.value).catch((error) =>
            toastError(error, 'Could not change reasoning')
          )
        }}
        value={[value]}
      >
        {options.map((option) => (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            size={size}
            restingWidth={restingWidth}
          >
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup>
    </div>
  )
}
