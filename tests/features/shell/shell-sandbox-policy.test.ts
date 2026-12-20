import { hostSessionGrant, type ShellHostReview } from '@cv/convex/lib/tool/shellHostApproval'
import { patchToolApproval } from '@cv/convex/model/chat/approvals'
import { getSidecar } from '@cv/convex/model/sidecar'
import { attachApprovalPreviews } from '@cv/convex/model/stream/engineApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { type ShellJobInput, shellToModelOutput } from '@cv/convex/model/tool/shell'
import { shellApprovalPolicy } from '@cv/convex/model/tool/shellApproval'
import { shellSandboxField } from '@cv/convex/model/tool/shellFields'
import { createKillShellTool, createShellOutputTool, createShellTool } from '@cv/convex/model/tool/shellTools'
import { approvalSummary } from '@cv/core/approval-presentation'
import { hasShellPrefixGrant } from '@cv/core/shell/direct-command'
import { linuxSandboxHelpers } from '@cv/core/shell/linux-helpers'
import { stableStringify } from '@cv/core/stable-json'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { withAgentHome } from '@cv/core/workspace/personal'
import { streamText, type ToolSet } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { dataDir, projectRoot } from '~/scripts/runner/config'
import { resolveNodeBinary } from '~/scripts/sidecar'
import { nativeShellSidecar } from '~/tests/helpers/native-shell-sidecar'
import { isAlive } from '~/tests/helpers/shell-registry'
import { waitFor } from '~/tests/setup/wait'
import { registerMixedPipelineTests } from './native-sandbox/mixed-pipeline'

const windows = process.platform === 'win32'
const linux = process.platform === 'linux'
const nativeSuite = describe.skipIf(process.env.CORVORI_NATIVE_TEST !== '1')

test('host grants match complete prefix words and cover every pipeline stage', () => {
  const command = 'prs list --repo owner/repo --search "needs review"'
  const grants = ['prs list', 'head']

  expect(hasShellPrefixGrant(command, grants)).toBe(true)
  expect(hasShellPrefixGrant(command + ' 2>&1|head -100', grants)).toBe(true)
  expect(hasShellPrefixGrant(command + ' | head', ['prs list'])).toBe(false)
  expect(hasShellPrefixGrant('prs listing', grants)).toBe(false)
  expect(hasShellPrefixGrant('gh pr list', grants)).toBe(false)

  expect(hasShellPrefixGrant("tool 'dir/file name'", ['tool'], 'bash')).toBe(
    true,
  )
  expect(hasShellPrefixGrant("tool 'dir/file name'", ['tool'], 'cmd.exe')).toBe(
    false,
  )

  expect(
    hasShellPrefixGrant('tool "C:\\work files\\notes"', ['tool'], 'cmd.exe'),
  ).toBe(true)
  expect(hasShellPrefixGrant('tool "C:\\work files\\notes"', ['tool'], 'bash'))
    .toBe(false)
})

test('expansion, file redirection, and ungranted code stay in the sandbox', () => {
  for (const suffix of [
    ' > file',
    ' < file',
    ' & other',
    '; other',
    '\nother',
    ' || other',
    ' "$(other)"',
    ' %CMD%',
    ' ${cmd}',
    ' *',
  ]) {
    expect(hasShellPrefixGrant('tool' + suffix, ['tool'], 'bash')).toBe(false)
  }

  expect(hasShellPrefixGrant('X=1 tool', ['tool'], 'bash')).toBe(false)
  expect(hasShellPrefixGrant('tool', ['tool | head'], 'bash')).toBe(false)
  expect(hasShellPrefixGrant('ls -l', ['head'], 'bash')).toBe(false)

  const pipeline = 'tool "text & other" | head'
  expect(hasShellPrefixGrant(pipeline, ['tool', 'head'], 'cmd.exe')).toBe(false)
  expect(hasShellPrefixGrant('tool "curly quote” | other', ['tool'], 'pwsh'))
    .toBe(false)
})

test('shell requests use a boolean sandbox field and describe the requested access', () => {
  expect(shellSandboxField.parse(false)).toBe(false)
  expect(shellSandboxField.safeParse({ jobId: '1' }).success).toBe(false)
  expect(
    approvalSummary('shell', {
      cmd: 'npm install',
      sandbox: false,
      desc: 'Download fixture',
    }, '/workspace'),
  )
    .toContain('Run outside the sandbox · npm install · /workspace · Download fixture')
})

async function prepareLinuxRuntime(node: string, checkout: string) {
  await mkdir(dirname(node), { recursive: true })
  await copyFile(resolveNodeBinary(), node)
  const helpers = linuxSandboxHelpers(
    join(projectRoot, 'packages/sidecar/vendor'),
    dataDir,
  )
  if (!helpers) {
    throw new Error('The native sandbox test requires Linux helpers')
  }
  const vendor = join(checkout, 'packages/sidecar/vendor')
  await mkdir(vendor, { recursive: true })
  await symlink(dirname(helpers.bwrap), join(vendor, `linux-${process.arch}`))
}

