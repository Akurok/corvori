import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { readJobDenials } from '@cv/sidecar/shell/sandbox/denials'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import console from 'node:console'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import { initializeBackend, offlinePolicy, prepareProbeCommand } from './policy.mjs'

const execute = promisify(execFile)
const windows = process.platform === 'win32'
const temporary = process.platform === 'linux'
  ? process.env.RUNNER_TEMP || tmpdir()
  : tmpdir()
const workspace = await realpath(
  await mkdtemp(join(temporary, 'corvori-sandbox-')),
)
const originalCwd = process.cwd()
const samples = ['first', 'second']
const ids = samples.map(() => randomUUID())

// Use fixed commands and fixture-only operands. Resolve node through a known PATH.
async function run(command, commandId) {
  const shell = windows ? 'cmd.exe' : '/bin/bash'
  const { filesystem } = await offlinePolicy(workspace)
  const launch = await prepareProbeCommand({
    command,
    commandId,
    cwd: workspace,
    shell,
    filesystem,
  })
  const started = Date.now()
  const result = await launch()
  return {
    status: result.status,
    output: result.stdout.trim(),
    diagnostic: result.stderr.trim(),
    tag: result.tag,
    started,
  }
}

async function checkChildren() {
  const results = await Promise.all(
    samples.map((name, index) =>
      run('node workload.mjs child ' + name + '.private', ids[index])
    ),
  )
  for (const result of results) {
    assert.equal(result.output, 'read denied', JSON.stringify(result))
    assert.equal(result.status, 42)
  }
  console.log('Protected reads denied in both child processes')
  if (process.platform === 'darwin') {
    for (const [index, result] of results.entries()) {
      const expected = join(workspace, samples[index] + '.private')
      const other = join(workspace, samples[1 - index] + '.private')
      // Both jobs have exited. Query the log for one tag at a time so both
      // denials are in the query window without competing log processes.
      assert(result.tag, 'Missing job tag')
      const denials = await readJobDenials([result.tag], result.started)
      assert(
        denials.some(event =>
          event.target === expected && event.operation === 'file-read-data'
        ),
        'Missing job-attributed read denial for ' + expected + ': '
          + JSON.stringify(denials),
      )
      assert(!denials.some(event => event.target === other))
    }
    console.log('Both read denials attributed to the correct job')
  }
  // A process can also handle an optional denial and exit successfully.
  const tolerated = await run(
    'node workload.mjs optional first.private',
    randomUUID(),
  )
  assert.equal(tolerated.status, 0)
  assert.equal(tolerated.output, 'handled')
  const failed = await run(
    'node workload.mjs unexplained first.private',
    randomUUID(),
  )
  assert.equal(failed.status, 42)
  assert.equal(failed.output, '')
  assert.equal(failed.diagnostic, '')
  assert.equal(await readFile('starts', 'utf8'), 'x')
  console.log('Unexplained failure returned once, optional denial succeeded')
}

try {
  process.chdir(workspace)
  await execute('git', ['init', '--quiet'], { cwd: workspace })
  await copyFile(join(originalCwd, 'workload.mjs'), 'workload.mjs')
  await writeFile('.gitignore', '*.private\n')
  const backend = await initializeBackend(await offlinePolicy(workspace))
  console.log('Selected native backend:', backend)
  // Created AFTER manager initialization. The next invocation must snapshot both files.
  for (const name of samples) {
    await writeFile(name + '.private', 'fixture value')
  }
  const result = await run('node workload.mjs write output.txt', randomUUID())
  assert.equal(result.status, 0, JSON.stringify(result))
  assert.equal(await readFile('output.txt', 'utf8'), 'workspace output')
  console.log('Ordinary workspace I/O succeeded')
  await checkChildren()
} finally {
  try {
    await SandboxManager.reset()
  } finally {
    process.chdir(originalCwd)
    await rm(workspace, { recursive: true, force: true })
  }
}
