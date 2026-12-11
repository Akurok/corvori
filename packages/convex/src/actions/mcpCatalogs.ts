'use node'

import { internalAction } from '../_generated/server'
import * as V from '../validators/mcpCatalogs'

export const _expire = internalAction({
  args: V.catalogIdValidator.fields,
  handler: async (ctx, args) => {
    const { expireCatalog } = await import('../model/mcp/catalogs/actions')
    return expireCatalog(ctx, args)
  },
})

export const _probe = internalAction({
  args: V.catalogIdValidator.fields,
  handler: async (ctx, { catalogId }) => {
    const { refreshCatalog } = await import('../model/mcp/catalogs/actions')
    await refreshCatalog(ctx, catalogId)
  },
})

export const _probeToolkitQueue = internalAction({
  args: V.toolkitCatalogQueueValidator.fields,
  handler: async (ctx, args) => {
    const { probeToolkitQueue } = await import('../model/mcp/catalogs/actions')
    await probeToolkitQueue(ctx, args)
  },
})

export const _refreshActive = internalAction({
  args: V.catalogRefreshActiveValidator.fields,
  handler: async (ctx, args) => {
    const { refreshActiveCatalog } =
      await import('../model/mcp/catalogs/actions')
    return refreshActiveCatalog(ctx, args)
  },
})
