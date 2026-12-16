import { analyzeShellPathCandidates } from '@cv/convex/lib/tool/approval'
import { attachApprovalPreviews } from '@cv/convex/model/stream/engineApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { checkToolPaths } from '@cv/convex/model/tool/paths'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { ensureSessionDirectory } from '@cv/sidecar/session-files/storage'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

let base: string
let sessionRoot: string
let context: WorkspaceToolContext
let server: ReturnType<typeof Bun.serve>
const previous = {
  CHAT_SIDECAR_DATA_DIR: process.env.CHAT_SIDECAR_DATA_DIR,
  SIDECAR_URL: process.env.SIDECAR_URL,
}

function restoreEnvironment(previous: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

async function createFixture() {
  base = await createTempDirectory('shell-session-dir-')
  const project = path.join(base, 'project')
  await mkdir(path.join(project, 'src'), { recursive: true })
  await writeFile(path.join(project, 'Nuke Sim.html'), 'fixture\n')
  process.env.CHAT_SIDECAR_DATA_DIR = path.join(base, "session's data")
  sessionRoot = await ensureSessionDirectory('shell-session-dir')
  await writeFile(path.join(sessionRoot, 'Nuke Sim.original.html'), 'fixture\n')
  context = {
    sessionId: 'shell-session-dir',
    ownerId: 'shell-session-dir',
    workspaceId: 'project',
    workspace: {
      workspaceId: 'project',
      label: 'Fixture',
      path: project,
      sources: [{ id: 'project', path: project, label: 'Fixture' }],
      sessionFiles: true,
    },
  } as WorkspaceToolContext
}

async function needsApproval(
  command: string,
  overrides: Partial<WorkspaceToolContext> = {},
  cwd?: string,
) {
  const tool = await createShellTool({ ...context, ...overrides })
  const predicate = tool.needsApproval as (input: {
    cmd: string
    cwd?: string
  }) => Promise<boolean>
  return predicate({ cmd: command, cwd })
}

async function approvalPreview(
  command: string,
  overrides: Partial<WorkspaceToolContext> = {},
  cwd?: string,
) {
  const setup = {
    stream: { sessionId: 'invoking-child' },
    agent: {},
    workspace: overrides.workspace ?? context.workspace,
    workspaceSessionId: context.sessionId,
    toolRuntime: { current: { shell: overrides.shell } },
  } as Parameters<typeof attachApprovalPreviews>[1]
  const action = {
    runQuery: async () => undefined,
  } as unknown as Parameters<typeof attachApprovalPreviews>[0]
  const [preview] = await attachApprovalPreviews(action, setup, [
    {
      type: 'tool-shell',
      state: 'approval-requested',
      toolCallId: 'test',
      approval: { id: 'test' },
      input: { cmd: command, cwd },
    },
  ])
  return preview
}

describe.skipIf(process.platform === 'win32')(
  'Bash session directory approval',
  () => {
    beforeAll(async () => {
      await createFixture()
      const { createApp } = await import('@cv/sidecar/main')
      const app = createApp(async (_c, next) => next())
      server = Bun.serve({ port: 0, fetch: app.fetch })
      process.env.SIDECAR_URL = `http://localhost:${server.port}`
    })

    afterAll(async () => {
      server?.stop(true)
      restoreEnvironment(previous)
      await rm(base, { recursive: true, force: true })
    })

    test('checks the reported build and comparison across project and session roots', async () => {
      const command = String.raw`npm run build && cmp -- 'Nuke Sim.html' "$SESSION_DIR/Nuke Sim.original.html" && sha256sum 'Nuke Sim.html'`
      const approved = { approvals: async () => ({ shell: ['npm run build'] }) }
      expect(analyzeShellPathCandidates(command)).toEqual({
        candidates: ['Nuke Sim.html'],
        sessionPaths: ['Nuke Sim.original.html'],
        complete: true,
      })
      expect(await needsApproval(command)).toBe(true)
      expect(await needsApproval(command, approved)).toBe(false)
      expect(await approvalPreview(command)).toMatchObject({
        approvalPathStatus: null,
      })
      expect(
        await approvalPreview(command, { shell: '/bin/sh' }),
      ).toMatchObject({ approvalPathStatus: 'analysis' })
      const workspace = { ...context.workspace!, sessionFiles: false }
      expect(await approvalPreview(command, { workspace })).toMatchObject({
        approvalPathStatus: 'analysis',
      })
    })

    test('resolves the same literal operand for approval and execution without changing comments', async () => {
      const { checkShellToolPaths } = await import(
        '@cv/convex/model/tool/paths'
      )
      const { resolveShellCommand } = await import(
        '@cv/sidecar/shell/scoped-command'
      )
      const file = 'report $(ignored); # [1].txt'
      await writeFile(path.join(sessionRoot, file), 'scoped data')
      const command = `cat 'session://${file}' # session://leave-this`
      const check = await checkShellToolPaths(command, context)
      expect(check).toMatchObject({ complete: true, uncovered: [] })
      expect(
        check?.resolved.some(({ absolutePath }) =>
          absolutePath === path.join(sessionRoot, file)
        ),
      ).toBe(true)
      const rendered = await resolveShellCommand({
        ...context,
        workspace: context.workspace!,
        command,
      })
      expect(rendered).toEndWith('# session://leave-this')
      const result = Bun.spawnSync(['/bin/bash', '-c', rendered])
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toBe('scoped data')
    })

    test('gives guidance for scoped redirects and preserves here-document contents', async () => {
      const { scopedShellOperands } = await import(
        '@cv/core/shell/scoped-operands'
      )
      expect(() => scopedShellOperands("echo x >'session://with spaces'"))
        .toThrow('scoped cwd or a root environment variable')
      expect(() => scopedShellOperands('cat <workspace://input.txt'))
        .toThrow('scoped cwd or a root environment variable')
      expect(scopedShellOperands("cat <<'EOF'\nsession://literal\nEOF\n"))
        .toEqual([])
    })

    test('applies ignore and canonical path grants to literal session filenames', async () => {
      expect(Bun.spawnSync(['git', 'init', '-q', sessionRoot]).exitCode).toBe(0)
      const ignored = path.join(sessionRoot, 'private.html')
      const otherSession = await ensureSessionDirectory('other-session')
      const external = path.join(otherSession, 'private.html')
      await writeFile(path.join(sessionRoot, '.gitignore'), 'private.html\n')
      await writeFile(ignored, 'fixture')
      await writeFile(external, 'outside this session')
      await writeFile(path.join(sessionRoot, 'file1.html'), 'fixture')
      await symlink(external, path.join(sessionRoot, 'file[1].html'))
      const cwd = 'workspace://src'
      const command =
        'cmp -- "${SESSION_DIR}/file[1].html" "$SESSION_DIR/private.html"'
      expect(await approvalPreview(command, {}, cwd)).toMatchObject({
        approvalPathStatus: 'paths',
        approvalPaths: [external, ignored],
        approvalSessionRoot: sessionRoot,
        input: { cmd: command, cwd },
      })
      expect(await needsApproval(command, {}, cwd)).toBe(true)
      const approved = {
        approvals: async () => ({ paths: [external, ignored] }),
      }
      expect(await needsApproval(command, approved, cwd)).toBe(false)
      expect(
        await needsApproval(
          'cat -- "$SESSION_DIR/../other-session/private.html"',
        ),
      ).toBe(true)
    })

    test.each([
      'cat $SESSION_DIR/file',
      "cat '$SESSION_DIR/file'",
      'cat "\\$SESSION_DIR/file"',
      'cat "${SESSION_DIR:-/tmp}/file"',
      'cat "$SESSION_DIR/$name"',
      'SESSION_DIR=/tmp cat "$SESSION_DIR/file"',
      'unset SESSION_DIR; cat "$SESSION_DIR/file"',
    ])('requires approval for an unverified binding in %s', async (command) => {
      expect(analyzeShellPathCandidates(command).sessionPaths).toBeUndefined()
      expect(
        await needsApproval(command, {
          approvals: async () => ({ shell: ['unset'] }),
        }),
      ).toBe(true)
      expect(await approvalPreview(command)).toMatchObject({
        approvalPathStatus: 'analysis',
      })
    })

    test('only resolves the operand that actually expands the directory', async () => {
      const command = `cmp -- "$SESSION_DIR/file" '$SESSION_DIR/file'`
      expect(analyzeShellPathCandidates(command)).toEqual({
        candidates: ['$SESSION_DIR/file'],
        sessionPaths: ['file'],
        complete: true,
      })
      expect(await needsApproval(command)).toBe(true)
    })

    test('uses the checked value after Bash startup when executing an approved command', async () => {
      const startup = path.join(base, 'bash-startup')
      await writeFile(startup, 'SESSION_DIR=/wrong-session\n')
      const previous = {
        BASH_ENV: process.env.BASH_ENV,
        CHAT_JOB_MODE: process.env.CHAT_JOB_MODE,
      }
      const tool = await createShellTool({
        ...context,
        approvals: async () => ({ mode: 'unrestricted' }),
      })
      process.env.BASH_ENV = startup
      try {
        const modes =
          process.platform === 'linux'
            ? ['pipe', 'script', 'pty']
            : ['pipe', 'pty']
        for (const mode of modes) {
          process.env.CHAT_JOB_MODE = mode
          const command = 'cat -- "${SESSION_DIR}/Nuke Sim.original.html"'
          expect(await needsApproval(command)).toBe(false)
          const outputs = await tool.execute!(
            { cmd: command, wait: 2 },
            { toolCallId: 'test', messages: [], context: undefined as never },
          )
          let result: ShellToolOutput | undefined
          for await (const output of outputs as AsyncIterable<ShellToolOutput>)
            result = output
          expect(result).toMatchObject({
            status: 'done',
            exitCode: 0,
            text: 'fixture\n',
          })
        }
      } finally {
        restoreEnvironment(previous)
      }
    })

    test('recognizes the absolute managed session root without covering ignored operands', async () => {
      const sessionId = 'ignored-session-root' as WorkspaceToolContext['sessionId']
      const cwd = await ensureSessionDirectory(sessionId)
      const sessions = path.dirname(cwd)
      expect(Bun.spawnSync(['git', 'init', '-q', sessions]).exitCode).toBe(0)
      await writeFile(path.join(sessions, '.gitignore'), `/${sessionId}/\n`)
      const ignored = path.join(cwd, 'ignored')
      await mkdir(ignored)
      const workspace = context.workspace!

      for (const sessionOnly of [false, true]) {
        const scope = { ...context, sessionId, workspace: { ...workspace, sessionOnly } }
        const alias = await checkToolPaths([], scope, [], { cwd: 'session://' })
        expect(alias).toMatchObject({ complete: true, uncovered: [] })
        expect(await checkToolPaths([], scope, [], { cwd })).toEqual(alias)
        expect(await checkToolPaths(['ignored'], scope, [], { cwd })).toMatchObject({
          complete: true,
          uncovered: [ignored],
        })
        expect(await checkToolPaths([], scope, [], { cwd: ignored })).toMatchObject({
          complete: true,
          uncovered: [ignored],
        })
        expect(await checkToolPaths([], scope, [], { cwd: sessionRoot })).toMatchObject({
          complete: true,
          uncovered: [sessionRoot],
        })
      }
    })
  },
)
