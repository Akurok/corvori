import type { ActionCtx } from '@cv/convex/_generated/server'
import * as Catalogs from '@cv/convex/model/mcp/catalogs/records'
import { beginProbe } from '@cv/convex/model/toolkits/catalogs'
import { publish } from '@cv/convex/model/toolkits/publication'
import { missing } from '@cv/convex/model/toolkits/settings'
import { get, sources } from '@cv/convex/model/toolkits/views'
import { mcpCatalogRoutes } from '@cv/sidecar/mcp/external/catalog-routes'
import { toolkitRoutes } from '@cv/sidecar/toolkits/routes'
import { expect } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { Hono } from 'hono'
import { rm } from 'node:fs/promises'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

import { skillsDatabase } from './skills-db'

/** Exercises public toolkit actions through the sidecar routes and real model mutations. */
export async function toolkitActionsFixture() {
  const root = await createTempDirectory('cv-toolkit-actions-')
  const original = globalThis.fetch
  const previousSecret = process.env.SIDECAR_SECRET
  process.env.SIDECAR_SECRET = 'toolkit-fixture'
  const f = skillsDatabase()
  await f.db.insert('users', { _id: 'owner', subject: 'owner', role: 'admin' })
  const app = new Hono()
  app.route('/toolkits', toolkitRoutes())
  app.route('/mcp-ext/catalog', mcpCatalogRoutes())
  app.onError((cause, c) => c.json({ error: cause.message }, 400))
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      app.fetch(new Request(input, init)),
    { preconnect: original.preconnect },
  )
  const blobs = new Map<string, Blob>()
  const action = {
    storage: {
      store: async (blob: Blob) => {
        const id = crypto.randomUUID()
        blobs.set(id, blob)
        return id
      },
      delete: async (id: string) => {
        blobs.delete(id)
      },
    },
    auth: { getUserIdentity: async () => ({ subject: 'owner' }) },
    scheduler: f.ctx.scheduler,
    runQuery: async (
      reference: Parameters<typeof getFunctionName>[0],
      args: unknown,
    ) => {
      const name = getFunctionName(reference)
      if (name === 'users:_getRoleBySubject') return 'admin'
      if (name === 'mcpCatalogs:_launch')
        return Catalogs.launch(f.ctx, args as never)
      if (name === 'mcpCatalogs:_references')
        return Catalogs.references(f.ctx, args as never)
      if (name === 'toolkits:sources')
        return structuredClone(await sources(f.ctx, args as never))
      return structuredClone(await get(f.ctx, args as never))
    },
    runMutation: (
      reference: Parameters<typeof getFunctionName>[0],
      args: Record<string, unknown>,
    ) => {
      expect(args).not.toHaveProperty('diagnostics')
      switch (getFunctionName(reference)) {
        case 'toolkits:_publish':
          return publish(f.ctx, args as never)
        case 'toolkits:_missing':
          return missing(f.ctx, args as never)
        case 'mcpCatalogs:_beginToolkitProbe':
          return beginProbe(f.ctx, args as never)
        case 'mcpCatalogs:_append':
          return Catalogs.append(f.ctx, args as never)
        case 'mcpCatalogs:_publish':
          return Catalogs.publish(f.ctx, args as never)
        case 'mcpCatalogs:_fail':
          return Catalogs.fail(f.ctx, args as never)
        default:
          throw new Error(`Unexpected mutation ${getFunctionName(reference)}`)
      }
    },
  } as unknown as ActionCtx
  return {
    ...f,
    root,
    action,
    async dispose() {
      globalThis.fetch = original
      if (previousSecret === undefined) delete process.env.SIDECAR_SECRET
      else process.env.SIDECAR_SECRET = previousSecret
      await rm(root, { recursive: true, force: true })
    },
  }
}
