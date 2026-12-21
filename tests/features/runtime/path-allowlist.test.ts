import type { WorkspaceToolContext } from '@cv/convex/model/tool/context'
import { createEditFileTool, createReadFileTool, createWriteFileTool } from '@cv/convex/model/tool/files'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { ToolApprovals } from '@cv/core/types'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { startPathSidecar } from '~/tests/helpers/path-sidecar'

let sidecar: Awaited<ReturnType<typeof startPathSidecar>>
let live: ToolApprovals = {}
let plan = false
const context = {
  sessionId: 'path-session',
  ownerId: 'path-session',
  workspaceId: 'workspace',
  workspace: {
    workspaceId: 'workspace',
    path: '/fixture',
    label: 'Fixture',
    sources: [{ id: 'fixture', path: '/fixture', label: 'Fixture' }],
  },
  approvals: async () => live,
  isPlanMode: async () => plan,
} as WorkspaceToolContext

async function needs(tool: unknown, input: unknown) {
  return (
    tool as { needsApproval: (input: unknown) => Promise<boolean> }
  ).needsApproval(input)
}

describe('tool path approvals', () => {
  beforeAll(async () => {
    sidecar = await startPathSidecar()
  })
  afterAll(async () => {
    await sidecar.close()
  })

  test('workspace writes and edits need neither a tool nor a path grant', async () => {
    live = {}
    for (const create of [createWriteFileTool, createEditFileTool]) {
      expect(await needs(await create(context), { path: 'src/file.txt' }))
        .toBe(false)
    }
  })

  test('only file mutations require explicit .git grants', async () => {
    live = { paths: ['.'] }
    expect(await needs(await createReadFileTool(context), { path: '.git/config' })).toBe(
      false,
    )
    for (
      const tool of await Promise.all([
        createWriteFileTool(context),
        createEditFileTool(context),
      ])
    ) {
      live = { paths: ['.'], tools: ['write_file'] }
      expect(await needs(tool, { path: '.git/config' })).toBe(true)
      live = { paths: ['.git/config'] }
      expect(await needs(tool, { path: '.git/config' })).toBe(false)
      expect(await needs(tool, { path: '.git/HEAD' })).toBe(true)
    }
  })

  test('external access is independent from blanket tool approval', async () => {
    const read = await createReadFileTool(context)
    const write = await createWriteFileTool(context)
    live = { tools: ['write_file'] }
    expect(await needs(read, { path: '/tmp/external-fixture/new' })).toBe(false)
    expect(await needs(write, { path: '/tmp/external-fixture/new' })).toBe(true)
    live = { paths: ['/tmp/external-fixture'] }
    expect(await needs(write, { path: '/tmp/external-fixture/new' })).toBe(false)
  })

  test('parent-relative grants cover only the requested directory', async () => {
    live = { paths: ['../project_2'] }
    for (
      const tool of await Promise.all([
        createWriteFileTool(context),
        createEditFileTool(context),
      ])
    ) {
      expect(await needs(tool, { path: '../project_2/new.txt' })).toBe(false)
      expect(await needs(tool, { path: '../project_2-cache/new.txt' })).toBe(
        true,
      )
    }
  })

  test('shell review uses saved folders without inferring access from operands', async () => {
    const shell = await createShellTool(context)
    live = { paths: ['/tmp/external-fixture'] }
    const start = sidecar.requests.length
    for (const cmd of [
      'cat /tmp/other/new',
      'git checkout ../project_2/new.txt',
      'rm /tmp/external-fixture/new',
      'cat $(pwd)/file',
      'cat /tmp/external-fixture/new > /tmp/output',
      'cat "$HOME/file"',
    ]) {
      expect(await needs(shell, { cmd })).toBe(false)
    }
    expect(await needs(shell, { cmd: 'cat fixture.key' })).toBe(true)
    const requests = sidecar.requests.slice(start)
    expect(requests.length).toBeGreaterThan(0)
    for (const request of requests) {
      expect(request.name).toBe('/shell/sandbox/check')
      expect(request.arguments.allowedPaths).toEqual(live.paths)
    }
  })

  test('plan mode permits external reads and keeps mutations and sensitive files gated', async () => {
    plan = true
    live = { shell: ['git branch', 'git tag'] }
    try {
      const shell = await createShellTool(context)
      for (const cmd of [
        'nl -ba /tmp/external-fixture/new',
        'git -C /tmp/external-fixture branch -a',
        'git -C/tmp/external-fixture branch -a',
        'git branch -a && git tag --sort=-creatordate | head -20',
      ]) expect(await needs(shell, { cmd })).toBe(false)
      for (const cmd of ['cat fixture.key', 'git branch new', 'git tag v1']) {
        expect(await needs(shell, { cmd })).toBe(true)
      }
    } finally {
      plan = false
      live = {}
    }
  })

  test('plan mode blocks edits even with path grants or unrestricted approval', async () => {
    plan = true
    try {
      const write = await createWriteFileTool(context)
      for (const approvals of [
        { paths: ['src'] },
        { mode: 'unrestricted' as const },
      ]) {
        live = approvals
        await expect(
          write.execute!({ path: 'src/new', content: 'new' }, {} as never),
        ).rejects.toThrow('Plan mode')
      }
      live = { paths: ['/tmp/external-fixture'], shell: ['rm'] }
      expect(
        await needs(await createShellTool(context), {
          cmd: 'rm /tmp/external-fixture/new',
        }),
      ).toBe(true)
    } finally {
      plan = false
    }
  })

  test('execution forwards current grants without exposing them to the model', async () => {
    const write = await createWriteFileTool(context)
    live = { paths: ['src'] }
    expect(await needs(write, { path: 'src/new' })).toBe(false)
    live = { paths: ['changed'] }
    await write.execute!({ path: 'src/new', content: 'new' }, {} as never)
    expect(sidecar.requests.at(-1)?.arguments.allowedPaths).toEqual(['changed'])
    const schema = write.inputSchema as unknown as {
      shape: Record<string, unknown>
    }
    expect(schema.shape).not.toHaveProperty('allowedPaths')
  })

  test('a malformed success response cannot authorize file access', async () => {
    live = { paths: ['.'] }
    const fetch = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      complete: true,
      uncovered: [],
      resolved: [{ allowed: true }],
    }))
    try {
      expect(await needs(await createReadFileTool(context), { path: 'fixture.key' }))
        .toBe(true)
    } finally {
      fetch.mockRestore()
    }
  })

  test('sidecar failures cannot establish a grant', async () => {
    sidecar.setAvailable(false)
    try {
      live = { paths: ['.'], tools: ['write_file'] }
      expect(
        await needs(await createWriteFileTool(context), { path: 'src/new' }),
      ).toBe(true)
      await expect(needs(await createShellTool(context), {
        cmd: 'cat src/file.txt',
      })).rejects.toThrow('sandbox is unavailable')
    } finally {
      sidecar.setAvailable(true)
    }
  })
})
