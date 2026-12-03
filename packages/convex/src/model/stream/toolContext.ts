'use node'

import * as ToolNames from '@cv/core/tool-names'
import { sha256 } from '@cv/core/sha256'
import {
  hasFilesystemTools,
  hasSessionFileTools,
} from '@cv/core/tool-capabilities'
import { contextDependencies, contextEnabled } from '@cv/core/tool-context'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { buildWorkspaceNoteContent } from '../chat/notes'
import { prepareMcpCatalogContext } from '../mcp/catalogs/context'
import { catalogNote } from '../skills/runtime'
import type { PreparedAvailability } from '../tool/availability'
import type { StreamContext } from './types'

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

  const previous =
    data.sessionCache?.effectiveTools?.names ??
    data.sessionCache?.tools?.names ??
    []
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

  const preparesWorkspace =
    contextEnabled('workspace', names) ||
    (!!data.session.workspace && hasFilesystemTools(previous))
  if (preparesWorkspace) {
    const prepared = await prepareWorkspace(
      ctx,
      execution,
      data,
      names,
      contextId,
    )
    if (!prepared) return false
  }

  const preparesSkills =
    (!!availability?.catalog && names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)) ||
    (!names.includes(ToolNames.LIST_SKILLS_TOOL_NAME) &&
      previous.includes(ToolNames.LIST_SKILLS_TOOL_NAME))
  if (preparesSkills) {
    return prepareSkills(ctx, execution, names, contextId, availability)
  }

  return true
}

async function prepareWorkspace(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  data: StreamContext,
  names: string[],
  contextId?: string,
) {
  const sessionFiles = hasSessionFileTools(names)
  const guidance = sessionFiles ? sessionDirectoryGuidance(data, names) : ''
  const workspace = hasFilesystemTools(names)
    ? buildWorkspaceNoteContent(undefined, data.session.workspace, names)
    : ''
  const content = [workspace, guidance].filter(Boolean).join('\n')
  const capabilities = contextDependencies('workspace', names)
  return ctx.runMutation(internal.streams._prepareWorkspaceContext, {
    ...execution,
    contextId,
    capabilities,
    fingerprint: await sha256(JSON.stringify([content, capabilities])),
    label: data.session.workspace?.label,
    sessionFiles,
    content:
      content ||
      'Filesystem tools are disabled. Earlier filesystem context no longer authorizes access.',
  })
}

function sessionDirectoryGuidance(data: StreamContext, names: string[]) {
  const { taskDirectory } = data.session
  return [
    'This chat has a persistent working directory at session://.',
    ...(taskDirectory
      ? [`Use session://tasks/${taskDirectory}/ for your task files.`]
      : []),
    ...(names.includes(ToolNames.SHELL_TOOL_NAME)
      ? ['Use cwd: "session://" or $SESSION_DIR in Shell.']
      : []),
  ].join('\n')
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
    content:
      content ||
      'No skills are currently available. Earlier skill catalogs no longer apply.',
  })
}
