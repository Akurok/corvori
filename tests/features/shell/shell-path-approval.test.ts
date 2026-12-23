import { attachApprovalPreviews } from '@cv/convex/model/stream/engineApproval'
import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { resolveShellDirectory } from '@cv/sidecar/shell/directory'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { REPORTED_APPROVAL_COMMANDS } from '~/tests/helpers/approval-commands'
import { startPathSidecar } from '~/tests/helpers/path-sidecar'

describe('sandbox shell approvals', () => {
  let sidecar: Awaited<ReturnType<typeof startPathSidecar>>
  let context: WorkspaceToolContext

  beforeAll(async () => {
    sidecar = await startPathSidecar()
    const { root } = sidecar
    await writeFile(path.join(root, '.git/config'), 'invalid config')
    await writeFile(path.join(root, '.gitignore'), 'src/\n')
    await writeFile(path.join(root, 'private.key'), 'fixture')
    await symlink('private.key', path.join(root, 'credential'))
    context = {
      sessionId: 'shell-paths' as never,
      ownerId: 'shell-paths' as never,
      workspaceId: 'project',
      workspace: {
        workspaceId: 'project',
        path: root,
        label: 'Fixture',
        sources: [{ id: 'primary', path: root, label: 'Fixture' }],
      },
      shellPathReviews: new Map(),
    }
  })

  afterAll(async () => sidecar.close())

  async function needsApproval(cmd: string, plan = false) {
    const tool = await createShellTool({ ...context, isPlanMode: async () => plan })
    if (typeof tool.needsApproval !== 'function') throw new Error('Missing gate')
    return tool.needsApproval({ cmd }, {
      toolCallId: 'review',
      messages: [],
      context: undefined as never,
    })
  }

  test.each(REPORTED_APPROVAL_COMMANDS)(
    'allows reported workspace command: $command',
    async ({ command }) => {
      expect(await needsApproval(command)).toBe(false)
    },
  )

  test.each([
    'bun format src/file.txt && bun test',
    'npm run test -- README.md',
    'pnpm exec eslint README.md',
    'uv run --with pytest pytest README.md',
    'git diff --output=../report.txt',
    'cat ../file.txt > ../out',
    'for f in $(git ls-files); do head "$f"; done',
    'for f in src/*.js; do head "$f" > report; done',
  ])('leaves writes to the sandbox and preserves Plan mode for %s', async (command) => {
    expect(await needsApproval(command)).toBe(false)
    expect(await needsApproval(command, true)).toBe(true)
  })

  test('ordinary external reads, globs and loops do not trigger directory reviews', async () => {
    const start = sidecar.requests.length
    for (const command of [
      'cat ../file.txt',
      'head -n 50 src/file.txt',
      'for f in src/*.txt; do head -12 "$f"; done',
      'cat .git/config',
      'ls -la',
    ]) {
      expect(await needsApproval(command)).toBe(false)
    }
    expect(await needsApproval('for f in src/*.js; do head "$f" > /dev/null; done', true))
      .toBe(false)
    expect(sidecar.requests.slice(start).map(request => request.name))
      .not.toContain('/workspace/check-paths')
    expect(context.shellPathReviews?.size).toBe(0)
  })

  test('a sensitive symlink uses the launch review for its preview without a second check', async () => {
    const cmd = 'cat credential'
    expect(await needsApproval(cmd)).toBe(true)
    const count = sidecar.requests.length
    const setup = {
      workspace: context.workspace,
      workspaceSessionId: context.sessionId,
      toolRuntime: { shellPathReviews: context.shellPathReviews },
    } as Parameters<typeof attachApprovalPreviews>[1]
    const [preview] = await attachApprovalPreviews({} as never, setup, [{
      type: 'tool-shell',
      state: 'approval-requested',
      toolCallId: 'review',
      input: { cmd },
      approval: { id: 'approval' },
    }])
    expect(preview).toMatchObject({
      approvalSensitivePaths: [path.join(sidecar.root, 'private.key')],
      approvalPathStatus: 'forbidden',
      approvalShellReview: context.shellPathReviews?.get('review'),
    })
    expect(preview).not.toHaveProperty('approvalPaths')
    expect(sidecar.requests).toHaveLength(count)
  })

  test('resolves a secondary source at launch', async () => {
    const cwd = path.join(sidecar.root, 'secondary')
    await mkdir(cwd)
    const workspace = {
      ...context.workspace!,
      sources: [
        ...context.workspace!.sources!,
        { id: 'secondary', path: cwd, label: 'Secondary' },
      ],
    }
    const result = await resolveShellDirectory({ ...context, workspace, cwd })
    expect(result.cwd).toBe(cwd)
    expect(result.roots).toContain(cwd)
  })
})
