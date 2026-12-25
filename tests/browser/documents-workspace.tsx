import '@/globals.css'
import { NotificationProvider } from '@/components/chat/notifications/notification-provider'
import { ChatSearchProvider } from '@/components/chat/search'
import Workspace from '@/components/documents/workspace'
import { LightboxProvider } from '@/components/ui/lightbox'
import { AccountScope } from '@/hooks/account-scope'
import { StreamStoreProvider } from '@/hooks/chat/stream'
import { applyTheme, exportSchemeCss } from '@/lib/theme'
import { applyStep, validBlocks } from '@cv/core/document-steps'
import { type Block, chunkBlocks, describeBlocks, paragraph } from '@cv/core/documents'
import { projectFolderMove } from '@cv/core/utils/folder-tree'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProviderWithAuth, type ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { StrictMode } from 'react'
import { addActivity, notificationsClient } from './notifications-client'

const sourceColor = '#7965bc'
const { css } = exportSchemeCss(sourceColor, true, 0)
applyTheme({ sourceColor, mode: 'dark', contrast: 0, css })
const params = new URLSearchParams(location.search)
const fresh = params.has('fresh')
const offline = params.has('offline')
const novel = params.has('novel')
const collaborative = params.has('collaborative')
history.replaceState(null, '',
  (fresh || novel || collaborative || params.has('recovery'))
    ? '/documents/3'
    : '/documents')

const pages = [
  'The Glass Harbor',
  'Chapter 1',
  'Chapter 2',
  'Chapter 3',
  'Character notes',
  'Personal TODO',
  'Japan trip',
  'Reading list',
  'Project notes',
  'Recipes',
].map((title, i) => ({
  title: i === 3 ? 'The crossing' : title,
  label: i === 3 ? title : undefined,
  sessionId: i === 3 && !fresh ? 'session' : undefined,
  _id: String(i),
  parentId: i > 0 && i < 5 ? '0' : undefined,
  ownerId: 'owner',
  owned: true,
  position: i,
  preview: i === 5 ? '[ ] Renew passport\n[ ] Call the dentist\n[x] Buy coffee' : '',
  archived: false,
  updatedAt: Date.now()
    - ([1550, 16000, 8000, 2, 9000, 60, 1500, 1800, 4300, 10080][i] * 60000),
  coverUrl: i === 3 || i === 6 ? location.origin + '/test-cover.svg' : undefined,
  cover: i === 3 || i === 6 ? location.origin + '/test-cover.svg' : undefined,
}))
const blocks = [
  'The ferry was halfway across the channel when Mara spotted her father on the pier.',
  'She was very surprised to see him there.',
  'He’d been dead for eleven years.',
  'The man waved once, a small turn of the wrist. It was the same way he used to say goodnight from the kitchen door.',
  'Mara stepped closer to the rail.',
].map((text, index) => paragraph(text, 'draft-block-' + index))
if (collaborative) {
  blocks.push({
    type: 'documentEmbed',
    attrs: {
      uid: 'demo',
      kind: 'widget',
      title: 'Counter',
      source: '<button onclick="this.textContent=1">0</button>',
    },
  })
}
if (novel) {
  for (let i = 0; i < 5000; i++) {
    blocks.push(
      paragraph(
        'Paragraph ' + i + ' '
          + 'The old ferry slowly crossed the harbor at dawn. '.repeat(2).trimEnd(),
      ),
    )
  }
}
let revision = 0
const groups = chunkBlocks(blocks)
function metadata() {
  return groups.map((group, i) => ({
    parts: [revision + '-' + i],
    ...describeBlocks(group),
  }))
}
const detail = {
  page: { ...pages[3] },
  people: [{ userId: 'owner', name: 'G' }],
  checkpoints: [],
  writing: { pins: [], local: { pins: [], inherit: true }, previous: false },
  revision,
  chunks: metadata(),
}
const proposal = 'He’d been missing for eleven years.'
const replacement = params.has('long-edit')
  ? {
    type: 'doc',
    content: [
      paragraph(proposal),
      ...Array.from({ length: 10 }, () =>
        paragraph(
          'Mara gripped the railing. The ferry sounded its horn again, and the man on the pier turned his collar up against the wind.',
        )),
    ],
  }
  : paragraph(proposal)
