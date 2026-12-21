import { selectFileWorkspace, withAgentHome } from '@cv/core/workspace/personal'
import { runFileOperation } from '@cv/sidecar/agent-files/operations'
import { managedHome } from '@cv/sidecar/agent-files/storage'
import { createFileExistsHelper, createFileHelper } from '@cv/sidecar/eval/file-helper'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

let root: string
let project: string
let personal: string
const oldData = process.env.CHAT_SIDECAR_DATA_DIR
beforeAll(async () => {
  root = await createTempDirectory('explicit-personal-')
  project = path.join(root, 'project')
  personal = path.join(root, 'home')
  await mkdir(project)
  await mkdir(personal)
  await writeFile(path.join(personal, 'note.txt'), 'Personal note')
  process.env.CHAT_SIDECAR_DATA_DIR = path.join(root, 'data')
})
afterAll(async () => {
  if (oldData === undefined) delete process.env.CHAT_SIDECAR_DATA_DIR
  else process.env.CHAT_SIDECAR_DATA_DIR = oldData
  await rm(root, { recursive: true, force: true })
})

test('both absolute and relative home access require an explicit scope', () => {
  const home = { agentId: 'a', ownerId: 'owner', path: personal, revision: 0 }
  const workspace = withAgentHome(
    { workspaceId: 'project', path: project, label: 'Project' },
    home,
  )
  expect(() => selectFileWorkspace(workspace, path.join(personal, 'note.txt'))).toThrow(
    'agent://',
  )
  expect(() => selectFileWorkspace(workspace, '../home/note.txt')).toThrow(
    'agent://',
  )
  expect(selectFileWorkspace(workspace, 'agent://note.txt').path).toBe(personal)
  expect(() => selectFileWorkspace(withAgentHome(undefined, home))).toThrow(
    'agent://',
  )
})

test('dynamic helpers select personal files explicitly without a project fallback', () => {
  const read = createFileHelper(undefined, undefined, personal)
  expect(() => read('note.txt', { wrap: false })).toThrow('agent://')
  expect(read('agent://note.txt', { wrap: false })).toBe('Personal note')
  expect(read('agent://note.txt', { wrap: false })).toBe('Personal note')
  const exists = createFileExistsHelper(undefined, undefined, personal)
  expect(exists('note.txt')).toBe(false)
  expect(exists('agent://note.txt')).toBe(true)
})

test('managed cleanup refuses arbitrary paths and symlink substitutions', async () => {
  const target = managedHome('owner', 'a')
  await mkdir(target, { recursive: true })
  await writeFile(path.join(target, 'custom.txt'), 'Keep until confirmed')
  await expect(
    runFileOperation({
      id: 'bad-target',
      kind: 'delete-home',
      ownerId: 'owner',
      agentId: 'a',
      homePath: personal,
    }),
  ).rejects.toThrow('managed')
  await rm(target, { recursive: true })
  await symlink(personal, target)
  await expect(
    runFileOperation({
      id: 'bad-link',
      kind: 'delete-home',
      ownerId: 'owner',
      agentId: 'a',
    }),
  ).rejects.toThrow('Symlink')
  expect(await readFile(path.join(personal, 'note.txt'), 'utf8')).toBe(
    'Personal note',
  )
  await rm(target)
  await mkdir(target)
  await runFileOperation({
    id: 'cleanup',
    kind: 'delete-home',
    ownerId: 'owner',
    agentId: 'a',
  })
  await expect(stat(target)).rejects.toThrow()
  await runFileOperation({
    id: 'cleanup',
    kind: 'delete-home',
    ownerId: 'owner',
    agentId: 'a',
  })
})

test('direct sidecar reads and previews reject home access hidden behind a project symlink', async () => {
  const { readWorkspaceFile, previewWorkspaceDiff, checkFlaggedPaths } = await import(
    '@cv/sidecar/mcp/workspace/workspace'
  )
  await symlink(personal, path.join(project, 'personal-link'))
  const workspace = withAgentHome(
    {
      workspaceId: 'scope-test',
      path: project,
      label: 'Project',
      sources: [{ id: 'project', path: project, label: 'Project' }],
    },
    {
      agentId: 'a',
      homeId: 'home-a',
      ownerId: 'owner',
      path: personal,
      revision: 0,
    },
  )
  const input = {
    sessionId: 'scope-test',
    workspaceId: 'scope-test',
    workspace,
    filePath: 'personal-link/note.txt',
    allowedPaths: [personal],
  }
  await expect(readWorkspaceFile(input)).rejects.toThrow('agent://')
  expect(
    await previewWorkspaceDiff({ ...input, content: 'replacement' }),
  ).toEqual({ diff: '' })
  await expect(
    checkFlaggedPaths({ ...input, paths: [input.filePath] }),
  ).rejects.toThrow('agent://')
  expect(
    (
      await readWorkspaceFile({
        ...input,
        workspace,
        filePath: 'agent://note.txt',
      })
    ).content,
  ).toContain('Personal note')
})
