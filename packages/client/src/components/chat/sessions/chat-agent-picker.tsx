import './picker/picker.css'

import { ChevronDownIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Sheet } from '@/components/ui/sheet'
import { useBreakpoint } from '@/hooks/breakpoint'
import { useActiveModelSettings } from '@/hooks/chat/model-settings'
import { useAgentPicker } from '@/hooks/chat/participants'
import { usePickerOrganization } from '@/hooks/chat/picker-data'
import { useProviderDiscoveryCoordinator } from '@/hooks/chat/provider-discovery'
import { useActiveSession, useActiveSessionId } from '@/hooks/chat/session'
import { useKeyboardViewport } from '@/hooks/keyboard-inset'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { type AgentItem, AgentItemLabel } from './agent-combobox'
import { PickerFooter } from './picker/footer'
import type { PickerEntry } from './picker/groups'
import { PickerHeader, type PickerPane } from './picker/header'
import { usePickerListState } from './picker/list-position'
import { PickerPanes } from './picker/panes'
import { AgentsPickerView, ModelsPickerView } from './picker/views'

type ChatAgentPickerProps = {
  className?: string
  fallbackAgent?: AgentItem
}

export function ChatAgentPicker({ className, fallbackAgent }: ChatAgentPickerProps) {
  const agentPicker = useAgentPicker()
  const activeSessionId = useActiveSessionId()
  const session = useActiveSession()
  const modelSettings = useActiveModelSettings()
  const organization = usePickerOrganization()
  const mobile = useBreakpoint('md')
  const keyboard = useKeyboardViewport()
  const [trackedSessionId, setTrackedSessionId] = useState(activeSessionId)
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [pane, setPane] = useState<PickerPane>('agents')
  const [showAll, setShowAll] = useState(false)
  const [changing, setChanging] = useState<'agent' | 'model'>()
  if (trackedSessionId !== activeSessionId) {
    setTrackedSessionId(activeSessionId)
    if (open) setOpen(false)
    if (pane !== 'agents') setPane('agents')
    if (showAll) setShowAll(false)
    if (changing !== undefined) setChanging(undefined)
  }
  const agentList = usePickerListState()
  const modelList = usePickerListState()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const modelButtonRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)

  const singlePane = mobile || collapsed
  const showingModels = singlePane && pane === 'models'
  const agentsVisible = open && !showingModels
  const modelsVisible = open && (!singlePane || showingModels)
  useProviderDiscoveryCoordinator(modelsVisible)

  const { selectedId, options, linkedIds, loading: agentsLoading } = agentPicker
  const selectedAgent = options.find((option) => option.id === selectedId)
    ?? (fallbackAgent?.id === selectedId ? fallbackAgent : undefined)
  const modelLoading = agentsLoading || modelSettings.loading
  const modelPending = Boolean(changing) || modelLoading
  const modelLocked = modelPending || !modelSettings.editable
    || modelSettings.modelOverridden

  function changeOpen(
    nextOpen: boolean,
    details: { reason: string; cancel: () => void },
  ) {
    if (!nextOpen && showingModels && details.reason === 'escape-key') {
      details.cancel()
      setPane('agents')
      modelButtonRef.current?.focus({ preventScroll: true })
      return
    }
    if (nextOpen) {
      setPane('agents')
      agentList.reset()
      modelList.reset()
    }
    setOpen(nextOpen)
  }

  const chooseStateRef = useRef({
    changing,
    modelLocked,
    selectedId,
    selectAgent: agentPicker.select,
    setModel: modelSettings.setModel,
  })
  useLayoutEffect(() => {
    chooseStateRef.current = {
      changing,
      modelLocked,
      selectedId,
      selectAgent: agentPicker.select,
      setModel: modelSettings.setModel,
    }
  })

  const choose = useCallback((entry: PickerEntry) => {
    const current = chooseStateRef.current
    if (current.changing) return
    const { kind, ref } = entry.identity
    if (kind === 'model' && current.modelLocked) return
    setChanging(kind)
    const selection = kind === 'agent'
      ? current.selectAgent(ref === current.selectedId ? '' : ref)
      : current.setModel(ref)
    void selection
      .catch((error) => toastError(error, `Could not select the ${kind}`))
      .finally(() => setChanging(undefined))
  }, [])

  const trigger = (
    <RippleButton
      aria-label='Select agent'
      className={cn('text-muted-foreground min-w-0 shrink justify-start', className)}
      ref={triggerRef}
      variant='stealth'
    >
      <AgentItemLabel agent={selectedAgent} />
      <ChevronDownIcon />
    </RippleButton>
  )
  const content = (
    <>
      <PickerHeader
        agent={selectedAgent}
        agentLoading={agentsLoading}
        model={modelLoading ? null : modelSettings.model}
        modelLoading={modelLoading || changing === 'agent'}
        modelOverridden={!modelLoading && modelSettings.modelOverridden}
        activePane={singlePane ? pane : undefined}
        onNavigate={setPane}
        modelButtonRef={modelButtonRef}
      />
      <PickerPanes
        compact={singlePane}
        showModels={showingModels}
        agents={
          <AgentsPickerView
            options={options}
            sessionId={session?._id}
            canFilter={agentPicker.inSession && linkedIds.size > 0}
            showAll={showAll}
            onScopeChange={setShowAll}
            selected={selectedId}
            organization={organization?.agent}
            loading={agentsLoading}
            pending={Boolean(changing)}
            visible={agentsVisible}
            state={agentList}
            onSelect={choose}
          />
        }
        models={
          <ModelsPickerView
            organization={organization?.model}
            selected={modelLoading ? undefined : modelSettings.model?.id}
            selectionReady={!modelLoading}
            pending={modelLocked}
            visible={modelsVisible}
            state={modelList}
            onSelect={choose}
          />
        }
      />
      <PickerFooter
        settings={modelLoading ? undefined : modelSettings}
        disabled={modelPending}
        expanded={!singlePane}
        mobile={mobile}
        onToggleLayout={mobile ? undefined : () => setCollapsed((value) => !value)}
      />
    </>
  )

  if (mobile) {
    return (
      <Sheet.Root open={open} onOpenChange={changeOpen}>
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
    <Popover open={open} onOpenChange={changeOpen}>
      <Popover.Trigger render={trigger} />
      <Popover.Content
        ref={popupRef}
        align='start'
        side='top'
        aria-label='Composer picker'
        initialFocus={(type) => {
          if (type === 'touch') return false
          const search = popupRef.current?.querySelector<HTMLInputElement>(
            'section:not([inert]) [type="search"]',
          )
          if (!search) return true
          search.focus({ preventScroll: true })
          return false
        }}
        finalFocus={triggerRef}
        className={cn(
          'h-[min(31rem,var(--available-height,31rem))] gap-0 overflow-hidden rounded-2xl p-0',
          collapsed ? 'w-97.5' : 'w-170',
        )}
      >
        {content}
      </Popover.Content>
    </Popover>
  )
}
