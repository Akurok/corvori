import { mixedShellPipeline } from '@cv/core/shell/direct-command'
import type { ShellLaunch } from '@cv/sidecar/shell/launch'
import { spawnPipeline } from '@cv/sidecar/shell/pipeline-process'
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('mixed pipelines preserve stage source and match each prefix independently', () => {
  const command = 'tool query "owner/repo|other" 2>&1|head -100 | relay'
  expect(mixedShellPipeline(command, ['tool query', 'relay', 'other'], 'bash'))
    .toEqual({
      matchingPrefixes: ['tool query', 'relay'],
      stages: [
        {
          command: 'tool query "owner/repo|other" 2>&1',
          words: ['tool', 'query', 'owner/repo|other'],
          redirectStderr: true,
          host: true,
        },
        {
          command: 'head -100 ',
          words: ['head', '-100'],
          redirectStderr: false,
          host: false,
        },
        {
          command: 'relay',
          words: ['relay'],
          redirectStderr: false,
          host: true,
        },
      ],
    })

  expect(
    mixedShellPipeline('tool query 2>&1 | relay', ['tool'], 'cmd.exe')?.stages,
  )
    .toHaveLength(2)
  expect(mixedShellPipeline('tool | relay', ['tool'], 'pwsh.exe'))
    .toBeUndefined()
  expect(mixedShellPipeline('tool | relay', ['tool', 'relay'], 'bash'))
    .toBeUndefined()
  expect(mixedShellPipeline('tool | relay', [], 'bash')).toBeUndefined()

  for (const command of [
    'tool |',
    'tool | | relay',
    'tool | relay && other',
    'tool | relay > file',
    'tool "$(query)" | relay',
    'tool | (relay)',
    'time tool | relay',
    'tool =query | relay',
  ]) {
    expect(mixedShellPipeline(command, ['tool', 'time'], 'zsh')).toBeUndefined()
  }
})

test('qualifies only literal commands in additional Unix shells', () => {
  for (const shell of ['dash', 'ksh', 'fish']) {
    const plan = mixedShellPipeline("cat 'a|b' | sort | head -1", ['sort'],
      shell)
    expect(plan?.stages.map(stage => stage.host)).toEqual([false, true, false])
  }
  for (const command of [
    'echo (pwd) | head',
    'echo "$HOME" | head',
    'not echo value | head',
    "echo 'a\\b' | head",
  ]) {
    expect(mixedShellPipeline(command, ['echo', 'not'], 'fish')).toBeUndefined()
  }
})

function stage(script: string): ShellLaunch {
  return {
    file: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    env: {},
  }
}

test('streams bytes through multiple stages and returns the last exit status', async () => {
  const proc = await spawnPipeline([
    stage(
      "process.stdout.write(Buffer.from([0, 0xff, 0x80])); console.error('visible stderr'); process.exitCode = 17",
    ),
    stage('process.stdin.pipe(process.stdout)'),
    stage(
      "console.log(require('node:fs').readFileSync(0).toString('hex')); process.exitCode = 42",
    ),
  ])

  let output = ''
  proc.onData((chunk) => output += chunk)
  const exit = await new Promise(proc.onExit)

  expect(proc.pids).toHaveLength(3)
  expect(output.trim().split(/\r?\n/).sort()).toEqual([
    '00ff80',
    'visible stderr',
  ])
  expect(exit).toBe(42)
})

test('closes the producer pipe when the consumer exits early', async () => {
  const proc = await spawnPipeline([
    stage(
      "process.stdout.on('error', () => process.exit(17)); const bytes = Buffer.alloc(65536); function write() { while (process.stdout.write(bytes)) {} }; process.stdout.on('drain', write); write()",
    ),
    stage("process.stdin.once('data', () => process.exit(0))"),
  ])

  try {
    expect(await new Promise(proc.onExit)).toBe(0)
  } finally {
    proc.kill()
  }
})

test('rejects a partial launch and closes the stages that started', async () => {
  const unavailable = {
    ...stage(''),
    file: join(process.cwd(), 'corvori-missing-pipeline-executable'),
  }
  await expect(spawnPipeline([
    stage('setInterval(() => {}, 1000)'),
    unavailable,
  ])).rejects.toThrow('ENOENT')
})
