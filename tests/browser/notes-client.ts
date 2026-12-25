import type { MessageRow } from '@/lib/chat/rows'
import { exportSchemeCss } from '@/lib/theme'
import {
  deleteMessage,
  deleteMessageAttachment,
  deleteMessageParts,
  deleteMessagesFrom,
  deleteWorkGroup,
  editMessage,
} from '@cv/convex/model/chat/mutations'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import { resolveReplyQuotes } from '@cv/convex/model/chat/replies'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { DEFAULT_SETTINGS } from '@cv/convex/model/defaults'
import type {
  DeleteMessageAttachmentArgs,
  DeleteMessagePartsArgs,
  DeleteMessagesFromArgs,
  DeleteWorkGroupArgs,
  EditMessageArgs,
  MessageWindowArgs,
  ReplyQuote,
  ReplyReference,
  SendMessageArgs,
} from '@cv/convex/validators/messages'
import { messagePosition } from '@cv/core/message-position'
import { replyQuoteFields } from '@cv/core/reply-quote'
import { parseShellCommand } from '@cv/core/shell/command'
import { toDisplayName } from '@cv/core/utils/names'
import type { PlanPresentationPart } from '@cv/core/utils/presented-plan'
import { type UIMessage, isFileUIPart } from 'ai'
import type { OptimisticLocalStore } from 'convex/browser'
import { ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'
import { readMessageWindow } from '~/tests/helpers/message-window-client'

import { memoryToolParts } from './memory-tool-parts'

type NoteType =
  | 'skills'
  | 'mcp'
  | 'workspace'
  | 'command'
  | 'todo'
  | 'contextReset'
  | 'mode'

const NOTE_TAIL_COUNT = 35

function message(id: string, time: number, type?: NoteType) {
  const text = noteText(id)
  const parts: UIMessage['parts'] =
    id === 'work'
      ? [
          {
            type: 'tool-read_file',
            toolCallId: 'read',
            state: 'output-available',
            input: { path: 'notes.md' },
            output: 'File contents',
          },
        ]
      : type === 'command' || type === 'contextReset'
        ? []
        : [{ type: 'text', text }]
  return {
    _id: id,
    _creationTime: time,
    sessionId: 'notes',
    role: id === 'work' ? 'assistant' : type ? 'system' : 'user',
    sender: { type: 'agent', id: 'agent' },
    status: 'done',
    selectedVersion: 1,
    versionCount: 1,
    hidden: !!type,
    type,
    extra: noteExtra(type),
    segments: [{ segmentIndex: 0, parts, sizeBytes: text.length }],
    sizeBytes: text.length,
    hasOlderSegments: false,
    hasNewerSegments: false,
  }
}

function noteText(id: string) {
  if (id === 'keyboard-edit') {
    if (params.has('scrollReword')) {
      return 'An earlier paragraph in this message.\n\n'.repeat(16)
        + `Keep this. **${rewordSelection()}** Keep this too.\n\n`
        + 'A later paragraph in this message.\n\n'.repeat(16).trimEnd()
    }
    if (params.has('reword')) return 'Keep this. **Change this.** Keep this too.'
    if (params.get('keyboardEdit') === 'newlines') {
      return Array.from({ length: 16 }, (_, index) => `Test line ${index + 1}`)
        .join('\n')
    }
    if (params.has('selectionFooter')) {
      return 'Start of the message.\n\n' +
        'Last paragraph with `inline code`.  \nFinal line of the message.'
    }
    if (params.has('selectionDividers')) {
      return '# Wide heading\n\n## Second heading\n\n---\n\nThe next paragraph.'
    }
    if (params.has('selectionInlineCode')) {
      return '- `fileResults: "structured"` returned objects from `write_file`, ' +
        '`edit_file`, and `read_file`. Malformed IDs produced ' +
        'JavaScript `Error` objects.'
    }
    return Array.from(
      { length: 36 },
      (_, index) =>
        `**Message paragraph ${index + 1}** has enough text to wrap at a narrow width.`,
    ).join('\n\n')
  }
  const text =
    id === 'workspace'
      ? '<system-reminder>\n\n**Workspace details**\n\n' +
        'long-path/'.repeat(50) +
        '\n\n</system-reminder>'
      : `Content for ${id}`
  return text
}

function noteExtra(type?: NoteType) {
  if (type === 'mode') {
    return {
      from: 'normal',
      to: 'plan',
      anchorMessageId: 'work',
      anchorVersion: 1,
      anchorPartCount: 1,
    } as const
  }
  return type === 'workspace'
    ? { label: 'Reverse Engineering' }
    : type === 'command'
      ? {
          name: 'timeout',
          argument: '30',
          status: 'failed',
          error: 'Command failed',
        }
      : undefined
}

const params = new URLSearchParams(location.search)

function rewordSelection() {
  return params.has('shortReword') ? 'Change this. '.repeat(32).trimEnd() : 'Change this.'
}

const combinedShellWork = params.get('shellReports') === 'combined'
const planModeClient = params.has('planMode')
  ? new ConvexReactClient('https://plan-mode.fixture.test')
  : undefined
const attachmentActions = params.has('attachmentActions')
const attachmentGuest = params.has('attachmentGuest')
const replyQuoteEditing = params.has('replyQuoteEditing')
const selectedQuotes = params.has('selectedQuotes')
let rejectQuoteSend = params.has('rejectFirstQuoteSend')
const liveThinking = params.has('liveThinking')
let continuationActive = params.has('continuation')
const footerScroll = params.has('footerScroll')
const bufferedWork = params.has('bufferedWork')
let bufferedWorkActive = bufferedWork
const bufferedWorkParts: UIMessage['parts'] = []
let planContent = 'Original plan'
const livePlan = params.has('livePlan')
const planTranscript = params.has('planTranscript')
const pendingPlanReview = planTranscript && params.has('planApproval')
let livePlanBusy = livePlan
let livePlanApproved = false
let rejectPlanSave = params.has('rejectPlanSave')
let livePlanRevision = 1
let livePlanContent = '# Live draft\n\n- Review the result.'
let submittedShell: ReturnType<typeof message> | undefined
let liveAuthor = {
  kind: 'agent',
  name: 'Original author',
  avatarId: 'avatar-before',
}
let overrideName: string | undefined
const currentAuthorName = () => toDisplayName(overrideName ?? liveAuthor.name)
const fixtureAgent = { _id: 'agent', name: 'Fixture agent' }
const backgrounds = params.has('backgrounds')
const backgroundsKey = 'fixture-message-backgrounds'
const agentColor = '#176b46'
let messages = initialMessages()

if (bufferedWork) {
  window.addEventListener('update-fixture-work', (event) => {
    const { parts, finish } = (event as CustomEvent<{
      parts: UIMessage['parts']
      finish: boolean
    }>).detail
    bufferedWorkParts.push(...parts)
    if (finish) bufferedWorkActive = false
    refresh()
  })
}

if (livePlan) {
  window.addEventListener('update-fixture-plan', () => {
    livePlanRevision++
    livePlanContent = '# Updated draft\n\n- Verify the result.'
    refresh()
  })
  window.addEventListener('finish-fixture-plan', () => {
    livePlanBusy = false
    messages = messages.map(entry =>
      entry._id === 'current-review'
        ? { ...entry, status: 'done' }
        : entry
    )
    refresh()
  })
}

if (backgrounds) {
  window.addEventListener('stream-fixture-text', (event) => {
    const update = event instanceof CustomEvent ? event.detail : undefined
    messages = messages.map((entry) => {
      if (entry._id !== 'work' || entry.type === 'summary') return entry
      const [segment] = entry.segments
      const parts = segment.parts.map((part): UIMessage['parts'][number] =>
        part.type === 'text'
          ? {
              ...part,
              state: update?.done ? 'done' : 'streaming',
              text: part.text + (update?.text ?? '\n\nStreaming more text.\n\n'.repeat(20)),
            }
          : part,
      )
      const status = update && !update.done ? 'processing' : 'done'
      return { ...entry, status, segments: [{ ...segment, parts }] }
    })
    refresh()
  })
}

if (footerScroll) {
  const reply = { ...message('continuation', 46), role: 'assistant' }
  window.addEventListener('start-fixture-continuation', () => {
    continuationActive = true
    refresh()
  })
  window.addEventListener('show-fixture-continuation', () => {
    messages = [...messages, { ...reply, status: 'processing' }]
    refresh()
  })
  window.addEventListener('finish-fixture-continuation', () => {
    continuationActive = false
    messages = messages.map(entry => entry._id === reply._id ? reply : entry)
    refresh()
  })
}

let linkedAgents = [fixtureAgent]
let members = [
  {
    membership: { _id: 'owner-member', userId: 'owner', role: 'owner' },
    name: 'Viewer',
  },
  {
    membership: { _id: 'guest-member', userId: 'guest', role: 'member' },
    name: 'Guest',
  },
]

if (params.has('liveAuthors')) {
  window.addEventListener('rename-fixture-author', () => {
    liveAuthor = {
      kind: 'agent',
      name: 'Renamed author',
      avatarId: 'avatar-after',
    }
    refresh()
  })
  window.addEventListener('send-fixture-author-message', () => {
    const reply = {
      ...message('new', 1.5),
      role: 'assistant',
      senderName: currentAuthorName(),
    }
    messages = [messages[0], reply, ...messages.slice(1)]
    refresh()
  })
}

function deletionMessages(): ReturnType<typeof message>[] {
  const saved = sessionStorage.getItem('delete-steps-transcript')
  if (saved) return JSON.parse(saved)
  const earlier = message('earlier', 1)
  const work = message('work', 2)
  const sibling = { ...message('sibling', 3), role: 'assistant' }
  const readPart = work.segments[0].parts[0]
  const read = (name: string, toolCallId = name) => ({
    ...readPart,
    toolCallId,
    input: { path: name },
  })
  work.segments = [
    {
      segmentIndex: 0,
      sizeBytes: 100,
      parts: [{ type: 'text', text: 'Keep prefix' }],
    },
    {
      segmentIndex: 3,
      sizeBytes: 200,
      parts: [
        read('first.md'),
        { type: 'step-start' },
        read('second.md'),
        { type: 'text', text: 'Final step' },
      ],
    },
  ]
  if (params.has('workSummaryDelete')) {
    const detail = work.segments[1]
    work.segments[0].parts.push({
      type: 'reasoning',
      text: 'Investigating the bundled steps.',
    })
    detail.parts.splice(3, 0, {
      type: 'tool-shell',
      toolCallId: 'background-command',
      state: 'output-available',
      input: { cmd: 'bun lint' },
      output: { jobId: 'work-job', status: 'background' },
    })
    const final = detail.parts.pop()!
    sibling.segments[0].parts.unshift(
      read('continued.md', 'first.md'),
      final,
    )
    const report = message('work-report', 4)
    report.segments[0].parts = [
      {
        type: 'shell-report',
        jobId: 'work-job',
        command: 'bun lint',
        status: 'done',
        exitCode: 0,
        text: 'Bundled command output',
      } as unknown as UIMessage['parts'][number],
    ]
    if (params.has('workAtTail')) {
      sibling.segments[0].parts.splice(1)
      return [earlier, work, sibling, report]
    }
    return [earlier, work, sibling, report, message('next-sender', 5)]
  }
  if (params.has('avatarReasoning')) {
    if (params.has('thoughtOnly')) sibling.segments[0].parts = []
    sibling.segments[0].parts.unshift({
      type: 'reasoning',
      text: 'Thinking from the followup.',
    })
    return [
      earlier,
      work,
      message('todo', 2.1, 'todo'),
      message('skills', 2.2, 'skills'),
      sibling,
      message('next-sender', 4),
    ]
  }
  return [earlier, work, sibling]
}

function initialMessages() {
  if (livePlan) {
    return [reviewMessage('old-review', 2), reviewMessage('current-review', 3)]
  }
  if (params.has('deleteSteps')) return deletionMessages()
  if (attachmentActions) return attachmentMessages()
  if (selectedQuotes) return selectedQuoteMessages()
  if (planTranscript) return planTranscriptMessages()
  if (params.has('selectionAvatarPath')) return selectionAvatarMessages()
  if (params.has('selectionNotes')) {
    return [
      message('earlier', 0),
      message('before-note', 1),
      message('single-note', 2, 'skills'),
      message('after-note', 3),
      message('mcp', 4, 'mcp'),
      message('workspace', 5, 'workspace'),
      message('after-group', 6),
    ]
  }
  if (params.has('selectionFooter')) {
    const body = message('keyboard-edit', 1)
    if (params.has('workSummary')) {
      body.segments[0].parts.unshift(...message('work', 0).segments[0].parts)
    }
    return [
      ...(params.has('footerStart') ? [message('before-footer', 0)] : []),
      {
        ...body,
        role: 'assistant',
        metadata: { duration: 28_700 },
      },
      ...(params.has('footerStart') ? [message('after-footer', 2)] : []),
    ]
  }
  if (params.has('keyboardEdit')) return [message('keyboard-edit', 1)]
  if (params.has('liveAuthors') || replyQuoteEditing) {
    const answer = {
      ...message('answer', 1),
      role: 'assistant',
      senderName: 'Original author',
    }
    return [
      answer,
      {
        ...message('reply', 2),
        sender: { type: 'user', id: 'owner' },
        senderName: 'Viewer',
        replyTo: {
          target: { id: answer._id, creationTime: 1 },
          sender: answer.sender,
          senderName: answer.senderName,
          text: 'Content for answer',
        },
      },
    ]
  }

  if (params.has('contextReset')) {
    return [
      {
        ...message('before-reset', 1),
        role: 'assistant',
        metadata: { duration: 8300 },
      },
    ]
  }
  if (params.has('thinkingWork')) return thinkingWorkMessages()
  if (params.has('builtinWork')) return builtinWorkMessages()
  if (params.has('mixedWork')) return mixedWorkMessages()
  if (params.has('largeWork')) return largeWorkMessages()
  if (continuationActive) {
    const [earlier, current] = groupedWorkMessages()
    return [
      earlier,
      message('prompt', 1),
      { ...current, _creationTime: 2, metadata: { duration: 4200 } },
      message('todo', 3, 'todo'),
      {
        ...message('continuation', 4),
        role: 'assistant',
        status: 'processing',
        segments: [],
        sizeBytes: 0,
      },
    ]
  }
  if (params.has('groupedReply')) return groupedReplyMessages()
  if (params.has('compaction')) return compactionMessages()
  const showHistory =
    params.has('editHistory') ||
    params.has('shellComposer') ||
    params.has('composer')
  if (showHistory) {
    return Array.from({ length: 32 }, (_, index) =>
      message(`history${index}`, index),
    )
  }
  if (params.has('todoWork')) {
    return params.get('todoWork') === 'malformed'
      ? failedToolWorkMessages()
      : todoWorkMessages()
  }
  if (params.has('fileChanges')) return fileChangeMessages()
  if (params.has('shellReports')) return shellMessages()
  if (params.has('tailWork') || backgrounds) return tailWorkMessages()
  if (params.has('groupedWork')) {
    const [first, second] = groupedWorkMessages()
    if (params.get('groupedWork') === 'reply') {
      second.segments[0].parts.push({
        type: 'text',
        text: 'Reply after combined work.',
      })
    }
    if (params.get('groupedWork') === 'separated') {
      return [
        first,
        { ...message('progress', 1), role: 'assistant' },
        { ...second, _creationTime: 2 },
      ]
    }
    return [first, second]
  }
  return [
    ...Array.from({ length: 35 }, (_, i) => message(`before${i}`, i)),
    message('mcp', 40, 'mcp'),
    message('workspace', 41, 'workspace'),
    message('skills', 42, 'skills'),
    message('command', 43, 'command'),
    ...Array.from({ length: Number(params.get('extraNotes') ?? 0) }, (_, i) =>
      message(`note${i}`, 44 + i / 1000, 'skills'),
    ),
    ...Array.from({ length: NOTE_TAIL_COUNT }, (_, i) =>
      message(`after${i}`, 50 + i),
    ),
  ]
}

function reviewMessage(id: string, time: number) {
  const entry = message(id, time)
  entry.role = 'assistant'
  entry.status = id === 'current-review' ? 'processing' : 'done'
  entry.segments[0].parts.push(planPresentation(id))
  return entry
}

function planTranscriptMessages() {
  const prompt = message('plan-request', 1)
  const work = message('work', 2)
  const withEdits = params.has('planWrites')
  if (withEdits) {
    work.segments[0].parts.unshift(...planWriteAttempts())
  }
  work.segments[0].parts.push(planPresentation('transcript-review'))
  if (withEdits) {
    work.segments[0].parts.push({
      type: 'tool-read_file',
      toolCallId: 'after-plan',
      state: 'output-available',
      input: { path: 'report.md' },
      output: 'Final report',
    })
  }
  const followup = message('plan-followup', 3)
  const snapshots = [
    [prompt, 'draft'],
    [followup, 'approved'],
  ] as const
  for (const [entry, status] of snapshots) {
    entry.segments[0].parts.unshift({
      type: 'plan-link',
      snapshot: { status },
    } as unknown as UIMessage['parts'][number])
  }
  return [
    prompt,
    message('plan-mode', 1.1, 'mode'),
    message('skills', 1.2, 'skills'),
    work,
    ...(pendingPlanReview ? [] : [followup]),
  ]
}

function planPresentation(presentationId: string): UIMessage['parts'][number] {
  const part: PlanPresentationPart = {
    type: 'plan-presentation',
    presentationId,
    afterToolCallId: 'exec',
  }
  return part as unknown as UIMessage['parts'][number]
}

function longTranscriptPlan() {
  return [
    '# Original plan',
    'Check review status and CI for every pull request.',
    'Group the pull requests by their next action.',
    'Record any blockers and link to each pull request.',
    'Publish the report after verifying the links.',
  ].join('\n\n')
}

function planWriteAttempts(): (UIMessage['parts'][number] | ReasoningPart)[] {
  return [
    {
      type: 'tool-write_plan',
      toolCallId: 'failed-plan-write',
      state: 'output-error',
      input: { content: '' },
      errorText: 'The plan is empty.',
    },
    {
      type: 'reasoning',
      text: 'Fill in the missing plan.',
      duration: 7_000,
    },
    {
      type: 'tool-write_plan',
      toolCallId: 'plan-write',
      state: 'output-available',
      input: { content: 'Original plan' },
      output: 'Plan saved',
    },
    {
      type: 'reasoning',
      text: 'Check the file before presenting the plan.',
      duration: 10_000,
    },
    {
      type: 'tool-edit_plan',
      toolCallId: 'edit-plan',
      state: 'output-available',
      input: { edits: [{ oldText: 'First draft', newText: 'Original plan' }] },
      output: 'Plan updated.',
    },
  ]
}

function selectionAvatarMessages() {
  const work = message('work', 3)
  const reasoning: ReasoningPart = {
    type: 'reasoning',
    text: 'Checking the context.',
    duration: 3900,
  }
  const read = {
    type: 'tool-read_file' as const,
    toolCallId: 'read-first',
    state: 'output-available' as const,
    input: { path: 'example.md' },
    output: 'Example contents',
  }
  work.segments[0].parts = [
    reasoning,
    {
      type: 'text',
      text: 'First paragraph checks the `example` and describes the next steps ' +
        'with enough text to wrap onto another line in the transcript.',
    },
    read,
    {
      type: 'text',
      text: 'Second paragraph describes the findings from `example` in enough ' +
        'detail to wrap onto another line in the transcript.',
    },
    { ...read, toolCallId: 'read-again' },
    { type: 'text', text: 'Final paragraph explains what to check next.' },
  ]
  return [
    message('earlier', 0),
    message('mcp', 1, 'mcp'),
    message('workspace', 2, 'workspace'),
    { ...work, metadata: { duration: 8300 } },
  ]
}

function attachmentMessages() {
  const file = (filename: string) => ({
    type: 'file' as const,
    url: `https://storage.example.test/${filename}`,
    mediaType: 'image/png',
    filename,
  })
  const first = {
    ...file('first.png'),
    url: 'attachment:first',
    attachmentId: 'first-file',
  }
  const second = params.has('wrappedAttachments')
    ? {
        type: 'file' as const,
        url: 'attachment:report',
        attachmentId: 'report-file',
        mediaType: 'application/pdf',
        filename: 'project-report-with-a-long-attachment-name.pdf',
      }
    : file('second.png')
  const textFile = {
    ...file('build.ts'),
    mediaType: 'text/plain',
  }
  const parts: UIMessage['parts'] = [
    first,
    params.has('textAttachment') ? textFile : second,
  ]
  if (!attachmentGuest)
    parts.unshift({ type: 'text', text: 'Keep this caption' })
  const sender = { type: 'user', id: 'owner' }
  return [
    {
      ...message('file-message', 1),
      sender,
      senderName: 'Attachment author',
      segments: [{ segmentIndex: 0, parts, sizeBytes: 200 }],
    },
    {
      ...message('single-attachment', 2),
      sender,
      segments: [
        {
          segmentIndex: 0,
          parts: [
            {
              type: 'file' as const,
              url: 'attachment:missing',
              mediaType: 'application/pdf',
              filename: 'archive.pdf',
            },
          ],
          sizeBytes: 100,
        },
      ],
    },
  ]
}

function selectedQuoteMessages() {
  const source = message('quote-source', 1)
  source.segments = [
    {
      segmentIndex: 0,
      parts: [{
        type: 'text',
        text: 'Before **selected** words.\n\nLast paragraph before the boundary.',
      }, {
        type: 'file',
        mediaType: 'application/pdf',
        url: 'attachment:missing',
        filename: 'reference.pdf',
      }],
      sizeBytes: 100,
    },
    {
      segmentIndex: 1,
      parts: [{
        type: 'text',
        text: params.has('wrappedInlineQuote')
          ? 'But Alice, dredging up a fragment of her sister’s riddle-lore, looked up and fixed the Queen with a sudden, bright question: “Your Majesty, if a card paints the roses red while the roses ache to be blue, which is the greater rebel—the hand that holds the brush, or the color that will not obey?”\n\nThe flamingos stopped mid-stride. The entire court held its breath.'
          : 'Start here, then finish later.',
      }],
      sizeBytes: 70,
    },
  ]
  return [source, message('next-message', 2)]
}

function messageDb() {
  const userId = attachmentGuest ? 'guest' : 'owner'
  const db = lifecycleDatabase({
    sessions: [{ _id: 'notes', ownerId: 'owner' }],
    streams: params.has('busyDelete')
      ? [
          {
            _id: 'busy-stream',
            sessionId: 'notes',
            command: { kind: 'chat' },
            leaseExpiresAt: Date.now() + 60000,
          },
        ]
      : [],
    userSessions: [
      {
        _id: 'member',
        sessionId: 'notes',
        userId,
        role: attachmentGuest ? 'member' : 'owner',
      },
    ],
    messages: messages.map(({ segments: _segments, ...row }) => ({
      ...row,
      position: String(row._creationTime).padStart(14, '0'),
    })),
    messageContents: messages.flatMap((row) =>
      row.segments.map((segment) => ({
        ...segment,
        _id: `${row._id}:${segment.segmentIndex}`,
        messageId: row._id,
        version: row.selectedVersion,
      })),
    ),
  })
  return { ...db, ctx: Object.assign(db.ctx, { userId, role: 'user' }) }
}

function longThinkingMessages() {
  const history = Array.from({ length: 80 }, (_, i) => message('history' + i, i - 80))
  const work = message('work', 0)
  const parts = work.segments[0].parts
  function thought(i: number) {
    return {
      type: 'reasoning' as const,
      state: 'done' as const,
      text: `Reasoning step ${i}. ` + 'Details of this step. '.repeat(5 + (i % 6) * 6),
      duration: (i % 7 + 1) * 500,
    }
  }
  parts.splice(0, parts.length, ...Array.from({ length: 60 }, (_, i) => thought(i + 1)))
  if (liveThinking) {
    work.status = 'processing'
    parts[59] = { ...thought(60), state: 'streaming' }
  }
  let current = parts
  function update(nextParts: UIMessage['parts']) {
    current = nextParts
    const next = {
      ...work,
      segments: [{ ...work.segments[0], parts: current }],
    }
    messages = [...history, next]
    refresh()
  }
  window.addEventListener('append-thought', () => {
    update([...current, thought(current.length + 1)])
  })
  window.addEventListener('extend-thought', () => {
    const last = current.at(-1)
    if (last?.type !== 'reasoning') return
    const text = last.text + 'More details. '.repeat(50) + 'End of update.'
    update([...current.slice(0, -1), { ...last, text }])
  })
  return [...history, work]
}

function thinkingWorkMessages() {
  if (params.get('thinkingWork') === 'long') return longThinkingMessages()

  return [
    {
      ...message('work', 0),
      metadata: { duration: 146_000 },
      segments: [
        {
          segmentIndex: 0,
          parts: [
            {
              type: 'reasoning',
              text: 'First thinking block.',
              state: 'done',
              duration: 10_000,
            },
            ...(params.get('thinkingWork') === 'single'
              ? []
              : [
                  {
                    type: 'reasoning',
                    text: 'Second thinking block.',
                    state: 'done',
                    duration: 62_000,
                  },
                ]),
            ...(params.has('mixedThinking')
              ? message('work', 0).segments[0].parts
              : []),
            { type: 'text', text: 'Finished thinking.' },
          ] as UIMessage['parts'],
          sizeBytes: 100,
        },
      ],
    },
  ]
}

function compactionMessages() {
  const selectionSummary = params.has('selectionSummary')
  const command = {
    ...message('command', 0, 'command'),
    extra: { name: 'compact', argument: '', status: 'done' },
  }
  const summary = {
    ...message('summary', 1),
    role: 'assistant',
    type: 'summary' as const,
    metadata: { duration: 12900 },
    segments: [
      {
        segmentIndex: 0,
        parts: [
          {
            type: 'reasoning' as const,
            text: 'Checking completed task status.',
          },
          {
            type: 'text' as const,
            text: selectionSummary
              ? '# Goal and system\n\nFirst summary paragraph with `inline code`.  \nLast line of the first paragraph.\n\nSecond summary paragraph.\n\n---\n\nParagraph after the rule.'
              : 'Summary of the completed work.\n\n'.repeat(24),
          },
        ],
        sizeBytes: 100,
      },
    ],
  }
  const history = Array.from({ length: selectionSummary ? 2 : 16 }, (_, index) =>
    message(`before${index}`, index - 16),
  )
  return [...history, command, summary]
}

function todoWorkMessages() {
  const work = message('work', 0)
  work.segments[0].parts = [
    {
      type: 'tool-edit_todo',
      toolCallId: 'update-todo',
      state: 'output-available',
      input: { edits: [{ task: 'Review the changes', status: 'todo' }] },
      output: 'Updated todos.',
    },
    { type: 'text', text: 'Todos updated.' },
  ]
  return [work]
}

function failedToolWorkMessages() {
  const work = message('work', 0)
  work.segments[0].parts = [
    {
      type: 'tool-write_todo',
      toolCallId: 'malformed-write',
      state: 'output-error',
      input: { todos: [{ status: 'todo', task: 'Review the changes' }] },
      errorText: 'Todo entries must be strings.',
    },
    {
      type: 'tool-edit_todo',
      toolCallId: 'malformed-edit',
      state: 'output-error',
      input: { edits: [{ task: 'Review the changes', status: 'constructor' }] },
      errorText: 'Unknown todo status.',
    },
    {
      type: 'tool-read_file',
      toolCallId: 'failed-file-read',
      state: 'output-error',
      input: { path: 'missing.txt' },
      errorText: 'The file could not be read.',
    },
    {
      type: 'tool-read_attachment',
      toolCallId: 'failed-attachment-read',
      state: 'output-error',
      input: { attachmentId: 'missing-attachment' },
      errorText: 'The attachment could not be read.',
    },
    { type: 'text', text: 'The todo update failed.' },
  ]
  return [work]
}

function fileChangeMessages(waitingForInput = false, extraOutput = '') {
  const longShell = params.has('longShell')
  const emptyExit = params.has('emptyShellExit') && !waitingForInput
  const secondPath = params.has('longFilePath')
    ? `${'directory/'.repeat(40)}second.ts`
    : 'second.ts'
  const work = message('work', 0)
  work.segments[0].parts = [
    {
      type: 'tool-edit_file',
      toolCallId: 'edit',
      state: 'output-available',
      input: { path: 'first.ts' },
      output: { path: 'first.ts', diff: '-oldFirst\n+newFirst' },
    },
    { type: 'step-start' },
    {
      type: 'tool-write_file',
      toolCallId: 'write',
      state: 'output-available',
      input: { path: secondPath, content: 'newSecond' },
      output: { path: secondPath, diff: '+newSecond' },
    },
    {
      type: 'tool-edit_file',
      toolCallId: 'failed',
      state: 'output-error',
      input: { path: 'first.ts' },
      errorText: 'Original text was not found',
    },
    {
      type: 'tool-shell',
      toolCallId: 'verify',
      state: 'output-available',
      input: { cmd: 'bun test', desc: 'Verify file changes.' },
      output: {
        jobId: 'verify-job',
        status: waitingForInput ? 'running' : 'done',
        exitCode: waitingForInput ? null : 0,
        waiting: waitingForInput,
        term: emptyExit
          ? ''
          : 'All checks passed.\r\n'.repeat(longShell ? 30 : 1) + extraOutput,
        termOffset: 0,
      },
    },
    { type: 'text', text: 'File changes finished.' },
  ]
  if (params.has('shellReplay')) {
    const output =
      '\x1b[32mChecks passed.\x1b[0m\r\n'.repeat(2000) + 'Replay complete'
    work.segments[0].parts = Array.from({ length: 40 }, (_, index) => ({
      type: 'tool-shell' as const,
      toolCallId: `replay-${index}`,
      state: 'output-available' as const,
      input: { cmd: `echo ${index}` },
      output: { status: 'done', jobId: `job-${index}`, term: output },
    }))
  }
  if (!longShell) return [work]
  const history = Array.from({ length: 16 }, (_, index) =>
    message(`before${index}`, index - 16),
  )
  return [...history, work]
}

function tailWorkMessages() {
  const work = message('work', 45)
  work.segments[0].parts = Array.from({ length: 8 }, (_, index) => [
    {
      type: 'tool-read_file' as const,
      toolCallId: `read${index}`,
      state: 'output-available' as const,
      input: { path: `file${index}.ts` },
      output: 'File contents',
    },
    { type: 'reasoning' as const, text: 'Checking the implementation.' },
  ]).flat()
  if (params.has('singleEdit')) {
    work.segments[0].parts = [
      {
        type: 'tool-edit_file',
        toolCallId: 'edit',
        state: 'output-available',
        input: { path: 'file.ts' },
        output: { path: 'file.ts', diff: '-old\n+new' },
      },
      {
        type: 'reasoning',
        text: 'Checking the edit.',
        state: 'done',
      },
    ]
  }
  work.segments[0].parts.push({
    type: 'text',
    text: 'Regression checks passed.\n\n'.repeat(10),
  })
  if (backgrounds) {
    return [
      { ...work, metadata: { duration: 8300 } },
      ...(params.has('backgroundNotes')
        ? [
            message('mcp', 45.1, 'mcp'),
            message('skills', 45.2, 'skills'),
            { ...message('continued', 45.3), role: 'assistant' },
          ]
        : []),
      { ...message('next', 46), sender: { type: 'user', id: 'owner' } },
    ]
  }
  return [
    ...Array.from({ length: 35 }, (_, index) =>
      message(`before${index}`, index),
    ),
    work,
  ]
}

function groupedWorkMessages() {
  return ['first', 'second'].map((id, index) => ({
    ...message('work', index),
    _id: id,
    metadata: { duration: 8300 },
  }))
}

function builtinWorkMessages() {
  const work = message('work', 1)
  work.status = 'processing'
  if (params.has('memoryTools')) {
    work.segments[0].parts = memoryToolParts()
    return [work]
  }
  work.segments[0].parts = [
    {
      type: 'tool-sleep',
      toolCallId: 'waiting',
      state: 'input-available',
      input: { seconds: 12 },
    },
    {
      type: 'tool-sleep',
      toolCallId: 'waited',
      state: 'output-available',
      input: { seconds: 3 },
      output: { wakeAt: 1000 },
    },
    {
      type: 'tool-attach_file',
      toolCallId: 'attach',
      state: 'output-available',
      input: { path: 'report.md' },
      output: { filename: 'published-report-'.repeat(20) + '.md' },
    },
    {
      type: 'tool-kill_shell',
      toolCallId: 'kill',
      state: 'output-available',
      input: { jobId: '7' },
      output: 'Killed job 7',
    },
    {
      type: 'tool-read_skill',
      toolCallId: 'skill',
      state: 'output-available',
      input: { skill_id: 'rewrite@agent' },
      output: { description: 'Revise prose' },
    },
    {
      type: 'tool-list',
      toolCallId: 'list',
      state: 'output-available',
      input: {},
      output: [{ name: 'read_file' }],
    },
    {
      type: 'tool-exec',
      toolCallId: 'script',
      state: 'output-available',
      input: {
        code: '  // Inspect the file\r\n\r\nreturn 42;  \r\n',
        desc: 'Inspect the file',
      },
      output: undefined,
    },
    {
      type: 'tool-exec',
      toolCallId: 'unnamed-complete',
      state: 'output-available',
      input: { code: 'return 1' },
      output: undefined,
    },
    {
      type: 'tool-exec',
      toolCallId: 'described-running',
      state: 'input-available',
      input: { code: 'return 2', desc: 'Check the results' },
    },
    {
      type: 'tool-exec',
      toolCallId: 'unnamed-running',
      state: 'input-available',
      input: { code: 'return 3', desc: '  ' },
    },
    {
      type: 'tool-web_search',
      toolCallId: 'stored-search',
      state: 'output-available',
      input: { query: 'prime gaps' },
      output: 'Truncated search response',
      ...{ outputRef: 'stored-search-output' },
    },
    { type: 'text', text: 'The checks finished.' },
  ]
  return [work]
}

function mixedWorkMessages() {
  const work = message('work', 1)
  const payload = Number(params.get('payload') ?? 200)
  const parts: UIMessage['parts'] = [
    {
      type: 'tool-read_file',
      state: 'output-available',
      toolCallId: 'mixed-read',
      input: { path: 'package.json' },
      output: 'File contents',
    },
  ]
  for (let index = 0; index < 9; index++) {
    if (index === 0 || index === 4) {
      parts.push({
        type: 'tool-edit_todo',
        state: 'output-available',
        toolCallId: `mixed-todo-${index}`,
        input: { edits: [{ task: 'Check the implementation', status: 'done' }] },
        output: 'Updated todos',
      })
    }
    if (index === 0 || index === 4 || index === 7) {
      parts.push(...mixedWorkEdits(index, payload))
    }
    const thought: ReasoningPart = {
      type: 'reasoning',
      state: 'done',
      text: 'Consider how this change affects the surrounding code. '.repeat(40),
      duration: 1830,
    }
    parts.push(thought)
    if (index < 8) parts.push(...mixedWorkCommands(index, payload))
  }
  parts.push({ type: 'text', text: 'The checks finished.' })
  work.segments[0].parts = parts
  return workWithHistory(work)
}

function mixedWorkOutput(output: object) {
  return params.has('serializedWork') ? JSON.stringify(output) : output
}

function mixedWorkEdits(index: number, payload: number): UIMessage['parts'] {
  const diff = '-Earlier source line\n+Updated source line\n'.repeat(payload)
  return Array.from({ length: 5 }, (_, file) => {
    const path = `packages/client/src/components/chat/mixed-${index}-${file}.tsx`
    return {
      type: 'tool-edit_file',
      state: 'output-available',
      toolCallId: `mixed-edit-${index}-${file}`,
      input: { path },
      output: mixedWorkOutput({ path, diff }),
    }
  })
}

function mixedWorkCommands(index: number, payload: number): UIMessage['parts'] {
  const term = '\x1b[32mChecks passed.\x1b[0m\r\n'.repeat(payload)
  const args = './tests/features/sessions/transcript-layout.test.ts '
    .repeat(index % 4 + 1)
  return Array.from({ length: index === 4 ? 3 : 1 }, (_, command) => {
    const id = `mixed-shell-${index}-${command}`
    return {
      type: 'tool-shell',
      state: 'output-available',
      toolCallId: id,
      input: {
        cmd: `bun test ${args}--reporter dots`,
        desc: 'Verify the transcript layout and scroll behavior',
      },
      output: mixedWorkOutput({
        jobId: id,
        jobNumber: index * 3 + command + 1,
        status: index === 4 ? 'background' : 'done',
        term,
        termOffset: 0,
      }),
    }
  })
}

function workWithHistory(work: ReturnType<typeof message>) {
  return [
    ...Array.from({ length: 10 }, (_, index) =>
      message(`before${index}`, index - 10)
    ),
    work,
    ...(params.has('tail') ? [] : Array.from({ length: 10 }, (_, index) =>
      message(`after${index}`, index + 2)
    )),
  ]
}

function largeWorkMessages() {
  const count = Number(params.get('largeWork'))
  const work = message('work', 1)
  const shellWork = params.has('shellWork')
  const parts: UIMessage['parts'] = Array.from({ length: count }, (_, index) => {
    if (shellWork) {
      return {
        type: 'tool-shell',
        toolCallId: `shell-work-${index}`,
        state: 'output-available',
        input: { cmd: `printf '%s\\n' "Command ${index}"` },
        output: `Command ${index}`,
      }
    }
    if (!params.has('longToolList') && index % 2 === 1) {
      return { type: 'reasoning', text: `Thinking ${index}`, state: 'done' }
    }
    return {
      type: 'tool-read_file',
      toolCallId: `large-work-${index}`,
      state: 'output-available',
      input: { path: `large-work-${index}.ts` },
      output: 'File contents',
    }
  })
  if (shellWork) {
    parts.splice(Math.ceil(count / 2), 0, {
      type: 'reasoning',
      text: 'Checking the command results.',
      state: 'done',
    })
  }
  work.segments[0].parts = parts
  return workWithHistory(work)
}

export function appendWorkDetail() {
  const tool: UIMessage['parts'][number] = {
    type: 'tool-read_file',
    toolCallId: 'large-work-appended',
    state: 'output-available',
    input: { path: 'appended.ts' },
    output: 'File contents',
  }
  messages = messages.map((entry) => {
    if (entry._id !== 'work') return entry
    const [segment] = entry.segments
    return {
      ...entry,
      segments: [{ ...segment, parts: [...segment.parts, tool] }],
    } as typeof entry
  })
  refresh()
}

function groupedReplyMessages() {
  const withNotes = params.get('groupedReply') === 'notes'
  return [
    ...(withNotes ? [message('leading-note', -1, 'skills')] : []),
    { ...message('answer', 0), role: 'assistant' },
    ...(withNotes ? [message('middle-note', 0.5, 'skills')] : []),
    { ...message('followup', 1), role: 'assistant' },
    message('next', 2),
    ...(withNotes
      ? [message('trailing-note', 3, 'skills'), message('last-note', 4, 'mcp')]
      : []),
  ]
}

function shellMessages() {
  const migrated = params.has('migratedShell')
  const storedOutput = params.has('storedShellOutput')
  const jobId = 'shell-agent-job'
  const shellCwd = params.has('shellCwd')
  const failedShell = params.has('failedShell')
  const shell = (id: string, cwd?: string) => ({
    type: 'tool-shell' as const,
    toolCallId: id,
    state: 'output-available' as const,
    input: { cmd: `printf ${id}`, cwd },
    ...(storedOutput && id === 'user' && { outputRef: 'stored-user-output' }),
    output:
      id === 'user' && params.has('interactiveShell')
        ? {
            jobId: 'user-job',
            status: 'running',
            exitCode: null,
            waiting: false,
            term: 'Test input: ',
            termOffset: 0,
          }
        : id === 'agent2'
          ? {
              jobId,
              ...(!migrated && { jobNumber: 3 }),
              status: 'background',
              exitCode: null,
              text: '',
              term: '',
              termOffset: 0,
            }
          : `${id} output`,
  })
  const parts = [
    [shell('user', shellCwd ? 'workspace://scripts/' : undefined)],
    [
      failedShell
        ? {
            ...shell('agent1', 'session://tasks/example/'),
            state: 'output-error',
            output: undefined,
            errorText: 'Shell launch failed.',
          }
        : shell('agent1', shellCwd ? 'session://tasks/example/' : undefined),
      { type: 'step-start' },
      shell('agent2', shellCwd ? 'agent://tools/example/' : undefined),
      { type: 'text', text: 'Agent progress' },
    ],
    [
      {
        type: 'shell-report',
        jobId,
        ...(!migrated && { jobNumber: 3 }),
        command: 'bun lint',
        status: 'done',
        exitCode: 0,
        text: 'Lint passed',
      },
    ],
    [
      {
        type: 'tool-shell_output',
        toolCallId: 'poll',
        state: 'output-available',
        input: { jobId: migrated ? jobId : '3' },
        output: migrated
          ? 'Command output'
          : { jobId, jobNumber: 3, status: 'done', text: 'Command output' },
      },
      {
        type: 'tool-shell_output',
        toolCallId: 'poll-next',
        state: 'output-available',
        input: { jobId: '4' },
        ...(storedOutput && { outputRef: 'stored-read-output' }),
        output: {
          jobId: 'shell-deleted-command',
          jobNumber: 4,
          status: 'done',
          text: 'Next command output',
        },
      },
      { type: 'text', text: 'Finished' },
    ],
  ] as unknown as UIMessage['parts'][]

  const rows = parts.map((parts, index) => ({
    ...message('work', index),
    _id: `shell${index}`,
    role: index === 0 || index === 2 ? 'user' : 'assistant',
    sender: {
      type: index === 0 ? 'user' : 'agent',
      id: index === 0 ? 'owner' : 'agent',
    },
    senderName: index === 0 ? 'User' : 'Code',
    metadata: {
      duration: index === 1 ? 109000 : index === 3 ? 37000 : 0,
      ...(failedShell && index === 1 && { toolErrors: ['agent2'] }),
    },
    segments: [{ segmentIndex: 0, parts, sizeBytes: 100 }],
  }))
  if (combinedShellWork) {
    const source = rows[1]
    const segment = source.segments[0]
    const command = {
      ...shell('agent1'),
      output: {
        jobId: 'shell-running-job',
        status: 'running',
        exitCode: null,
        term: 'Running command\n',
        termOffset: 0,
      },
    }
    rows.splice(1, 0, {
      ...source,
      _id: 'shell-prelude',
      _creationTime: 0.5,
      metadata: { duration: 0 },
      segments: [{ ...segment, parts: [command] }],
    })
    segment.parts = segment.parts.slice(2)
  }
  return rows
}
const cache = new Map<string, unknown>()
const listeners = new Set<() => void>()

function queryKey(name: string, args: Record<string, unknown>) {
  return `${name}:${JSON.stringify(args)}`
}

const optimisticStore = {
  getQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ) {
    return cache.get(queryKey(getFunctionName(reference), args))
  },
  getAllQueries(reference: FunctionReference<'query'>) {
    const prefix = `${getFunctionName(reference)}:`
    return [...cache].flatMap(([key, value]) =>
      key.startsWith(prefix)
        ? [{ args: JSON.parse(key.slice(prefix.length)), value }]
        : [],
    )
  },
  setQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
    value: unknown,
  ) {
    cache.set(queryKey(getFunctionName(reference), args), value)
  },
} as OptimisticLocalStore

