import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { BookmarkIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import { TrashButton } from '@/components/ui/trash-button'
import { useAccountId } from '@/hooks/account-scope'
import { newPrompt } from '@/lib/chat/prompts'
import { rewordStore } from '@/lib/chat/reword-store'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { MAX_PROMPT_NAME_CHARS } from '@cv/core/limits'
import { useMutation, useQuery } from 'convex/react'
import { useState, useSyncExternalStore } from 'react'

const VIEWS = [
  { value: 'recent', label: 'Recent' },
  { value: 'saved', label: 'Saved' },
] as const
const EMPTY: string[] = []

export function RewordPromptPicker({ onPick }: { onPick: (prompt: string) => void }) {
  const store = rewordStore(useAccountId())
  const { recents = EMPTY } = useSyncExternalStore(store.subscribe, store.get)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'recent' | 'saved'>('recent')
  const [savingPrompt, setSavingPrompt] = useState<string>()
  const saved = useQuery(api.prompts.list,
    open && view === 'saved' ? { scope: 'reword' } : 'skip')

  function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) {
      setView('recent')
      setSavingPrompt(undefined)
    }
  }

  function pick(prompt: string) {
    onPick(prompt)
    changeOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <Popover.Trigger
        render={<RippleButton size='sm' variant='stealth' type='button' />}
      >
        Prompts
      </Popover.Trigger>
      <Popover.Content align='end' className='w-72 p-3'>
        {savingPrompt
          ? (
            <SavePrompt
              prompt={savingPrompt}
              onCancel={() => setSavingPrompt(undefined)}
              onSaved={() => {
                setSavingPrompt(undefined)
                setView('saved')
              }}
            />
          )
          : (
            <>
              <Popover.Title className='sr-only'>Reword prompts</Popover.Title>
              <SegmentedSwitch
                aria-label='Prompt source'
                options={VIEWS}
                value={view}
                onChange={setView}
              />
              <ul className='max-h-64 space-y-1 overflow-y-auto'>
                {view === 'recent'
                  && recents.map((prompt) => (
                    <li key={prompt} className='flex items-center gap-1'>
                      <PromptRowButton label={prompt} onClick={() => pick(prompt)} />
                      <RippleButton
                        type='button'
                        size='icon-sm'
                        variant='stealth'
                        aria-label={`Save prompt: ${prompt}`}
                        onClick={() => setSavingPrompt(prompt)}
                      >
                        <BookmarkIcon />
                      </RippleButton>
                    </li>
                  ))}
                {view === 'saved'
                  && saved?.map(({ _id, item }) =>
                    'name' in item && (
                      <li key={_id} className='flex items-center gap-1'>
                        <PromptRowButton
                          label={item.name}
                          onClick={() => pick(item.content)}
                        />
                        <DeleteSavedPrompt promptId={_id} title={item.name} />
                      </li>
                    )
                  )}
              </ul>
              {view === 'recent' && (recents.length
                ? (
                  <RippleButton
                    type='button'
                    size='sm'
                    variant='stealth'
                    onClick={() => store.set({ recents: [] })}
                  >
                    Clear recents
                  </RippleButton>
                )
                : <p className='text-muted-foreground text-sm'>No recent prompts</p>)}
              {view === 'saved' && (
                <p role='status' className='text-muted-foreground empty:hidden'>
                  {saved === undefined
                    ? 'Loading saved prompts…'
                    : saved.length
                    ? ''
                    : 'No saved prompts'}
                </p>
              )}
            </>
          )}
      </Popover.Content>
    </Popover>
  )
}

function PromptRowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <RippleButton
      type='button'
      variant='stealth'
      size='sm'
      className='min-w-0 flex-1 justify-start'
      onClick={onClick}
    >
      <span className='truncate'>{label}</span>
    </RippleButton>
  )
}

type DeleteSavedPromptProps = {
  promptId: Id<'prompts'>
  title: string
}

function DeleteSavedPrompt({ promptId, title }: DeleteSavedPromptProps) {
  const remove = useMutation(api.prompts.remove)
  const [pending, setPending] = useState(false)

  async function deletePrompt() {
    setPending(true)
    try {
      await remove({ promptId })
    } catch (error) {
      toastError(error, 'Could not delete the prompt')
    } finally {
      setPending(false)
    }
  }

  return (
    <ConfirmDialog
      title='Delete prompt?'
      description={`“${title}” will be removed from your saved Reword prompts.`}
      confirmText='Delete'
      variant='destructive'
      onConfirm={deletePrompt}
    >
      <TrashButton
        type='button'
        size='icon-sm'
        aria-label={`Delete prompt: ${title}`}
        disabled={pending}
      />
    </ConfirmDialog>
  )
}

type SavePromptProps = {
  prompt: string
  onCancel: () => void
  onSaved: () => void
}

function SavePrompt({ prompt, onCancel, onSaved }: SavePromptProps) {
  const [title, setTitle] = useState('')
  const [pending, setPending] = useState(false)
  const create = useMutation(api.prompts.create)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!title.trim() || pending) return
    setPending(true)
    try {
      await create({
        scope: 'reword',
        item: newPrompt({ name: title.trim(), content: prompt, role: 'user' }),
      })
      onSaved()
    } catch (error) {
      toastError(error, 'Could not save the prompt')
    } finally {
      setPending(false)
    }
  }

  return (
    <form className='flex flex-col gap-2' onSubmit={save}>
      <Popover.Title className='text-sm'>Save prompt</Popover.Title>
      <Input
        autoFocus
        aria-label='Prompt title'
        maxLength={MAX_PROMPT_NAME_CHARS}
        onChange={(event) => setTitle(event.target.value)}
        placeholder='Prompt title'
        value={title}
      />
      <div className='flex justify-end gap-1'>
        <RippleButton
          type='button'
          variant='stealth'
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </RippleButton>
        <RippleButton type='submit' disabled={!title.trim() || pending}>
          Save
        </RippleButton>
      </div>
    </form>
  )
}
