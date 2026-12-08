import { z } from 'zod'
import { isScopedPath } from '../workspace/scoped-path'

import { mcpConnectionSchema } from './mcp'
import type { McpServer } from './mcp'

export const MAX_TOOLKITS = 32
export const MAX_TOOLKIT_MANIFEST_BYTES = 128 * 1024

export function normalizeToolkitName(name: string) {
  return name.trim().normalize('NFC').toLowerCase().normalize('NFC')
}

type WorkspaceSettings = Pick<McpServer, 'cwd' | 'args' | 'env'>

export function toolkitLaunchValues({ cwd, args, env }: WorkspaceSettings) {
  return [
    ...(cwd === undefined ? [] : [cwd]),
    ...(args ?? []),
    ...Object.values(env ?? {}),
  ]
}

export function toolkitRequiresChat(settings: WorkspaceSettings) {
  return toolkitRequiresWorkspace(settings)
    || toolkitLaunchValues(settings).some(isScopedPath)
}

const serverSchema = z.looseObject({
  transport: z.enum(['stdio', 'auto', 'http', 'sse', 'ws']).optional(),
  command: z.string().max(4096).optional(),
  args: z.array(z.string().max(8192)).max(256).optional(),
  cwd: z.string().max(4096).optional(),
  url: z.string().max(8192).optional(),
  startupTimeoutMs: z.number().int().min(100).max(300_000).optional(),
  requestTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
  maxTotalTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
})

export const toolkitManifestSchema = z.looseObject({
  schemaVersion: z.literal(1).default(1),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().optional(),
  version: z.string().max(120).optional(),
  mcpServers: z
    .record(z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), serverSchema)
    .refine(
      (servers) => Object.keys(servers).length <= 32,
      'At most 32 MCP servers are supported',
    )
    .optional(),
})

export type ToolkitManifest = z.infer<typeof toolkitManifestSchema>

export type ToolkitSnapshot = {
  root: string
  revision: string
  manifest: ToolkitManifest
  diagnostics: string[]
}

/** Rejects unknown launch settings while allowing descriptive extension fields. */
export function validateToolkitManifest(value: unknown): ToolkitManifest {
  const manifest = toolkitManifestSchema.parse(value)

  const allowed = new Set([
    ...Object.keys(serverSchema.shape),
    'description',
    'title',
    'documentationUrl',
    '_meta',
  ])

  for (const [name, server] of Object.entries(manifest.mcpServers ?? {})) {
    const unsupported = Object.keys(server).filter(
      (key) => !allowed.has(key) && !key.startsWith('x-'),
    )
    if (unsupported.length) {
      throw new Error(
        `${name}: unsupported connection settings: ${unsupported.join(', ')}`,
      )
    }

    const ambiguous = !!server.command === !!server.url
    if (ambiguous)
      throw new Error(`${name}: specify exactly one of command or url`)
    if (!server.command && (server.args || server.cwd))
      throw new Error(`${name}: args and cwd require stdio`)
    if (server.command?.includes('${workspace}'))
      throw new Error(`${name}: workspace is not supported in command`)
    const transport = server.transport ?? (server.command ? 'stdio' : 'auto')
    if ((transport === 'stdio') !== !!server.command)
      throw new Error(`${name}: transport does not match command or URL`)

    mcpConnectionSchema.parse({ ...server, transport })
  }

  return manifest
}

/** Checks whether launch settings need a workspace before opening a connection. */
export function toolkitRequiresWorkspace({ cwd, args, env }: WorkspaceSettings) {
  return toolkitLaunchValues({ cwd, args, env }).some((value) =>
    value.includes('${workspace}')
  )
}

/** Substitutes only the explicit workspace token; never interprets shell syntax. */
export function toolkitWorkspaceSettings<T extends WorkspaceSettings>(
  settings: T,
  workspace?: string,
): T {
  const replace = (value: string) => {
    if (!value.includes('${workspace}')) return value
    if (!workspace) throw new Error('This toolkit requires a workspace')
    return value.replaceAll('${workspace}', workspace)
  }
  return mapToolkitLaunchValues(settings, replace)
}

export function mapToolkitLaunchValues<T extends WorkspaceSettings>(
  settings: T,
  replace: (value: string) => string,
): T {
  return {
    ...settings,
    cwd: settings.cwd === undefined ? undefined : replace(settings.cwd),
    args: settings.args?.map(replace),
    env:
      settings.env &&
      Object.fromEntries(
        Object.entries(settings.env).map(([name, value]) => [
          name,
          replace(value),
        ]),
      ),
  }
}
