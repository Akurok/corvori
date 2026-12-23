/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import { insertMessage } from '@cv/convex/model/messageContents'
import { reserveSegmentEvaluation } from '@cv/convex/model/promptEvaluation/reserve'
import { setMode } from '@cv/convex/model/session/sessionSettings'
import { _getContext, _getStepPreflight } from '@cv/convex/model/stream/reads'
import * as ToolNames from '@cv/core/tool-names'
import { describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

describe('stream step preflight', () => {
  test('returns ready with full context matching _getContext and handles stop/waits/history states', async () => {
    const root = await createTempDirectory('step-preflight-')
    const f = skillRequests(root)
    try {
      const first = (await f.nextTurn('Hello'))!
      expect(first).toBeTruthy()

      const ready = await _getStepPreflight(f.ctx, f.execution)
      const direct = await _getContext(f.ctx, f.execution)
      expect(direct).not.toBeNull()
      expect(ready).toEqual({ status: 'ready', context: direct! })

      // Soft stop requested
      await f.db.patch(f.execution.streamId, { stopAt: Date.now() })
      expect(await _getStepPreflight(f.ctx, f.execution)).toEqual({
        status: 'stop_requested',
      })
      await f.db.patch(f.execution.streamId, { stopAt: undefined })

      // Pending MCP operation
      f.rows('mcpOperations').push({
        _id: 'op-1' as Id<'mcpOperations'>,
        streamId: f.execution.streamId,
        delivered: false,
        state: 'running',
      })
      expect(await _getStepPreflight(f.ctx, f.execution)).toEqual({
        status: 'waits',
        hasPendingMcp: true,
        hasPendingShellWaits: false,
      })
      f.rows('mcpOperations').length = 0

      // Pending shell wait on processing message
      const outputRow = f
        .rows('messageContents')
        .find((row) => row.messageId === first.output._id)!
      outputRow.parts = [
        {
          type: ToolNames.SHELL_TOOL_PART_TYPE,
          state: 'output-available',
          toolCallId: 'call-1',
          output: { status: 'running', waitUntil: Date.now() + 5000 },
        },
      ]
      expect(await _getStepPreflight(f.ctx, f.execution)).toEqual({
        status: 'waits',
        hasPendingMcp: false,
        hasPendingShellWaits: true,
      })
      outputRow.parts = []

      // Pending prompt evaluation in provider history
      const { messageId } = await insertMessage(
        f.ctx,
        {
          sessionId: first.stream.sessionId,
          sender: { type: 'user', id: f.ctx.userId },
          role: 'user',
          status: 'done',
        },
        [{ type: 'text', text: '#eval\nreturn "hi"\n#end' }],
      )
      await f.db.patch(messageId, { _creationTime: 1 })
      await reserveSegmentEvaluation(f.ctx, {
        messageId,
        invokerId: f.ctx.userId,
        version: 1,
        segmentIndex: 0,
        parts: [{ type: 'text', text: '#eval\nreturn "hi"\n#end' }],
      })
      expect(await _getStepPreflight(f.ctx, f.execution)).toMatchObject({
        status: 'pending_history',
        history: { waiting: true },
      })

      // Lost ownership
      expect(
        await _getStepPreflight(f.ctx, {
          ...f.execution,
          generation: f.execution.generation + 1,
        }),
      ).toEqual({ status: 'stopped' })
    } finally {
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })

  test('detects plan mode drift via history snapshot without an extra mode query', async () => {
    const root = await createTempDirectory('step-mode-drift-')
    const f = skillRequests(root)
    f.agent.tools = ['plan']
    try {
      const first = (await f.nextTurn('Plan this'))!
      expect(first.modeChanged).toBe(false)

      // Toggle plan mode after _getContext runs but before _getProviderHistorySnapshot runs.
      const originalRunQuery = f.action.runQuery
      let toggled = false
      f.action.runQuery = async (ref, args) => {
        const result = await originalRunQuery(ref, args)
        if (!toggled && result && typeof result === 'object' && 'stream' in result) {
          toggled = true
          await setMode(f.ctx, { sessionId: first.stream.sessionId, mode: 'plan' })
        }
        return result
      }

      const drifted = (await f.repeat())!
      expect(drifted.planMode).toBe(false)
      expect(drifted.modeChanged).toBe(true)
    } finally {
      f.restore()
      await rm(root, { force: true, recursive: true })
    }
  })
})
