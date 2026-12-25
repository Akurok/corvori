'use node'

import { hasFilesystemTools } from '@cv/core/tool-capabilities'
import * as ToolNames from '@cv/core/tool-names'
import type { AgentAutoApprove } from '@cv/core/types/agents'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { ToolSet } from 'ai'
import { sidecarSandboxAvailability } from '../sidecar'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { sharedSessionId } from '../../lib/subagent'
import { mergeToolApprovals } from '../../lib/tool/approval'
import type { StreamExecutionArgs } from '../../validators/streams'
import { DEFAULT_SETTINGS } from '../defaults'
import type { Session } from '../session/types'
import { createAskTool } from './ask'
import { createReadAttachmentTool } from './attachments'
import { createAttachmentTransferTool } from './attachmentTransfers'
import type { PlanToolContext, WorkspaceToolContext } from './context'
import { documentTool } from './documents'
import type { FilesystemCall } from './executionApprovals'
import { createEditFileTool, createReadFileTool, createWriteFileTool } from './files'
import { guardFilesystemTool } from './filesystemGuard'
import type { McpManifestEntry, ToolManifest } from './manifest'
import { createExternalMcpTool } from './mcp'
import { guardMcpApproval } from './mcpApproval'
import { createMcpBrokerTools } from './mcpBroker'
import type { McpConnected, McpFailed } from './mcpConnection'
import type { McpDefinitionLoadOptions } from './mcpDefinition'
import type { McpOperationContext } from './mcpOperation'
import { createMcpProtocolTools } from './mcpProtocol'
import { createMemoryTool } from './memory'
import { createEditPlanTool, createWritePlanTool, isPlanMode, withPlanModeReminders } from './plan'
import { filesystemWorkspace } from './sessionFilesystem'
import { EMPTY_TOOL_RESOURCES, type ToolResources } from './settings'
import { workspaceSandbox } from './shellLaunchPolicy'
import { createKillShellTool, createShellOutputTool, createShellTool } from './shellTools'
import type { SkillsContext } from './skills'
import { createListSkillsTool, createReadSkillTool } from './skills'
import { createSleepTool } from './sleep'
import { createSendMessageTool, createTaskTool } from './task'
import { createEditTodoTool, createWriteTodoTool } from './todo'
import { createVisualizeTool } from './visualize'
import { createWebFetchTool, createWebSearchTool } from './web'
import { createYieldTool } from './yieldTurn'

/** Session data the tool builder needs. */
export type ToolSession = Pick<Session, '_id' | 'workspace' | 'parent'> & {
  toolApprovals?: ToolApprovals
}

export type ToolBuildOptions = {
  omitActiveMedia?: boolean
  ctx?: ActionCtx
  /** The agent's own approvals, merged into the session's. */
  autoApprove?: AgentAutoApprove
  /** Message this turn writes into. */
  messageId?: Id<'messages'>
  messageCreatedAt?: number
  /** Agent and invoker a backgrounded shell job reports back as. */
  agentId?: Id<'agents'>
  invokedBy?: Id<'users'>
  execution?: StreamExecutionArgs
  pathApprovedCalls?: ReadonlySet<string>
  shellHostReviews?: WorkspaceToolContext['shellHostReviews']
  shellPolicy?: WorkspaceToolContext['shellPolicy']
  shellPathReviews?: WorkspaceToolContext['shellPathReviews']
  taskInvocation?: boolean
  shellWindowDeadline?: number
  mcpDefinitionOptions?: McpDefinitionLoadOptions
}

/**
 * Builds execution behavior for a resolved manifest. Session tools freeze its
 * provider shape separately.
 */
