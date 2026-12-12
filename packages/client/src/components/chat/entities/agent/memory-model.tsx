import { Dialog, RadioGroup, RippleButton, SettingsAlert, SettingsList, WavyProgressBar } from '@/components/ui'
import { useIsAdmin } from '@/hooks/chat/tools'
import { api } from '@cv/convex/_generated/api'
import { downloadBytes, memoryModels, type ModelId, modelIds } from '@cv/core/memory-model'
import { errorMessage } from '@cv/core/utils/errors'
import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useState } from 'react'

type Status = FunctionReturnType<typeof api.memories.model>
type View = 'choose' | 'disable' | 'progress'
type DialogProps = { state: Status; view: View; close: () => void }

type ModelSwitchProps = {
  state: Status
  model: ModelId
  open: (view: View) => void
}

function ModelSwitch({ state, model, open }: ModelSwitchProps) {
  const start = useMutation(api.memories.start)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  async function toggle(enabled: boolean) {
    if (!enabled) return open('disable')
    if (!state.installed.includes(model)) return open('choose')
    setBusy(true)
    setProblem(undefined)
    try {
      await start({ model, download: false })
    } catch (err) {
      setProblem(errorMessage(err) ?? 'Could not enable embeddings.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsList.Switch
      label='Enable embeddings'
      checked={!!state.active}
      disabled={busy || (!state.active && !!state.operation)}
      description={problem}
      onCheckedChange={enabled => void toggle(enabled)}
    />
  )
}

export function MemoryModel({ state }: { state: Status }) {
  const admin = useIsAdmin()
  const [view, setView] = useState<View>()
  const { active, selected, operation, failure } = state
  const disabled = !active && !operation
  const choose = () => setView(operation ? 'progress' : 'choose')
  const setupStatus = operation
    ? 'Setting up ' + memoryModels[operation.model].label + '…'
    : undefined
  return (
    <>
      {!selected && (
        <SettingsAlert
          variant='warning'
          action={admin && (
            <SettingsAlert.Action onClick={choose}>
              {operation ? 'View progress' : 'Download'}
            </SettingsAlert.Action>
          )}
        >
          {setupStatus ?? 'Memories need an embedding model.'}
        </SettingsAlert>
      )}
      {selected && (
        <SettingsList>
          {admin && <ModelSwitch state={state} model={selected} open={setView} />}
          <SettingsList.Item
            label={memoryModels[selected].label}
            disabled={disabled}
            unclickable
            unhoverable
            description={setupStatus}
          >
            {admin && (
              <RippleButton
                size='sm'
                variant='outline'
                disabled={disabled}
                onClick={choose}
              >
                {operation ? 'View progress' : 'Change embedding model'}
              </RippleButton>
            )}
          </SettingsList.Item>
        </SettingsList>
      )}
      {!admin && state.failed && (
        <SettingsAlert variant='warning'>
          Embedding setup failed. An admin can retry it.
        </SettingsAlert>
      )}
      {failure && (
        <SettingsAlert
          action={
            <SettingsAlert.Action variant='error' onClick={() => setView('progress')}>
              Retry
            </SettingsAlert.Action>
          }
        >
          {failure.message}
        </SettingsAlert>
      )}
      {admin && view && (
        <ModelDialog state={state} view={view} close={() => setView(undefined)} />
      )}
    </>
  )
}

function downloadSize(model: ModelId) {
  return Math.round(downloadBytes(model) / 1e6) + ' MB'
}

type ModelOptionsProps = {
  state: Status
  value: ModelId
  onChange: (model: ModelId) => void
}

function ModelOptions({ state, value, onChange }: ModelOptionsProps) {
  return (
    <RadioGroup value={value} onValueChange={onChange} aria-label='Embedding model'>
      {modelIds.map(id => {
        const active = state.active?.model === id
        const status = active
          ? 'Active'
          : state.installed.includes(id)
          ? 'Installed'
          : downloadSize(id)
        return (
          <RadioGroup.Item
            key={id}
            value={id}
            disabled={active}
            nativeButton
            render={<RippleButton variant='stealth' size={null} />}
            className='border-border data-checked:border-m3-primary data-checked:bg-m3-primary/10 grid w-full grid-cols-[auto_minmax(0,1fr)] rounded-lg border px-3 py-2.5 text-left whitespace-normal'
          >
            <span className='flex items-center justify-between gap-2'>
              <span className='leading-snug'>
                {memoryModels[id].label}
                <span className='text-muted-foreground mt-0.5 block text-xs font-normal'>
                  Multilingual · {id === 'harrier' ? 'Recommended' : 'Faster on CPU'}
                </span>
              </span>
              <span className='text-muted-foreground shrink-0 text-xs font-normal'>
                {status}
              </span>
            </span>
          </RadioGroup.Item>
        )
      })}
    </RadioGroup>
  )
}

function ModelProgress({ state, count }: { state: Status; count?: number | null }) {
  const op = state.operation
  if (!op) {
    const failure = state.failure
    return (
      <p role='status'>
        {failure
          ? memoryModels[failure.model].label + ' · ' + failure.message
          : 'Setup stopped.'}
        {failure?.download && (
          <span className='block'>
            Retrying will download {downloadSize(failure.model)}.
          </span>
        )}
      </p>
    )
  }
  const size = downloadBytes(op.model)
  const indexing = op.phase === 'index'
  const total = count == null || count < (op.processed ?? 0) ? undefined : count
  const downloaded = op.bytes ? op.bytes / size : undefined
  const indexed = total && op.processed != null ? op.processed / total : undefined
  return (
    <div role='status' className='grid gap-2 text-sm'>
      <strong>{memoryModels[op.model].label}</strong>
      <p>
        {indexing
          ? 'Model verified'
          : downloaded != null
          ? 'Downloading · ' + Math.floor(100 * downloaded) + '%'
          : 'Preparing model…'}
      </p>
      {indexing && (
        <p>Indexing memories · {op.processed}{total != null ? ' of ' + total : ''}</p>
      )}
      <WavyProgressBar
        key={op.phase}
        aria-label={indexing ? 'Indexing' : 'Downloading'}
        value={indexing ? indexed : downloaded}
      />
      <p className='text-muted-foreground'>
        You can close this dialog. Setup continues in the background.
      </p>
    </div>
  )
}

function confirmLabel(state: Status, model: ModelId) {
  if (!state.installed.includes(model)) {
    return 'Download · ' + downloadSize(model)
  }
  return state.selected === model ? 'Enable' : 'Re-index memories'
}

function indexNotice(state: Status, model: ModelId, count?: number | null) {
  if (count === 0) return
  if (state.selected === model) return 'Only missing or changed memories need indexing.'
  if (count == null) return 'All saved memories will be indexed in the background.'
  if (count === 1) return 'One saved memory will be indexed in the background.'
  return 'All ' + count + ' saved memories will be indexed in the background.'
}

function useSetup({ state, view, close }: DialogProps) {
  const [model, setModel] = useState<ModelId>(state.active?.model === 'harrier'
    ? 'granite'
    : state.active
    ? 'harrier'
    : state.selected ?? 'harrier')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [started, setStarted] = useState(false)
  const start = useMutation(api.memories.start)
  const retry = useMutation(api.memories.retry)
  const cancel = useMutation(api.memories.cancel)
  const disable = useMutation(api.memories.disable)
  const count = useQuery(api.memories.count)
  const off = view === 'disable'
  const progress = !off && (view === 'progress' || !!state.operation || started)
  const { operation, failure } = state
  const title = off
    ? 'Disable embeddings?'
    : progress
    ? 'Embedding setup'
    : !state.installed.length
    ? 'Download an embedding model'
    : 'Choose an embedding model'

  async function submit() {
    setBusy(true)
    setProblem(undefined)
    try {
      if (off) await disable({})
      else if (operation) await cancel({ id: operation.id })
      else if (progress && failure) {
        await retry({ id: failure.id, download: failure.download })
      } else await start({ model, download: !state.installed.includes(model) })
      if (off || operation) close()
      else setStarted(true)
    } catch (err) {
      setProblem(errorMessage(err) ?? 'Could not update the embedding model.')
    } finally {
      setBusy(false)
    }
  }

  function actionLabel() {
    if (off) return 'Disable embeddings'
    if (operation) return 'Cancel setup'
    if (!progress) return confirmLabel(state, model)
    if (!failure) return
    return failure.download ? 'Retry download' : 'Retry'
  }

  return {
    model,
    setModel,
    count,
    busy,
    problem,
    submit,
    off,
    progress,
    title,
    label: actionLabel(),
  }
}

function ModelDialog(props: DialogProps) {
  const { state, close } = props
  const { model, setModel, count, busy, problem, submit, off, progress, title, label } =
    useSetup(props)
  const notice = indexNotice(state, model, count)
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) close()
      }}
    >
      <Dialog.Content
        className='max-h-[90dvh] overflow-y-auto rounded-2xl'
        showCloseButton={false}
      >
        <Dialog.Header className='pb-0'>
          <Dialog.Title>{title}</Dialog.Title>
          {!progress && (
            <Dialog.Description className='text-muted-foreground'>
              {off
                ? 'This turns off semantic search, automatic recall and memory tools for every agent and account. Setup will stop. Saved memories and downloads stay on disk.'
                : 'Choose a text embedding model.'}
            </Dialog.Description>
          )}
        </Dialog.Header>
        {progress ? <ModelProgress state={state} count={count} /> : !off && (
          <>
            <ModelOptions state={state} value={model} onChange={setModel} />
            {notice && <p className='text-muted-foreground text-sm'>{notice}</p>}
          </>
        )}
        {!off && state.active && (!progress || state.operation) && (
          <p className='text-sm'>
            {memoryModels[state.active.model].label}{' '}
            stays active until the new index is ready.
          </p>
        )}
        {problem && <p role='alert' className='text-destructive text-sm'>{problem}</p>}
        <Dialog.Footer>
          <RippleButton type='button' variant='stealth' onClick={close}>
            {progress ? 'Close' : 'Cancel'}
          </RippleButton>
          {label && (
            <RippleButton type='button' disabled={busy} onClick={() => void submit()}>
              {label}
            </RippleButton>
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}
