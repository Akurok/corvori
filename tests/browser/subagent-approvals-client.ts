import { analyzeLocalAttachment } from '@/lib/chat/analyze-local-attachment'
import { api } from '@cv/convex/_generated/api'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import { DEFAULT_SETTINGS } from '@cv/convex/model/defaults'
import type { AskToolOutput, UserAnswerDraft } from '@cv/core/types'
import { deriveAskToolOutput } from '@cv/core/utils/ask'
import { transcriptExecPart } from '@cv/core/workspace/exec'
import type { OptimisticLocalStore } from 'convex/browser'
import type { ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'

const showLaunches = new URLSearchParams(location.search).has('launches')
const pathOverlap = new URLSearchParams(location.search).has('pathOverlap')
const sessionApprovalPaths = new URLSearchParams(location.search).has(
  'sessionApprovalPaths',
)
const sessionRoot = '/data/sidecar/sessions/parent'
const hostRequest = new URLSearchParams(location.search).has('hostRequest')
const manyApprovalPaths = new URLSearchParams(location.search).has('manyApprovalPaths')
const directoryApproval = new URLSearchParams(location.search).has('directoryApproval')
const externalPaths = Array.from({ length: 14 }, (_, i) => `/work/outside/path-${i}.txt`)
type Part = {
  approvalPathStatus?: 'paths'
  approvalPaths?: string[]
  approvalAgentPaths?: string[]
  approvalSessionRoot?: string
  approvalWriteDirs?: string[]
  approvalHostReview?: { shell: string; exactKey: string; cwd: string }
  approvalRecheck?: string
  type: 'tool-shell' | 'tool-write_file'
  toolCallId: string
  input:
    | { cmd: string; cwd?: string; escalate?: true; desc?: string }
    | { path: string; content: string }
  state: string
  approval: { id: string; approved?: boolean; note?: string }
}

const part = (id: string): Part => ({
  type: fileApproval(id) ? 'tool-write_file' : 'tool-shell',
  toolCallId: workspaceExec ? 'cell/workspace/' + id : id,
  ...(pathOverlap && {
    approvalPathStatus: 'paths',
    approvalPaths: ['/work/outside'],
    approvalWriteDirs: ['/work/outside'],
  }),
  ...(hostRequest && {
    approvalHostReview: {
      shell: '/bin/bash',
      exactKey: 'fixture',
      cwd: '/work/repo/.test-elec',
    },
  }),
  ...(id === 'first' && manyApprovalPaths && {
    approvalPathStatus: 'paths',
    approvalPaths: externalPaths,
    approvalAgentPaths: externalPaths,
  }),
  ...(id === 'first' && directoryApproval && {
    approvalPathStatus: 'paths',
    approvalPaths: ['/work/outside'],
    approvalWriteDirs: ['/work/outside'],
  }),
  ...(sessionApprovalPaths && {
    approvalPathStatus: 'paths',
    approvalPaths: [
      `${sessionRoot}/tasks/report.txt`,
      `${sessionRoot}-other/report.txt`,
    ],
    approvalSessionRoot: sessionRoot,
  }),
  input: fileApproval(id)
    ? { path: '/work/outside/' + id + '.txt', content: 'Fixture report' }
    : {
      cmd: hostRequest
        ? 'npm install electron --no-audit --no-fund'
        : `git push origin ${id}`,
      ...(sessionApprovalPaths && { cwd: sessionRoot }),
      ...(hostRequest && { escalate: true, desc: 'Download Electron' }),
    },
  state: 'approval-requested',
  approval: { id },
})

function fileApproval(id: string) {
  return pathOverlap || (id === 'first' && (directoryApproval || manyApprovalPaths))
}

const workspaceExec = new URLSearchParams(location.search).has(
  'workspaceExec',
)
const hasLocalApproval = new URLSearchParams(location.search).has('localApproval') // prettier-ignore
const hasQuestion = new URLSearchParams(location.search).has('question')
const hasParentRequest = hasLocalApproval || hasQuestion
const deferSend = new URLSearchParams(location.search).has('deferSend')
const deferRegistration = new URLSearchParams(location.search).has('deferRegistration') // prettier-ignore
const savedPreview = new URLSearchParams(location.search).has('savedPreview')

const questionPart = {
  type: 'tool-ask',
  toolCallId: 'question',
  state: 'input-available',
  input: {
    questions: [
      {
        question: 'Which option?',
        options: [{ label: 'A' }, { label: 'B', recommended: true }],
      },
      {
        question: 'Which options?',
        options: [{ label: 'A' }, { label: 'B' }, { label: 'C', recommended: true }],
        multiple: true,
      },
    ],
  },
}

let questionOutput: AskToolOutput | undefined

let requests = [
  ...(hasParentRequest
    ? [
      {
        sessionId: 'parent',
        title: 'Parent',
        agentName: 'Writer',
        parts: hasQuestion ? [] : [part('local')],
      },
    ]
    : []),
  {
    sessionId: 'child',
    title: 'Explore task',
    agentName: 'Explore',
    parts: [part('first'), part('second')],
  },
  {
    sessionId: 'sibling',
    title: 'Sibling task',
    agentName: 'Writer',
    parts: [part('sibling')],
  },
]
let stopped: string[] = []
let unrestrictedAccess = false
let failNext = false
let resolvePending: (() => void) | undefined
const mutations: { name: string; args: Record<string, unknown> }[] = []
type Entry = {
  reference: FunctionReference<'query'>
  args: Record<string, unknown>
  value: unknown
}
const cache = new Map<string, Entry>()
const listeners = new Set<() => void>()
const sent: WindowMessage[] = savedPreview
  ? JSON.parse(sessionStorage.getItem('saved-preview-messages') ?? '[]')
  : []
let attachmentCount = 0
const uploadedFiles = new Map<string, Map<string, File>>()
const xhrSend = XMLHttpRequest.prototype.send
XMLHttpRequest.prototype.send = function(body) {
  if (body instanceof File) {
    const rememberFile = () => {
      if (this.readyState !== XMLHttpRequest.DONE) return
      this.removeEventListener('readystatechange', rememberFile)
      const { storageId } = this.response ?? {}
      if (typeof storageId !== 'string') return
      const files = uploadedFiles.get(storageId) ?? new Map<string, File>()
      files.set(body.name, body)
      uploadedFiles.set(storageId, files)
    }
    this.addEventListener('readystatechange', rememberFile)
  }
  xhrSend.call(this, body)
}
let attachmentUrlsReady = false
let typingCount = Number(
  new URLSearchParams(location.search).get('typing') ?? 0,
)
let approvalsReady = !new URLSearchParams(location.search).has('delayedApprovals') // prettier-ignore
const key = (reference: FunctionReference<'query'>, args: unknown) =>
  `${getFunctionName(reference)}:${JSON.stringify(args)}`

function notify() {
  for (const listener of listeners) listener()
}

if (savedPreview) {
  window.addEventListener('publish-link-preview', () => {
    const message = sent.at(-1)
    if (!message) throw new Error('Expected a confirmed message')
    sent[sent.length - 1] = {
      ...message,
      segments: message.segments.map((segment) => ({
        ...segment,
        linkPreviews: [
          {
            kind: 'website',
            url: 'https://example.com',
            title: 'Preview for example.com',
          },
        ],
      })),
    }
    sessionStorage.setItem('saved-preview-messages', JSON.stringify(sent))
    cache.clear()
    notify()
  })
}

window.addEventListener('release-attachment-urls', () => {
  attachmentUrlsReady = true
  cache.clear()
  notify()
})

function pendingParts(sessionId: string) {
  return (
    requests
      .find((request) => request.sessionId === sessionId)
      ?.parts.filter((part) => part.state === 'approval-requested') ?? []
  )
}

function stream(sessionId: string) {
  const awaitingQuestion = sessionId === 'parent' && hasQuestion && !questionOutput
  if (sessionId === 'parent' && (!hasParentRequest || !approvalsReady)) return null // prettier-ignore
  if (stopped.includes(sessionId)) return null
  const status = pendingParts(sessionId).length
    ? 'awaiting_approval'
    : 'pending'
  return {
    _id: `${sessionId}_stream`,
    sessionId,
    processingMessageId: `${sessionId}_message`,
    status: awaitingQuestion ? 'awaiting_input' : status,
    invokedBy: 'owner',
    agentId: sessionId === 'child' ? 'explore-agent' : 'agent',
  }
}

function messageWindow(sessionId: string) {
  const request = requests.find((request) => request.sessionId === sessionId)
  const page = request
    ? [
      {
        _id: `${sessionId}_message`,
        _creationTime: 1,
        sessionId,
        role: 'assistant',
        sender: { type: 'agent', id: 'agent' },
        senderName: request.agentName,
        status: 'processing',
        selectedVersion: 1,
        versionCount: 1,
        segments: [{ segmentIndex: 0, parts: [], sizeBytes: 0, live: true }],
        sizeBytes: 0,
        hasOlderSegments: false,
        hasNewerSegments: false,
      },
    ]
    : []
  const history = new URLSearchParams(location.search).has('history')
    ? historyMessages(sessionId)
    : []
  return {
    page: [
      ...history,
      ...(showLaunches && sessionId === 'parent' ? launchTranscript() : []),
      ...page,
      ...sent.filter((message) => message.sessionId === sessionId),
    ],
    hasOlder: false,
    hasNewer: false,
    atTail: true,
  }
}

function launchTranscript() {
  const title = 'Explore task'
  const launch = {
    type: 'tool-task',
    toolCallId: 'first',
    state: 'output-available',
    input: { title, agent_name: 'Explore', prompt: 'Check the handler' },
    subagentSessionId: 'child',
    subagentTitle: title,
    output: 'Started',
  }
  const second = {
    ...launch,
    toolCallId: 'second',
    subagentSessionId: 'sibling',
    subagentTitle: title + ' (2)',
  }
  const failed = {
    type: 'tool-task',
    toolCallId: 'missing',
    input: { title: 'Review errors' },
    state: 'output-error',
    errorText: 'Agent unavailable',
  }
  const report = {
    type: 'subagent-report',
    title,
    agentName: 'Explore',
    sessionId: 'child',
    status: 'complete',
    text: 'Finished',
  }
  const read = {
    type: 'tool-read_file',
    toolCallId: 'read',
    state: 'output-available',
    input: { path: 'handler.ts' },
    output: 'Contents',
  }
  const parts = [launch, second, { type: 'text', text: 'One more check' }, failed, read]
  const note = { type: 'text', text: 'Mode updated.' }
  const reply = { type: 'text', text: 'The task is complete.' }
  return [parts, [report], [note], [reply]].map((content, index) => {
    const isReport = index === 1
    return {
      ...historyMessages('parent')[index],
      role: isReport ? 'user' : 'assistant',
      sender: { type: 'agent', id: isReport ? 'explore-agent' : 'agent' },
      senderName: isReport ? 'Explore' : 'Writer',
      ...(index === 2 && { hidden: true, type: 'mode' }),
      segments: [{ segmentIndex: 0, parts: content, sizeBytes: 100 }],
    }
  })
}

function historyMessages(sessionId: string) {
  return Array.from({ length: 32 }, (_, index) => ({
    _id: `history-${index}`,
    _creationTime: index + 1,
    sessionId,
    role: 'user',
    sender: { type: 'user', id: 'owner' },
    senderName: 'Owner',
    status: 'done',
    selectedVersion: 1,
    versionCount: 1,
    segments: [
      {
        segmentIndex: 0,
        parts: [{ type: 'text', text: `History message ${index + 1}` }],
        sizeBytes: 64,
      },
    ],
    sizeBytes: 64,
    hasOlderSegments: false,
    hasNewerSegments: false,
  }))
}

function query(name: string, args: Record<string, unknown>) {
  const sessionId = String(args.sessionId ?? '')
  if (name === 'typing:list') {
    return ['Alice', 'Bob', 'Carol', 'Dave', 'Eve']
      .slice(0, typingCount)
      .map((name) => ({ userId: name, name, expiresAt: Date.now() + 60_000 }))
  }
  if (name === 'users:getProfile') {
    return {
      _id: 'owner',
      role: new URLSearchParams(location.search).has('nonAdmin')
        ? 'user'
        : 'admin',
    }
  }
  if (name === 'settings:get') {
    return new URLSearchParams(location.search).has('intoView')
      ? { ...DEFAULT_SETTINGS, scrollMode: 'into-view' }
      : DEFAULT_SETTINGS
  }
  if (name === 'agents:get') {
    return {
      _id: args.agentId,
      ownerId: 'owner',
      name: args.agentId === 'explore-agent' ? 'Explore' : 'Writer',
    }
  }
  if (name === 'sessionAgents:list' && sessionId === 'parent') {
    const userOnly = new URLSearchParams(location.search).has('userOnly')
    return userOnly ? [] : [{ _id: 'agent', name: 'Writer' }]
  }
  const title = sessionId === 'sibling' ? 'Explore task (2)' : 'Explore task'
  if (name === 'subagents:watch') {
    return {
      title,
      status: sessionId === 'sibling' ? 'awaiting_approval' : null,
      tokens: 4800,
      agent: { name: 'Explore' },
    }
  }
  if (name === 'sessions:get') {
    return {
      _id: sessionId,
      ownerId: 'owner',
      title: sessionId === 'parent' ? 'Parent' : title,
      ...(sessionId !== 'parent' ? { parent: { sessionId: 'parent' } } : {}),
    }
  }
  if (name === 'sessions:getState') {
    return { toolApprovals: unrestrictedAccess ? { mode: 'unrestricted' } : {} }
  }
  if (name === 'sessions:getPermissions') {
    return {
      canRevoke: true,
      commands: externalPaths.map((_, i) => `command-${i}`),
      exactCommands: [],
      paths: externalPaths,
    }
  }
  if (name === 'chat:getActiveStream') return stream(sessionId)
  if (name === 'chat:messagesWindow') return messageWindow(sessionId)
  if (name === 'attachments:getUrlMap') {
    if (!attachmentUrlsReady) return {}
    return Object.fromEntries(
      (args.ids as string[]).map((id) => [
        id,
        {
          url: `${location.origin}/composer-file/${id}`,
          previewUrl: `${location.origin}/composer-file/${id}`,
        },
      ]),
    )
  }
  if (name === 'chat:processingMessageSegments') {
    const request = requests.find((request) => request.sessionId === sessionId)
    const askPart = questionOutput
      ? { ...questionPart, state: 'output-available', output: questionOutput }
      : questionPart
    let parts: unknown[] | undefined = sessionId === 'parent' && hasQuestion
      ? [askPart]
      : request?.parts
    if (workspaceExec && sessionId === 'parent' && parts) {
      parts = [
        {
          type: 'tool-exec',
          toolCallId: 'cell',
          state: 'input-available',
          input: { code: 'PRIVATE_SCRIPT_SOURCE' },
        },
        {
          type: 'tool-read_file',
          toolCallId: 'cell/workspace/read',
          scriptId: 'cell',
          input: { path: 'package.json' },
          state: 'output-available',
          output: 'workspace file contents',
        },
        ...parts,
      ].map(transcriptExecPart)
    }
    return parts
      ? [
        {
          messageId: `${sessionId}_message`,
          selectedVersion: 1,
          segment: { segmentIndex: 0, parts, sizeBytes: 100 },
        },
      ]
      : []
  }
  if (name === 'subagents:pendingApprovals') {
    return (approvalsReady && !deferSend ? requests : [])
      .filter(
        (request) =>
          request.sessionId !== 'parent'
          && !stopped.includes(request.sessionId),
      ) // prettier-ignore
      .map((request) => ({
        ...request,
        agentId: request.sessionId === 'child' ? 'explore-agent' : 'agent',
        toolApprovals: {},
        parts: pendingParts(request.sessionId).filter((part) => !part.approvalRecheck),
      }))
      .filter((request) => request.parts.length)
  }
  if (name.endsWith(':list') || name === 'streams:activeSessionIdsForSessions') {
    return []
  }
  return null
}

const optimisticStore = {
  getQuery: (reference: FunctionReference<'query'>, args: unknown) =>
    cache.get(key(reference, args))?.value,
  getAllQueries: (reference: FunctionReference<'query'>) =>
    [...cache.values()].filter(
      (entry) => getFunctionName(entry.reference) === getFunctionName(reference),
    ),
  setQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
    value: unknown,
  ) {
    cache.set(key(reference, args), { reference, args, value })
  },
} as unknown as OptimisticLocalStore

