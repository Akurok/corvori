import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Sheet } from '@/components/ui/sheet'
import { useBreakpoint } from '@/hooks/breakpoint'
import { useActiveModelSettings, useAgentPicker } from '@/hooks/chat'
import { useActiveSession } from '@/hooks/chat/session'
import { useKeyboardViewport } from '@/hooks/keyboard-inset'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import { useQuery } from 'convex/react'
import { ChevronDownIcon } from '@/components/ui/icons'
import { useLayoutEffect, useRef, useState } from 'react'

import { type AgentItem, AgentItemLabel } from './agent-combobox'
import type { PickerEntry } from './picker/groups'
import { PickerPanes } from './picker/panes'
import { AgentsPickerView, ModelsPickerView } from './picker/views'

type ChatAgentPickerProps = {
  className?: string
  fallbackAgent?: AgentItem
  draft?: { selectedId?: string; select: (id: string) => void }
}

export function ChatAgentPicker({ className, fallbackAgent, draft }: ChatAgentPickerProps) {
  const picker = useAgentPicker()
  const { inSession, options, linkedIds, select } = picker
  const selectedId = draft ? draft.selectedId : picker.selectedId
  const session = useActiveSession()
  const modelSettings = useActiveModelSettings()
  const compact = useBreakpoint('md')
  const keyboard = useKeyboardViewport()
  const [visibility, setVisibility] = useState<'closed' | 'open' | 'closing'>('closed')
  const [showAll, setShowAll] = useState(false)
  const [showModels, setShowModels] = useState(false)
  const [changingModel, setChangingModel] = useState(false)
  const pendingAgent = useRef<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const browseRef = useRef<HTMLButtonElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const returnToBrowse = useRef(false)
  const open = visibility === 'open'
  const organization = useQuery(
    api.settings.getUserCategories,
    visibility === 'closed' ? 'skip' : {},
  )
  const canChangeModel = !draft && modelSettings.editable && !modelSettings.modelOverridden
  const activeModelPane = !draft && compact && showModels

  useLayoutEffect(() => {
    if (activeModelPane) backRef.current?.focus({ preventScroll: true })
    else if (returnToBrowse.current) {
      browseRef.current?.focus({ preventScroll: true })
      returnToBrowse.current = false
    }
  }, [activeModelPane])

  function navigateBack() {
    returnToBrowse.current = true
    setShowModels(false)
  }

  function close() {
    setVisibility('closing')
  }

  function changeOpen(
    nextOpen: boolean,
    details: { reason: string; cancel: () => void },
  ) {
    if (!nextOpen && activeModelPane && details.reason === 'escape-key') {
      details.cancel()
      navigateBack()
      return
    }
    if (nextOpen) {
      setShowModels(false)
      setVisibility('open')
    } else close()
  }

  function afterOpenChange(nextOpen: boolean) {
    if (nextOpen) return
    setVisibility((current) => current === 'closing' ? 'closed' : current)
    if (pendingAgent.current === null) return
    const next = pendingAgent.current
    pendingAgent.current = null
    if (draft) return draft.select(next)
    void select(next).catch((error) => toastError(error, 'Could not select the agent'))
  }

  function chooseAgent(entry: PickerEntry) {
    pendingAgent.current = entry.identity.ref === selectedId ? '' : entry.identity.ref
    close()
  }

  async function chooseModel(entry: PickerEntry) {
    if (changingModel || !canChangeModel) return
    setChangingModel(true)
    try {
      await modelSettings.setModel(entry.identity.ref)
    } catch (error) {
      toastError(error, 'Could not select the model')
    } finally {
      setChangingModel(false)
    }
  }

  const agents = (
    <AgentsPickerView
      options={options}
      sessionId={session?._id}
      canFilter={inSession && linkedIds.size > 0}
      showAll={showAll}
      onScopeChange={setShowAll}
      selected={selectedId}
      organization={organization?.agent}
      onSelect={chooseAgent}
      onClose={compact ? close : undefined}
      browse={!draft && compact
        ? {
          model: modelSettings.model,
          ref: browseRef,
          onClick: () => setShowModels(true),
        }
        : undefined}
    />
  )
  const modelPane = (
    <ModelsPickerView
      compact={compact}
      settings={modelSettings}
      organization={organization?.model}
      onSelect={(entry) => void chooseModel(entry)}
      onClose={close}
      onBack={compact ? navigateBack : undefined}
      backRef={backRef}
      discover={open && (!compact || activeModelPane)}
      pending={changingModel}
    />
  )
  const trigger = (
    <RippleButton
      aria-label='Select agent'
      className={cn('text-muted-foreground min-w-0 shrink justify-start', className)}
      ref={triggerRef}
      variant='stealth'
    >
      <AgentItemLabel
        agent={options.find((option) => option.id === selectedId) ?? fallbackAgent}
      />
      <ChevronDownIcon />
    </RippleButton>
  )
  const content = (
    <PickerPanes
      compact={!!draft || compact}
      showModels={activeModelPane}
      agents={agents}
      models={draft ? null : modelPane}
    />
  )

  if (compact) {
    return (
      <Sheet.Root
        open={open}
        onOpenChange={changeOpen}
        onOpenChangeComplete={afterOpenChange}
      >
        <Sheet.Trigger render={trigger} />
        <Sheet.Content
          side='bottom'
          aria-label='Composer picker'
          className='gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)]'
          finalFocus={triggerRef}
          initialFocus={false}
          showCloseButton={false}
          style={{
            bottom: keyboard.bottomInset,
            height: `min(31rem, ${keyboard.height ? `${keyboard.height}px` : '90dvh'})`,
          }}
        >
          {content}
        </Sheet.Content>
      </Sheet.Root>
    )
  }

  return (
    <Popover open={open} onOpenChange={changeOpen} onOpenChangeComplete={afterOpenChange}>
      <Popover.Trigger render={trigger} />
      <Popover.Content
        align='start'
        side='top'
        aria-label='Composer picker'
        finalFocus={triggerRef}
        className={cn(
          'h-[min(31rem,var(--available-height,31rem))] gap-0 overflow-hidden rounded-2xl p-0',
          draft ? 'w-[340px]' : 'w-[680px]',
        )}
      >
        {content}
      </Popover.Content>
    </Popover>
  )
}
