import { mixedShellStages } from '@cv/core/shell/direct-command'
import type { ShellLaunch } from '@cv/sidecar/shell/launch'
import { spawnPipeline, spawnSequence } from '@cv/sidecar/shell/pipeline-process'
import { failedSandboxStages, replayStagePlan, selectStageRetry, type StageResults } from '@cv/sidecar/shell/stage-retry'
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('mixed pipelines preserve stage source and match each prefix independently', () => {
  const command = 'tool query "owner/repo|other" 2>&1|head -100 | relay'
  expect(mixedShellStages(command, ['tool query', 'relay', 'other'], 'bash'))
    .toEqual({
      operator: '|',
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
    mixedShellStages('tool query 2>&1 | relay', ['tool'], 'cmd.exe')?.stages,
  )
    .toHaveLength(2)
  expect(mixedShellStages('tool | relay', ['tool'], 'pwsh.exe'))
    .toBeUndefined()
  expect(mixedShellStages('tool | relay', ['tool', 'relay'], 'bash'))
    .toBeUndefined()
  expect(mixedShellStages('tool | relay', [], 'bash')).toBeUndefined()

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
    expect(mixedShellStages(command, ['tool', 'time'], 'zsh')).toBeUndefined()
  }
})

test('qualifies only literal commands in additional Unix shells', () => {
  for (const shell of ['dash', 'ksh', 'fish']) {
    const plan = mixedShellStages("cat 'a|b' | sort | head -1", ['sort'], shell)
    expect(plan?.stages.map(stage => stage.host)).toEqual([false, true, false])
  }
  for (const command of [
    'echo (pwd) | head',
    'echo "$HOME" | head',
    'not echo value | head',
    "echo 'a\\b' | head",
  ]) {
    expect(mixedShellStages(command, ['echo', 'not'], 'fish')).toBeUndefined()
  }
})

test('a literal && chain applies grants to individual commands', () => {
  const curl = 'curl -qfsS --max-time 5 -o /dev/null https://example.com/'
  const plan = mixedShellStages(`${curl} && echo 'a && b' && head`, ['curl', 'head'],
    '/bin/bash')
  expect(plan?.operator).toBe('&&')
  expect(plan?.stages.map(({ command, host }) => [command, host])).toEqual([
    [curl + ' ', true],
    ["echo 'a && b' ", false],
    ['head', true],
  ])
})

test('commands that need shared shell state stay together', () => {
  for (const command of [
    'cd subdir && curl example.com',
    '"export" VALUE=x && curl example.com',
    'curl example.com && echo "$HOME"',
    'curl example.com || echo failed && echo done',
  ]) {
    expect(mixedShellStages(command, ['curl'], 'bash')).toBeUndefined()
  }
})

test('only native evidence for a failed sandboxed stage can resolve an ambiguous pipeline', () => {
  const results: StageResults = {
    plan: {
      shell: '/bin/bash',
      operator: '|',
      start: 0,
      stages: [
        { command: 'host-utility', host: true },
        { command: 'curl https://example.com', host: false },
        { command: 'head', host: false },
      ],
    },
    exits: new Map([[0, 1], [1, 6], [2, 1]]),
    closedPipes: new Set(),
    tags: new Map([[1, 'producer'], [2, 'filter']]),
    denials: [],
  }
  const failed = failedSandboxStages(results)
  expect(failed.map(stage => stage.index)).toEqual([1, 2])
  expect(selectStageRetry(results, failed).scoped).toBeUndefined()

  const denial = { access: 'network' as const, operation: 'network-outbound' }
  results.denials = [{ tag: 'producer', denial }, { tag: 'unrelated', denial }]
  const { scoped, denials } = selectStageRetry(results, failed)
  expect(scoped?.stage.index).toBe(1)
  expect(denials).toEqual([denial])
  expect(replayStagePlan(scoped!, ['host-utility']).stages.map(stage => stage.host))
    .toEqual([true, true, false])
  expect(replayStagePlan(scoped!, ['head']).stages.map(stage => stage.host))
    .toEqual([false, true, false])
})

function stage(script: string): ShellLaunch {
  return {
    file: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    env: {},
  }
}

test('stopping a chain while it prepares a stage prevents that stage from starting',
  async () => {
    const preparing = Promise.withResolvers<void>()
    const prepared = Promise.withResolvers<ShellLaunch>()
    let output = ''
    const proc = await spawnSequence([
      async () => stage("console.log('first')"),
      () => {
        preparing.resolve()
        return prepared.promise
      },
    ], { onStageExit: () => {} })
    proc.onData(chunk => output += chunk)

    await preparing.promise
    proc.kill()
    prepared.resolve(stage("console.log('second')"))

    expect(await new Promise(proc.onExit)).toBeNull()
    expect(proc.pids).toHaveLength(1)
    expect(output.trim()).toBe('first')
  })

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