type FixtureOptimisticUpdate = (
  store: OptimisticLocalStore,
  args: Record<string, unknown>,
) => void

function waitForSendResult(eventName: string) {
  return new Promise<boolean>((resolve) => {
    window.addEventListener(
      eventName,
      (event) => resolve((event as CustomEvent<boolean>).detail),
      { once: true },
    )
  })
}

async function sendMessage(
  args: Record<string, unknown>,
  update?: FixtureOptimisticUpdate,
) {
  update?.(optimisticStore, args)
  const windowQuery = optimisticStore
    .getAllQueries(api.chat.messagesWindow)
    .find(
      (query) => query.args.sessionId === args.sessionId && query.args.anchor === null,
    )
  const pending = windowQuery?.value?.page.find(
    (message) => message.clientSendId === args.clientSendId,
  )
  notify()

  const success = await waitForSendResult('complete-send')
  const confirmed = success && pending
    ? { ...pending, _id: `sent-${sent.length}` as WindowMessage['_id'] }
    : undefined
  if (confirmed) sent.push(confirmed)
  cache.clear()
  notify()
  if (!success) throw new Error('Fixture send failure')
  return confirmed?._id ?? 'sent-message'
}

async function respond(
  args: Record<string, unknown>,
  update?: FixtureOptimisticUpdate,
) {
  if (
    args.sessionId !== 'parent'
    || (!args.childSessionId && !hasLocalApproval)
  ) {
    throw new Error(
      'Child approvals must use the parent/child mutation arguments',
    )
  }
  const snapshot = new Map(cache)
  update?.(optimisticStore, args)
  notify()
  await new Promise<void>((resolve) => {
    resolvePending = resolve
  })
  resolvePending = undefined
  if (failNext) {
    failNext = false
    cache.clear()
    for (const [key, entry] of snapshot) cache.set(key, entry)
    notify()
    throw new Error('Fixture approval failure')
  }
  const owningSession = args.childSessionId ?? args.sessionId
  requests = requests.map((request) =>
    request.sessionId === owningSession
      ? {
        ...request,
        parts: request.parts.map((part) =>
          part.toolCallId === args.toolCallId
            ? {
              ...part,
              state: args.approved ? 'approval-responded' : 'output-denied',
              approval: {
                ...part.approval,
                approved: Boolean(args.approved),
                note: args.note as string | undefined,
              },
            }
            : args.remember === 'paths'
            ? { ...part, approvalRecheck: 'checking' }
            : part
        ),
      }
      : request
  )
}

