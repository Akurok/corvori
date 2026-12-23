import type { ReasoningEffort, UIModel } from '@/lib/chat'
import { DEFAULT_REASONING_TIERS } from '@cv/core/model-reasoning'

export const REASONING_OPTIONS: { value: ReasoningEffort; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' },
  { value: 'max', label: 'Max' },
]

export function reasoningEffortOptions(model: UIModel | null) {
  const reasoning = model?.reasoning
  const tiers = new Set(
    reasoning?.type === 'effort' ? reasoning.efforts : DEFAULT_REASONING_TIERS,
  )
  return REASONING_OPTIONS.filter(({ value }) =>
    value === 'auto' || value === 'none' || tiers.has(value)
  )
}