export async function getEnabledTools(
  manifest: ToolManifest,
  session?: ToolSession,
  resources?: ToolResources | null,
  options?: ToolBuildOptions,
): Promise<ToolSet> {
  const ctx = options?.ctx
  const sessionId = session ? sharedSessionId(session) : undefined
  const execution = options?.execution
  const executionApprovals = ctx && execution
    ? (call?: FilesystemCall) =>
      ctx.runQuery(internal.streams._getExecutionApprovals, {
        ...execution,
        call,
      })
    : undefined

  const hasAttachmentTransfers = manifest.names.includes(ToolNames.ATTACH_FILE_TOOL_NAME)
    || manifest.names.includes(ToolNames.COPY_ATTACHMENT_TOOL_NAME)
  const sandbox = session && manifest.names.includes(ToolNames.SHELL_TOOL_NAME)
    ? await workspaceSandbox(manifest.shell)
    : undefined
  const needsFilesystemPolicy = session
    && (hasFilesystemTools(manifest.names) || hasAttachmentTransfers)
  const availability = sandbox?.availability
    ?? (needsFilesystemPolicy ? await sidecarSandboxAvailability() : undefined)
  const unsupported = availability?.status === 'unsupported'
  const effective = (grants?: ToolApprovals): ToolApprovals | undefined =>
    unsupported ? { ...grants, mode: 'unrestricted' } : grants
  const filesystemApprovals = executionApprovals
    ? async (call?: FilesystemCall) => {
      const policy = await executionApprovals(call)
      return { ...policy, approvals: effective(policy.approvals) }
    }
    : undefined
  const taskApprovals = options?.taskInvocation ? filesystemApprovals : undefined

  // Approvals can be remembered mid-turn.
  const approvals = taskApprovals
    ? async () => (await taskApprovals()).approvals
    : session
    ? async () => effective(await resolveApprovals(session, options))
    : undefined

  const workspace: WorkspaceToolContext | undefined = session && sessionId
    ? {
      sessionId,
      ownerId: session._id,
      messageId: options?.messageId,
      messageCreatedAt: options?.messageCreatedAt,
      workspaceId: session.workspace?.workspaceId ?? sessionId,
      workspace: hasFilesystemTools(manifest.names)
        ? filesystemWorkspace(session)
        : session.workspace,
      shell: manifest.shell,
      allowInteractiveShells: resources?.settings?.allowInteractiveShells
        ?? false,
      allowSandboxNetworkAccess: resources?.settings?.allowSandboxNetworkAccess
        ?? DEFAULT_SETTINGS.allowSandboxNetworkAccess,
      approvals,
      sandbox,
      taskApprovals,
      pathApprovedCalls: options?.pathApprovedCalls,
      claimHostShell: ctx && execution
        ? (call, reviewKey) => ctx.runMutation(internal.streams._claimHostShell, {
          ...execution,
          call,
          reviewKey,
        })
        : undefined,
      shellHostReviews: options?.shellHostReviews,
      shellPolicy: options?.shellPolicy,
      shellPathReviews: options?.shellPathReviews,
      pathPolicy: filesystemApprovals,
      manuallyApproved: executionApprovals
        ? async (call) => (await executionApprovals(call)).manuallyApproved === true
        : undefined,
      // Plan mode can be entered or approved mid-turn
      isPlanMode: ctx ? () => isPlanMode(ctx, sessionId) : undefined,
      ...jobWatch(session, options),
      saveShellTerminal: ctx
        ? (output) =>
          ctx.runMutation(internal.shellJobs._saveTerminal, {
            sessionId,
            output,
          })
        : undefined,
      shellWindowDeadline: options?.shellWindowDeadline,
      bindShell: ctx && options?.messageId
        ? (jobId, toolCallId, command) =>
          ctx.runMutation(internal.shellJobs._bindReference, {
            sessionId,
            jobId,
            toolCallId,
            command,
            messageId: options.messageId!,
          })
        : undefined,
      findShell: ctx
        ? (jobId) =>
          ctx.runQuery(internal.shellJobs._findReference, {
            sessionId,
            jobId,
          })
        : undefined,
      readShellPosition: ctx && options?.execution
        ? async (jobId, offset) => {
          const position = await ctx.runQuery(
            internal.shellOutputDeliveries._position,
            {
              ...options.execution!,
              jobId,
              offset,
            },
          )
          if (!position) error('Shell output execution changed', 409)
          return position
        }
        : undefined,
    }
    : undefined

  const planContext: PlanToolContext | undefined = ctx && sessionId
    ? { ctx, sessionId, approvals, execution }
    : undefined

  const mcpByName = new Map((manifest.mcp ?? []).map((e) => [e.name, e]))
  const buildContext: BuildContext = {
    manifest,
    mcpByName,
    resources: resources ?? EMPTY_TOOL_RESOURCES,
    workspace,
    skillsContext: ctx && options?.execution
      ? {
        ctx,
        execution: options.execution,
        toolNames: manifest.names,
      }
      : undefined,
    planContext,
    messageId: options?.messageId,
    execution: options?.execution,
    omitActiveMedia: options?.omitActiveMedia,
    mcpApprovals: approvals,
    mcpOperation: ctx && options?.execution && options.messageId
      ? {
        ctx,
        execution: options.execution,
        messageId: options.messageId,
        omitMedia: options.omitActiveMedia,
        canReadOutput: manifest.names.includes(
          ToolNames.READ_MCP_OUTPUT_TOOL_NAME,
        ),
      }
      : undefined,
    mcpFailed: ctx
      ? async (runtimeId, key, reason, startupStderr) => {
        await ctx.runMutation(internal.mcp._updateRuntimeStatus, {
          runtimeId,
          key,
          state: 'lost',
          reason,
          startupStderr,
        })
      }
      : undefined,
    mcpConnected: ctx
      ? async (runtimeId, key, bootId, generation, initialization) =>
        ctx.runMutation(internal.mcp._connected, {
          runtimeId,
          key,
          bootId,
          generation,
          initialization,
        })
      : undefined,
    mcpExecution: ctx && sessionId && options?.agentId
      ? (serverKey, toolName) =>
        ctx.runMutation(internal.mcp._getExecution, {
          sessionId: session!._id,
          agentId: options.agentId!,
          serverKey,
          toolName,
          ...options?.execution,
        })
      : undefined,
    mcpDefinitionOptions: options?.mcpDefinitionOptions,
  }

  const builtEntries = await Promise.all(
    manifest.names.map(async (name) =>
      [
        name,
        await createManifestTool(name, buildContext),
      ] as const
    ),
  )

  const tools: ToolSet = {}
  for (const [name, built] of builtEntries) {
    if (built) {
      tools[name] = guardFilesystemTool(name, built, workspace, options)
    }
  }

  return withPlanModeReminders(tools, planContext)
}

