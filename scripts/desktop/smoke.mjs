/* global process,console,fetch */
import { ConvexHttpClient } from 'convex/browser'
import { anyApi as api } from 'convex/server'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, readdir, readFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? 'build/desktop/runtime')
const home = await mkdtemp(join(tmpdir(), 'corvori-smoke-'))
const profile = join(home, 'profile')
const instance = randomBytes(32).toString('hex')
const executable = name =>
  join(root, 'bin', process.platform === 'win32' ? name + '.exe' : name)
const password = randomUUID()
const username = 'offlineuser'
let sessionId
let attachmentId
const fixture = 'Offline desktop attachment'

async function upload(client) {
  const session = await client.mutation(api.sessions.create, { title: 'Offline test' })
  sessionId = session.sessionId
  const occurrenceId = randomUUID()
  const clientSendId = randomUUID()
  const { pendingId } = await client.mutation(api.chat.beginAttachmentSend, {
    sessionId,
    clientSendId,
    occurrenceIds: [occurrenceId],
  })
  const url = await client.mutation(api.attachments.generateUploadUrl, {})
  const uploaded = await fetch(url, { method: 'POST', body: fixture })
  assert(uploaded.ok)
  const { storageId } = await uploaded.json()
  const file = await client.action(api.actions.attachments.confirm, {
    storageId,
    sessionId,
    filename: 'probe.txt',
    pendingSend: { id: pendingId, occurrenceId },
  })
  attachmentId = file.id
  await client.mutation(api.chat.sendMessage, {
    sessionId,
    clientSendId,
    attachmentSendId: pendingId,
    silent: true,
    content: 'Test attachment',
    attachments: [{ id: attachmentId }],
  })
}

async function verifyWorkspace(response, first) {
  const cookie = response.headers.getSetCookie().map(s => s.split(';')[0]).join('; ')
  const token = await fetch('http://127.0.0.1:18311/api/auth/convex/token', {
    headers: { cookie, origin: 'http://localhost:18473' },
  })
  assert.equal(token.status, 200)
  const client = new ConvexHttpClient('http://127.0.0.1:18310')
  client.setAuth((await token.json()).token)
  if (first) await upload(client)
  assert(await client.query(api.sessions.get, { sessionId }))
  const url = await client.query(api.attachments.getUrl, { attachmentId })
  const id = url.split('/').pop()
  const file = await fetch('http://127.0.0.1:18473/api/attachment-download/' + id)
  assert.equal(file.status, 200)
  assert.equal(await file.text(), fixture)
}

async function login(first) {
  const route = first ? 'sign-up/email' : 'sign-in/username'
  const response = await fetch('http://127.0.0.1:18311/api/auth/' + route, {
    method: 'POST',
    headers: { origin: 'http://localhost:18473', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: username,
      username,
      email: username + '@corvori.local',
      password,
    }),
  })
  assert.equal(response.status, 200)
  assert(response.headers.get('set-cookie'))
  await verifyWorkspace(response, first)
}

// Leave an interrupted schema deployment on a populated database for the next boot.
async function migration(first) {
  const key = execFileSync(executable('convex'), [
    'keygen',
    'admin-key',
    '--instance-name',
    'chat',
    '--instance-secret',
    instance,
  ], { encoding: 'utf8' }).trim()
  const admin = new ConvexHttpClient('http://127.0.0.1:18310')
  admin.setAdminAuth(key)
  const state = () => admin.query(api.migrations._getReleaseState, {})
  const { phase, targetVersion } = await state()
  assert.equal(phase, 'complete')
  if (first) {
    await admin.mutation(api.migrations._beginRelease, { targetVersion })
    assert.equal((await state()).phase, 'migrating')
  }
}

function launch(first) {
  return spawn(executable('bun'), [
    '--no-env-file',
    '--no-install',
    'scripts/runner.ts',
    'start',
    '--packaged',
  ], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.platform === 'win32'
        ? join(process.env.SystemRoot, 'System32')
        : '/usr/bin:/bin',
      HOME: home,
      USERPROFILE: home,
      TEMP: home,
      TMP: home,
      TMPDIR: home,
      CORVORI_PROFILE_DIR: profile,
      INSTANCE_SECRET: first ? instance : undefined,
      CONVEX_PORT: '18310',
      CONVEX_SITE_PORT: '18311',
      SIDECAR_PORT: '18312',
      FRONTEND_PORT: '18473',
    },
  })
}

async function boot(first, stop = 'stop') {
  const child = launch(first)
  const exit = once(child, 'exit')
  const ready = new Promise((resolve, reject) => {
    child.on('message', event => {
      if (event.type === 'ready') resolve(event)
      if (event.type === 'failed') reject(Error(event.message))
      if (event.type === 'progress') console.log(event.stage)
    })
    child.on('exit', () => reject(Error('Runner stopped before ready')))
  })
  try {
    const { port, setup } = await ready
    assert.equal(setup, first)
    const html = await (await fetch('http://127.0.0.1:' + port)).text()
    assert(html.includes('localhost:18310') && html.includes('localhost:18311'))
    await login(first)
    await migration(first)
    child.send({ type: 'activity' })
    const [event] = await once(child, 'message')
    assert.deepEqual(event, { type: 'activity', busy: false })
  } finally {
    if (child.connected) child.send({ type: stop })
    const [code] = await exit
    assert.equal(code, 0)
  }
}

async function restore() {
  const name = (await readdir(profile)).find(name => name.startsWith('data.backup-'))
  assert(name)
  const snapshot = join(profile, name)
  const state = JSON.parse(await readFile(join(snapshot, 'snapshot.json'), 'utf8'))
  const data = join(profile, 'data')
  assert.equal(state.dataDir, data)
  assert.equal(state.release.phase, 'complete')
  await rename(data, join(profile, 'before-restore'))
  for (const entry of await readdir(snapshot)) {
    if (entry === 'snapshot.json') continue
    const base = ['.env.local', 'provider-auth'].includes(entry) ? profile : data
    await cp(join(snapshot, entry), join(base, entry), { recursive: true })
  }
}

await boot(true)
await boot(false, 'snapshot')
await restore()
await boot(false)
console.log(
  'Account, session, attachment, migration resume, clean quit and restore passed.',
)
