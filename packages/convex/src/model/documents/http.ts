import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { getSubject } from '../../functions'
import { allowedOrigin, corsHeaders, jsonResponse, preflightResponse } from '../../lib/httpResponses'

export async function mediaHandler(ctx: ActionCtx, req: Request): Promise<Response> {
  const origin = allowedOrigin(req)
  if (req.method === 'OPTIONS') return preflightResponse(origin)
  if (!await ctx.auth.getUserIdentity()) {
    return jsonResponse({ error: 'Unauthorized' }, 401, origin)
  }
  const subject = await getSubject(ctx)
  const params = new URL(req.url).searchParams
  const documentId = params.get('page') as Id<'documents'>
  const key = params.get('key') ?? undefined
  try {
    const result = await ctx.runQuery(internal.documents._asset, {
      documentId,
      subject,
      key,
    })
    if (req.method === 'GET') {
      const blob = result.storageId && await ctx.storage.get(result.storageId)
      if (!blob) return jsonResponse({ error: 'Media unavailable' }, 404, origin)
      return new Response(blob, {
        headers: {
          ...corsHeaders(origin),
          'Cache-Control': 'private, no-store',
          'Content-Disposition': 'attachment',
          'X-Content-Type-Options': 'nosniff',
          'Content-Type': blob.type,
        },
      })
    }
    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof Blob)) {
      return jsonResponse({ error: 'File required' }, 400, origin)
    }
    const storageId = await ctx.storage.store(file)
    try {
      const source = await ctx.runMutation(internal.documents._attach, {
        documentId,
        storageId,
        userId: result.userId,
        name: String(form.get('name') ?? 'File').slice(0, 250),
      })
      return jsonResponse({ source }, 200, origin)
    } catch (error) {
      await ctx.storage.delete(storageId)
      throw error
    }
  } catch {
    return jsonResponse({ error: 'Document media unavailable' }, 403, origin)
  }
}