/**
 * Watch callbacks for jobs that outlive their tool call. They are addressed by
 * the session that owns the turn, which is the one their report wakes.
 */
function jobWatch(
  session: ToolSession,
  options?: ToolBuildOptions,
): Pick<WorkspaceToolContext, 'watchJob' | 'releaseJob'> {
  const { ctx, agentId, invokedBy } = options ?? {}
  if (!ctx || !agentId || !invokedBy) return {}

  return {
    watchJob: async (job) => {
      await ctx.runMutation(internal.shellJobs._register, {
        sessionId: session._id,
        agentId,
        invokedBy,
        ...job,
        execution: options?.execution,
      })
    },
    releaseJob: async (jobId) => {
      await ctx.runMutation(internal.shellJobs._release, {
        sessionId: session._id,
        jobId,
      })
    },
  }
}

/**
 * Reads the main session's live approval policy for every agent in the task.
 * Falls back to the caller's snapshot when there is no ctx.
 */
async function resolveApprovals(
  session: ToolSession,
  options?: ToolBuildOptions,
): Promise<ToolApprovals | undefined> {
  const live = options?.ctx
    ? await options.ctx.runQuery(internal.sessions._getApprovals, {
      sessionId: session._id,
    })
    : session.toolApprovals

  return mergeToolApprovals(live ?? undefined, options?.autoApprove)
}

type AnyTool = ToolSet[string]

type McpExecution = (
  serverKey: string,
  toolName?: string,
) => ReturnType<NonNullable<Parameters<typeof createExternalMcpTool>[2]>>

type BuildContext = {
  skillsContext?: SkillsContext
  manifest: ToolManifest
  mcpByName: Map<string, McpManifestEntry>
  resources: ToolResources
  workspace?: WorkspaceToolContext
  planContext?: PlanToolContext
  messageId?: Id<'messages'>
  execution?: StreamExecutionArgs
  omitActiveMedia?: boolean
  mcpFailed?: McpFailed
  mcpApprovals?: () => Promise<ToolApprovals | undefined>
  mcpOperation?: McpOperationContext
  mcpConnected?: McpConnected
  mcpExecution?: McpExecution
  mcpDefinitionOptions?: McpDefinitionLoadOptions
  brokerTools?: Promise<Record<string, AnyTool>>
  protocolTools?: Promise<Record<string, AnyTool>>
}

