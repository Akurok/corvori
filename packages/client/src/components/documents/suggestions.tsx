import { TranscriptPreview } from '@/components/chat/messages/transcript-preview'
import { PencilLineIcon, RefreshCwIcon, XIcon } from '@/components/ui/icons'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { RippleButton } from '@/components/ui/ripple-button'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Doc } from '@cv/convex/_generated/dataModel'
import { blockText } from '@cv/core/documents'
import { useMutation, useQuery } from 'convex/react'
import type { PageId } from './types'

type Proposal = Doc<'documentProposals'>
type SuggestionsProps = {
  documentId: PageId
  regenerate: (message: string) => void
}

export function Suggestions({ documentId, regenerate }: SuggestionsProps) {
  const suggestions = useQuery(api.documents.suggestions, { documentId })
  const review = useMutation(api.documents.review)
  const pending = suggestions?.filter(item => item.state === 'pending') ?? []
  const undo = new URLSearchParams(location.search).get('undo')
  async function decide(decision: 'accept' | 'dismiss' | 'undo', items: Proposal[]) {
    try {
      await review({ documentId, decision, ids: items.map(item => item._id) })
    } catch (error) {
      toastError(error, 'Could not resolve suggestion')
    }
  }
  return (
    <>
      {pending.length > 1 && (
        <RippleButton onClick={() => void decide('accept', pending)}>
          Accept all ({pending.length})
        </RippleButton>
      )}
      {suggestions?.map(item => {
        if (item.state === 'stale') {
          return (
            <p key={item._id} className='text-muted-foreground text-sm'>
              Suggestion outdated. The passage has changed.
            </p>
          )
        }
        if (item.state === 'accepted') {
          const group = suggestions.filter(other =>
            other.state === 'accepted'
            && (item.group ? other.group === item.group : item._id === other._id)
          )
          if (group[0]._id !== item._id) return null
          const label = group.length === 1 ? item.action : group.length + ' edits'
          return (
            <button
              key={item._id}
              className={undo === item._id
                ? 'text-primary'
                : 'text-muted-foreground text-sm'}
              onClick={() => void decide('undo', group)}
            >
              Undo {label} ·{' '}
              {blockText(JSON.parse(item.replacement ?? item.original)).slice(0, 40)}
            </button>
          )
        }
        if (item.state !== 'pending') return null
        return (
          <SuggestedEdit
            key={item._id}
            item={item}
            accept={() => void decide('accept', [item])}
            dismiss={() => void decide('dismiss', [item])}
            regenerate={() =>
              regenerate(`Propose a different ${item.action} for block ${item.target}.`)}
          />
        )
      })}
    </>
  )
}

type ReviewActions = {
  accept: () => void
  dismiss: () => void
  regenerate: () => void
}

function SuggestedEdit({ item, ...actions }: { item: Proposal } & ReviewActions) {
  const label = item.action === 'replace' ? 'edit' : item.action
  return (
    <TranscriptPreview
      data-slot='suggested-edit'
      openKey={'document-suggestion:' + item._id}
      label={'Suggested ' + label}
      leadingIcon={
        <PencilLineIcon aria-hidden className='text-muted-foreground size-3.5' />
      }
      footerAction={<SuggestionActions {...actions} />}
    >
      <Passage item={item} />
    </TranscriptPreview>
  )
}

function Passage({ item }: { item: Proposal }) {
  const before = blockText(JSON.parse(item.original))
  const after = item.replacement ? blockText(JSON.parse(item.replacement)) : ''
  return (
    <button
      type='button'
      title='Show passage in document'
      className='block w-full space-y-2 text-left text-sm wrap-anywhere whitespace-pre-wrap'
      onClick={() => {
        location.hash = item.target
      }}
    >
      {item.action !== 'insert' && (
        <del className='block text-red-700 dark:text-red-200'>{before}</del>
      )}
      {item.replacement && (
        <ins className='block text-green-800 no-underline dark:text-green-200'>
          {after || 'Media or widget'}
        </ins>
      )}
      {item.action === 'move' && <span>Move after {item.after}</span>}
    </button>
  )
}

function SuggestionActions({ accept, dismiss, regenerate }: ReviewActions) {
  return (
    <div className='flex flex-wrap items-center gap-0.5'>
      <RippleButton size='sm' onClick={accept}>Accept</RippleButton>
      <QuickTooltip text='Regenerate'>
        <RippleButton
          variant='stealth'
          size='icon-sm'
          aria-label='Regenerate'
          onClick={regenerate}
        >
          <RefreshCwIcon />
        </RippleButton>
      </QuickTooltip>
      <QuickTooltip text='Dismiss'>
        <RippleButton
          variant='stealth'
          size='icon-sm'
          aria-label='Dismiss'
          onClick={dismiss}
        >
          <XIcon />
        </RippleButton>
      </QuickTooltip>
    </div>
  )
}