const rewordModels = [
  { id: 'fixture-first', label: 'First model', reasoning: { type: 'effort', efforts: ['low', 'high'] } },
  { id: 'fixture-second', label: 'Second model', reasoning: { type: 'effort', efforts: ['low', 'high'] } },
]
let savedRewordPrompts: { _id: string; item: { name: string; content: string } }[] = []

function query(name: string, args: Record<string, unknown>) {
  if (planTranscript && name === 'plans:review') {
    return {
      current: pendingPlanReview,
      canEdit: pendingPlanReview,
      canApprove: pendingPlanReview,
      content: params.has('planWrites') ? longTranscriptPlan() : 'Original plan',
      revision: 1,
    }
  }
  if (livePlan && name === 'plans:review') {
    const current = args.presentationId === 'current-review' && !livePlanApproved
    return {
      current,
      canEdit: current && !livePlanBusy,
      canApprove: current && !livePlanBusy,
      content: args.presentationId === 'old-review'
        ? 'Earlier snapshot'
        : livePlanContent,
      revision: livePlanRevision,
    }
  }
  if (params.has('reword')) {
    if (name === 'models:list') return { models: rewordModels }
    if (name === 'agents:get') return { ...fixtureAgent, ownerId: 'owner' }
    if (name === 'agents:list') return [fixtureAgent]
    if (name === 'sessionAgents:list') return [fixtureAgent]
    if (name === 'prompts:list' && args.scope === 'reword') return savedRewordPrompts
  }
  if ((attachmentActions || selectedQuotes) && name === 'chat:replyAttachment') {
    const original = messages.find((message) => message._id === args.messageId)
    const parts = original?.segments.flatMap<UIMessage['parts'][number]>(
      ({ parts }) => parts,
    )
    return parts?.find(isFileUIPart) ?? null
  }
  if (attachmentActions && name === 'attachments:getUrlMap') {
    const url = 'https://storage.example.test/first.png'
    const reportUrl = 'https://storage.example.test/report.pdf'
    return {
      'first-file': {
        url,
        previewUrl: 'https://storage.example.test/first-preview.png',
        shareUrl: url,
      },
      'report-file': { url: reportUrl, shareUrl: reportUrl, byteLength: 2048 },
    }
  }
  if (params.has('liveAuthors')) {
    if (name === 'agents:list') return [fixtureAgent]
    if (name === 'sessionAgents:list') return linkedAgents
    if (name === 'userSessions:list') return members
    if (name === 'sessions:editableAuthorProfile') {
      return {
        name: overrideName,
        inherited: { name: liveAuthor.name, avatarId: liveAuthor.avatarId },
      }
    }
    if (name === 'sessions:authorProfile') {
      const sender = args.sender as { type: string; id: string }
      return sender.type === 'agent'
        ? { ...liveAuthor, name: currentAuthorName() }
        : { kind: 'user', name: sender.id === 'owner' ? 'Viewer' : 'Guest' }
    }
    if (name === 'avatars:getUrlMap') {
      const ids = args.ids as string[]
      return Object.fromEntries(
        ids.map((id) => {
          const url = new URL(`/${id}.svg`, location.origin).href
          return [id, { thumbnail: url, original: url }]
        }),
      )
    }
    if (name === 'chat:searchMessages') {
      return {
        page: [
          {
            ...messages[0],
            segmentIndex: 0,
            text: 'Content for answer',
            avatarId: liveAuthor.avatarId,
          },
        ],
        isDone: true,
        continueCursor: '',
      }
    }
  }

  if (name === 'promptEvaluations:active') {
    const start = sessionStorage.getItem('fixture-evaluation-started-at')
    return start ? Number(start) : null
  }
  const active = continuationActive || bufferedWorkActive || liveThinking
  if (name === 'chat:getActiveStream' && active) {
    return {
      _id: 'stream',
      status: 'streaming',
      invokedBy: footerScroll ? 'guest' : 'owner',
      processingMessageId: liveThinking
        ? 'work'
        : bufferedWorkActive
          ? 'buffered-work'
          : 'continuation',
    }
  }
  const readOnly = new URLSearchParams(location.search).has('readOnly')
  if (name === 'settings:get')
    return {
      ...DEFAULT_SETTINGS,
      ...(backgrounds && {
        messageBackgrounds: localStorage.getItem(backgroundsKey) !== 'false',
      }),
      ...(params.has('intoView') && { scrollMode: 'into-view' }),
      groupBySender: params.has('ungrouped')
        ? false
        : DEFAULT_SETTINGS.groupBySender,
    }
  if (backgrounds && name === 'appearances:get') {
    return {
      theme: {
        source: agentColor,
        light: exportSchemeCss(agentColor, false, 0).css,
        dark: exportSchemeCss(agentColor, true, 0).css,
      },
    }
  }
  if (name === 'users:getProfile')
    return {
      _id: attachmentGuest ? 'guest' : readOnly ? 'viewer' : 'owner',
      role: (livePlan || pendingPlanReview || params.has('shellComposer')) && !params.has('nonAdmin')
        ? 'admin'
        : 'user',
    }
  if (name === 'sessions:get')
    return {
      _id: 'notes',
      ownerId: 'owner',
      settings: { disabled: readOnly },
      ...((livePlan || pendingPlanReview) && {
        mode: livePlanApproved ? undefined : 'plan',
      }),
      ...(params.has('activeAgent') && { activeAgentId: fixtureAgent._id }),
      ...(params.has('reword') && { model: rewordModels[0], reasoningEffort: 'high' }),
    }
  const hasPlan = params.has('plan') || planTranscript
  if (name === 'plans:get' && hasPlan) {
    return { status: 'draft', content: planContent }
  }
  if (
    name === 'tools:list'
    && (combinedShellWork
      || params.has('longShell')
      || params.has('interactiveShell')
      || params.has('shellComposer'))
  ) {
    return [{ name: 'shell' }]
  }
  if (name === 'chat:getToolOutputUrl' && params.has('storedShellOutput')) {
    return `${location.origin}/fixture-shell-output.json`
  }
  if (name === 'chat:getToolOutputUrl' && args.toolCallId === 'stored-search') {
    return `${location.origin}/fixture-search-output.json`
  }
  if (
    name === 'shellJobs:reference' &&
    (args.jobId === '3' || args.jobId === 'shell-agent-job')
  ) {
    if (params.has('missingShellReference')) return null
    const source = messages.find((message) => message._id === 'shell1')
    if (!source) return null
    return {
      sessionId: 'notes',
      messageId: source._id,
      messageCreatedAt: source._creationTime,
      segmentIndex: 0,
      toolCallId: 'agent2',
      number: 3,
      terminal: {
        jobId: 'shell-agent-job',
        status: 'done',
        exitCode: 0,
        text: '',
        term: 'Saved terminal output\n',
        termOffset: 0,
      },
    }
  }
  if (name === 'chat:messagesWindow') {
    if (bufferedWork) {
      const work = message('buffered-work', 1)
      work.role = 'assistant'
      work.status = bufferedWorkActive ? 'processing' : 'done'
      work.segments[0].parts = [...bufferedWorkParts]
      return {
        page: [message('buffered-prompt', 0), work],
        hasOlder: false,
        hasNewer: false,
        atTail: true,
      }
    }
    if (
      params.has('unloadedDeleteTail') &&
      messages.some((row) => row._id === 'sibling')
    ) {
      return {
        page: messages.filter((row) => row._id !== 'sibling'),
        hasOlder: false,
        hasNewer: true,
        atTail: false,
      }
    }
    if (params.has('unloadedReplyTarget') && !args.anchor) {
      const sent = messages.filter((message) => message._id.startsWith('sent-'))
      if (sent.length) {
        return { page: sent, hasOlder: true, hasNewer: false, atTail: true }
      }
    }
    const unloadedShell = params.has('unloadedShell')
    if (unloadedShell || params.has('unloaded')) {
      const windowArgs = args as MessageWindowArgs
      const history = messages.map((message) => ({
        ...message,
        position: messagePosition(message),
      })) as WindowMessage[]
      // Limit the initial tail so a seek has to load the target's range.
      const initialTail =
        !windowArgs.anchor && !windowArgs.range && windowArgs.direction === 'older'
      const tailLimit = unloadedShell ? 1 : NOTE_TAIL_COUNT
      return readMessageWindow(
        history,
        initialTail ? { ...windowArgs, limit: tailLimit } : windowArgs,
      )
    }
    return {
      page: messages,
      hasOlder: false,
      hasNewer: false,
      atTail: !args.anchor,
    }
  }
  if (name.endsWith(':list') || name === 'chat:processingMessageSegments')
    return []
  return null
}

