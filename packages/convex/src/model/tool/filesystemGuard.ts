import { shellRetry } from '@cv/core/shell/retry'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolExecutionOptions, ToolSet } from 'ai'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { WorkspaceToolContext } from './context'

type FilesystemExecution = {
  ctx?: ActionCtx
  execution?: StreamExecutionArgs
}

const FILESYSTEM_TOOLS = new Set([
  ToolNames.READ_FILE_TOOL_NAME,
  ToolNames.WRITE_FILE_TOOL_NAME,
  ToolNames.EDIT_FILE_TOOL_NAME,
  ToolNames.SHELL_TOOL_NAME,
  ToolNames.SHELL_OUTPUT_TOOL_NAME,
  ToolNames.KILL_SHELL_TOOL_NAME,
])

/** Keeps tools on the wire while rejecting calls without current filesystem access. */
export function guardFilesystemTool(
  name: string,
  tool: ToolSet[string],
  workspace?: WorkspaceToolContext,
  options?: FilesystemExecution,
): ToolSet[string] {
  if (!FILESYSTEM_TOOLS.has(name)) return tool

  const assertAccess = async (input: unknown, toolCallId?: string) => {
    if (options?.ctx && options.execution) {
      const live = await options.ctx.runQuery(
        internal.streams._getFilesystemContext,
        options.execution,
      )
      const pathApproved = toolCallId && workspace?.pathApprovedCalls?.has(toolCallId)
      const retry = name === ToolNames.SHELL_TOOL_NAME && shellRetry(input)
      const bound = workspace?.workspace

      if (pathApproved && bound?.agentHome) {
        const home = bound.agentHome
        const homeChanged = home.path !== live.agent.home?.path
          || home.revision !== live.agent.home?.revision
        if (homeChanged) {
          throw new ToolError('The personal folder changed after path approval')
        }
      }
      if (pathApproved || retry) {
        const projectChanged = live.workspace?.folderId !== bound?.folderId
          || ((retry || bound?.folderId) && live.workspace?.revision !== bound?.revision)
        if (projectChanged) {
          throw new ToolError(retry
            ? 'The workspace changed while the retry was pending'
            : 'The workspace changed after path approval')
        }
      }
    }
    if (!workspace?.workspace) {
      throw new ToolError('No filesystem context configured')
    }
  }

  const execute = tool.execute
  const needsApproval = tool.needsApproval
  const verifiedCalls = new Set<string>()

  const verifyBeforeExecute = async (
    input: unknown,
    execution: ToolExecutionOptions<unknown>,
  ) => {
    const toolCallId = execution?.toolCallId
    if (toolCallId && verifiedCalls.delete(toolCallId)) return
    await assertAccess(input, toolCallId)
  }

  return {
    ...tool,
    needsApproval: async (
      input: unknown,
      execution: ToolExecutionOptions<unknown>,
    ) => {
      await assertAccess(input, execution?.toolCallId)
      const needed = typeof needsApproval === 'function'
        ? await needsApproval(input, execution)
        : !!needsApproval
      if (execution?.toolCallId) {
        if (needed) verifiedCalls.delete(execution.toolCallId)
        else verifiedCalls.add(execution.toolCallId)
      }
      return needed
    },
    execute: !execute
      ? undefined
      : name === ToolNames.SHELL_TOOL_NAME || name === ToolNames.SHELL_OUTPUT_TOOL_NAME
      ? async function*(input, execution) {
        await verifyBeforeExecute(input, execution)
        yield* execute(input, execution) as AsyncIterable<unknown>
      }
      : async (input, execution) => {
        await verifyBeforeExecute(input, execution)
        return execute(input, execution)
      },
  }
}
