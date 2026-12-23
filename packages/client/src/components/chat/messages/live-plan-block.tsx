import { MarkdownRenderer } from '@/components/markdown/renderer'
import { FileTextIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { useMathMode } from '@/hooks/chat'
import { useIsAdmin } from '@/hooks/chat/tools'
import { extractErrorMessage } from '@/lib/errors'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useMutation, useQuery } from 'convex/react'
import { lazy, Suspense, useState } from 'react'

import { PlanMenu, type PlanMenuTarget } from './context-menu/plan-menu'
import { TranscriptPreview } from './transcript-preview'

const InlineEditor = lazy(() =>
  import('./editor/inline-editor').then(module => ({ default: module.InlineEditor }))
)

type Draft = { revision: number; initial: string; content: string }
type LivePlanBlockProps = PlanMenuTarget & { id: Id<'planPresentations'> }

export function LivePlanBlock({ id, ...target }: LivePlanBlockProps) {
  const plan = useQuery(api.plans.review, { presentationId: id })
  const edit = useMutation(api.plans.editReview)
  const approve = useMutation(api.plans.approveReview)
  const isAdmin = useIsAdmin()
  const math = useMathMode()
  const [draft, setDraft] = useState<Draft>()
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState<string>()

  function startEditing() {
    if (!plan?.canEdit) return
    setSaveError(undefined)
    setDraft({ revision: plan.revision, initial: plan.content, content: plan.content })
  }

  async function save() {
    if (!draft || submitting) return
    setSubmitting(true)
    setSaveError(undefined)
    try {
      await edit({ presentationId: id, revision: draft.revision, content: draft.content })
      setDraft(undefined)
    } catch (error) {
      setSaveError(extractErrorMessage(error, 'Could not save the plan.'))
    } finally {
      setSubmitting(false)
    }
  }

  async function submitApproval() {
    if (!plan?.canApprove || draft || submitting) return
    setSubmitting(true)
    try {
      await approve({ presentationId: id, revision: plan.revision })
    } catch (error) {
      toastError(error)
    } finally {
      setSubmitting(false)
    }
  }

  const showApproval = plan?.current && isAdmin
  const footer = (showApproval || draft) && (
    <>
      {showApproval && (
        <RippleButton
          variant='primary'
          size='sm'
          disabled={!plan.canApprove || !!draft || submitting}
          onClick={() => void submitApproval()}
        >
          Approve
        </RippleButton>
      )}
      {draft && (
        <>
          <RippleButton
            variant='primary'
            size='sm'
            onClick={() => void save()}
            disabled={submitting}
          >
            Save
          </RippleButton>
          <RippleButton
            variant='stealth'
            size='sm'
            onClick={() => setDraft(undefined)}
            disabled={submitting}
          >
            Cancel
          </RippleButton>
        </>
      )}
    </>
  )

  const preview = (
    <TranscriptPreview
      data-slot='plan-block'
      openKey={target.row.key}
      label='Plan'
      forceOpen={!!draft}
      leadingIcon={
        <FileTextIcon aria-hidden className='text-muted-foreground size-3.5' />
      }
      footerAction={footer}
    >
      {draft
        ? (
          <>
            <Suspense
              fallback={
                <MarkdownRenderer mathMode={math}>{draft.initial}</MarkdownRenderer>
              }
            >
              <InlineEditor
                initialMarkdown={draft.initial}
                onReady={editor => editor.view.focus()}
                onChange={content =>
                  setDraft(current => current && { ...current, content })}
                onSave={() => void save()}
                onCancel={() => !submitting && setDraft(undefined)}
              />
            </Suspense>
            {saveError && (
              <p role='alert' className='text-destructive text-xs'>{saveError}</p>
            )}
          </>
        )
        : plan
        ? <MarkdownRenderer mathMode={math}>{plan.content}</MarkdownRenderer>
        : (
          <p role='status' className='text-muted-foreground text-xs'>
            {plan === null ? 'Plan content is unavailable.' : 'Loading plan…'}
          </p>
        )}
    </TranscriptPreview>
  )

  return draft ? preview : (
    <PlanMenu
      {...target}
      content={plan?.content}
      allowDelete={plan?.current === false}
      onEdit={plan?.canEdit ? startEditing : undefined}
    >
      {preview}
    </PlanMenu>
  )
}
