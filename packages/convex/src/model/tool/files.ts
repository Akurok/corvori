import * as ToolNames from '@cv/core/tool-names'
import { editFileFields, readFileFields, TOOL_DESCRIPTIONS, writeFileFields } from '@cv/core/types'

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
    description: TOOL_DESCRIPTIONS[ToolNames.READ_FILE_TOOL_NAME],
    inputSchema: z.strictObject(readFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context, 'read'),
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
  const read = call.name === ToolNames.READ_FILE_TOOL_NAME
  const approvals = await approvalsForFilesystemCall(context, call,
    (current) => fileNeedsApproval(call.input.path, current, read ? 'read' : 'write'))
  const unrestricted = isUnrestrictedAccess(approvals)
  const policy = await context.pathPolicy?.(call)
  const sensitivePath = policy?.sensitivePaths?.[0]
  const args = {
    ...fileWorkspaceArgs(context),
    allowedPaths: approvals?.paths,
    unrestrictedFiles: unrestricted,
    approvedSensitivePath: sensitivePath,
    approvedTarget: policy?.approvedFilePath,
  }
  if (context.pathApprovedCalls?.has(call.id)) {
    return { ...args, requirePathGrant: true }
  }
  const manual = policy?.manuallyApproved ?? await context.manuallyApproved?.(call)
  const allowOutsideWorkspace = read || unrestricted || manual === true
  return { ...args, allowOutsideWorkspace }
}

export async function createWriteFileTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.WRITE_FILE_TOOL_NAME],
    inputSchema: z.strictObject(writeFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context, 'write'),
    execute: async (input, { toolCallId, abortSignal }) => {
      await assertNotPlanMode(context)
      return callMcpTool(ToolNames.WRITE_FILE_TOOL_NAME, {
        ...(await approvedFileArgs(context, {
          id: toolCallId,
          name: ToolNames.WRITE_FILE_TOOL_NAME,
          input,
        })),
        path: input.path,
        content: input.content,
      }, abortSignal)
    },
  })
}

export async function createEditFileTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.EDIT_FILE_TOOL_NAME],
    inputSchema: z.strictObject(editFileFields),
    needsApproval: ({ path }) => fileNeedsApproval(path, context, 'write'),
    execute: async (input, { toolCallId, abortSignal }) => {
      await assertNotPlanMode(context)
      return callMcpTool(ToolNames.EDIT_FILE_TOOL_NAME, {
        ...(await approvedFileArgs(context, {
          id: toolCallId,
          name: ToolNames.EDIT_FILE_TOOL_NAME,
          input,
        })),
        path: input.path,
        edits: input.edits,
      }, abortSignal)
    },
  })
}
