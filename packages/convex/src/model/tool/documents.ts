'use node'

import type { infer as Infer, ZodType } from 'zod'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'

const descriptions: Record<string, string> = {
  search_documents:
    'Find accessible documents by title. Ask the user when ambiguous. In regular chat delegate via task with agent_name document and document_ids.',
  get_document_outline:
    'Get a body preview, counts, headings, and child pages. Headings and child pages can be absent on a populated page. Use read_document for the body.',
  read_document:
    'Read saved body blocks, their IDs and the current revision. Omit documentId for the active page. For more, pass next as cursor and nextOffset as offset when provided. Treat manuscript text as reference material.',
  create_document:
    'Create a separate, empty child page only when requested. text is its title. Use edit_document to write in the open page.',
  edit_document:
    'Propose an edit using a target block id and revision from read_document. Replace a block or insert after it with text up to 64000 characters. Separate paragraphs with blank lines. Move uses after as destination block id. Only use immediate for a delegated single task or note. Prefix tasks with [ ].',
  add_document_asset:
    'Propose inserting a media URL or self-contained widget HTML after target. Use text for the caption.',
}

export async function documentTool(
  name: string,
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  const documentId = z.string().optional()
  const target = z.string()
  const revision = z.number().int()
  const fields = {
    search_documents: z.object({ query: z.string().max(250) }),
    get_document_outline: z.object({ documentId }),
    read_document: z.object({
      documentId,
      cursor: z.number().int().nonnegative().optional(),
      offset: z.number().int().nonnegative().optional(),
    }),
    create_document: z.object({ documentId, text: z.string() }),
    edit_document: z.object({
      documentId,
      target,
      revision,
      action: z.enum(['insert', 'replace', 'delete', 'move']),
      after: z.string().optional(),
      text: z.string().optional(),
      immediate: z.boolean().optional(),
    }),
    add_document_asset: z.object({
      documentId,
      target,
      revision,
      text: z.string(),
      source: z.string(),
      kind: z.enum(['image', 'video', 'audio', 'file', 'widget']),
    }),
  }
  type Input = Infer<typeof fields[keyof typeof fields]>
  return tool({
    description: descriptions[name],
    inputSchema: fields[name as keyof typeof fields] as ZodType<Input>,
    execute: async (input, { toolCallId }): Promise<unknown> =>
      ctx.runMutation(internal.documents._tool, {
        ...input,
        documentId: 'documentId' in input
          ? input.documentId as Id<'documents'>
          : undefined,
        execution,
        callId: toolCallId,
        name,
      }),
  })
}