const snapshots: Record<string, unknown> = {
  'streams:activeSessionIdsForSessions': params.has('activity') ? ['session'] : [],
  'documents:list': pages,
  'documents:get': detail,
  'documents:locate': 0,
  'documents:suggestions': [{
    _id: 'suggestion',
    action: 'replace',
    state: 'pending',
    target: blocks[2].attrs?.uid,
    original: JSON.stringify(blocks[2]),
    replacement: JSON.stringify(replacement),
  }],
  'chat:messagesWindow': {
    atTail: true,
    hasOlder: false,
    hasNewer: false,
    page: [
      '<system-note>Internal skills instructions</system-note>',
      'Check this scene against my character notes.',
      '*Mara’s father disappeared eleven years ago. She never learned whether he died.*',
    ].map((text, index) => ({
      _id: String(index),
      position: index,
      _creationTime: Date.now(),
      status: 'done',
      hidden: index === 0,
      type: index === 0 ? 'skills' : undefined,
      senderName: index === 2 ? 'Assistant' : 'G',
      sender: {
        type: index === 2 ? 'agent' : 'user',
        id: index === 2 ? 'agent' : 'owner',
      },
      role: index === 2 ? 'assistant' : 'user',
      segments: [{
        segmentIndex: 0,
        sizeBytes: text.length,
        parts: [{ type: 'text', text }],
      }],
    })),
  },
  'chat:getActiveStream': null,
  'sessions:get': { _id: 'session', ownerId: 'owner', documentId: '3' },
  'users:getProfile': { _id: 'owner', role: 'user' },
  'models:list': { models: [{ id: 'test-model', available: true }] },
  'agents:list': [{ _id: 'writer', name: 'Fiction editor' }],
  'agents:get': { _id: 'writer', name: 'Fiction editor', ownerId: 'owner' },
  'settings:get': { displayName: 'G' },
  'promptEvaluations:active': null,
  'sessions:getMode': 'normal',
}
const empty: unknown[] = []
const listeners = new Set<() => void>()
window.addEventListener('finish-agent', () => {
  snapshots['streams:activeSessionIdsForSessions'] = []
  listeners.forEach(fn => fn())
  addActivity(undefined, 'Finished editing', detail.page)
})
const windows = new Map<string, unknown>()
type WindowArgs = {
  documentId: string
  start: number
  end: number
  content: string
  agentId?: string
  key?: string
  step?: boolean
  revision: number
}
function read({ start, end }: WindowArgs) {
  const key = start + ':' + end
  if (!windows.has(key)) {
    windows.set(key, {
      start,
      revision,
      content: JSON.stringify(groups.slice(start, end).flat()),
    })
  }
  return windows.get(key)
}

