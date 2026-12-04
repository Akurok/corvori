import type { ActionCtx } from '@cv/convex/_generated/server'
import { _trackOffloadedOutput } from '@cv/convex/model/stream/lifecycleCleanup'
import { resumeWorkspaceProgram } from '@cv/convex/model/workspaceProgram/engine'
import type { CellPart } from '@cv/convex/model/workspaceProgram/parts'
import { commitProgramResult } from '@cv/convex/model/workspaceProgram/resultCommit'
import { savedProgramResult } from '@cv/convex/model/workspaceProgram/resultRecords'
import { PROGRAM_LIMITS } from '@cv/core/workspace/program'
import type { ToolSet } from 'ai'
import { getFunctionName } from 'convex/server'
import { lifecycleDatabase } from './lifecycle-db'

type Setup = Parameters<typeof resumeWorkspaceProgram>[2]

export function programResultFixture() {
  const db = lifecycleDatabase({
    sessions: [
      { _id: 'main' },
      { _id: 'child', parent: { sessionId: 'main' } },
    ],
  })
  const blobs = new Map<string, Blob>()
  let nextCall = 0
  let nextBlob = 0
  const faults = { store: 0, afterCommit: 0 }

  function run(code: string, tools: ToolSet = {}, sessionId = 'main') {
    const toolCallId = `call-${++nextCall}`
    const messageId = `message-${toolCallId}`
    const contentId = `contents-${toolCallId}`
    const streamId = `stream-${toolCallId}`
    const execution = { streamId: streamId as never, generation: 1 }
    const parent: CellPart = {
      type: 'tool-execute',
      toolCallId,
      state: 'input-available',
      input: { code },
    }
    const content = {
      _id: contentId,
      messageId,
      sessionId,
      version: 1,
      parts: [parent],
    }
    db.rows('messages').push({
      _id: messageId,
      sessionId,
      status: 'processing',
    })
    db.rows('messageContents').push(content)
    db.rows('streams').push({
      _id: streamId,
      sessionId,
      generation: 1,
      state: {
        phase: 'streaming',
        processingMessageId: messageId,
        processingContentId: contentId,
      },
    })
    const setup = {
      output: { _id: messageId, parts: content.parts },
      messages: [],
      toolRuntime: {
        tools,
        current: { names: Object.keys(tools) },
        assertAccess: async () => {},
      },
    } as unknown as Setup
    const result = resumeWorkspaceProgram(context(content), execution, setup,
      Date.now() + 30_000)
    return { result, execution, content, parent: () => content.parts[0]! }
  }

  function context(content: { parts: CellPart[] }) {
    return {
      runMutation: async (
        ref: Parameters<typeof getFunctionName>[0],
        args: never,
      ) => {
        switch (getFunctionName(ref)) {
          case 'streams:_patchMessage':
            content.parts = (args as { parts: CellPart[] }).parts
            return true
          case 'streams:_trackOffloadedOutput':
            return _trackOffloadedOutput(db.ctx, args)
          case 'streams:_commitProgramResult': {
            const result = await commitProgramResult(db.ctx, args)
            if (faults.afterCommit > 0) {
              faults.afterCommit--
              throw new Error('Simulated lost commit response')
            }
            return result
          }
          default:
            return true
        }
      },
      runQuery: async (
        ref: Parameters<typeof getFunctionName>[0],
        args: never,
      ) => {
        if (getFunctionName(ref) === 'streams:_savedProgramResult') {
          return savedProgramResult(db.ctx, args)
        }
        return true
      },
      storage: {
        store: async (blob: Blob) => {
          if (faults.store > 0 && blob.size > PROGRAM_LIMITS.payload) {
            faults.store--
            throw new Error('Simulated unavailable storage')
          }
          const id = `blob-${++nextBlob}`
          blobs.set(id, blob)
          return id
        },
        get: async (id: string) => blobs.get(id) ?? null,
        delete: async (id: string) => blobs.delete(id),
      },
    } as unknown as ActionCtx
  }

  return { ...db, faults, context, run, blobs }
}