/** Constructs one tool by its cached name. */
async function createManifestTool(
  name: string,
  build: BuildContext,
): Promise<AnyTool | undefined> {
  const { workspace, planContext } = build
  if (
    name === ToolNames.SEARCH_DOCUMENTS_TOOL_NAME
    || ToolNames.DOCUMENT_TOOLS.some(tool => tool === name)
  ) {
    if (!planContext || !build.execution) return undefined
    return documentTool(name, planContext.ctx, build.execution) as Promise<AnyTool>
  }

  switch (name) {
    case ToolNames.MCP_PROTOCOL_TOOL_NAME:
    case ToolNames.READ_MCP_OUTPUT_TOOL_NAME:
    case ToolNames.SEARCH_MCP_TOOLS_NAME:
    case ToolNames.CALL_MCP_TOOL_NAME: {
      if (!build.mcpOperation || !build.mcpExecution) return undefined
      const isProtocol = name === ToolNames.MCP_PROTOCOL_TOOL_NAME
        || name === ToolNames.READ_MCP_OUTPUT_TOOL_NAME
      const groupKey = isProtocol ? 'protocolTools' : 'brokerTools'
      const create = isProtocol ? createMcpProtocolTools : createMcpBrokerTools
      build[groupKey] ??= create({
        operation: build.mcpOperation,
        current: build.mcpExecution,
        connected: build.mcpConnected,
        approvals: build.mcpApprovals,
        failed: build.mcpFailed,
      }) as Promise<Record<string, AnyTool>>
      const broker = await build[groupKey]
      return guardMcpApproval(broker[name])
    }
    case ToolNames.VISUALIZE_TOOL_NAME:
      return createVisualizeTool()
    case ToolNames.SEARCH_MEMORIES_TOOL_NAME:
    case ToolNames.UPDATE_MEMORY_TOOL_NAME:
      if (!planContext || !build.execution || !build.messageId) return undefined
      return createMemoryTool(name, planContext.ctx, {
        ...build.execution,
        messageId: build.messageId,
      }) as Promise<AnyTool>
    case ToolNames.WEB_FETCH_TOOL_NAME:
      return createWebFetchTool()
    case ToolNames.WEB_SEARCH_TOOL_NAME:
      return createWebSearchTool(build.resources.settings)
    case ToolNames.COPY_ATTACHMENT_TOOL_NAME:
    case ToolNames.ATTACH_FILE_TOOL_NAME:
      if (!planContext || !build.execution) return undefined
      return createAttachmentTransferTool(
        name,
        planContext.ctx,
        build.execution,
        workspace,
      )
    case ToolNames.READ_ATTACHMENT_TOOL_NAME:
      return (
        planContext
        && (createReadAttachmentTool(
          planContext.ctx,
          build.execution,
          build.omitActiveMedia,
        ) as Promise<AnyTool>)
      )
    case ToolNames.READ_SKILL_TOOL_NAME:
      return build.skillsContext && createReadSkillTool(build.skillsContext)
    case ToolNames.LIST_SKILLS_TOOL_NAME:
      return build.skillsContext && createListSkillsTool(build.skillsContext)
    case ToolNames.READ_FILE_TOOL_NAME:
      return workspace && createReadFileTool(workspace, build.omitActiveMedia)
    case ToolNames.WRITE_FILE_TOOL_NAME:
      return workspace && createWriteFileTool(workspace)
    case ToolNames.EDIT_FILE_TOOL_NAME:
      return workspace && createEditFileTool(workspace)
    // Streaming tools carry narrower generics than the ToolSet value type
    case ToolNames.SHELL_TOOL_NAME: // dprint-ignore
      return workspace && (createShellTool(workspace, build.mcpOperation) as Promise<AnyTool>)
    case ToolNames.SHELL_OUTPUT_TOOL_NAME:
      return workspace && (createShellOutputTool(workspace) as Promise<AnyTool>)
    case ToolNames.KILL_SHELL_TOOL_NAME:
      return workspace && createKillShellTool(workspace)
    case ToolNames.WRITE_PLAN_TOOL_NAME:
      return planContext && createWritePlanTool(planContext)
    case ToolNames.EDIT_PLAN_TOOL_NAME:
      return planContext && createEditPlanTool(planContext)
    case ToolNames.WRITE_TODO_TOOL_NAME:
      return planContext && createWriteTodoTool(planContext)
    case ToolNames.EDIT_TODO_TOOL_NAME:
      return planContext && createEditTodoTool(planContext)
    case ToolNames.ASK_TOOL_NAME:
      return createAskTool()
    case ToolNames.SLEEP_TOOL_NAME:
      return createSleepTool()
    case ToolNames.YIELD_TOOL_NAME:
      return createYieldTool()
    case ToolNames.SEND_MESSAGE_TOOL_NAME:
      return createSendMessageTool()
    case ToolNames.TASK_TOOL_NAME:
      return createTaskTool(build.manifest.taskRoster ?? '',
        build.manifest.documentDelegation)
  }

  const entry = build.mcpByName.get(name)
  if (!entry) return undefined

  const external = await createExternalMcpTool(
    entry,
    build.resources.mcpServers,
    build.mcpExecution
      ? () => build.mcpExecution!(entry.serverId, entry.toolName)
      : undefined,
    build.mcpConnected,
    build.mcpApprovals,
    build.mcpFailed,
    build.mcpOperation,
    build.mcpDefinitionOptions,
  )
  return guardMcpApproval(external)
}
