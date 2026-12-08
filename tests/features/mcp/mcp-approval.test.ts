import { rememberApproval } from '@cv/convex/model/chat/approvalMemory'
import type { Session } from '@cv/convex/model/session/types'
import { createExternalMcpTool } from '@cv/convex/model/tool/mcp'
import { guardMcpApproval } from '@cv/convex/model/tool/mcpApproval'
import { directMcpExecutionName, mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import type { ToolApprovals } from '@cv/core/types/tools'
import { type ToolExecutionOptions, tool } from 'ai'
import { expect, mock, test } from 'bun:test'
import { z } from 'zod'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const options = (toolCallId: string): ToolExecutionOptions<unknown> => ({
  toolCallId,
  messages: [],
  context: {},
})

test('approval failure remains a rejected call even if access recovers before execution', async () => {
  const execute = mock(async () => 'must not run')
  let unavailable = true
  const guarded = guardMcpApproval(
    tool({
      inputSchema: z.object({}),
      needsApproval: async () => {
        if (unavailable) throw new Error('MCP access revoked')
        return false
      },
      execute,
    }),
  )
  const gate = guarded.needsApproval
  if (typeof gate !== 'function') throw new Error('Missing approval gate')

  expect(await gate({}, options('failed'))).toBe(false)
  unavailable = false
  expect(await gate({}, options('failed'))).toBe(false)
  await expect(guarded.execute!({}, options('failed'))).rejects.toThrow(
    'MCP access revoked',
  )
  expect(execute).not.toHaveBeenCalled()
  expect(await gate({}, options('retry'))).toBe(false)
  expect(await guarded.execute!({}, options('retry'))).toBe('must not run')
  expect(execute).toHaveBeenCalledTimes(1)
})

test('concurrent approval failures stay bound to their own calls and do not suppress required approval', async () => {
  const execute = mock(async () => 'executed')
  const guarded = guardMcpApproval(
    tool({
      inputSchema: z.object({ fail: z.boolean() }),
      needsApproval: async (input, execution) => {
        if (input.fail) throw new Error(`Failed ${execution.toolCallId}`)
        return true
      },
      execute,
    }),
  )
  const gate = guarded.needsApproval
  if (typeof gate !== 'function') throw new Error('Missing approval gate')

  expect(
    await Promise.all([
      gate({ fail: true }, options('first')),
      gate({ fail: true }, options('second')),
      gate({ fail: false }, options('approval-required')),
    ]),
  ).toEqual([false, false, true])
  for (const id of ['first', 'second']) {
    await expect(guarded.execute!({ fail: true }, options(id))).rejects.toThrow(
      `Failed ${id}`,
    )
  }
  expect(execute).not.toHaveBeenCalled()
})

test('a remembered direct MCP approval survives alias changes and stays scoped to its server record', async () => {
  const { ctx, rows } = skillsDatabase()
  const session = { _id: 'session' } as Session
  const server = {
    id: 'mcp',
    recordId: 'original',
    label: '',
    url: '',
    transport: 'stdio' as const,
    enabled: true,
  }
  const meta = { name: 'fetch', nameOverride: 'web_fetch' }
  const firstKey = mcpToolSelectionKey(server, meta)
  const name = directMcpExecutionName(new Set([firstKey]), server, meta)
  await rememberApproval(ctx, session, { toolName: name, input: {} }, 'patterns')
  const approvals = rows('sessionState')[0].toolApprovals as ToolApprovals
  expect(approvals.tools).toEqual([firstKey])

  async function needsApproval(recordId: string) {
    const target = { ...server, recordId }
    const renamed = { ...meta, nameOverride: 'renamed' }
    const key = mcpToolSelectionKey(target, renamed)
    const external = await createExternalMcpTool({
      name: directMcpExecutionName(new Set([key]), target, renamed),
      serverId: target.id,
      toolName: meta.name,
      inputSchema: '{"type":"object"}',
    }, [target], undefined, undefined, async () => approvals)
    const gate = external.needsApproval
    if (typeof gate !== 'function') throw new Error('Missing approval gate')
    return gate({}, { toolCallId: recordId, messages: [], context: {} })
  }

  expect(await needsApproval('original')).toBe(false)
  expect(await needsApproval('replacement')).toBe(true)
})
