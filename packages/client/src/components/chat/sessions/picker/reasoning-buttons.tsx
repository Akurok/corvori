import { ToggleGroup } from '@/components/ui/toggle-group'
import type { ActiveModelSettingsState } from '@/hooks/chat/model-settings'
import { toastError } from '@/lib/notifications'
import { defaultModelReasoning, normalizeReasoningEffort } from '@cv/core/model-reasoning'

import { reasoningEffortOptions } from '../../models/reasoning-options'

type ReasoningButtonsProps = {
  settings: ActiveModelSettingsState
  disabled?: boolean
  size?: React.ComponentProps<typeof ToggleGroup.Item>['size']
}

export function ReasoningButtons({ settings, disabled, size }: ReasoningButtonsProps) {
  const { model, reasoningEffort, reasoningOverridden, editable, setReasoningEffort } =
    settings
  const reasoning = model?.reasoning ?? defaultModelReasoning()
  if (reasoning.type === 'none') return null

  const options = reasoning.type === 'binary'
    ? [{ value: 'auto', label: 'On' }, { value: 'none', label: 'Off' }] as const
    : reasoningEffortOptions(model)
  const value = normalizeReasoningEffort(reasoningEffort, reasoning)

  return (
    <div className='border-border grid shrink-0 gap-1 border-t pt-2'>
      <span className='text-muted-foreground text-xs'>
        {reasoningOverridden ? 'Reasoning (Overridden)' : 'Reasoning'}
      </span>
      <ToggleGroup
        wrap
        aria-label='Reasoning'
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
          <ToggleGroup.Item key={option.value} value={option.value} size={size}>
            {option.label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup>
    </div>
  )
}
