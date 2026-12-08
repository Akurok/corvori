'use node'

import { sha256 } from '@cv/core/sha256'
import { hasFilesystemTools } from '@cv/core/tool-capabilities'
import { contextDependencies, contextEnabled } from '@cv/core/tool-context'
import * as ToolNames from '@cv/core/tool-names'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { minRole } from '../../lib/roles'
import type { StreamExecutionArgs } from '../../validators/streams'
import { prepareMcpCatalogContext } from '../mcp/catalogs/context'
import { catalogNote, resolvePersonalWorkspace } from '../skills/runtime'
import type { PreparedAvailability } from '../tool/availability'
import type { StreamContext } from './types'
import { buildWorkspaceNoteContent, workspacePathTools } from './workspaceContext'

/** Appends current context without changing earlier notes or the frozen prefix. */
export async function prepareToolContext(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  data: StreamContext,
  names: string[],
  contextId?: string,
  availability?: PreparedAvailability,
) {
  if (!['invoke', 'retry'].includes(data.stream.command.kind)) return true

  const previous = data.sessionCache?.effectiveTools?.names
    ?? data.sessionCache?.tools?.names
    ?? []
  if (contextEnabled('mcp', names)) {
    const prepared = await prepareMcpCatalogContext(
      ctx,
      execution,
      data,
      names,
      contextId,
    )
    if (!prepared) return false
  } else if (contextEnabled('mcp', previous)) {
    const prepared = await ctx.runMutation(
      internal.streams._prepareMcpContext,
      {
        ...execution,
        contextId,
        capabilities: [],
        fingerprint: 'disabled',
        content:
          'MCP tools are no longer available. Earlier MCP catalogs no longer authorize calls.',
      },
    )
    if (!prepared) return false
  }

  const pathTools = workspacePathTools(data, names)
  const preparesWorkspace = pathTools.length > 0
    || (!!data.session.workspace && hasFilesystemTools(previous))
  if (preparesWorkspace) {
    const prepared = await prepareWorkspace(
      ctx,
      execution,
      data,
      pathTools,
      contextId,
    )
    if (!prepared) return false
  }

  const preparesSkills =
    (!!availability?.catalog && names.includes(ToolNames.LIST_SKILLS_TOOL_NAME))
    || (!names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
      && previous.includes(ToolNames.LIST_SKILLS_TOOL_NAME))
  if (preparesSkills) {
    return prepareSkills(ctx, execution, names, contextId, availability)
  }

  return true
}

async function prepareWorkspace(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  data: StreamContext,
  pathTools: string[],
  contextId?: string,
) {
  const sessionFiles = pathTools.length > 0
  const workspace = sessionFiles ? await availableWorkspace(data) : undefined
  const content = sessionFiles
    ? buildWorkspaceNoteContent(workspace, data.session.taskDirectory)
    : 'Filesystem tools are disabled. Earlier filesystem context no longer authorizes access.'
  return ctx.runMutation(internal.streams._prepareWorkspaceContext, {
    ...execution,
    contextId,
    capabilities: pathTools,
    fingerprint: await sha256(content),
    label: workspace?.agentOnly ? undefined : workspace?.label,
    sessionFiles,
    content,
  })
}

async function availableWorkspace(data: StreamContext) {
  if (!minRole(data.invoker.role, 'admin')) return undefined
  const { workspace } = data.session
  if (workspace?.agentHome) return workspace
  return resolvePersonalWorkspace(data.agent, workspace)
}

async function prepareSkills(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  names: string[],
  contextId?: string,
  availability?: PreparedAvailability,
) {
  const page = availability?.catalog
  const capabilities = contextDependencies('skills', names)
  const content = page && names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
    ? catalogNote(page, names)
    : ''
  return ctx.runMutation(internal.streams._prepareSkillContext, {
    ...execution,
    contextId,
    capabilities,
    fingerprint: await sha256(
      JSON.stringify([page?.fingerprint ?? 'disabled', capabilities, content]),
    ),
    toolkitFingerprint: page?.toolkitFingerprint,
    content: content
      || 'No skills are currently available. Earlier skill catalogs no longer apply.',
  })
}
