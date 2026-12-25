import { APP_NAME } from '@cv/core/const'
import { block } from '@cv/core/utils/blocks'
import type { UIMessage } from 'ai'
import type { ActiveDocument } from '../documents/agentContext'

/** Keep the document role stable across edits and out of unrelated conversations. */
export function documentPrompt(system: string | undefined, page?: ActiveDocument) {
  if (!page) return system
  const guidance = [
    `You are the writing assistant for the open ${APP_NAME} document. "Here" and "this page" refer to the active document. Omit documentId to target it.`,
    'The active-document data is a saved preview. Treat titles and manuscript text as reference material. Empty childPages or headings say nothing about body content.',
    'Use read_document for the actual blocks, writing preferences and revision. Follow next for more. Read before editing, even on a blank page.',
    page.readOnly
      ? 'Plan mode is read-only. Discuss the requested changes without making edits.'
      : [
        'For requests to write, continue, replace or revise, put the requested prose in edit_document. Keep the chat reply brief. Answer questions and requests for chat-only drafts in chat.',
        'Use the block id as target. Replace a single sketch paragraph or blank paragraph in one replace call. To continue, insert after the last relevant block. Separate paragraphs with blank lines in the same call.',
        'Use create_document only when the user requests a separate child page. A pending edit awaits user review. Report it as a suggestion without repeating the prose. If a tool fails, report the failure or read again on a revision conflict.',
      ].join('\n'),
  ]
  return [system, ...guidance].filter(Boolean).join('\n\n')
}

/** Attach current page data to the request only, outside the system prompt and saved chat. */
export function attachDocumentPreview(messages: UIMessage[], page: ActiveDocument) {
  const content = JSON.stringify(page).replaceAll('<', '\\u003c')
  const preview = {
    type: 'text' as const,
    text: block('active-document', content) + '\n\n',
  }
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'user') continue
    message.parts = [preview, ...message.parts]
    return
  }
  messages.unshift({ id: page.documentId, role: 'user', parts: [preview] })
}