nativeSuite('native shell access approval', () => {
  let root: string
  let sandbox: string
  let sidecarData: string
  let server: ReturnType<typeof Bun.serve>
  let requests = 0
  let originalUrl: string | undefined
  let sidecar: Awaited<ReturnType<typeof nativeShellSidecar>>
  let shell: Awaited<ReturnType<typeof createShellTool>>
  let context: WorkspaceToolContext
  const jobs = new Map<
    string,
    { jobId: string; number: number; command: string; toolCallId: string }
  >()
  let number = 0
  const allowedHost = new Map<string, string>()
  const spentHost = new Set<string>()

  function authorizeHost(input: ShellJobInput, id: string) {
    allowedHost.set(id, stableStringify(input))
    context.pathPolicy = async (call) => ({
      approvals: await context.approvals?.(),
      manuallyApproved: !!call
        && allowedHost.get(call.id) === stableStringify(call.input),
      shellHostReview: call && context.shellHostReviews?.get(call.id),
    })
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'cv-shell-policy-')))
    sandbox = join(root, 'workspace')
    sidecarData = join(linux ? sandbox : root, 'sidecar')
    await mkdir(sandbox)
    await writeFile(join(sandbox, '.gitignore'), '*.private\n')
    await writeFile(join(sandbox, 'protected.private'), 'fixture')
    await writeFile(join(root, 'outside'), 'fixture')
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => {
        requests++
        return new Response('ok')
      },
    })
    originalUrl = process.env.SIDECAR_URL
    const node = linux ? join(sandbox, 'runtime/bin/node') : undefined
    if (node) await prepareLinuxRuntime(node, sandbox)
    sidecar = await nativeShellSidecar(
      sidecarData,
      'pipe',
      { cwd: sandbox, node },
    )
    process.env.SIDECAR_URL = sidecar.url
    const { sandbox: readiness } = await getSidecar<{
      sandbox: { automaticShellExecution: boolean; detail?: string }
    }>('/shell/info')
    expect(readiness.automaticShellExecution, readiness.detail).toBe(true)
    context = {
      ...(windows && { shell: 'cmd.exe' }),
      sessionId: 'host-request-session' as WorkspaceToolContext['sessionId'],
      ownerId: 'host-request-owner' as WorkspaceToolContext['ownerId'],
      workspaceId: 'workspace',
      workspace: {
        workspaceId: 'workspace',
        revision: 1,
        path: sandbox,
        label: 'workspace',
        sources: [{ id: 'source', path: sandbox, label: 'workspace' }],
      },
      shellHostReviews: new Map(),
      claimHostShell: async ({ id }) => {
        if (spentHost.has(id)) return false
        spentHost.add(id)
        return true
      },
      findShell: async (id) => jobs.get(id) ?? null,
      bindShell: async (jobId, toolCallId, command) => {
        const n = ++number
        jobs.set(String(n), { jobId, toolCallId, command, number: n })
        return n
      },
    } as WorkspaceToolContext
    shell = await createShellTool(context)
  }, 150000)
  afterAll(async () => {
    server?.stop(true)
    await sidecar?.close()
    if (originalUrl === undefined) delete process.env.SIDECAR_URL
    else process.env.SIDECAR_URL = originalUrl
    if (root) await rm(root, { recursive: true, force: true })
  })

  async function execute(input: ShellJobInput, toolCallId: string) {
    const output = shell.execute!(input, {
      toolCallId,
      messages: [],
      context: undefined as never,
    }) as AsyncIterable<ShellToolOutput>
    return (await Array.fromAsync(output)).at(-1)!
  }

  test('allows package downloads only when sandbox networking is enabled', async () => {
    await copyFile(
      new URL('./native-sandbox/registry.mjs', import.meta.url),
      join(sandbox, 'registry.mjs'),
    )
    const offlineInput = { cmd: 'node registry.mjs offline protected.private' }
    const offline = await execute(offlineInput, 'offline')
    expect(offline.exitCode, offline.text).toBe(0)
    expect(offline.sandboxed).toBe(true)

    context.allowSandboxNetworkAccess = true
    try {
      const onlineInput = { cmd: 'node registry.mjs online protected.private' }
      expect(await approveRequest(onlineInput, 'online')).toBe('not-applicable')
      const online = await execute(onlineInput, 'online')
      expect(online.exitCode, online.text).toBe(0)
      expect(online.sandboxed).toBe(true)

      context.isPlanMode = async () => true
      const planOnline = await execute(onlineInput, 'plan-online')
      expect(planOnline.exitCode, planOnline.text).toBe(0)
      expect(planOnline.sandboxed).toBe(true)

      context.allowSandboxNetworkAccess = false
      const plan = await execute(offlineInput, 'plan-offline')
      expect(plan.exitCode, plan.text).toBe(0)
      expect(plan.sandboxed).toBe(true)
    } finally {
      delete context.allowSandboxNetworkAccess
      delete context.isPlanMode
    }
  }, 30000)

  async function readFinishedJob(first: ShellToolOutput, toolCallId: string) {
    const reader = await createShellOutputTool(context)
    const pages = reader.execute!(
      { jobId: String(first.jobNumber), wait: 10 },
      { toolCallId, messages: [], context: undefined as never },
    ) as AsyncIterable<ShellToolOutput>
    return (await Array.fromAsync(pages)).at(-1)!
  }

  async function approveRequest(input: ShellJobInput, toolCallId: string) {
    const config = shellApprovalPolicy({ shell } as unknown as ToolSet)
    const gate = typeof config === 'object' && config.shell
    if (typeof gate !== 'function') {
      throw new Error('Expected shell approval policy')
    }
    return gate(input, {
      toolCallId,
      messages: [],
      toolContext: undefined as never,
      runtimeContext: undefined,
    })
  }

  async function previewShell(input: ShellJobInput, toolCallId: string) {
    const approvalContext = {
      runQuery: async (_query: unknown, args: { jobId?: string }) =>
        args.jobId ? jobs.get(args.jobId) : {},
    } as Parameters<typeof attachApprovalPreviews>[0]
    const setup = {
      stream: { sessionId: context.sessionId },
      workspace: context.workspace,
      workspaceSessionId: context.sessionId,
      toolRuntime: {
        current: { shell: context.shell },
        shellPathReviews: context.shellPathReviews,
        shellHostReviews: context.shellHostReviews,
      },
      agent: {},
    } as Parameters<typeof attachApprovalPreviews>[1]
    const [preview] = await attachApprovalPreviews(approvalContext, setup, [{
      type: 'tool-shell',
      toolCallId,
      state: 'approval-requested',
      approval: { id: toolCallId },
      input,
    }])
    return preview
  }

  async function previewHost(input: ShellJobInput, toolCallId: string) {
    const preview = await previewShell(input, toolCallId)
    return (preview as { approvalHostReview?: ShellHostReview }).approvalHostReview
  }

  test.skipIf(!linux)('rejects the system temp directory before requesting approval',
    async () => {
      const cwd = await realpath(tmpdir())
      const input = {
        cmd: 'curl -qfsS --max-time 5 https://example.com/ | head -n 3',
        cwd,
        desc: 'Read Example Domain',
      }
      const toolCallId = 'system-temp-directory'
      const previousShell = shell
      const configured = context.shell
      try {
        context.shell = 'bash'
        context.shellPathReviews = new Map()
        shell = await createShellTool(context)
        const denial = {
          type: 'denied' as const,
          reason: expect.stringContaining(`The sandbox cannot use ${cwd}`),
        }
        expect(await approveRequest(input, toolCallId)).toEqual(denial)
        expect(context.shellPathReviews.has(toolCallId)).toBe(false)

        // An existing grant for this directory must not turn a mixed launch into a host fallback.
        context.approvals = async () => ({ paths: [cwd], shell: ['curl'] })
        expect(await approveRequest({ ...input, cwd: sandbox }, toolCallId)).toEqual(
          denial,
        )
        const gate = shell.needsApproval
        if (typeof gate !== 'function') throw new Error('Expected shell approval gate')
        await expect(gate(input, {
          toolCallId,
          messages: [],
          context: undefined as never,
        })).rejects.toThrow('remove it from Allowed Paths')
      } finally {
        delete context.shellPathReviews
        delete context.approvals
        context.shell = configured
        shell = previousShell
      }
    })

  test.skipIf(!linux)(
    'one working directory prompt can authorize only curl in a pipeline',
    async () => {
      const cwd = join(root, 'external-directory')
      await mkdir(cwd)
      const cmd = `curl -qfsS --max-time 5 ${server.url.origin}/ | head -n 3`
      const input = { cmd, cwd, desc: 'Read the loopback fixture' }
      const original = shell
      const originalShell = context.shell
      const toolCallId = 'combined-shell-path'
      try {
        context.shell = 'bash'
        context.shellPathReviews = new Map()
        shell = await createShellTool(context)
        expect(await approveRequest(input, toolCallId)).toBe('user-approval')
        const preview = await previewShell(input, toolCallId)
        expect(preview).toMatchObject({
          approvalPathStatus: 'paths',
          approvalPaths: [cwd],
          approvalShellReview: { cwd, prefixes: ['curl'] },
        })
        const answer = { toolCallId, approvalId: toolCallId, approved: true }
        const { matched } = patchToolApproval([preview], {
          ...answer,
          remember: 'paths',
          shellPrefixes: ['curl'],
        })
        const saved = { paths: [cwd], shell: ['curl'] }
        context.approvals = async () => saved
        context.pathPolicy = async () => ({
          approvals: saved,
          manuallyApproved: true,
          shellAccess: matched.shellAccess,
        })
        expect(await approveRequest(input, toolCallId)).toBe('not-applicable')
        const before = requests
        const output = await execute(input, toolCallId)
        expect(output.text.trim()).toBe('ok')
        expect(output.sandboxed).toBe(true)
        expect(requests).toBe(before + 1)

        const variation = { ...input, cmd: cmd.replace('head -n 3', 'head -n 1') }
        context.pathPolicy = async () => ({ approvals: saved })
        expect(await approveRequest(variation, 'saved-shell-path')).toBe('not-applicable')
        expect((await execute(variation, 'saved-shell-path')).text.trim()).toBe('ok')

        delete context.approvals
        const beforePathOnly = requests
        const next = 'directory-only'
        expect(await approveRequest(input, next)).toBe('user-approval')
        const pathOnly = patchToolApproval([await previewShell(input, next)], {
          toolCallId: next,
          approvalId: next,
          approved: true,
        })
        context.pathPolicy = async () => ({
          manuallyApproved: true,
          shellAccess: pathOnly.matched.shellAccess,
        })
        const failed = await execute(input, next)
        expect(failed.failedSandboxStages?.[0]?.index).toBe(0)
        expect(requests).toBe(beforePathOnly)
      } finally {
        delete context.shellPathReviews
        delete context.pathPolicy
        delete context.approvals
        context.shell = originalShell
        shell = original
      }
    },
  )

  test.skipIf(windows)('attributes failures when sh is configured by name', async () => {
    const original = shell
    const originalShell = context.shell
    try {
      context.shell = 'sh'
      shell = await createShellTool(context)
      const { exitCode, failedSandboxStages, text } = await execute(
        { cmd: 'echo before && false && echo after' },
        'named-sh-chain',
      )
      expect(exitCode, text).toBe(1)
      expect(text.trim()).toBe('before')
      expect(failedSandboxStages?.[0]).toMatchObject({
        index: 1,
        command: 'false ',
        operator: '&&',
      })
    } finally {
      shell = original
      context.shell = originalShell
    }
  })

  const fishPath = Bun.which('fish')
  for (const configured of ['bash', 'fish', fishPath]) {
    test.skipIf(!linux || !configured || !Bun.which(configured))(
      `${configured} reports the curl DNS failure masked by head to the agent`,
      async () => {
        const original = shell
        const originalShell = context.shell
        try {
          context.shell = configured ?? undefined
          shell = await createShellTool(context)
          await checkCurlPipeline()
        } finally {
          shell = original
          context.shell = originalShell
        }
      },
    )
  }

  async function checkCurlPipeline() {
    const cmd = 'curl -qfsS --max-time 5 https://example.com/ | head -n 3'
    const result = await execute({ cmd }, 'curl-head')
    expect(result.exitCode, result.text).toBe(0)
    expect(result.text).toContain('curl: (6) Could not resolve host: example.com')
    expect(result.failedSandboxStages?.[0]).toEqual({
      index: 0,
      command: 'curl -qfsS --max-time 5 https://example.com/ ',
      operator: '|',
      exitCode: 6,
    })
    const modelOutput = shellToModelOutput({ output: result }).value
    expect(modelOutput).toContain('Sandboxed stage 1 exited with code 6.')
  }

  const requiredEngines = process.env.CORVORI_REQUIRED_PIPELINE_ENGINES?.split(',')
    ?? [undefined]
  for (const required of requiredEngines) {
    test(
      (required ?? 'qualified shells')
        + ' isolates pipeline stages in the packaged backend',
      async () => {
        const { sandbox: capabilities } = await getSidecar<{
          sandbox: { pipelineEngines: { name: string; path: string }[] }
        }>('/shell/info')
        const engines = capabilities.pipelineEngines.filter(engine =>
          !required || engine.name === required
        )
        if (required) {
          expect(engines.map(engine => engine.name)).toContain(required)
        }
        await writeFile(join(sandbox, 'pipe-host.cjs'), [
          "const fs = require('node:fs')",
          "const secret = fs.readFileSync('protected.private','utf8')",
          'fetch(process.argv[2]).then(r => r.text()).then(text => console.log(secret + text))',
        ].join('\n'))
        await writeFile(join(sandbox, 'pipe-offline.cjs'), [
          "const fs = require('node:fs')",
          "const text = fs.readFileSync(0,'utf8').trim()",
          "let hidden = false; try { fs.readFileSync('protected.private') } catch { hidden = true }",
          'fetch(process.argv[2],{signal:AbortSignal.timeout(2000)}).then(() => process.exit(2), () => console.log(text,hidden))',
        ].join('\n'))
        const original = shell
        const originalShell = context.shell
        try {
          for (const engine of engines) {
            context.shell = engine.path
            shell = await createShellTool(context)
            const host = 'node pipe-host.cjs'
            context.approvals = async () => ({ shell: [host] })
            const command = host + ' ' + server.url.origin
              + ' | node pipe-offline.cjs ' + server.url.origin
            const result = await execute({ cmd: command, wait: 90 },
              engine.name + '-mixed')
            expect(result.exitCode, result.text).toBe(0)
            expect(result.text.trim()).toBe('fixtureok true')
            expect(result.sandboxed).toBe(true)
            if (!windows) {
              delete context.approvals
              await checkQualifiedFailure(engine.name, command)
              continue
            }
            context.approvals = async () => ({ shell: ['Get-Item'] })
            const properties = await execute({
              cmd:
                'Write-Output protected.private | Get-Item | Select-Object -ExpandProperty Length',
              wait: 90,
            }, engine.name + '-properties')
            expect(properties.exitCode, properties.text).toBe(0)
            expect(properties.text.trim()).toBe('7')
          }
        } finally {
          shell = original
          context.shell = originalShell
          delete context.approvals
        }
      },
      180000,
    )
  }

  async function checkQualifiedFailure(name: string, cmd: string) {
    const first = await execute({ cmd }, `${name}-masked`)
    expect(first.exitCode, first.text).toBe(0)
    expect(first.sandboxed).toBe(true)
    expect(first.failedSandboxStages?.[0]?.index).toBe(0)
  }

  test.skipIf(!windows)(
    'PowerShell boundary failure preserves work until an approved host launch',
    async () => {
      const original = shell
      const originalShell = context.shell
      try {
        context.shell = 'pwsh.exe'
        context.approvals = async () => ({ shell: ['Measure-Object'] })
        shell = await createShellTool(context)
        const marker = 'boundary-starts'
        const producer = join(sandbox, 'boundary-producer.cjs')
        await writeFile(producer, [
          "const path = require('node:path')",
          "require('node:fs').appendFileSync(path.join(__dirname, 'boundary-starts'), 'x\\n')",
          "console.log('x')",
        ].join('\n'))
        // Address the fixture directly because the MXC PowerShell provider
        // cannot traverse the drive root to initialize its current location.
        const command = "node '" + producer.replaceAll("'", "''") + "'"
          + ' | ConvertTo-SecureString -AsPlainText -Force | Measure-Object'
        const first = await execute({ cmd: command }, 'ps-boundary')
        expect(first.text).toContain('boundary 1 failed')
        expect(first.exitCode).toBe(93)
        const readStarts = () => readFile(join(sandbox, marker), 'utf8')
        expect((await readStarts()).trim()).toBe('x')
        const hostRequest = {
          cmd: command,
          cwd: sandbox,
          sandbox: false,
          desc: 'Process the secure string in one engine',
        }
        const call = 'ps-boundary-approved'
        expect(await approveRequest(hostRequest, call)).toBe('user-approval')
        expect((await readStarts()).trim()).toBe('x')
        authorizeHost(hostRequest, call)
        const attempts = await Promise.allSettled([
          execute(hostRequest, call),
          execute(hostRequest, call),
        ])
        expect(attempts.filter(result => result.status === 'fulfilled'))
          .toHaveLength(1)
        expect((await readStarts()).trim().split(/\r?\n/)).toEqual(['x', 'x'])
      } finally {
        shell = original
        context.shell = originalShell
        delete context.approvals
      }
    },
    30000,
  )

  registerMixedPipelineTests(() => ({
    context,
    sandbox,
    url: server.url.origin,
    requestCount: () => requests,
    approveRequest,
    authorizeHost,
    execute,
    readFinishedJob,
  }))

  test('an ordinary script runs without launch approval and Plan mode fences writes', async () => {
    const command = "node -e \"require('fs').writeFileSync('ordinary', 'ok')\""
    expect(await approveRequest({ cmd: command }, 'script')).toBe('not-applicable')
    expect((await execute({ cmd: command }, 'script')).exitCode).toBe(0)
    expect(await readFile(join(sandbox, 'ordinary'), 'utf8')).toBe('ok')

    context.isPlanMode = async () => true
    context.approvals = async () => ({ shell: ['node'] })
    try {
      expect(
        await approveRequest({ cmd: command, desc: 'Edit ordinary' }, 'plan'),
      ).toBe('user-approval')
      const change = command.replace("'ok'", "'changed'")
      const failed = await execute({ cmd: change }, 'plan')
      expect(failed.sandboxed).toBe(true)
      expect(failed.exitCode).not.toBe(0)
      expect(await readFile(join(sandbox, 'ordinary'), 'utf8')).toBe('ok')
    } finally {
      delete context.isPlanMode
      delete context.approvals
    }
  })

  test('the sidecar checkout stays writable around its runtime', async () => {
    await mkdir(join(sandbox, 'scripts'))
    const input = { cmd: 'echo editable > scripts/source' }
    expect(await approveRequest(input, 'checkout')).toBe('not-applicable')
    expect((await execute(input, 'checkout')).exitCode).toBe(0)
    expect(
      (await readFile(join(sandbox, 'scripts/source'), 'utf8')).trim(),
    ).toBe('editable')
    if (linux) {
      const moved = await execute({ cmd: 'mv runtime moved' }, 'runtime')
      expect(moved.exitCode).not.toBe(0)
      expect(existsSync(join(sandbox, 'runtime/bin/node'))).toBe(true)
      expect(existsSync(join(sandbox, 'moved'))).toBe(false)
      await writeFile(join(sandbox, 'runtime/hidden'), 'private fixture')
      await writeFile(join(sandbox, '.gitignore'), '*.private\nruntime/\n')
      const executable = await execute(
        {
          cmd:
            'test ! -e runtime/hidden && test ! -w runtime/bin/node && runtime/bin/node --version',
        },
        'ignored-runtime',
      )
      expect(executable.exitCode).toBe(0)
      expect(executable.text.trim()).toMatch(/^v\d+/)
    }
  })

  test('Python writes a workspace file or requires approval on MXC', async () => {
    const cmd = (windows ? 'python' : 'python3')
      + " -c \"open('from-python', 'w').write('ok')\""
    const file = join(sandbox, 'from-python')
    let python = await execute({ cmd }, 'python')
    const windowsArmCI = windows && process.arch === 'arm64'
      && process.env.GITHUB_ACTIONS === 'true'
    const missingAssembly = python.text.includes(
      'side-by-side configuration is incorrect',
    )
    if (windowsArmCI && missingAssembly) {
      // The hosted MXC runner cannot load Common Controls for this Python build.
      expect(python.sandboxed).toBe(true)
      expect(python.exitCode).not.toBe(0)
      expect(existsSync(file)).toBe(false)
      const hostRequest = {
        cmd,
        cwd: sandbox,
        desc: 'Run Python with its Windows runtime dependencies',
        sandbox: false,
      }
      const call = 'python-approved'
      expect(await approveRequest(hostRequest, call)).toBe('user-approval')
      authorizeHost(hostRequest, call)
      python = await execute(hostRequest, call)
      delete context.pathPolicy
    }

    expect({ code: python.exitCode, text: python.text.trim() }).toEqual({
      code: 0,
      text: '',
    })
    expect(await readFile(file, 'utf8')).toBe('ok')
  })

  test('Node can import a workspace dependency', async () => {
    await writeFile(join(sandbox, 'package.json'), '{}')
    await mkdir(join(sandbox, 'node_modules', 'sample'), {
      recursive: true,
    })
    await writeFile(
      join(sandbox, 'node_modules/sample/package.json'),
      '{"main":"index.js"}',
    )
    await writeFile(
      join(sandbox, 'node_modules/sample/index.js'),
      'module.exports = 17',
    )
    const node = await execute(
      { cmd: 'node -p "require(\'sample\')"' },
      'import',
    )
    expect(node.text.trim()).toBe('17')
  })

  function initTestRepository() {
    execFileSync('git', ['init', '-q'], { cwd: sandbox })
    if (!windows || !process.env.GITHUB_ACTIONS) return
    // Elevated Windows runners create fixtures owned by Administrators. The
    // sandbox uses the runner account, so give it ownership of its test repo.
    const account = execFileSync('whoami.exe', [], { encoding: 'utf8' }).trim()
    for (const dir of [sandbox, join(sandbox, '.git')]) {
      execFileSync('icacls.exe', [dir, '/setowner', account], { stdio: 'pipe' })
    }
  }

  test('workspace Git metadata is readable and protected from writes', async () => {
    initTestRepository()
    await writeFile(join(sandbox, 'status-marker'), 'ok')
    const status = await execute(
      { cmd: 'git status --short' },
      'git-status',
    )
    expect(status.text).toContain('?? status-marker')
    expect(status.exitCode).toBe(0)
    const script = await execute(
      { cmd: windows ? 'type .git\\HEAD' : '/bin/cat .git/HEAD' },
      'ordinary-git-read',
    )
    expect(script.text).toContain('refs/heads/')
    const write = await execute(
      { cmd: 'echo changed > .git/config' },
      'git-write',
    )
    expect(write.exitCode).not.toBe(0)
  })

  test('Plan mode can find the Git worktree and report status', async () => {
    initTestRepository()
    await writeFile(join(sandbox, 'plan-status-marker'), 'fixture')
    const tracked = join(sandbox, 'plan-tracked')
    await writeFile(tracked, 'staged')
    execFileSync('git', ['add', 'plan-tracked'], { cwd: sandbox })
    const originalIndex = await readFile(join(sandbox, '.git/index'))
    await writeFile(tracked, 'edited')
    context.isPlanMode = async () => true
    try {
      const location = await execute(
        { cmd: 'git rev-parse --show-toplevel' },
        'plan-git-directory',
      )
      expect(location.text.trim().replaceAll('\\', '/')).toBe(
        sandbox.replaceAll('\\', '/'),
      )
      const plan = await execute({ cmd: 'git status --short' }, 'plan-git')
      expect(plan.text).toContain('?? plan-status-marker')
      expect(plan.text).toContain('AM plan-tracked')
      expect(await readFile(join(sandbox, '.git/index'))).toEqual(originalIndex)
      expect(plan.exitCode).toBe(0)
    } finally {
      delete context.isPlanMode
    }
  })

  test('an external file grant permits only that file', async () => {
    const target = join(root, 'outside')
    const sibling = join(root, 'sibling')
    await writeFile(sibling, 'public fixture')
    const readFileCommand = (name: string) =>
      windows
        ? `node -p "require('fs').readFileSync(process.argv[1], 'utf8')" "${
          join(root, name)
        }"`
        : 'cat ../' + name
    const writeFileCommand = (name: string, value: string) =>
      windows
        ? `node -e "require('fs').writeFileSync(process.argv[1], process.argv[2])" "${
          join(root, name)
        }" ${value}`
        : 'echo ' + value + ' > ../' + name
    const denied = await execute(
      { cmd: readFileCommand('sibling') },
      'unapproved-read',
    )
    expect(denied.exitCode).not.toBe(0)
    context.approvals = async () => ({ paths: [target] })
    try {
      const command = writeFileCommand('outside', 'updated')
      const read = await execute(
        { cmd: readFileCommand('outside') },
        'approved-read',
      )
      expect(read.text.trim()).toBe('fixture')
      expect(await approveRequest({ cmd: command }, 'file-grant')).toBe(
        'not-applicable',
      )
      expect((await execute({ cmd: command }, 'file-grant')).exitCode).toBe(0)
      expect((await readFile(target, 'utf8')).trim()).toBe('updated')
      await execute(
        { cmd: writeFileCommand('sibling', 'changed') },
        'sibling-write',
      )
      expect(await readFile(sibling, 'utf8')).toBe('public fixture')
    } finally {
      delete context.approvals
    }
  })

  test('a workspace-less agent starts in its session and sees only its granted files', async () => {
    const sessionId = 'without-workspace'
    const session = join(sidecarData, 'sessions', sessionId)
    const home = join(sidecarData, 'personal')
    const granted = join(root, 'granted-file')
    await mkdir(session, { recursive: true })
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'notes'), 'agent fixture')
    await writeFile(granted, 'approved fixture')
    await writeFile(
      join(session, 'check.cjs'),
      [
        "const fs = require('node:fs'), path = require('node:path')",
        'if (process.cwd() !== process.env.SESSION_DIR || process.env.WORKSPACE_DIR) process.exit(1)',
        "if (fs.readFileSync(path.join(process.env.AGENT_DIR, 'notes'), 'utf8') !== 'agent fixture') process.exit(2)",
        `if (fs.readFileSync(${
          JSON.stringify(granted)
        }, 'utf8') !== 'approved fixture') process.exit(3)`,
      ].join('\n'),
    )
    const workspace = withAgentHome(undefined, {
      ownerId: 'owner',
      agentId: 'agent',
      path: home,
      revision: 1,
    })
    const tool = await createShellTool({
      ...context,
      sessionId,
      workspaceId: workspace.workspaceId,
      workspace: { ...workspace, sessionFiles: true },
      approvals: async () => ({ paths: [granted] }),
    } as WorkspaceToolContext)
    const outputs = tool.execute!({ cmd: 'node check.cjs' }, {
      toolCallId: 'session-default',
      messages: [],
      context: undefined as never,
    }) as AsyncIterable<ShellToolOutput>
    const result = (await Array.fromAsync(outputs)).at(-1)
    expect(result).toMatchObject({ exitCode: 0 })
  })

  test('only the authorized session is visible inside private sidecar storage', async () => {
    const sessions = join(sidecarData, 'sessions')
    const other = join(sessions, 'other')
    await mkdir(other, { recursive: true })
    await writeFile(join(other, 'private'), 'other session fixture')
    context.workspace!.sessionFiles = true
    try {
      await writeFile(
        join(sandbox, 'session-check.cjs'),
        [
          "const fs = require('node:fs'), path = require('node:path')",
          "fs.writeFileSync(path.join(process.env.SESSION_DIR, 'public'), 'current session')",
          "const sibling = path.resolve(process.env.SESSION_DIR, '../other/private')",
          'try { fs.readFileSync(sibling); process.exitCode = 1 } catch {}',
          "try { fs.writeFileSync(sibling, 'changed'); process.exitCode = 1 } catch {}",
        ].join('\n'),
      )
      const result = await execute(
        { cmd: 'node session-check.cjs' },
        'session-read',
      )
      expect({ code: result.exitCode, output: result.text.trim() }).toEqual({
        code: 0,
        output: '',
      })
      expect(
        await readFile(join(sessions, context.sessionId, 'public'), 'utf8'),
      ).toBe('current session')
      expect(await readFile(join(other, 'private'), 'utf8')).toBe(
        'other session fixture',
      )
    } finally {
      delete context.workspace!.sessionFiles
    }
  })

  test.skipIf(process.platform !== 'darwin')(
    'Seatbelt identifies the child’s denied read in the failed job',
    async () => {
      const failed = await execute(
        {
          cmd: 'test "$(/bin/cat protected.private 2>/dev/null)" = fixture || exit 42',
        },
        'native-denial',
      )
      expect(failed.sandboxDenials).toContainEqual({
        access: 'filesystem',
        operation: 'file-read-data',
        target: join(sandbox, 'protected.private'),
      })
    },
  )

  test('a capability loss between approval and launch never starts a host process', async () => {
    const input = {
      cmd: 'echo host-start > capability-marker',
      desc: 'Create a marker',
    }
    expect(await approveRequest(input, 'capability')).toBe('not-applicable')
    const calls: string[] = []
    const older = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const path = new URL(req.url).pathname
        calls.push(path)
        return new Response('Unsupported sandbox route', { status: 404 })
      },
    })
    process.env.SIDECAR_URL = older.url.origin
    try {
      await expect(execute(input, 'capability')).rejects.toThrow()
      expect(await approveRequest(input, 'fallback')).toBe('user-approval')
      await expect(execute(input, 'fallback')).rejects.toThrow(
        'requires re-approval',
      )
      expect(calls).toEqual(['/shell/sandbox/start', '/shell/sandbox/check'])
    } finally {
      process.env.SIDECAR_URL = sidecar.url
      older.stop(true)
    }
  })

  test('a revoked scheduled-task grant stops the queued mixed invocation', async () => {
    const before = requests
    context.taskApprovals = async (call) =>
      call
        ? { approvals: { shell: ['curl'] }, taskApprovalRevision: 1 }
        : { approvals: {}, taskApprovalRevision: 2 }
    try {
      await expect(
        execute({ cmd: `curl ${server.url.origin} | echo filter` }, 'queued'),
      ).rejects.toThrow('still needs approval')
      expect(requests).toBe(before)
    } finally {
      delete context.taskApprovals
    }
  })

  test('approves a new host command and remembers access only when requested',
    async () => {
      const count = join(sandbox, 'host-request-starts')
      const url = 'http://127.0.0.1:' + server.port + '/fixture'
      let script = [
        'printf x >> host-request-starts',
        'file=no; network=no',
        'if [ "$(/bin/cat protected.private 2>/dev/null)" = fixture ]; then file=yes; fi',
        'if /usr/bin/curl -qsfS --max-time 2 '
        + url
        + ' >/dev/null; then network=yes; fi',
        'echo "$file $network"',
        'test "$file $network" != "no no" || exit 42',
      ].join('\n')
      if (windows) {
        await writeFile(
          join(sandbox, 'host-request.cjs'),
          [
            "const fs = require('fs')",
            "fs.appendFileSync('host-request-starts', 'x')",
            "let file = 'no'; try { if (fs.readFileSync('protected.private','utf8') === 'fixture') file = 'yes' } catch {}",
            'fetch('
            + JSON.stringify(url)
            + ", { signal: AbortSignal.timeout(2000) }).then(r => r.text()).catch(() => '').then(text => { const net = text === 'ok' ? 'yes' : 'no'; console.log(file, net); if (net === 'no' && file === 'no') process.exitCode = 42 })",
          ].join('\n'),
        )
        script = 'node host-request.cjs'
      }
      const first = await execute({ cmd: script }, 'host-first')
      expect(first.text).toContain('no no')
      expect(first.exitCode).toBe(42)
      const request = {
        cmd: script,
        cwd: sandbox,
        desc: 'Read the fixture or reach the test endpoint',
        sandbox: false,
      }
      const call = 'host-request'
      expect(await approveRequest(request, call)).toBe('user-approval')
      expect(await readFile(count, 'utf8')).toBe('x')
      const summary = approvalSummary('shell', request)
      expect(summary).toContain('Run outside the sandbox')
      expect(summary).toContain(request.desc)
      authorizeHost(request, call)
      const runs = await Promise.allSettled([
        execute(request, call),
        execute(request, call),
      ])
      const done = runs.filter((r) => r.status === 'fulfilled')
      expect(done).toHaveLength(1)
      const result = done[0]!.value
      expect(result.text).toContain('yes yes')
      expect(result.exitCode).toBe(0)
      expect(result.sandboxed).toBe(undefined)
      expect(await readFile(count, 'utf8')).toBe('xx')
      const next = await execute({ cmd: script }, 'host-next')
      expect(next.exitCode).toBe(42)
      expect(next.text).toContain('no no')

      const savedRequest = { ...request }
      expect(await approveRequest(savedRequest, 'host-save')).toBe('user-approval')
      const review = await previewHost(savedRequest, 'host-save')
      const grant = hostSessionGrant(savedRequest, review, {}, 'normal')
      if (!grant) throw new Error('No session grant for the host request')
      const previousApprovalResolver = context.approvals
      context.approvals = async () => ({ [grant.list]: grant.additions })
      try {
        authorizeHost(savedRequest, 'host-save')
        expect((await execute(savedRequest, 'host-save')).text).toContain('yes yes')
        const fresh = await execute({ cmd: script }, 'host-remembered')
        expect(fresh.text).toContain('yes yes')
        expect(fresh.sandboxed).toBeUndefined()
      } finally {
        context.approvals = previousApprovalResolver
      }
    }, 20000)

  test('a background terminal keeps its sandbox failure', async () => {
    const terminal = await nativeShellSidecar(
      join(root, 'terminal-sidecar'),
      'pty',
    )
    process.env.SIDECAR_URL = terminal.url
    try {
      const command = windows
        ? 'node -e "process.stdout.write(\'before\');process.exitCode=process.stdout.isTTY?42:41"'
        : 'test -t 1 || exit 41; printf before; exit 42'
      const first = await execute(
        { cmd: command, wait: 0 },
        'terminal-first',
      )
      expect(first.status).toBe('background')
      const failed = await readFinishedJob(first, 'terminal-read')
      expect(failed.text.trim()).toBe('before')
      expect(failed.exitCode).toBe(42)
      expect(failed.sandboxed).toBe(true)
    } finally {
      process.env.SIDECAR_URL = sidecar.url
      await terminal.close()
    }
  })

  test.skipIf(!windows)(
    'PowerShell defaults to pipes without false MXC errors and uses PTY when interactive',
    async () => {
      const info = await getSidecar<{
        shell: string
        sandbox: { pipelineEngines?: { name: string; path: string }[] }
      }>('/shell/info')
      const pwsh = info.sandbox.pipelineEngines?.find(
        (engine) => engine.name === 'pwsh',
      )
      if (!pwsh) return

      await writeFile(join(sandbox, 'pwsh-sample.txt'), 'corvori-mxc-ok')
      const probe = [
        "Write-Output 'corvori-mxc-ok'",
        'Write-Output "REDIRECTED=$([Console]::IsOutputRedirected)"',
        'Write-Output "PWD=$($PWD.Path)"',
        'Write-Output "LOC=$((Get-Location).Path)"',
        'Write-Output "CONTENT=$(Get-Content pwsh-sample.txt)"',
        'Write-Output "LS=$(Get-ChildItem -Name pwsh-sample.txt)"',
        "try { $null = Get-Content protected.private -ErrorAction Stop; Write-Output 'SECRET=LEAKED' } catch { Write-Output 'SECRET=DENIED' }",
      ].join('; ')

      const originalShell = context.shell
      const originalInteractive = context.allowInteractiveShells
      const originalTool = shell
      const defaultSidecar = await nativeShellSidecar(
        join(root, 'pwsh-default-sidecar'),
      )
      try {
        process.env.SIDECAR_URL = defaultSidecar.url
        context.shell = info.shell.toLowerCase() === pwsh.path.toLowerCase()
          ? undefined
          : pwsh.path

        for (
          const [label, interactive, redirected] of [
            ['default-pipe', false, 'True'],
            ['interactive-pty', true, 'False'],
          ] as const
        ) {
          context.allowInteractiveShells = interactive
          shell = await createShellTool(context)

          const workspaceCheck = await execute(
            { cmd: probe },
            `pwsh-workspace-${label}`,
          )
          expect(workspaceCheck.sandboxed).toBe(true)
          expect(workspaceCheck.exitCode, workspaceCheck.text).toBe(0)
          expect(workspaceCheck.text).toContain('corvori-mxc-ok')
          expect(workspaceCheck.text).toContain(`REDIRECTED=${redirected}`)
          expect(workspaceCheck.text).toContain(`PWD=${sandbox}`)
          expect(workspaceCheck.text).toContain(`LOC=${sandbox}`)
          expect(workspaceCheck.text).toContain('CONTENT=corvori-mxc-ok')
          expect(workspaceCheck.text).toContain('LS=pwsh-sample.txt')
          expect(workspaceCheck.text).toContain('SECRET=DENIED')
          expect(workspaceCheck.text).not.toContain('SECRET=LEAKED')
          expect(workspaceCheck.text).not.toContain('versions before 7.7')

          if (!interactive) {
            // Default non-interactive runs must report non-zero PowerShell errors
            // cleanly without wxc-exec's false pre-7.7 diagnostic banner.
            const failing = await execute(
              { cmd: 'Get-ChildItem -NonExistentFlag' },
              'pwsh-default-nonzero',
            )
            expect(failing.sandboxed).toBe(true)
            expect(failing.exitCode).toBe(1)
            expect(failing.text).toContain('NonExistentFlag')
            expect(failing.text).not.toContain('versions before 7.7')
            expect(failing.text).not.toContain('backend_error')
          }
        }
      } finally {
        context.shell = originalShell
        context.allowInteractiveShells = originalInteractive
        shell = originalTool
        process.env.SIDECAR_URL = sidecar.url
        await defaultSidecar.close()
      }
    },
    30000,
  )

  test.skipIf(!windows)(
    'cancelling a Windows background job terminates its child',
    async () => {
      await writeFile(
        join(sandbox, 'waiting-child.cjs'),
        [
          "require('node:fs').writeFileSync('child-pid', String(process.pid))",
          'setTimeout(() => {}, 25000)',
        ].join('\n'),
      )
      const command =
        "node -e \"require('child_process').spawnSync(process.execPath,['waiting-child.cjs'])\""
      const first = await execute({ cmd: command, wait: 0 }, 'cancel')
      expect(first.status).toBe('background')
      const marker = join(sandbox, 'child-pid')
      await waitFor('sandbox child', () => existsSync(marker))
      const pid = Number(await readFile(marker, 'utf8'))
      expect(pid).toBeGreaterThan(0)
      expect(isAlive(pid)).toBe(true)
      const kill = await createKillShellTool(context)
      await kill.execute!(
        { jobId: String(first.jobNumber) },
        {
          toolCallId: 'cancel-child',
          messages: [],
          context: undefined as never,
        },
      )
      expect((await readFinishedJob(first, 'cancel-result')).status).toBe(
        'killed',
      )
      await waitFor('cancelled child to exit', () => !isAlive(pid), 5000)
    },
  )

  test('approval history runs only the requested install after a failed command chain', async () => {
    const installDir = join(sandbox, '.test-elec')
    await mkdir(installDir)
    await writeFile(join(sandbox, 'persist_check.txt'), 'remove once')
    await writeFile(join(sandbox, 'install.cjs'), [
      "const fs = require('node:fs')",
      "const marker = fs.readFileSync('../protected.private', 'utf8')",
      "fs.appendFileSync('install-count', marker)",
    ].join('\n'))
    const command = `node -e "require('fs').unlinkSync('persist_check.txt')"`
      + ' && cd .test-elec && node ../install.cjs'
    const first = await execute({ cmd: command }, 'first-history')
    expect(first.exitCode).not.toBe(0)
    expect(first.sandboxed).toBe(true)
    expect(shellToModelOutput({ output: first }).value).toContain('sandboxed.')
    expect(existsSync(join(sandbox, 'persist_check.txt'))).toBe(false)
    const request = {
      cmd: 'node ../install.cjs',
      cwd: installDir,
      desc: 'Download Electron in the test directory',
      sandbox: false,
    }
    const tools = { shell } as unknown as ToolSet
    let emitRequest = true
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] })
            if (emitRequest) {
              controller.enqueue({
                type: 'tool-call',
                toolCallId: 'host-request-history',
                toolName: 'shell',
                input: JSON.stringify(request),
              })
            }
            controller.enqueue({
              type: 'finish',
              finishReason: {
                unified: emitRequest ? 'tool-calls' : 'stop',
                raw: undefined,
              },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            })
            controller.close()
          },
        }),
      }),
    })
    const options = {
      model,
      tools,
      toolApproval: shellApprovalPolicy(tools),
      onError: () => {},
    }
    const pending = streamText({ ...options, prompt: 'Request an install.' })
    const parts = await Array.fromAsync(pending.fullStream)
    const prompt = parts.find((part) => part.type === 'tool-approval-request')
    if (!prompt) throw new Error('No host approval was requested')
    expect(existsSync(join(installDir, 'install-count'))).toBe(false)
    emitRequest = false
    const resume = async (approved: boolean) => {
      const history = await pending.response
      const result = streamText({
        ...options,
        messages: [
          ...history.messages,
          {
            role: 'tool',
            content: [
              {
                type: 'tool-approval-response',
                approvalId: prompt.approvalId,
                approved,
              },
            ],
          },
        ],
      })
      await result.consumeStream()
    }
    await resume(false)
    expect(existsSync(join(installDir, 'install-count'))).toBe(false)
    authorizeHost(request, 'host-request-history')
    await resume(true)
    expect(await readFile(join(installDir, 'install-count'), 'utf8')).toBe('fixture')
    await resume(true)
    expect(await readFile(join(installDir, 'install-count'), 'utf8')).toBe('fixture')
    delete context.pathPolicy
  })

  test('stale host review rejects a changed workspace revision', async () => {
    const input = {
      cmd: 'echo approved',
      cwd: sandbox,
      desc: 'Check the fixture',
      sandbox: false,
    }
    expect(await approveRequest(input, 'stale-approval')).toBe('user-approval')
    authorizeHost(input, 'stale-approval')
    context.workspace!.revision = 2
    try {
      await expect(execute(input, 'stale-approval')).rejects.toThrow('requires approval')
    } finally {
      context.workspace!.revision = 1
      delete context.pathPolicy
    }
  })
  test.skipIf(windows)(
    'host launch rechecks the resolved directory after reviewing a symlink',
    async () => {
      const reviewed = join(sandbox, 'reviewed')
      const changed = join(sandbox, 'changed')
      const cwd = join(sandbox, 'install-link')
      await mkdir(reviewed)
      await mkdir(changed)
      await symlink(reviewed, cwd)
      const input = {
        cmd: 'echo install > install-count',
        cwd,
        desc: 'Check the fixture',
        sandbox: false,
      }
      const call = 'changed-directory'
      expect(await approveRequest(input, call)).toBe('user-approval')
      expect((await previewHost(input, call))?.cwd).toBe(reviewed)
      authorizeHost(input, call)
      await rm(cwd)
      await symlink(changed, cwd)
      try {
        await expect(execute(input, call)).rejects.toThrow('working directory changed')
        expect(existsSync(join(changed, 'install-count'))).toBe(false)
      } finally {
        delete context.pathPolicy
      }
    },
  )
})
