import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { writableCaches } from '@cv/sidecar/shell/sandbox/cache-paths'
import { directSensitivePaths } from '@cv/sidecar/shell/sandbox/direct-access'

let root: string
let workspace: string
let output: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cv-direct-')))
  workspace = join(root, 'workspace')
  output = join(root, 'output files')
  await mkdir(workspace)
  await mkdir(output)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('resolves sensitive targets relative to each literal cd', async () => {
  const cmd = 'cat a.key && cd "../output files" && cat b.key; cd ..; cat c.key'
  const sensitivePaths = await directSensitivePaths(cmd, workspace)
  expect(sensitivePaths).toEqual([
    join(workspace, 'a.key'),
    join(output, 'b.key'),
    join(root, 'c.key'),
  ].sort())
})

test('never substitutes the initial cwd for an unknown directory change', async () => {
  await expect(directSensitivePaths('cd "$DIR" && cat fixture.key', workspace))
    .rejects.toThrow('Use cwd or an absolute path')
  await expect(directSensitivePaths('cd missing; cat fixture.key', workspace))
    .rejects.toThrow('Use cwd or an absolute path')
})

test('checks sensitive operands and quoted redirects without granting writes', async () => {
  const cmd = [
    'cp src.key "../output files/copied.key"',
    'printf x >> "../output files/report.key"',
    'cat < "../output files/input.key"',
    'touch "../output files/report.txt"',
  ].join(' && ')
  expect(await directSensitivePaths(cmd, workspace)).toEqual([
    join(workspace, 'src.key'),
    join(output, 'copied.key'),
    join(output, 'report.key'),
    join(output, 'input.key'),
  ].sort())
})

test.skipIf(process.platform === 'win32')('reviews sensitive symlink targets',
  async () => {
    const target = join(output, 'fixture.key')
    await writeFile(target, 'fixture')
    await symlink(target, join(workspace, 'link'))
    expect(await directSensitivePaths('touch link', workspace)).toEqual([target])
  })

test('keeps standard caches writable without granting their configuration directories', async () => {
  const caches = await writableCaches({ HOME: root })
  for (const path of [
    '.bun/install/cache',
    '.cargo/registry',
    '.cargo/git',
    '.gradle/caches',
    '.m2/repository',
  ]) {
    expect(caches).toContain(join(root, path))
  }
  expect(caches).not.toContain(root)
  expect(caches).not.toContain(join(root, '.cargo'))
})

test('an unusable cache does not disable other caches or grant the home directory', async () => {
  const blocked = join(root, '.gradle')
  await writeFile(blocked, 'fixture')
  const env = { HOME: root, XDG_CACHE_HOME: root }
  const preview = await writableCaches(env, false)
  expect(preview).toContain(join(root, '.bun/install/cache'))
  expect(preview).not.toContain(root)
  expect(preview).not.toContain(join(blocked, 'caches'))
  expect(await writableCaches(env)).toEqual(preview)
})
