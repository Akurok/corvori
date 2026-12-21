import { analyzeShellPathCandidates } from '@cv/convex/lib/tool/approval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { shouldBindSessionDir } from '@cv/convex/model/tool/shellSessionDir'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { ShellToolOutput } from '@cv/core/types/tools'
import { ensureSessionDirectory } from '@cv/sidecar/session-files/storage'
import { resolveShellDirectory } from '@cv/sidecar/shell/directory'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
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
      const command = String
        .raw`npm run build && cmp -- 'Nuke Sim.html' "$SESSION_DIR/Nuke Sim.original.html" && sha256sum 'Nuke Sim.html'`
      expect(analyzeShellPathCandidates(command)).toEqual({
        candidates: ['Nuke Sim.html'],
        sessionPaths: ['Nuke Sim.original.html'],
        complete: true,
      })
      expect(shouldBindSessionDir(command, context)).toBe(true)
      const workspace = { ...context.workspace!, sessionFiles: false }
      expect(shouldBindSessionDir(command, { ...context, workspace })).toBeUndefined()
    })

    test('resolves literal session operands without changing comments', async () => {
      const { resolveShellCommand } = await import(
        '@cv/sidecar/shell/scoped-command'
      )
      const file = 'report $(ignored); # [1].txt'
      await writeFile(path.join(sessionRoot, file), 'scoped data')
      const command = `cat 'session://${file}' # session://leave-this`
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

    test.each([
      'cat $SESSION_DIR/file',
      "cat '$SESSION_DIR/file'",
      'cat "\\$SESSION_DIR/file"',
      'cat "${SESSION_DIR:-/tmp}/file"',
      'cat "$SESSION_DIR/$name"',
      'SESSION_DIR=/tmp cat "$SESSION_DIR/file"',
      'unset SESSION_DIR; cat "$SESSION_DIR/file"',
    ])('does not request a session binding for %s', (command) => {
      expect(shouldBindSessionDir(command, context)).toBeUndefined()
    })

    test('only resolves the operand that actually expands the directory', async () => {
      const command = `cmp -- "$SESSION_DIR/file" '$SESSION_DIR/file'`
      expect(analyzeShellPathCandidates(command)).toEqual({
        candidates: ['$SESSION_DIR/file'],
        sessionPaths: ['file'],
        complete: true,
      })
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
        const modes = process.platform === 'linux'
          ? ['pipe', 'script', 'pty']
          : ['pipe', 'pty']
        for (const mode of modes) {
          process.env.CHAT_JOB_MODE = mode
          const command = 'cat -- "${SESSION_DIR}/Nuke Sim.original.html"'
          const outputs = await tool.execute!(
            { cmd: command, wait: 2 },
            { toolCallId: 'test', messages: [], context: undefined as never },
          )
          let result: ShellToolOutput | undefined
          for await (const output of outputs as AsyncIterable<ShellToolOutput>) {
            result = output
          }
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

    test('recognizes the absolute managed session root and ignored operands', async () => {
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
        const alias = await resolveShellDirectory({ ...scope, cwd: 'session://' })
        expect(alias.cwd).toBe(cwd)
        for (const directory of [cwd, ignored]) {
          const resolved = await resolveShellDirectory({ ...scope, cwd: directory })
          expect(resolved.cwd).toBe(directory)
          expect(resolved.environment.SESSION_DIR).toBe(cwd)
        }
      }
    })
  },
)
