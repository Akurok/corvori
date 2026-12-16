'use node'

import { catalogEntryText } from '@cv/core/skills/catalog'
import type { AgentHome, SkillCatalogPage } from '@cv/core/skills/types'
import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import type { FolderWorkspace } from '@cv/core/types/workspace'
import { withAgentHome } from '@cv/core/workspace/personal'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { SkillReadArgs } from '../../validators/skills'
import type { Session } from '../session/types'
import { postSidecar } from '../sidecar'
import { toolkitSkillFingerprint } from '../toolkits/skillContext'
import { combinedSkillCatalog } from './catalog'
import type { CatalogRequest } from './catalogWindow'
import type { AgentWithHome } from './homes'

export type PreparedSkillCatalog = SkillCatalogPage & {
  toolkitFingerprint: string
}

/** Resolves only an explicitly assigned, available personal folder. */
export async function resolvePersonalWorkspace(
  agent: Pick<AgentWithHome, '_id' | 'ownerId' | 'homeId' | 'home'>,
  project?: Session['workspace'],
): Promise<Session['workspace']> {
  if (!agent.home?.path) return project
  const status = await postSidecar<{ exists: boolean; path?: string }>(
    '/agent-files/status',
    {
      ownerId: agent.ownerId,
      agentId: agent._id,
      originAgentId: agent.home.originAgentId,
      path: agent.home.path,
    },
  )
  if (!status.exists) return project

  const home: AgentHome = status.path
    ? {
      ownerId: agent.ownerId,
      agentId: agent._id,
      homeId: agent.homeId,
      originAgentId: agent.home.originAgentId,
      path: status.path,
      revision: agent.home.revision ?? 0,
    }
    : await postSidecar<AgentHome>('/agent-files/home', {
      ownerId: agent.ownerId,
      agentId: agent._id,
      homeId: agent.homeId,
      originAgentId: agent.home.originAgentId,
      path: agent.home.path,
      revision: agent.home.revision ?? 0,
    })

  return { ...withAgentHome(project, home), folderId: project?.folderId }
}

export async function readSkillCatalog(
  ctx: ActionCtx,
  agent: AgentWithHome,
  workspace: FolderWorkspace | undefined,
  cursor: string | null = null,
  search?: string,
  sessionId?: Id<'sessions'>,
): Promise<PreparedSkillCatalog> {
  return sessionSkillCatalog(
    ctx,
    agent,
    workspace,
    { cursor, search },
    sessionId,
  )
}

/** Fills a bounded catalog and fingerprints all available metadata. */
export async function compactSkillCatalog(
  ctx: ActionCtx,
  agent: AgentWithHome,
  workspace?: FolderWorkspace,
  sessionId?: Id<'sessions'>,
  preloadedToolkits?: Doc<'toolkits'>[],
): Promise<PreparedSkillCatalog> {
  return sessionSkillCatalog(
    ctx,
    agent,
    workspace,
    { compact: true },
    sessionId,
    preloadedToolkits,
  )
}

async function sessionSkillCatalog(
  ctx: ActionCtx,
  agent: AgentWithHome,
  workspace: FolderWorkspace | undefined,
  input: CatalogRequest,
  sessionId?: Id<'sessions'>,
  preloadedToolkits?: Doc<'toolkits'>[],
) {
  const toolkits = preloadedToolkits
    ?? (sessionId
      ? await ctx.runQuery(internal.toolkits._available, {
        agentId: agent._id,
        sessionId,
      })
      : [])
  const page = await combinedSkillCatalog(
    ctx,
    agent,
    workspace,
    input,
    toolkits,
  )
  return {
    ...page,
    toolkitFingerprint: await toolkitSkillFingerprint(toolkits),
  }
}

export function catalogNote(
  page: SkillCatalogPage,
  names: readonly string[] = [
    ToolNames.LIST_SKILLS_TOOL_NAME,
    ToolNames.READ_SKILL_TOOL_NAME,
  ],
) {
  if (!page.entries.length && page.isDone) return ''
  return [
    'Available skills: read the relevant SKILL.md before following its instructions.',
    ...(names.includes(ToolNames.READ_SKILL_TOOL_NAME)
      ? [
        'Use read_skill with a skill_id below. A unique skill name also works.',
      ]
      : []),
    ...page.entries.map(catalogEntryText),
    ...(!page.isDone && names.includes(ToolNames.LIST_SKILLS_TOOL_NAME)
      ? [
        `More skills are available. Use list_skills to search by name or continue with cursor ${page.cursor}.`,
      ]
      : []),
  ].join('\n')
}

export async function readAssignedSkill(ctx: ActionCtx, args: SkillReadArgs) {
  const access = await ctx.runQuery(internal.skills._assignedSkillAccess, args)
  const result = await postSidecar('/agent-files/read-skill', access)
  const current = await ctx.runQuery(internal.skills._assignedSkillAccess, args)
  if (stableStringify(access) !== stableStringify(current)) {
    error('Agent skill access changed while reading', 409)
  }
  return result
}

export async function catalogForTool(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
  workspace: FolderWorkspace | undefined,
  input: CatalogRequest,
  sessionId?: Id<'sessions'>,
) {
  const agent = await ctx.runQuery(internal.skills._agent, { agentId })
  if (!agent || agent.fileOperationId || agent.home?.operationId) {
    throw new Error('Personal folder is being updated or no longer exists')
  }
  return sessionSkillCatalog(ctx, agent, workspace, input, sessionId)
}

export async function desktopInfo(ctx: ActionCtx) {
  const { authorizeAdmin } = await import('../../functions')
  await authorizeAdmin(ctx)
  const { getSidecar } = await import('../sidecar')
  return getSidecar<{ supported: boolean; machine: string }>(
    '/agent-files/desktop',
  )
}

export async function openFolder(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
): Promise<{ ok: boolean }> {
  const { api } = await import('../../_generated/api')

  await ctx.runQuery(api.skills.getHome, { agentId })
  const agent = await ctx.runQuery(internal.skills._agent, { agentId })
  if (!agent) throw new Error('Agent not found')

  return postSidecar<{ ok: boolean }>('/agent-files/open', {
    ownerId: agent.ownerId,
    agentId,
    originAgentId: agent.home?.originAgentId,
    homeId: agent.homeId,
    path: agent.home?.path,
  })
}

/** Checks filesystem availability using only the authenticated agent's home. */
export async function homeStatus(
  ctx: ActionCtx,
  agentId: Id<'agents'>,
): Promise<{ exists: boolean; path?: string }> {
  const { api } = await import('../../_generated/api')

  const home = await ctx.runQuery(api.skills.getHome, { agentId })
  const agent = await ctx.runQuery(internal.skills._agent, { agentId })
  if (!agent || !home.path) return { exists: false }

  return postSidecar<{ exists: boolean; path: string }>('/agent-files/status', {
    ownerId: agent.ownerId,
    agentId,
    originAgentId: agent.home?.originAgentId,
    path: home.path,
  })
}
