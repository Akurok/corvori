import { InputGroup, TooltipButton } from '@/components/ui'
import { ExpandableDescription } from '@/components/ui/expandable-description'
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from '@/components/ui/icons'
import { MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { memo, useState } from 'react'

import type { MemoryItem } from './memory-draft'

export function NewMemory({ onAdd }: { onAdd: (text: string) => void }) {
  const [text, setText] = useState('')

  function add() {
    onAdd(text)
    setText('')
  }

  return <MemoryEditor text={text} onTextChange={setText} onSave={add} />
}

type MemoryEditorProps = {
  text: string
  onTextChange: (text: string) => void
  onSave: () => void
  onCancel?: () => void
}

function MemoryEditor({ text, onTextChange, onSave, onCancel }: MemoryEditorProps) {
  const editing = !!onCancel
  const action = editing ? 'Save memory' : 'Add memory'

  return (
    <InputGroup className='shrink-0'>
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

type MemoryRowProps = {
  item: MemoryItem
  onChange: (item: MemoryItem, text: string | null) => void
}

export const MemoryRow = memo(function MemoryRow({ item, onChange }: MemoryRowProps) {
  const [editing, setEditing] = useState<{ item: MemoryItem; text: string }>()

  function save() {
    if (!editing) return
    onChange(editing.item, editing.text)
    setEditing(undefined)
  }

  return (
    <li className='space-y-1 py-2'>
      {editing
        ? (
          <MemoryEditor
            text={editing.text}
            onTextChange={text => setEditing({ ...editing, text })}
            onSave={save}
            onCancel={() => setEditing(undefined)}
          />
        )
        : (
          <div className='grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2'>
            <div className='py-1'>
              <ExpandableDescription
                description={item.value.text}
                className='text-foreground whitespace-pre-wrap'
              />
            </div>
            <div className='flex items-center gap-1'>
              <TooltipButton
                type='button'
                size='icon-sm'
                variant='stealth'
                tooltip='Edit memory'
                onClick={() => setEditing({ item, text: item.value.text })}
              >
                <PencilIcon />
              </TooltipButton>
              <TooltipButton
                type='button'
                size='icon-sm'
                variant='stealth'
                tooltip='Delete memory'
                onClick={() => onChange(item, null)}
              >
                <TrashIcon />
              </TooltipButton>
            </div>
          </div>
        )}
    </li>
  )
})
