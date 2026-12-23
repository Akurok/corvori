/* global process,console,fetch,AbortSignal */
import { expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export async function waitForBackend(screen, port) {
  const url = 'http://127.0.0.1:' + port + '/version'
  let attempts = 0
  let last = 'no response'
  try {
    await expect.poll(async () => {
      if (await screen.locator('#choice').isVisible()) {
        throw new Error('Startup failed: ' + await screen.locator('#message').innerText())
      }
      attempts++
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
        .catch(error => {
          last = error.cause?.code ?? error.name
        })
      if (response) last = 'HTTP ' + response.status
      return response?.ok
    }, { timeout: 60000 }).toBe(true)
  } catch (error) {
    console.error(`Backend ${url} after ${attempts} probes: ${last}`)
    throw error
  }
}

// Check only file presence. The ownership record contains a private launch key.
function runnerMilestones(profile) {
  const has = path => existsSync(join(profile, path))
  return {
    lock: has('data.lock'),
    owner: has('data.owner.json'),
    releaseState: has('data/release-state.json'),
    serviceLogs: has('data/logs'),
    database: has('data/convex.sqlite3'),
  }
}

// Restrict output to the app's descendants and omit arguments containing credentials.
function logProcessTree(pid) {
  try {
    const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,stat=,etimes=,wchan:28=,comm='], {
      encoding: 'utf8',
      timeout: 2000,
    }).trim().split('\n')
    const tree = [String(pid)]
    console.error(
      'Desktop processes (PID, PPID, state, age in seconds, wait channel, name)',
    )
    for (const id of tree) {
      for (const row of rows) {
        const [child, parent] = row.trim().split(/\s+/, 2)
        if (child === id) console.error(row)
        if (parent === id) tree.push(child)
      }
    }
  } catch (error) {
    console.error('Process snapshot unavailable:', error.code)
  }
}

export function captureLogs(app) {
  const lines = []
  const attach = (stream, label) => {
    let buffer = ''
    stream?.on('data', chunk => {
      const parts = (buffer + String(chunk)).split(/\r?\n/)
      buffer = parts.pop() ?? ''
      for (const line of parts) {
        if (!line || line.startsWith('/tmp/appimage_extracted_')) continue
        lines.push(`[${label}] ${line}`)
        if (lines.length > 80) lines.shift()
      }
    })
  }
  const proc = app.process()
  attach(proc.stdout, 'out')
  attach(proc.stderr, 'err')
  return () => lines.join('\n')
}

export async function dumpFailure(app, logs, profile) {
  console.error('Runner milestones:', runnerMilestones(profile))
  if (process.platform === 'linux') logProcessTree(app.process().pid)
  const message = await app.windows()[0]?.locator('#message').textContent({
    timeout: 2000,
  })
    .catch(() => null)
  const output = logs()
  if (message) console.error('Launcher message:', message)
  if (output) console.error('Desktop process output:\n' + output)
}
