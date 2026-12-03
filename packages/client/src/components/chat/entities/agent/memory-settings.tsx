import { Dialog, RippleButton, SettingsList, Textarea } from '@/components/ui'
import { api } from '@cv/convex/_generated/api'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { MemoryChange } from '@cv/convex/validators/memories'
import { MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { enableMemoryTools } from '@cv/core/tool-capabilities'
import { useMutation, usePaginatedQuery } from 'convex/react'
import { useState } from 'react'
import { Controller, type UseFormReturn } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'

type MemorySettingsProps = {
  form: UseFormReturn<AgentFormValues>
  agentId?: Id<'agents'>
}

export function MemorySettings({ form, agentId }: MemorySettingsProps) {
  return (
    <SettingsList>
      <Controller
        control={form.control}
        name='memoriesEnabled'
        render={({ field }) => (
          <SettingsList.Switch
            label='Enable memories'
            checked={field.value === true}
            description='Recall facts across conversations. People in shared chats can see the recalled excerpts.'
            onCheckedChange={enabled => {
              if (enabled && field.value === null) {
                form.setValue('tools',
                  enableMemoryTools(form.getValues('tools')), {
                  shouldDirty: true,
                })
              }
              field.onChange(enabled)
            }}
          />
        )}
      />
      {agentId && (
        <SettingsList.Item label='Memory bank' unclickable unhoverable>
          <Dialog>
            <Dialog.Trigger
              render={<RippleButton type='button' variant='outline' />}
            >
              Manage memories
            </Dialog.Trigger>
            <Dialog.Content className='max-h-[80dvh] overflow-y-auto'>
              <Dialog.Title>Agent memories</Dialog.Title>
              <MemoryBank key={agentId} agentId={agentId} />
            </Dialog.Content>
          </Dialog>
        </SettingsList.Item>
      )}
    </SettingsList>
  )
}

function MemoryBank({ agentId }: { agentId: Id<'agents'> }) {
  const { results, status, loadMore } = usePaginatedQuery(api.memories.list, {
    agentId,
  }, { initialNumItems: 20 })
  const mutate = useMutation(api.memories.change)
  const [editing, setEditing] = useState<Doc<'agentMemories'>>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function edit(row?: Doc<'agentMemories'>) {
    setEditing(row)
    setText(row?.text ?? '')
    setError('')
  }

  async function change(input: MemoryChange) {
    setBusy(true)
    setError('')
    try {
      await mutate({ agentId, change: input })
      if (input.kind !== 'delete' || input.id === editing?._id) edit()
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not save memory',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='grid gap-3'>
      <Textarea
        aria-label='Memory text'
        placeholder='Write a memory…'
        value={text}
        maxLength={MEMORY_TEXT_LIMIT}
        disabled={busy}
        onChange={event => setText(event.target.value)}
      />
      <div className='flex gap-2'>
        <RippleButton
          type='button'
          disabled={busy || !text.trim()}
          onClick={() =>
            void change(editing
              ? {
                kind: 'edit',
                id: editing._id,
                revision: editing.revision,
                text,
              }
              : { kind: 'add', text })}
        >
          {editing ? 'Save changes' : 'Add memory'}
        </RippleButton>
        {editing && (
          <RippleButton
            type='button'
            variant='outline'
            disabled={busy}
            onClick={() => edit()}
          >
            Cancel edit
          </RippleButton>
        )}
      </div>
      {error && <p role='alert'>{error}</p>}
      {!results.length && (
        <p>
          {status === 'LoadingFirstPage'
            ? 'Loading memories…'
            : 'No memories yet.'}
        </p>
      )}
      <ul className='divide-y'>
        {results.map(row => (
          <li key={row._id} className='space-y-2 py-2'>
            <p className='text-sm wrap-anywhere whitespace-pre-wrap'>
              {row.text}
            </p>
            <div className='flex gap-2'>
              <RippleButton
                type='button'
                variant='outline'
                disabled={busy}
                onClick={() => edit(row)}
              >
                Edit
              </RippleButton>
              <RippleButton
                type='button'
                variant='outline'
                disabled={busy}
                onClick={() =>
                  void change({
                    kind: 'delete',
                    id: row._id,
                    revision: row.revision,
                  })}
              >
                Delete
              </RippleButton>
            </div>
          </li>
        ))}
      </ul>
      {status === 'CanLoadMore' && (
        <RippleButton type='button' onClick={() => loadMore(20)}>
          Load more
        </RippleButton>
      )}
    </div>
  )
}
