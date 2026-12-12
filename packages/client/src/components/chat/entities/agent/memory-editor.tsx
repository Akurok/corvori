import { InputGroup, TooltipButton } from '@/components/ui'
import { ExpandableDescription } from '@/components/ui/expandable-description'
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from '@/components/ui/icons'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { MemoryChange } from '@cv/convex/validators/memories'
import { MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { useMutation } from 'convex/react'
import { memo, useState } from 'react'

type MemoryBankProps = { agentId: Id<'agents'> }

export function NewMemory({ agentId }: MemoryBankProps) {
  const [text, setText] = useState('')
  const { change, busy, error } = useMemoryChange(agentId)

  async function add() {
    if (await change({ kind: 'add', text })) setText('')
  }

  return (
    <div className='grid shrink-0 gap-2'>
      <MemoryEditor
        text={text}
        busy={busy}
        onTextChange={setText}
        onSave={() => void add()}
      />
      {error && <p role='alert' className='text-destructive text-sm'>{error}</p>}
    </div>
  )
}

type MemoryEditorProps = {
  text: string
  busy: boolean
  onTextChange: (text: string) => void
  onSave: () => void
  onCancel?: () => void
}

function MemoryEditor({ text, busy, onTextChange, onSave, onCancel }: MemoryEditorProps) {
  const editing = !!onCancel
  const action = editing ? 'Save memory' : 'Add memory'

  return (
    <InputGroup disabled={busy}>
      <InputGroup.Textarea
        autoFocus={editing}
        aria-label={editing ? 'Edit memory text' : 'New memory'}
        placeholder={editing ? undefined : 'Write a memory…'}
        className={editing ? 'max-h-40' : 'max-h-24'}
        value={text}
        maxLength={MEMORY_TEXT_LIMIT}
        onChange={(event) => onTextChange(event.currentTarget.value)}
      />
      <InputGroup.Addon align='inline-end' className='shrink-0 gap-1 self-end pb-2'>
        {onCancel && (
          <InputGroup.Button
            size='icon-sm'
            className='size-7'
            variant='stealth'
            aria-label='Cancel edit'
            title='Cancel edit'
            onClick={onCancel}
          >
            <XIcon />
          </InputGroup.Button>
        )}
        <InputGroup.Button
          size='icon-sm'
          className='size-7'
          aria-label={action}
          title={action}
          disabled={!text.trim()}
          onClick={onSave}
        >
          {editing ? <CheckIcon /> : <PlusIcon />}
        </InputGroup.Button>
      </InputGroup.Addon>
    </InputGroup>
  )
}

type MemoryRowProps = MemoryBankProps & { record: Doc<'agentMemories'> }
type MemoryDraft = Pick<Doc<'agentMemories'>, 'text' | 'revision'>

export const MemoryRow = memo(function MemoryRow({ agentId, record }: MemoryRowProps) {
  const [draft, setDraft] = useState<MemoryDraft>()
  const { change, busy, error, clearError } = useMemoryChange(agentId)

  function edit() {
    clearError()
    setDraft({ text: record.text, revision: record.revision })
  }

  async function save(next: MemoryDraft) {
    if (await change({ kind: 'edit', id: record._id, ...next })) {
      setDraft(undefined)
    }
  }

  function cancel() {
    clearError()
    setDraft(undefined)
  }

  return (
    <li className='space-y-1 py-2'>
      {draft
        ? (
          <MemoryEditor
            text={draft.text}
            busy={busy}
            onTextChange={(text) => setDraft({ ...draft, text })}
            onSave={() => void save(draft)}
            onCancel={cancel}
          />
        )
        : (
          <div className='grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2'>
            <div className='py-1'>
              <ExpandableDescription
                description={record.text}
                className='text-foreground whitespace-pre-wrap'
              />
            </div>
            <div className='flex items-center gap-1'>
              <TooltipButton
                type='button'
                size='icon-sm'
                variant='stealth'
                tooltip='Edit memory'
                disabled={busy}
                onClick={edit}
              >
                <PencilIcon />
              </TooltipButton>
              <TooltipButton
                type='button'
                size='icon-sm'
                variant='stealth'
                tooltip='Delete memory'
                disabled={busy}
                onClick={() =>
                  void change({
                    kind: 'delete',
                    id: record._id,
                    revision: record.revision,
                  })}
              >
                <TrashIcon />
              </TooltipButton>
            </div>
          </div>
        )}
      {error && <p role='alert' className='text-destructive text-sm'>{error}</p>}
    </li>
  )
})

function useMemoryChange(agentId: Id<'agents'>) {
  const mutate = useMutation(api.memories.change)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function change(input: MemoryChange) {
    setBusy(true)
    setError('')
    try {
      await mutate({ agentId, change: input })
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save memory')
      return false
    } finally {
      setBusy(false)
    }
  }

  return { change, busy, error, clearError: () => setError('') }
}
