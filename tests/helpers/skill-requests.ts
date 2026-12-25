import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { prepareChanges } from '@cv/convex/model/changes/sets'
import { reserveStream } from '@cv/convex/model/chat/reserve'
import { contextState as mcpBrokerContext, servers as namedMcpServers } from '@cv/convex/model/mcp/brokerAccess'
import { execute as documentTool } from '@cv/convex/model/documents/tools'
import { activeRuntimes } from '@cv/convex/model/mcp/catalogs/records'
import { toolChange } from '@cv/convex/model/memory/access'
import { reserveStreamEvaluation } from '@cv/convex/model/promptEvaluation/reserve'
import * as PromptEval from '@cv/convex/model/promptEvaluation/state'
import { _save, removeForSession } from '@cv/convex/model/session/cache'
import { getMode } from '@cv/convex/model/session/sessionQueries'
import { assignedSkillAccess, prepareSkillContext, projectSkillAccess } from '@cv/convex/model/skills/context'
import { assignments } from '@cv/convex/model/skills/endpoints'
import { prepareCapabilities } from '@cv/convex/model/stream/capabilities'
import { prepareMcpContext, prepareSandboxContext, prepareWorkspaceContext } from '@cv/convex/model/stream/contextNotes'
import { prepare } from '@cv/convex/model/stream/engineSetup'
import { _getStepModel } from '@cv/convex/model/stream/modelSettings'
import { _getProviderHistorySnapshot } from '@cv/convex/model/stream/providerHistory'
import { _getContext, _getProviderHistory } from '@cv/convex/model/stream/reads'
import { filesystemToolContext } from '@cv/convex/model/tool/filesystemContext'
import { assertToolAccess } from '@cv/convex/model/tool/liveAccess'
import { availableToolkits } from '@cv/convex/model/toolkits/access'
import { executionToolkits } from '@cv/convex/model/toolkits/execution'
import { observe } from '@cv/convex/model/toolkits/observation'
import { skillAccess, skillContext } from '@cv/convex/model/toolkits/skills'
import type { memoryToolChangeArgs } from '@cv/convex/validators/memoryTools'
import type { PrepareContextNoteArgs, StreamExecutionArgs } from '@cv/convex/validators/streams'
import type { SandboxAvailability } from '@cv/core/shell/job-protocol'
import { skillMetadata } from '@cv/sidecar/agent-files/catalog'
import { projectSkillReadSchema, readProjectSkill } from '@cv/sidecar/agent-files/read-project-skill'
import { assignedSkillReadSchema, readAssignedSkill } from '@cv/sidecar/agent-files/read-skill'
import { catalogSchema } from '@cv/sidecar/agent-files/schemas'
import { toolkitCatalogSchema, toolkitSkillCatalog } from '@cv/sidecar/toolkits/catalog'
import { inspectToolkit } from '@cv/sidecar/toolkits/manifest'
import { readToolkitSkill, toolkitReadSchema } from '@cv/sidecar/toolkits/read'
import { getFunctionName } from 'convex/server'
import { convexToJson, type Infer, jsonToConvex, type Value } from 'convex/values'

import { skillsDatabase } from './skills-db'

