import { patchToolApproval } from '@cv/convex/model/chat/approvals'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import type { ShellJobInput } from '@cv/convex/model/tool/shell'
import type { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const linux = process.platform === 'linux'
const windows = process.platform === 'win32'

type Binding = NonNullable<Parameters<typeof createShellTool>[1]>
type Fixture = {
  context: WorkspaceToolContext
  sandbox: string
  home: string
  approveRequest: (input: ShellJobInput, id: string) => Promise<unknown>
  previewShell: (input: ShellJobInput, id: string) => Promise<unknown>
  execute: (input: ShellJobInput, id: string) => Promise<ShellToolOutput>
  withBinding: (binding: Binding, run: () => Promise<void>) => Promise<void>
}

function approveOnce(
  context: WorkspaceToolContext,
  preview: unknown,
  toolCallId: string,
) {
  const { matched } = patchToolApproval([preview], {
    toolCallId,
    approvalId: toolCallId,
    approved: true,
  })
  context.pathPolicy = async (call) =>
    call?.id === toolCallId
      ? { manuallyApproved: true, shellAccess: matched.shellAccess }
      : { approvals: await context.approvals?.() }
}

export function registerFileAccessTests(fixture: () => Fixture) {
  test.skipIf(!linux)('Git sees only real files and can stage editor settings',
    async () => {
      const { sandbox, execute } = fixture()
      const cwd = join(sandbox, 'git-clean')
      await mkdir(cwd)
      execFileSync('git', ['init', '-q'], { cwd })
      const status = await execute({ cmd: 'git status --porcelain', cwd }, 'git-clean')
      expect(status.exitCode, status.text).toBe(0)
      expect(status.text.trim()).toBe('')

      const cmd =
        'mkdir .vscode && echo ok > .vscode/settings.json && git add -A && git diff --cached --name-only'
      const result = await execute({ cmd, cwd }, 'git-stage')
      expect(result.exitCode, result.text).toBe(0)
      expect(result.text.trim()).toBe('.vscode/settings.json')
      expect(await readFile(join(cwd, '.vscode/settings.json'), 'utf8')).toBe('ok\n')
    })

  test.skipIf(!linux)('uses persistent Bun storage without a directory prompt',
    async () => {
      const { home, execute, approveRequest } = fixture()
      const input = {
        cmd: 'echo cached > ~/.bun/install/cache/marker',
      }
      expect(await approveRequest(input, 'cache-write')).toBe('not-applicable')
      const result = await execute(input, 'cache-write')
      expect(result.exitCode, result.text).toBe(0)
      const read = await execute({ cmd: 'cat ~/.bun/install/cache/marker' }, 'cache-read')
      expect(read.text.trim()).toBe('cached')
      expect(await readFile(join(home, '.bun/install/cache/marker'), 'utf8')).toBe(
        'cached\n',
      )
    })

  test.skipIf(windows)('direct writes need an existing grant to succeed in the sandbox',
    async () => {
      const { home, context, execute, approveRequest } = fixture()
      const directory = join(home, 'Downloads')
      await mkdir(directory)
      const input = { cmd: 'touch ~/Downloads/report.csv' }
      const target = join(directory, 'report.csv')
      expect(await approveRequest(input, 'direct-write')).toBe('not-applicable')
      const blocked = await execute(input, 'direct-write')
      expect(blocked.sandboxed).toBe(true)
      expect(blocked.exitCode).not.toBe(0)
      expect(existsSync(target)).toBe(false)

      const grant = await realpath(directory)
      context.approvals = async () => ({ paths: [grant] })
      try {
        expect(await approveRequest(input, 'saved-write')).toBe('not-applicable')
        const allowed = await execute(input, 'saved-write')
        expect(allowed.sandboxed).toBe(true)
        expect(allowed.exitCode, allowed.text).toBe(0)
        expect(existsSync(target)).toBe(true)
      } finally {
        delete context.approvals
      }
    })

  test.skipIf(windows)(
    'respects host grants unless sandboxing is forced or a file is sensitive',
    async () => {
      const { context, sandbox, execute, approveRequest } = fixture()
      const input = { cmd: 'touch ../host-output', desc: 'Create a marker' }
      context.approvals = async () => ({ shell: ['touch'] })
      try {
        expect(await approveRequest(input, 'saved-host')).toBe('not-applicable')
        const host = await execute(input, 'saved-host')
        expect(host.exitCode, host.text).toBe(0)
        expect(existsSync(join(sandbox, '..', 'host-output'))).toBe(true)
        const forced = { ...input, cmd: 'touch ../forced-output', sandbox: true }
        expect(await approveRequest(forced, 'forced')).toBe('not-applicable')
        const denied = await execute(forced, 'forced')
        expect(denied.sandboxed).toBe(true)
        expect(denied.exitCode).not.toBe(0)
        expect(existsSync(join(sandbox, '..', 'forced-output'))).toBe(false)
        expect(await approveRequest({ ...input, cmd: 'touch fixture.key' }, 'key')).toBe(
          'user-approval',
        )
      } finally {
        delete context.approvals
      }
    },
  )

  test.skipIf(windows)('reviews sensitive aliases and paths after cd before launch',
    async () => {
      const { context, sandbox, withBinding, execute, approveRequest, previewShell } =
        fixture()
      const directory = join(sandbox, 'nested-review')
      await mkdir(directory)
      const target = join(directory, 'fixture.key')
      await writeFile(target, 'synthetic')
      const ordinary = join(directory, 'ordinary')
      await writeFile(ordinary, 'synthetic')
      await symlink('ordinary', join(directory, 'alias.key'))
      const binding = {
        ctx: {
          runQuery: async () => ({
            rootId: context.sessionId,
            agent: {},
            workspace: context.workspace,
          }),
          runMutation: async () => null,
        },
        execution: {},
        messageId: 'message',
      } as unknown as Binding
      try {
        context.shellPathReviews = new Map()
        await withBinding(binding, async () => {
          for (
            const [toolCallId, cmd, expected] of [
              ['nested-read', 'cd nested-review && cat fixture.key', target],
              ['alias-read', 'cat workspace://nested-review/fixture.key', target],
              ['alias-link', 'cat workspace://nested-review/alias.key', ordinary],
            ] as const
          ) {
            const input = { cmd, desc: 'Read the synthetic fixture' }
            expect(await approveRequest(input, toolCallId)).toBe('user-approval')
            const preview = await previewShell(input, toolCallId)
            expect(preview).toMatchObject({ approvalSensitivePaths: [expected] })
            approveOnce(context, preview, toolCallId)
            const allowed = await execute(input, toolCallId)
            expect(allowed.exitCode, allowed.text).toBe(0)
            expect(allowed.text.trim()).toBe('synthetic')
          }
        })
      } finally {
        delete context.shellPathReviews
        delete context.pathPolicy
      }
    })
}