export const approvalFixtureClient = {
  async action(
    reference: FunctionReference<'action'>,
    args: Record<string, unknown>,
  ) {
    const name = getFunctionName(reference)
    if (name === 'actions/workspaces:listFiles') {
      return {
        files: ['session://report.txt', 'agent://private.txt'],
        truncated: false,
      }
    }
    if (name === 'actions/attachments:confirm') {
      mutations.push({ name, args })
      const { filename, storageId } = args as {
        filename: string
        storageId: string
      }
      const files = uploadedFiles.get(storageId)
      const file = files?.get(filename) ?? files?.values().next().value
      if (!file) throw new Error(`Fixture upload missing for ${filename}`)
      const { mediaType, imageDimensions } = await analyzeLocalAttachment(file)
      return {
        id: `attachment-${++attachmentCount}`,
        filename,
        mediaType,
        imageDimensions,
      }
    }
    throw new Error(`Unexpected action: ${name}`)
  },
  watchQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ) {
    const queryKey = key(reference, args)
    return {
      onUpdate(callback: () => void) {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
      localQueryResult() {
        if (!cache.has(queryKey)) {
          cache.set(queryKey, {
            reference,
            args,
            value: query(getFunctionName(reference), args),
          })
        }
        return cache.get(queryKey)?.value
      },
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
  async mutation(
    reference: FunctionReference<'mutation'>,
    args: Record<string, unknown>,
    options?: {
      optimisticUpdate?: FixtureOptimisticUpdate
    },
  ) {
    const name = getFunctionName(reference)
    mutations.push({ name, args })
    if (name.startsWith('typing:')) {
      // Typing signals do not invalidate the optimistic message window.
      notify()
      return
    }
    if (name === 'chat:approveTool') {
      await respond(args, options?.optimisticUpdate)
    } else if (name === 'chat:sendMessage') {
      if (deferSend) return sendMessage(args, options?.optimisticUpdate)
      notify()
      return 'sent-message'
    } else if (name === 'attachments:generateUploadUrl') {
      return `${location.origin}/composer-upload`
    } else if (name === 'chat:beginAttachmentSend') {
      if (deferRegistration) {
        const success = await waitForSendResult('complete-attachment-registration') // prettier-ignore
        if (!success) throw new Error('Fixture attachment registration failure')
      }
      return { pendingId: `pending-${args.clientSendId}` }
    } else if (name === 'chat:renewAttachmentSend') {
      return true
    } else if (name === 'chat:discardAttachmentSend') {
      notify()
      return
    } else if (name === 'attachments:remove') {
      return
    } else if (name === 'chat:answerQuestions') {
      questionOutput = deriveAskToolOutput(
        questionPart.input,
        args.answers as UserAnswerDraft[],
        'Owner',
      )
    } else if (name === 'chat:stopStream' || name === 'subagents:stop') {
      stopped = [...stopped, String(args.childSessionId ?? args.sessionId)]
    } else if (name === 'sessions:setApprovalMode') {
      unrestrictedAccess = args.mode === 'unrestricted'
    } else throw new Error(`Unexpected mutation: ${name}`)
    cache.clear()
    notify()
  },
} as unknown as ConvexReactClient

export const approvalFixtureControls = {
  stopTyping: () => {
    typingCount = 0
    cache.clear()
    notify()
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot: () => JSON.stringify(mutations),
  resolve: () => resolvePending?.(),
  failNext: () => {
    failNext = true
  },
  release: () => {
    approvalsReady = true
    cache.clear()
    notify()
  },
}