/** Exercises production request preparation and persisted skill notes against a local database. */
export function skillRequests(root: string) {
  const fixture = skillsDatabase()
  const { rows, db } = fixture
  const agent = {
    _id: 'agent',
    ownerId: 'owner',
    name: 'Agent',
    home: null as {
      path: string
      revision: number
      originAgentId?: string
    } | null,
    tools: ['read_file', 'edit_files', 'shell', 'skills'],
    maskOtherAgents: false,
    shareUserDisplayNames: false,
    shareAgentDisplayNames: false,
  }
  const session = {
    _id: 'session',
    ownerId: 'owner',
    activeAgentId: 'agent',
    folderId: 'folder',
    model: { id: 'fixture-model' },
  }
  const folder = {
    _id: 'folder',
    name: 'Repo',
    ownerId: 'owner',
    revision: 1,
    sources: [{ id: 'root', path: root, label: 'Repo', discoverSkills: true }],
  }
  rows('agents').push(agent)
  rows('sessions').push(session)
  rows('modelProviders').push({
    _id: 'provider',
    ownerId: agent.ownerId,
    key: 'openai',
    enabled: true,
    models: [{ id: session.model.id }],
  })
  rows('credentials').push({
    _id: 'fixture-credential',
    ownerId: agent.ownerId,
    ref: 'provider',
    scope: 'provider',
    apiKey: 'fixture',
  })
  rows('userSessions').push({
    _id: 'membership',
    sessionId: session._id,
    userId: 'owner',
    role: 'owner',
  })
  rows('users').push({ _id: 'owner', role: 'admin' })
  rows('sessionFolders').push(folder)
  let clock = 0
  const insert = db.insert
  db.insert = (table, fields) => insert(table, { ...fields, _creationTime: ++clock })
  const execution = { streamId: 'stream', generation: 1 } as StreamExecutionArgs
  rows('prompts').push({
    _id: 'system-prompt',
    ownerId: 'owner',
    agentId: 'agent',
    scope: 'own',
    item: {
      id: 'system',
      name: 'System',
      role: 'system',
      enabled: true,
      visible: false,
      content: 'Frozen instructions',
    },
  })

  const action = {
    runQuery: async (
      reference: Parameters<typeof getFunctionName>[0],
      args: unknown,
    ) => {
      args = convexRoundTrip(args)
      switch (getFunctionName(reference)) {
        case 'streams:_getContext': {
          if (!agent.home && 'homeId' in agent) {
            await db.patch(String(agent.homeId), { path: undefined })
          }
          if (agent.home) {
            Object.assign(agent, { homeId: 'fixture-home' })
            const home = {
              _id: 'fixture-home',
              ownerId: 'owner',
              originAgentId: 'agent',
              ...agent.home,
            }
            const previous = rows('agentHomes').find(
              (row) => row._id === home._id,
            )
            if (previous) Object.assign(previous, home)
            else rows('agentHomes').push(home)
          }
          const data = await _getContext(
            fixture.ctx,
            args as StreamExecutionArgs,
          )
          return convexRoundTrip(data)
        }
        case 'streams:_getStepModel':
          return convexRoundTrip(
            await _getStepModel(fixture.ctx, args as StreamExecutionArgs),
          )
        case 'streams:_assertToolAccess':
          return assertToolAccess(fixture.ctx, args as never)
        case 'sessions:_getMode':
          return getMode(fixture.ctx, (args as { sessionId: Id<'sessions'> }).sessionId)
        case 'promptEvaluations:_input':
          return PromptEval.readInput(fixture.ctx, args as never)
        case 'promptEvaluations:_get':
          return PromptEval.readState(fixture.ctx, args as never)
        case 'promptEvaluations:_result':
          return PromptEval.readResult(fixture.ctx, args as never)
        case 'streams:_isActive':
          return true
        case 'streams:_getProviderHistorySnapshot':
          return _getProviderHistorySnapshot(fixture.ctx, args as never)
        case 'streams:_getProviderHistory':
          return _getProviderHistory(fixture.ctx, args as StreamExecutionArgs)
        case 'streams:_getFilesystemContext':
          return filesystemToolContext(fixture.ctx, args as StreamExecutionArgs)
        case 'mcpBroker:_context':
          return mcpBrokerContext(fixture.ctx, args as StreamExecutionArgs)
        case 'mcpCatalogs:_activeRuntimes':
          return activeRuntimes(fixture.ctx, args as StreamExecutionArgs)
        case 'toolkits:_execution':
          return executionToolkits(fixture.ctx, args as StreamExecutionArgs)
        case 'toolkits:_available':
          return availableToolkits(
            fixture.ctx,
            (args as { agentId: Id<'agents'> }).agentId,
            (args as { sessionId?: Id<'sessions'> }).sessionId,
          )
        case 'toolkits:_skillContext':
          return skillContext(fixture.ctx, args as StreamExecutionArgs)
        case 'toolkits:_skillAccess':
          return skillAccess(fixture.ctx, args as never)
        case 'skills:_agent':
          return agent
        case 'skills:_assignedSkillAccess':
          return assignedSkillAccess(fixture.ctx, args as never)
        case 'skills:_projectSkillAccess':
          return projectSkillAccess(fixture.ctx, args as never)
        case 'skills:_assignments':
          return assignments(fixture.ctx, args as never)
        default:
          throw new Error(`Unexpected query ${getFunctionName(reference)}`)
      }
    },
    runMutation: async (
      reference: Parameters<typeof getFunctionName>[0],
      args: unknown,
    ) => {
      args = convexRoundTrip(args)
      if (getFunctionName(reference) === 'memories:_toolChange') {
        const { execution, callId, change } = args as Infer<typeof memoryToolChangeArgs>
        return toolChange(fixture.ctx, execution, callId, change)
      }
      if (getFunctionName(reference) === 'promptEvaluations:_reserve') {
        return reserveStreamEvaluation(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'promptEvaluations:_pin') {
        return PromptEval.pinInstance(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'promptEvaluations:_stage') {
        return PromptEval.stageItem(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'promptEvaluations:_finish') {
        return PromptEval.finishEvaluation(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'toolkits:_observe') {
        return observe(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'streams:_prepareCapabilities') {
        return prepareCapabilities(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'chat:_prepareChanges') {
        return prepareChanges(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'documents:_tool') {
        return documentTool(fixture.ctx, args as never)
      }
      if (getFunctionName(reference) === 'streams:_prepareSkillContext') {
        return prepareSkillContext(fixture.ctx, args as PrepareContextNoteArgs)
      }
      if (getFunctionName(reference) === 'mcpBroker:_servers') {
        return namedMcpServers(fixture.ctx, args as StreamExecutionArgs)
      }
      if (getFunctionName(reference) === 'streams:_prepareMcpContext') {
        return prepareMcpContext(fixture.ctx, args as PrepareContextNoteArgs)
      }
      if (getFunctionName(reference) === 'streams:_prepareSandboxContext') {
        return prepareSandboxContext(fixture.ctx, args as PrepareContextNoteArgs)
      }
      if (getFunctionName(reference) === 'streams:_prepareWorkspaceContext') {
        return prepareWorkspaceContext(
          fixture.ctx,
          args as PrepareContextNoteArgs,
        )
      }
      if (getFunctionName(reference) === 'streams:_saveSessionCache') {
        return _save(fixture.ctx, args as never)
      }
      throw new Error(`Unexpected mutation ${getFunctionName(reference)}`)
    },
  } as unknown as ActionCtx

  async function nextTurn(text = 'Continue') {
    const previous = await db.get(execution.streamId)
    if (previous) {
      const outputId = (previous.state as { processingMessageId: string })
        .processingMessageId
      await db.patch(outputId, { status: 'done', contextEligible: true })
      const content = rows('messageContents').find(
        (row) => row.messageId === outputId,
      )!
      content.parts = [{ type: 'text', text: 'Previous reply' }]
      await db.delete(previous._id)
    }
    const messageId = await db.insert('messages', {
      sessionId: session._id,
      status: 'done',
      contextEligible: true,
      selectedVersion: 1,
      sender: { type: 'user', id: 'owner' },
      senderName: 'User',
      role: 'user',
    })
    await db.insert('messageContents', {
      messageId,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text }],
    })
    rows('sessionAgents').splice(0, rows('sessionAgents').length, {
      _id: 'link',
      sessionId: session._id,
      agentId: agent._id,
    })
    const streamId = await reserveStream(fixture.ctx, {
      sessionId: session._id as never,
      agentId: agent._id as never,
      invokedBy: 'owner' as never,
      boundaryId: messageId as never,
      command: { kind: 'invoke' },
    })
    if (!streamId) throw new Error('Expected a reserved stream')
    execution.streamId = streamId
    const outputId = await db.insert('messages', {
      sessionId: session._id,
      status: 'processing',
      contextEligible: false,
      selectedVersion: 1,
      versionCount: 1,
      sender: { type: 'agent', id: agent._id },
      role: 'assistant',
    })
    const contentId = await db.insert('messageContents', {
      messageId: outputId,
      version: 1,
      segmentIndex: 0,
      parts: [],
    })
    await db.patch(streamId, {
      state: {
        phase: 'streaming',
        processingMessageId: outputId,
        processingContentId: contentId,
      },
    })
    return prepare(action, execution)
  }

  const sandbox = {
    platform: 'linux',
    availability: { status: 'unavailable', detail: 'fixture' } as SandboxAvailability,
  }
  const originalFetch = globalThis.fetch
  const secret = process.env.SIDECAR_SECRET
  process.env.SIDECAR_SECRET = 'fixture-secret'
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith('/eval/operations/instance')) {
      return Response.json({ bootId: 'fixture-sidecar' })
    }
    if (String(url).endsWith('/eval/operations/start')) {
      const { input } = JSON.parse(String(init?.body))
      return Response.json({
        state: 'complete',
        result: { texts: input.texts },
      })
    }
    if (String(url).endsWith('/eval/operations/acknowledge')) {
      return Response.json({ ok: true })
    }
    if (new URL(String(url)).pathname === '/shell/info') {
      return Response.json({ shell: '/bin/bash', selectedShell: '/bin/bash', sandbox })
    }
    if (String(url).endsWith('/checkpoints/begin')) {
      return Response.json({ queued: false })
    }
    if (String(url).endsWith('/toolkits/inspect')) {
      const input = JSON.parse(String(init?.body))
      return Response.json(await inspectToolkit(input.root))
    }
    if (String(url).endsWith('/toolkits/catalog')) {
      return Response.json(
        await toolkitSkillCatalog(
          toolkitCatalogSchema.parse(JSON.parse(String(init?.body))),
        ),
      )
    }
    if (String(url).endsWith('/agent-files/status')) {
      const input = JSON.parse(String(init?.body)) as { path?: string }
      return Response.json({ exists: true, path: input.path })
    }
    if (String(url).endsWith('/agent-files/home')) {
      const input = JSON.parse(String(init?.body))
      return Response.json(input)
    }
    if (String(url).endsWith('/agent-files/metadata')) {
      return Response.json(
        await skillMetadata(
          catalogSchema.parse(JSON.parse(String(init?.body))),
        ),
      )
    }
    if (String(url).endsWith('/agent-files/read-skill')) {
      return Response.json(
        await readAssignedSkill(
          assignedSkillReadSchema.parse(JSON.parse(String(init?.body))),
        ),
      )
    }
    if (String(url).endsWith('/agent-files/read-project-skill')) {
      return Response.json(
        await readProjectSkill(
          projectSkillReadSchema.parse(JSON.parse(String(init?.body))),
        ),
      )
    }
    if (String(url).endsWith('/toolkits/read')) {
      return Response.json(
        await readToolkitSkill(
          toolkitReadSchema.parse(JSON.parse(String(init?.body))),
        ),
      )
    }
    throw new Error(`Unexpected fetch ${String(url)}`)
  }) as typeof fetch

  return {
    ...fixture,
    folder,
    agent,
    sandbox,
    session,
    action,
    execution,
    nextTurn,
    async compact() {
      await removeForSession(fixture.ctx, 'session' as never)
      const last = Math.max(
        ...rows('messages').map((row) => Number(row._creationTime)),
      )
      const messageId = await db.insert('messages', {
        sessionId: 'session',
        type: 'summary',
        role: 'assistant',
        status: 'done',
        contextEligible: true,
        selectedVersion: 1,
        summaryBoundaryCreationTime: last,
        sender: { type: 'agent', id: agent._id },
      })
      await db.insert('messageContents', {
        messageId,
        version: 1,
        segmentIndex: 0,
        parts: [{ type: 'text', text: 'Summary' }],
      })
    },
    repeat: () => prepare(action, execution),
    restore: () => {
      globalThis.fetch = originalFetch
      if (secret === undefined) delete process.env.SIDECAR_SECRET
      else process.env.SIDECAR_SECRET = secret
    },
  }
}

/** Reproduces Convex's key ordering and omission of undefined object fields. */
function convexRoundTrip<T>(value: T): T {
  return jsonToConvex(convexToJson(value as Value)) as T
}