const useAuth = () => ({
  isLoading: false,
  isAuthenticated: true,
  fetchAccessToken: async () => 'fixture',
})
const partials = new Map<string, string>()
const client = {
  setAuth(_token: unknown, update: (ready: boolean) => void) {
    update(true)
  },
  clearAuth() {},
  watchQuery(reference: FunctionReference<'query'>, args: WindowArgs) {
    const name = getFunctionName(reference)
    if (name.startsWith('notifications:')) {
      return notificationsClient.watchQuery(reference, args)
    }
    return {
      localQueryResult: () =>
        name === 'documents:read'
          ? read(args)
          : name === 'documents:partial'
          ? partials.get(args.key!) ?? ''
          : name in snapshots
          ? snapshots[name]
          : empty,
      onUpdate: (notify: () => void) => {
        listeners.add(notify)
        return () => listeners.delete(notify)
      },
      journal: () => undefined,
      localQueryLogs: () => [],
    }
  },
  async action(reference: FunctionReference<'action'>, args: {
    key: string
    selection: string
  }) {
    if (getFunctionName(reference) !== 'actions/documents:generate') return
    const key = args.key
    if (!key) throw new Error('Missing stream key')
    document.body.dataset.writingArgs = JSON.stringify(args)
    document.body.dataset.selection = args.selection
    partials.set(key, 'Mara froze')
    listeners.forEach(fn => fn())
    return new Promise(resolve => {
      window.addEventListener('finish-writing', event => {
        const text = event instanceof CustomEvent
          ? event.detail
          : 'Mara froze at the sight of him.'
        resolve({
          report: {
            window: 32000,
            attempts: 1,
            sources: ['1'],
            cache: { readTokens: 123 },
          },
          ...(typeof text === 'string' ? { text } : text),
        })
      }, { once: true })
    })
  },
  async mutation(reference: FunctionReference<'mutation'>, args: WindowArgs) {
    const name = getFunctionName(reference)
    if (name.startsWith('notifications:')) {
      return notificationsClient.mutation(reference, args)
    }
    if (name === 'documents:move') {
      const { parentId, beforeId } = args as unknown as {
        parentId: string | null
        beforeId?: string
      }
      const next = projectFolderMove(pages, {
        folderId: args.documentId,
        parentId,
        beforeFolderId: beforeId,
      })
      pages.splice(0, pages.length, ...next)
      snapshots['documents:list'] = [...pages]
      listeners.forEach(fn => fn())
      return
    }
    if (name === 'documents:update' || name === 'documents:deletePermanently') {
      const { documentId, ...patch } = args
      const index = pages.findIndex(page => page._id === documentId)
      if (index < 0) throw new Error('Missing document')
      if (name === 'documents:deletePermanently') pages.splice(index, 1)
      else pages[index] = { ...pages[index], ...patch }
      snapshots['documents:list'] = [...pages]
      listeners.forEach(fn => fn())
      return name === 'documents:deletePermanently' ? [documentId] : undefined
    }
    if (name === 'documents:references') {
      const { pins, previous, inherit } = args as unknown as
        & typeof detail.writing.local
        & { previous: boolean }
      snapshots['documents:get'] = {
        ...detail,
        writing: { previous, pins, local: { pins, previous, inherit } },
      }
      listeners.forEach(fn => fn())
      return
    }
    if (name === 'documents:conversation') {
      detail.page.sessionId = 'session'
      snapshots['documents:list'] = pages.map(page =>
        page._id === '3' ? detail.page : page
      )
      document.body.dataset.chosen = args.agentId ?? ''
      snapshots['sessions:get'] = {
        _id: 'session',
        ownerId: 'owner',
        documentId: '3',
        activeAgentId: args.agentId,
      }
      snapshots['documents:get'] = { ...detail }
      listeners.forEach(fn => fn())
      return 'session'
    }
    if (name === 'chat:sendMessage') {
      document.body.dataset.sent = args.content
      document.body.dataset.sentRevision = String(revision)
      return 'message'
    }
    if (name !== 'documents:save') return
    if (offline) {
      document.body.dataset.offline = 'pending'
      return new Promise(() => {})
    }
    if (params.has('hold-save')) {
      document.body.dataset.saving = 'pending'
      await new Promise<void>(resolve => {
        window.addEventListener('finish-save', () => resolve(), { once: true })
      })
    }
    if (revision !== args.revision) return null
    const { start, end, step, content } = args
    const blocks: Block[] = step
      ? applyStep(groups.slice(start, end).flat(), content)
      : JSON.parse(content)
    if (!validBlocks(blocks)) throw new Error('Invalid editor output')
    const changed = chunkBlocks(blocks)
    groups.splice(start, end - start, ...changed)
    revision++
    const chunks = metadata()
    snapshots['documents:get'] = { ...detail, revision, chunks }
    windows.clear()
    listeners.forEach(fn => fn())
    document.body.dataset.committed = String(revision)
    return { revision, chunks: chunks.slice(start, start + changed.length) }
  },
} as unknown as ConvexReactClient

export default function WorkspaceFixture() {
  return (
    <ConvexProviderWithAuth client={client} useAuth={useAuth}>
      <ConvexQueryCacheProvider>
        <StreamStoreProvider>
          <ChatSearchProvider>
            <NotificationProvider>
              <LightboxProvider>
                <div
                  data-boundary={groups[0].length}
                  className='sm:ml-[60px] sm:has-[.doc-list-row]:mr-[60px]'
                >
                  <StrictMode>
                    <Workspace />
                  </StrictMode>
                </div>
                {collaborative && (
                  <AccountScope userId='guest'>
                    <Workspace />
                  </AccountScope>
                )}
              </LightboxProvider>
            </NotificationProvider>
          </ChatSearchProvider>
        </StreamStoreProvider>
      </ConvexQueryCacheProvider>
    </ConvexProviderWithAuth>
  )
}
