import { toolkitRequiresChat } from '@cv/core/types/toolkit'

import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import * as Credentials from '../credentials'
import { launchFields, parseSecrets } from './configuration'

/** Resolves private launch configuration only after the caller authorizes this server. */
export async function launchConnection(
  ctx: QueryCtx,
  server: Doc<'mcpServers'>,
  options: { allowWorkspaceTemplate?: boolean } = {},
) {
  if (server.toolkitId) {
    const toolkit = await ctx.db.get(server.toolkitId)
    if (!toolkit || toolkit.status !== 'ready') {
      error('Toolkit is unavailable or needs a refresh', 409)
    }
    if (!options.allowWorkspaceTemplate && toolkitRequiresChat(server)) { // dprint-ignore
      error('Test this server from a chat with the required filesystem roots', 409)
    }
  }
  const secret = await Credentials.get(
    ctx,
    server.ownerId,
    'mcp-env',
    server.key,
  )
  return {
    ...launchFields(server),
    transport: server.transport,
    apiKey: await Credentials.get(ctx, server.ownerId, 'mcp', server.key),
    secretEnv: parseSecrets(secret),
  }
}
