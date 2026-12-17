import { snapshotGitPaths } from '@cv/sidecar/shell/sandbox/ignore-snapshot'
import { sharedEmptyGitRepo } from '@cv/sidecar/shell/sandbox/system-tools'
import { linkedWorktrees } from '@cv/sidecar/shell/sandbox/worktrees'
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('each launch snapshots Git exclusions and preserves dependency reads', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'corvori-ignore-')))
  const path = (name: string) => join(root, name)
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root })
    await mkdir(path('nested'))
    await mkdir(path('node_modules'))
    await writeFile(path('node_modules/pkg.js'), 'fixture')
    await writeFile(path('.gitignore'), '*.private\nnode_modules/\n')
    await writeFile(path('nested/.gitignore'), '!public.private\n')
    await writeFile(path('nested/public.private'), '')
    await writeFile(path('nested/[a].private'), '')
    const first = await snapshotGitPaths(root)
    expect(first.hidden.sort()).toEqual([path('nested/[a].private')])
    expect(first.readOnly.sort()).toEqual(
      [
        path('.git'),
        path('.gitignore'),
        path('nested/.gitignore'),
        path('node_modules'),
      ].sort(),
    )
    await writeFile(path('nested/new.private'), '')
    expect(first.hidden).not.toContain(path('nested/new.private'))
    expect((await snapshotGitPaths(root)).hidden).toContain(
      path('nested/new.private'),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.each([false, true])(
  'scans selected sources inside a parent ignore (local repository: %s)',
  async (hasLocalRepository) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'cv-source-git-')))
    const parent = join(base, 'parent')
    const source = join(parent, 'ignored', 'source')
    const emptyRepo = join(base, 'empty.git')
    const parentIndex = join(parent, '.git', 'index')
    const parentRules = join(parent, '.gitignore')
    try {
      await mkdir(source, { recursive: true })
      execFileSync('git', ['init', '--quiet', parent])
      execFileSync('git', ['init', '--quiet', '--bare', emptyRepo])
      await writeFile(parentRules, 'ignored/\n')
      execFileSync('git', ['add', '--', '.gitignore'], { cwd: parent })
      const indexBefore = await readFile(parentIndex)

      const localRules = join(source, '.gitignore')
      const hidden = join(source, 'hidden.private')
      await writeFile(localRules, '*.private\n')
      await writeFile(hidden, 'fixture')
      await writeFile(join(source, 'draft.md'), 'fixture')
      if (hasLocalRepository) {
        execFileSync('git', ['init', '--quiet', source])
        await writeFile(join(source, 'tracked.private'), 'fixture')
        execFileSync('git', ['add', '-f', '--', 'tracked.private'], { cwd: source })
      }

      const result = await snapshotGitPaths(source, emptyRepo, [source])
      expect(result.hidden).toEqual([hidden])
      expect(result.readOnly).toContain(localRules)
      expect(await readFile(parentIndex)).toEqual(indexBefore)
      expect((await snapshotGitPaths(parent)).hidden).toContain(join(parent, 'ignored'))
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  },
)

test('snapshots nested repositories and makes their linked metadata read-only', async () => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), 'corvori-linked-git-')),
  )
  const root = join(base, 'workspace')
  const nested = join(root, 'child')
  const metadata = join(base, 'child-metadata')
  try {
    execFileSync('git', ['init', '--quiet', root])
    execFileSync('git', [
      'init',
      '--quiet',
      '--separate-git-dir',
      metadata,
      nested,
    ])
    await writeFile(join(nested, '.gitignore'), '*.private\n')
    const privateFile = join(nested, 'implicit.private')
    await writeFile(privateFile, 'test fixture')
    const { hidden, readOnly } = await snapshotGitPaths(root)
    expect(hidden).toContain(privateFile)
    expect(readOnly).toContain(metadata)
    expect(readOnly).toContain(join(nested, '.git'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('discovers registered worktrees from assigned Git roots and skips stale entries', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'cv-worktrees-')))
  const repo = join(base, 'repo')
  const linked = join(base, 'linked checkout')
  const stale = join(base, 'stale')
  const subfolder = join(repo, 'src')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
  try {
    await mkdir(repo)
    git('init', '--quiet')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c',
      'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'Fixture')
    git('worktree', 'add', '--quiet', '--detach', linked)
    git('worktree', 'add', '--quiet', '--detach', stale)
    await rm(stale, { recursive: true })
    await mkdir(subfolder)

    expect(await linkedWorktrees([], [])).toEqual([])
    expect(await linkedWorktrees([subfolder], [])).toEqual([])
    for (const source of [repo, linked]) {
      const roots = (await linkedWorktrees([source], [])).map(({ root }) => root)
      expect(roots.sort()).toEqual([linked, repo].sort())
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('resolves emptyRepo lazily and supports concurrent non-Git snapshots with sharedEmptyGitRepo', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'cv-lazy-empty-')))
  const gitRoot = join(base, 'repo')
  const plainA = join(base, 'plain-a')
  const plainB = join(base, 'plain-b')
  try {
    await mkdir(gitRoot)
    await mkdir(plainA)
    await mkdir(plainB)
    execFileSync('git', ['init', '--quiet'], { cwd: gitRoot })
    await writeFile(join(plainA, '.gitignore'), '*.secret\n')
    await writeFile(join(plainA, 'a.secret'), 'x')
    await writeFile(join(plainB, '.gitignore'), '*.secret\n')
    await writeFile(join(plainB, 'b.secret'), 'y')

    let emptyRepoCalls = 0
    const lazyEmptyRepo = async () => {
      emptyRepoCalls++
      return sharedEmptyGitRepo()
    }

    await snapshotGitPaths(gitRoot, lazyEmptyRepo, [gitRoot])
    expect(emptyRepoCalls).toBe(0)

    const [snapA, snapB] = await Promise.all([
      snapshotGitPaths(plainA, lazyEmptyRepo, [plainA]),
      snapshotGitPaths(plainB, lazyEmptyRepo, [plainB]),
    ])
    expect(emptyRepoCalls).toBe(2)
    expect(snapA.hidden).toContain(join(plainA, 'a.secret'))
    expect(snapB.hidden).toContain(join(plainB, 'b.secret'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