export function stopContinuation() {
  continuationActive = false
  messages = messages.filter((message) => message._id !== 'continuation')
  refresh()
}

export const notesClient = {
  watchQuery(
    reference: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ) {
    const name = getFunctionName(reference)
    if (planModeClient && name === 'sessions:getMode')
      return planModeClient.watchQuery(reference, args)
    const key = queryKey(name, args)
    return {
      onUpdate(callback: () => void) {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
      localQueryResult() {
        if (!cache.has(key)) cache.set(key, query(name, args))
        return cache.get(key)
      },
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
  async action(reference: FunctionReference<'action'>, args: {
    data: string
    selection?: string
    context?: unknown
  }) {
    const name = getFunctionName(reference)
    if (params.has('reword') && name === 'actions/messages:reword') {
      if (args.selection !== rewordSelection()) throw new Error('Unexpected rewrite selection')
      document.body.dataset.rewordContext = JSON.stringify(args.context)
      return params.has('longRewordPreview')
        ? 'Rewritten paragraph with more detail.\n\n'.repeat(30).trimEnd()
        : 'Rewritten.'
    }
    if (name === 'actions/terminals:list')
      return {
        jobs: terminalJobs(),
      }
    if (name === 'actions/terminals:write')
      document.body.dataset.terminalInput =
        (document.body.dataset.terminalInput ?? '') + args.data
  },
  async mutation(
    reference: FunctionReference<'mutation'>,
    args: {
      messageId?: string
      groupMembers?: string[]
      content?: string
      text?: string
      item?: { name: string; content: string }
      promptId?: string
      name?: string
      agentId?: string
      userId?: string
      patch?: { messageBackgrounds?: boolean }
      clientSendId?: string
      replyReferences?: ReplyReference[]
      mode?: 'normal' | 'plan'
      presentationId?: string
      revision?: number
      addresses?: DeleteMessagePartsArgs['addresses']
    },
    options?: Parameters<ConvexReactClient['mutation']>[2],
  ) {
    const name = getFunctionName(reference)
    if (livePlan && (name === 'plans:editReview' || name === 'plans:approveReview')) {
      if (livePlanBusy || args.revision !== livePlanRevision) {
        throw new Error('Review changed')
      }
      if (name === 'plans:editReview') {
        if (rejectPlanSave) {
          rejectPlanSave = false
          throw new Error('Could not save the plan')
        }
        if (!args.content?.trim()) throw new Error('The plan is empty')
        livePlanContent = args.content
        livePlanRevision++
      } else {
        livePlanApproved = true
        document.body.dataset.approvedPlan = livePlanContent
        const reply = { ...message('implementation', 5), role: 'assistant' }
        messages = [...messages, reply]
      }
      refresh()
      return
    }
    if (livePlan && name === 'chat:deleteMessageParts') {
      const selected = messages.find(entry => entry._id === args.messageId)
      if (!selected || args.messageId !== 'old-review') {
        throw new Error('Invalid deletion')
      }
      const segment = selected.segments[0]
      const parts = segment.parts.filter((_, index) =>
        !args.addresses?.some(address =>
          address.segmentIndex === 0 && address.partIndex === index
        )
      )
      messages = messages.map(entry =>
        entry === selected
          ? { ...selected, segments: [{ ...segment, parts }] } as typeof entry
          : entry
      )
      refresh()
      return false
    }
    if (params.has('reword') && name === 'prompts:create' && args.item) {
      const row = { _id: `saved-${savedRewordPrompts.length}`, item: args.item }
      savedRewordPrompts = [...savedRewordPrompts, row]
      refresh()
      return row._id
    }
    if (params.has('reword') && name === 'prompts:remove') {
      savedRewordPrompts = savedRewordPrompts.filter(({ _id }) => _id !== args.promptId)
      refresh()
      return
    }
    if (params.has('reword') && name === 'chat:editMessagePart') {
      const { messageId, text } = args
      if (typeof text !== 'string') throw new Error('Invalid rewrite edit')
      messages = messages.map((message) => message._id === messageId
        ? {
          ...message,
          segments: [{
            ...message.segments[0],
            parts: [{ type: 'text', text }],
          }],
        }
        : message)
      refresh()
      return false
    }
    if (planModeClient && name === 'sessions:setMode')
      return planModeClient.mutation(reference, args, options)
    if (name === 'chat:invokeAgent' && params.has('activeAgent')) {
      document.body.dataset.agentInvoked = 'true'
      return
    }
    if (
      params.has('deleteSteps') &&
      (name === 'chat:deleteMessagesFrom' ||
        name === 'chat:deleteMessageParts' ||
        name === 'chat:deleteWorkGroup' ||
        name === 'chat:deleteMessage')
    ) {
      const hold = params.has('holdMessageDeletion')
      if (hold) {
        options?.optimisticUpdate?.(optimisticStore, args)
        listeners.forEach((listener) => listener())
      }
      try {
        if (hold) {
          const response = await fetch('/fixture-message-deletion')
          if (!response.ok) throw new Error('Message deletion rejected')
        }
        const { ctx, rows } = messageDb()
        const deleted = name === 'chat:deleteWorkGroup'
          ? await deleteWorkGroup(ctx, args as unknown as DeleteWorkGroupArgs)
          : name === 'chat:deleteMessage'
          ? await deleteMessage(
            ctx,
            args as Parameters<typeof deleteMessage>[1],
          )
          : name === 'chat:deleteMessageParts'
          ? await deleteMessageParts(ctx, args as DeleteMessagePartsArgs)
          : await deleteMessagesFrom(ctx, args as DeleteMessagesFromArgs)
        const survivors = new Set(rows('messages').map((row) => row._id))
        messages = deletionMessages()
          .filter((row) => survivors.has(row._id))
          .map((row) => ({
            ...row,
            segments: rows('messageContents')
              .filter((s) => s.messageId === row._id)
              .map((s) => ({
                segmentIndex: Number(s.segmentIndex),
                sizeBytes: Number(s.sizeBytes),
                parts: s.parts as UIMessage['parts'],
              })),
          }))
        sessionStorage.setItem(
          'delete-steps-transcript',
          JSON.stringify(messages),
        )
        return deleted
      } finally {
        refresh()
      }
    }
    if (attachmentActions && name === 'chat:deleteMessageAttachment') {
      options?.optimisticUpdate?.(optimisticStore, args)
      listeners.forEach((listener) => listener())
      try {
        if (params.has('holdAttachmentDeletion')) {
          const response = await fetch('/fixture-attachment-deletion')
          if (!response.ok) throw new Error('Attachment deletion rejected')
        }
        return await deleteFixtureAttachment(
          args as DeleteMessageAttachmentArgs,
        )
      } finally {
        refresh()
      }
    }
    if (replyQuoteEditing && name === 'chat:editMessage') {
      if (params.has('rejectQuoteRemoval'))
        throw new Error('Quote removal rejected')
      const { ctx, rows } = messageDb()
      const deleted = await editMessage(ctx, args as EditMessageArgs)
      if (deleted) {
        messages = messages.filter((row) => row._id !== args.messageId)
        refresh()
        return deleted
      }
      const saved = rows('messages').find((row) => row._id === args.messageId)
      const parts = rows('messageContents').find(
        (segment) => segment.messageId === args.messageId,
      )?.parts as UIMessage['parts']
      const quotes = {
        replyTo: saved?.replyTo as ReplyQuote | undefined,
        replyQuotes: saved?.replyQuotes as ReplyQuote[] | undefined,
      }
      messages = messages.map((row) =>
        row._id === args.messageId
          ? ({
              ...row,
              ...quotes,
              segments: [{ ...row.segments[0], parts }],
            } as typeof row)
          : row,
      )
      refresh()
      return deleted
    }
    if (backgrounds && name === 'settings:update') {
      localStorage.setItem(
        backgroundsKey,
        String(args.patch?.messageBackgrounds),
      )
      refresh()
      return
    }
    if (name === 'sessions:updateAuthorProfile' && params.has('liveAuthors')) {
      if (args.name !== undefined) overrideName = args.name.trim()
      refresh()
      return
    }
    if (name === 'sessionAgents:unlink' && params.has('liveAuthors')) {
      linkedAgents = linkedAgents.filter((agent) => agent._id !== args.agentId)
      refresh()
      return
    }
    if (name === 'userSessions:remove' && params.has('liveAuthors')) {
      members = members.filter(
        ({ membership }) => membership.userId !== args.userId,
      )
      refresh()
      return
    }
    if (name === 'chat:stopStream' && params.has('promptEvaluation')) {
      sessionStorage.removeItem('fixture-evaluation-started-at')
      refresh()
      return
    }
    if (name === 'plans:update' && params.has('plan')) {
      planContent = args.content ?? ''
      refresh()
      return
    }
    if (name === 'chat:resetContext' && params.has('contextReset')) {
      messages = [
        ...messages,
        {
          ...message(
            `context-reset-${messages.length}`,
            Date.now(),
            'contextReset',
          ),
          sender: { type: 'user', id: 'owner' },
        },
      ]
      refresh()
      return { queued: false }
    }
    const canSend = params.has('composer') || params.has('contextReset')
    if (name === 'chat:sendMessage' && canSend) {
      const quotes = args.replyReferences?.length
        ? await resolveReplyQuotes(messageDb().ctx, args as SendMessageArgs)
        : []
      if (rejectQuoteSend && quotes.length) {
        rejectQuoteSend = false
        document.body.dataset.quoteSendRejected = 'true'
        throw new Error('Quote send rejected')
      }
      const sent = {
        ...message(`sent-${messages.length}`, Date.now()),
        sender: { type: 'user', id: attachmentGuest ? 'guest' : 'owner' },
        ...((attachmentActions || selectedQuotes || quotes.length > 0) && {
          clientSendId: args.clientSendId,
        }),
        ...replyQuoteFields(quotes),
      }
      sent.segments[0].parts = [{ type: 'text', text: args.content ?? '' }]
      messages = [...messages, sent]
      refresh()
      return sent._id
    }
    if (name === 'chat:sendMessage' && params.has('shellComposer')) {
      const command = parseShellCommand(args.content ?? '')
      if (!command) throw new Error('Expected a shell command')
      const shell = {
        ...message('submitted-shell', Date.now()),
        sender: { type: 'user', id: 'owner' },
        status: 'processing',
      }
      shell.segments[0].parts = [
        {
          type: 'tool-shell',
          toolCallId: 'submitted-shell',
          state: 'input-available',
          input: { cmd: command },
        },
      ]
      submittedShell = shell
      messages = [...messages, shell]
      refresh()
      return shell._id
    }
    const anchor = messages.find((m) => m._id === args.messageId)
    if (name === 'chat:deleteMessage') {
      const selected = new Set([args.messageId, ...(args.groupMembers ?? [])])
      messages = messages.filter((m) => !selected.has(m._id))
    }
    if (name === 'chat:deleteMessagesFrom' && anchor)
      messages = messages.filter((m) => m._creationTime < anchor._creationTime)
    refresh()
  },
} as unknown as ConvexReactClient

const interactiveShellJob = {
  jobId: 'user-job',
  status: 'running',
  background: false,
  waiting: false,
  allowInteractiveShells: true,
  mode: 'script',
}

let verifyWaiting = false
let submittedShellWaiting = false

function terminalJobs() {
  if (combinedShellWork) {
    return [{
      ...interactiveShellJob,
      jobId: 'shell-running-job',
      messageId: 'shell-prelude',
      toolCallId: 'agent1',
      command: 'printf agent1',
      startedAt: Date.now(),
    }]
  }
  if (params.has('longShell'))
    document.body.dataset.verifyWaiting = String(verifyWaiting)
  if (params.has('interactiveShell')) return [interactiveShellJob]
  if (verifyWaiting)
    return [{ ...interactiveShellJob, jobId: 'verify-job', waiting: true }]
  if (submittedShellWaiting)
    return [{ ...interactiveShellJob, jobId: 'submitted-job', waiting: true }]
  return []
}

export function waitForShellInput() {
  verifyWaiting = true
  messages = fileChangeMessages(true)
  refresh()
}

export function finishShellInput() {
  verifyWaiting = false
  messages = fileChangeMessages()
  refresh()
}

export function appendWaitingShellOutput() {
  messages = fileChangeMessages(true, 'More output.\r\n')
  refresh()
}

export function publishSubmittedShellOutput(event: Event) {
  const shell = submittedShell
  const part = shell?.segments[0].parts[0]
  if (!shell || part?.type !== 'tool-shell') return
  const result = (event as CustomEvent<boolean | 'empty-exit'>).detail
  submittedShellWaiting = result === true
  const segments: typeof shell.segments = [
    {
      segmentIndex: 0,
      sizeBytes: 500,
      parts: [
        {
          type: part.type,
          toolCallId: part.toolCallId,
          input: part.input,
          state: 'output-available',
          output: {
            jobId: 'submitted-job',
            status: submittedShellWaiting ? 'running' : 'done',
            exitCode: submittedShellWaiting ? null : 0,
            waiting: submittedShellWaiting,
            term:
              result === 'empty-exit' ? '' : 'Command output\r\n'.repeat(30),
          },
        },
      ],
    },
  ]
  const status = submittedShellWaiting ? 'processing' : 'done'
  const updated = { ...shell, status, segments }
  submittedShell = updated
  messages = messages.map((entry) => (entry === shell ? updated : entry))
  refresh()
}

async function deleteFixtureAttachment(args: DeleteMessageAttachmentArgs) {
  const { ctx, rows } = messageDb()
  const deleted = await deleteMessageAttachment(ctx, args)
  if (deleted) {
    messages = messages.filter((row) => row._id !== args.messageId)
  } else {
    const parts = rows('messageContents').find(
      (segment) => segment.messageId === args.messageId,
    )?.parts as UIMessage['parts']
    messages = messages.map((row) =>
      row._id === args.messageId
        ? ({ ...row, segments: [{ ...row.segments[0], parts }] } as typeof row)
        : row,
    )
  }
  return deleted
}

function refresh() {
  cache.clear()
  listeners.forEach((listener) => listener())
}

export function appendNote() {
  const index = messages.findIndex((m) => m._id === 'command')
  const extra = message('extra', 44)
  extra.hidden = true
  extra.segments[0].parts = []
  messages = [
    ...messages.slice(0, index + 1),
    extra,
    ...messages.slice(index + 1),
  ]
  cache.clear()
  listeners.forEach((listener) => listener())
}

export function isNoteRow(row: MessageRow) {
  return row.kind === 'hidden' || row.kind === 'note-group'
}
