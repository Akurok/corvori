import * as ToolNames from '@cv/core/tool-names'
import {
  TOOL_DESCRIPTIONS,
  editFileFields,
  fileToolDescription,
  readFileFields,
  writeFileFields,
} from '@cv/core/types'

import { ToolError } from '../../errors'
import { isUnrestrictedAccess } from '../../lib/tool/approval'
import { fileWorkspaceArgs, type WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { approvalsForFilesystemCall } from './filesystemApprovals'
import { callMcpTool, callSidecarMcpTool, sidecarMcpText } from './mcp'
import { fileNeedsApproval } from './paths'
import { readFileOutput, readFileToModelOutput } from './readFileOutput'

export async function createReadFileTool(
  context: WorkspaceToolContext,
  omitMedia?: boolean,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: fileToolDescription(
      TOOL_DESCRIPTIONS[ToolNames.READ_FILE_TOOL_NAME],
      context.hasAgentHome ?? !!context.workspace?.agentHome,
      context.workspace?.sessionFiles,
    ),
    inputSchema: z.strictObject(readFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context),
    execute: async (input, { toolCallId, abortSignal }) => {
      const args = await approvedFileArgs(context, {
        id: toolCallId,
        name: ToolNames.READ_FILE_TOOL_NAME,
        input,
      })
      const content = await callSidecarMcpTool(
        ToolNames.READ_FILE_TOOL_NAME,
        {
          ...args,
          path: input.path,
          offset: input.offset,
          limit: input.limit,
          byteOffset: input.byteOffset,
        },
        abortSignal,
      )
      return readFileOutput(sidecarMcpText(content), content)
    },
    toModelOutput: ({ output }) => readFileToModelOutput(output, omitMedia),
  })
}

async function assertNotPlanMode(context: WorkspaceToolContext) {
  if (await context.isPlanMode?.()) {
    throw new ToolError(
      'Plan mode is active, you CANNOT modify files. Keep researching and refine the plan.',
    )
  }
}

/** Passes the current path grants and any one-time authorization to the sidecar. */
async function approvedFileArgs(
  context: WorkspaceToolContext,
  call: FilesystemCall & { input: { path: string } },
) {
  const approvals = await approvalsForFilesystemCall(context, call,
    (current) => fileNeedsApproval(call.input.path, current))
  const args = {
    ...fileWorkspaceArgs(context),
    allowedPaths: approvals?.paths,
  }
  if (context.pathApprovedCalls?.has(call.id)) {
    return { ...args, requirePathGrant: true }
  }
  const allowOutsideWorkspace = call.name === ToolNames.READ_FILE_TOOL_NAME
    || isUnrestrictedAccess(approvals)
    || await context.manuallyApproved?.(call) === true
  return { ...args, allowOutsideWorkspace }
}

export async function createWriteFileTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: fileToolDescription(
      TOOL_DESCRIPTIONS[ToolNames.WRITE_FILE_TOOL_NAME],
      context.hasAgentHome ?? !!context.workspace?.agentHome,
      context.workspace?.sessionFiles,
    ),
    inputSchema: z.strictObject(writeFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context),
    execute: async (input, { toolCallId }) => {
      await assertNotPlanMode(context)
      return callMcpTool(ToolNames.WRITE_FILE_TOOL_NAME, {
        ...(await approvedFileArgs(context, {
          id: toolCallId,
          name: ToolNames.WRITE_FILE_TOOL_NAME,
          input,
        })),
        path: input.path,
        content: input.content,
      })
    },
  })
}

export async function createEditFileTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: fileToolDescription(
      TOOL_DESCRIPTIONS[ToolNames.EDIT_FILE_TOOL_NAME],
      context.hasAgentHome ?? !!context.workspace?.agentHome,
      context.workspace?.sessionFiles,
    ),
    inputSchema: z.strictObject(editFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context),
    execute: async (input, { toolCallId }) => {
      await assertNotPlanMode(context)
      return callMcpTool(ToolNames.EDIT_FILE_TOOL_NAME, {
        ...(await approvedFileArgs(context, {
          id: toolCallId,
          name: ToolNames.EDIT_FILE_TOOL_NAME,
          input,
        })),
        path: input.path,
        edits: input.edits,
      })
    },
  })
}
