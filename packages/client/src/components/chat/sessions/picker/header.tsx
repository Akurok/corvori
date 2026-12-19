import { buttonVariants } from '@/components/ui/button'
import { LockKeyholeIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import type { UIModel } from '@/lib/chat'
import { cn } from '@/lib/utils'
import { parseModelReference } from '@cv/core/model-reference'
import type { Ref } from 'react'

import type { AgentItem } from '../agent-combobox'
import { SessionAvatar } from '../session-avatar'
import { PickerModelIcon } from './model-icon'

export type PickerPane = 'agents' | 'models'

type PickerHeaderProps = {
  agent?: AgentItem
  agentLoading: boolean
  model: UIModel | null
  modelLoading: boolean
  modelOverridden: boolean
  activePane?: PickerPane
  onNavigate: (pane: PickerPane) => void
  modelButtonRef: Ref<HTMLButtonElement>
}

export function PickerHeader({
  agent,
  agentLoading,
  model,
  modelLoading,
  modelOverridden,
  activePane,
  onNavigate,
  modelButtonRef,
}: PickerHeaderProps) {
  const agentName = agent?.name ?? (agentLoading ? 'Loading agent…' : 'No agent selected')
  const modelName = model?.label ?? (model && parseModelReference(model.id).modelId)
    ?? (modelLoading ? 'Loading model…' : 'No model selected')
  return (
    <header className='border-border shrink-0 border-b p-2'>
      <div
        role='group'
        aria-label='Current selection'
        className='flex items-center gap-1 sm:gap-2'
      >
        <SelectionLabel
          title={agentName}
          active={activePane === 'agents'}
          onClick={activePane ? () => onNavigate('agents') : undefined}
          label={`Show agents: ${agentName}`}
        >
          {agent && <SessionAvatar avatarId={agent.avatarId} noHover size='sm' />}
          <span className='line-clamp-2 min-w-0 text-left wrap-anywhere whitespace-normal'>
            {agentName}
          </span>
        </SelectionLabel>
        <span aria-hidden='true' className='text-muted-foreground'>/</span>
        <SelectionLabel
          title={model?.connectionName
            ? `${modelName} · ${model.connectionName}`
            : modelName}
          active={activePane === 'models'}
          onClick={activePane ? () => onNavigate('models') : undefined}
          label={`Show models: ${modelName}${modelOverridden ? ' (overridden)' : ''}`}
          buttonRef={modelButtonRef}
        >
          <PickerModelIcon id={model?.id} label={model?.label} />
          <span className='grid min-w-0 text-left'>
            <span className='line-clamp-2 wrap-anywhere whitespace-normal'>
              {modelName}
            </span>
            {model?.connectionName && (
              <span className='text-muted-foreground truncate text-xs leading-tight'>
                {model.connectionName}
              </span>
            )}
          </span>
          {modelOverridden && (
            <span title='Model (Overridden)' className='text-muted-foreground shrink-0'>
              <LockKeyholeIcon className='size-3.5' />
              <span className='sr-only'>Model (Overridden)</span>
            </span>
          )}
        </SelectionLabel>
      </div>
    </header>
  )
}

type SelectionLabelProps = {
  children: React.ReactNode
  title: string
  label: string
  active: boolean
  onClick?: () => void
  buttonRef?: Ref<HTMLButtonElement>
}

function SelectionLabel(
  { children, title, label, active, onClick, buttonRef }: SelectionLabelProps,
) {
  const className = 'h-auto min-h-11 min-w-0 shrink justify-start'
  if (!onClick) {
    return (
      <div title={title} className={cn(buttonVariants({ variant: 'plain' }), className)}>
        {children}
      </div>
    )
  }
  return (
    <RippleButton
      title={title}
      aria-label={label}
      aria-pressed={active}
      className={cn(className, 'rounded-lg', active && 'bg-primary/10 text-primary')}
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true })
        onClick()
      }}
      ref={buttonRef}
      variant='stealth'
    >
      {children}
    </RippleButton>
  )
}
