import { retrySessionGrant, type ShellRetryReview } from '@cv/convex/lib/tool/shellRetryApproval'
import { getSidecar } from '@cv/convex/model/sidecar'
import { attachApprovalPreviews } from '@cv/convex/model/stream/engineApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { type ShellJobInput, shellToModelOutput } from '@cv/convex/model/tool/shell'
import { shellApprovalPolicy } from '@cv/convex/model/tool/shellApproval'
import { shellRetryField } from '@cv/convex/model/tool/shellFields'
import { createKillShellTool, createShellOutputTool, createShellTool } from '@cv/convex/model/tool/shellTools'
import { approvalSummary, HOLD_HINTS } from '@cv/core/approval-presentation'
import { hasShellPrefixGrant } from '@cv/core/shell/direct-command'
import { linuxSandboxHelpers } from '@cv/core/shell/linux-helpers'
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

test('retry requests accept only a job ID and use the retry hold hint', () => {
  const retry = { jobId: '1' }
  expect(shellRetryField.parse(retry)).toEqual(retry)
  expect(approvalSummary('shell', { retry })).toContain(HOLD_HINTS.retry)
  expect(
    shellRetryField.safeParse({ ...retry, access: 'network' }).success,
  ).toBe(false)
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

nativeSuite('native shell retry approval', () => {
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

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'cv-retry-')))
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
      sessionId: 'retry-session',
      ownerId: 'retry-owner',
      workspaceId: 'workspace',
      workspace: {
        workspaceId: 'workspace',
        revision: 1,
        path: sandbox,
        label: 'workspace',
        sources: [{ id: 'source', path: sandbox, label: 'workspace' }],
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


  test('diagnose curl and head', async () => {
    await writeFile(join(sandbox, 'README.md'), 'first line\nmore\n')
    context.approvals = async () => ({shell: ['curl', 'echo']})
    const curl = 'curl -qfsS --max-time 10 -o /dev/null ' + server.url.origin + '/'
    for (const [name, selected, interactive, separator, file] of [
      ['default', undefined, false, ' ', 'README.md'],
      ['bash by name', 'bash', false, ' ', 'README.md'],
      ['bash by path', '/bin/bash', false, ' ', 'README.md'],
      ['blank', '', false, ' ', 'README.md'],
      ['fish path', '/bin/fish', false, ' ', 'README.md'],
      ['zsh path', '/bin/zsh', false, ' ', 'README.md'],
      ['interactive', undefined, true, ' ', 'README.md'],
      ['fish', 'fish', false, ' ', 'README.md'],
      ['zsh', 'zsh', false, ' ', 'README.md'],
      ['newline', undefined, false, '\n', 'README.md'],
      ['missing file', undefined, false, ' ', 'absent.md'],
    ]) {
      context.allowInteractiveShells = interactive
      context.shell = selected
      shell = await createShellTool(context)
      const input = {cmd: curl + ' &&' + separator + 'head -n 1 ' + file, cwd: sandbox}
      const count = requests
      const gate = await approveRequest(input, name)
      const result = await execute(input, name)
      console.log(name, gate, 'requests', requests - count, 'exit', result.exitCode, 'retry', !!result.retryCwd, result.text.trim())
    }
  }, 60000)
})
