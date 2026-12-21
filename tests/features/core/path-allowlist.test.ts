import { MAX_APPROVAL_PATH_BYTES } from '@cv/core/limits'
import { utf8ByteLength, utf8ByteLengthFallback } from '@cv/core/utils/size'
import { approvalPathsBytes, capApprovalPaths, foldPaths } from '@cv/core/workspace/path-policy'
import { canonicalPath, resolveToolPath } from '@cv/sidecar/mcp/workspace/access'
import { checkPaths } from '@cv/sidecar/mcp/workspace/check-paths'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

let base: string
let root: string
let external: string

describe('sidecar path resolution', () => {
  beforeAll(async () => {
    base = await createTempDirectory('path-policy-')
    root = path.join(base, 'workspace')
    external = path.join(base, 'external')
    await mkdir(path.join(root, 'src'), { recursive: true })
    await mkdir(path.join(external, 'nested'), { recursive: true })
    await Bun.$`git init -q ${root}`.quiet()
    await writeFile(
      path.join(root, '.gitignore'),
      'ignored/\nalias.txt\nsrc/local-alias\n',
    )
    await mkdir(path.join(root, 'ignored'))
    await writeFile(path.join(root, 'ignored', 'file.txt'), 'fixture')
    await writeFile(path.join(root, 'src', 'file.txt'), 'fixture')
    await writeFile(path.join(external, 'file.txt'), 'outside')
    await symlink(external, path.join(root, 'src', 'escape'))
    await symlink(path.join(root, '.git'), path.join(root, 'git-alias'))
    await symlink('.', path.join(root, 'src', 'local-alias'))
    await symlink('ignored', path.join(root, 'ignored-target'))
    await symlink(
      path.join(root, 'src', 'file.txt'),
      path.join(root, 'alias.txt'),
    )
    await symlink(
      path.join(external, 'nested'),
      path.join(root, 'nested-alias'),
    )
    await symlink(path.join(external, 'missing'), path.join(root, 'dangling'))
  })
  afterAll(async () => {
    await rm(base, { recursive: true, force: true })
  })

  test('checks workspace roots without submitting empty Git pathspecs', async () => {
    for (const input of ['.', root, './src/..', `${root}/src/..`]) {
      const result = await checkPaths(root, { paths: [input, 'src/file.txt'] })
      expect(result.complete).toBe(true)
      expect(result.uncovered).toEqual([])
    }
    const result = await checkPaths(external, { paths: ['.', 'file.txt'] })
    expect(result.complete).toBe(true)
    expect(result.uncovered).toEqual([])
  })

  test('ignored files remain accessible alongside the workspace root', async () => {
    const result = await checkPaths(root, {
      paths: ['.', 'alias.txt', 'ignored/file.txt'],
    })
    expect(result.complete).toBe(true)
    expect(result.uncovered).toEqual([])
    expect(result.resolved.map(item => item.path)).toEqual([
      '.', 'src/file.txt', 'ignored/file.txt',
    ])
  })

  test('checks every source root alongside paths relative to a nested cwd', async () => {
    const result = await checkPaths(
      path.join(root, 'src'),
      {
        paths: [root, external, 'file.txt'],
      },
      [root, external],
    )
    expect(result.complete).toBe(true)
    expect(result.uncovered).toEqual([])
  })

  test('relative and absolute grants agree, including new files', async () => {
    for (const grant of ['src/', path.join(root, 'src')]) {
      const result = await checkPaths(root, {
        paths: ['./src/file.txt', path.join(root, 'src', 'new', 'file')],
        allowedPaths: [grant],
        literal: true,
      })
      expect(result.complete).toBe(true)
      expect(result.resolved.every((item) => item.allowed)).toBe(true)
    }
    const other = await checkPaths(external, {
      paths: ['src/new'],
      allowedPaths: ['src'],
      literal: true,
    })
    expect(other.resolved[0]?.absolutePath).toBe(path.join(external, 'src/new'))
    expect(other.resolved[0]?.allowed).toBe(true)
  })

  test('parent-relative grants match sibling files and new descendants', async () => {
    for (const grant of ['../external', external]) {
      const result = await checkPaths(root, {
        paths: [
          '../external/file.txt',
          '../external/new/file',
          '../external-cache/file',
        ],
        allowedPaths: [grant],
        literal: true,
      })
      expect(result.complete).toBe(true)
      expect(result.resolved.map((item) => item.allowed)).toEqual([
        true,
        true,
        false,
      ])
      const target = await resolveToolPath(root, '../external/new/file', [
        grant,
      ])
      expect(target.relativePath).toBe(path.join(external, 'new/file'))
      expect(target.external).toBe(true)
    }
  })

  test('parent-relative grants follow workspace rebinds while absolute grants stay fixed', async () => {
    const rebound = path.join(base, 'rebound', 'workspace')
    await mkdir(rebound, { recursive: true })
    const sibling = path.join(base, 'rebound', 'external', 'new')
    expect(
      (await resolveToolPath(root, '../external/new', ['../external']))
        .relativePath,
    ).toBe(path.join(external, 'new'))
    expect(
      (await resolveToolPath(rebound, '../external/new', ['../external']))
        .relativePath,
    ).toBe(sibling)
    await expect(resolveToolPath(rebound, sibling, [external])).rejects.toThrow(
      'escapes',
    )
    expect(
      (await resolveToolPath(rebound, path.join(external, 'new'), [external]))
        .relativePath,
    ).toBe(path.join(external, 'new'))
  })

  test('parent-relative grants preserve symlink and explicit .git boundaries', async () => {
    await symlink(root, path.join(external, 'escape'))
    const result = await checkPaths(root, {
      paths: ['../external/escape/src/file.txt', '../external/.git/config'],
      allowedPaths: ['../external'],
      literal: true,
    })
    expect(result.resolved.map((item) => item.allowed)).toEqual([false, false])
    const explicit = await checkPaths(root, {
      paths: ['../external/.git/config'],
      allowedPaths: ['../external', '../external/.git'],
      literal: true,
    })
    expect(explicit.resolved[0]?.allowed).toBe(true)
  })

  test('requires external grants and prevents symlink escapes', async () => {
    await expect(
      resolveToolPath(root, 'src/escape/file.txt', ['src']),
    ).rejects.toThrow('escapes')
    await expect(
      resolveToolPath(root, path.join(external, 'new'), ['.']),
    ).rejects.toThrow('escapes')
    const allowed = await resolveToolPath(root, 'src/escape/file.txt', [
      external,
    ])
    expect(allowed.relativePath).toBe(path.join(external, 'file.txt'))
    expect(allowed.external).toBe(true)
    const result = await checkPaths(root, {
      paths: ['src/escape/file.txt'],
      allowedPaths: ['src'],
    })
    expect(result.uncovered).toEqual([path.join(external, 'file.txt')])
  })

  test('resolves symlinks before .. and fails closed for dangling links', async () => {
    expect(await canonicalPath(`${root}/nested-alias/../file.txt`)).toBe(
      path.join(external, 'file.txt'),
    )
    expect(await canonicalPath(`${root}/nested-alias/../new/file.txt`)).toBe(
      path.join(external, 'new/file.txt'),
    )
    await expect(canonicalPath(`${root}/dangling/nested/file`)).rejects.toThrow()
    await expect(canonicalPath(`${root}/dangling/../file.txt`)).rejects.toThrow()
    await expect(canonicalPath(`${root}/src/file.txt/child`)).rejects.toThrow()
    const result = await checkPaths(root, {
      paths: ['dangling'],
      allowedPaths: ['.'],
      literal: true,
    })
    expect(result.complete).toBe(false)
    expect(result.uncovered).toEqual(['dangling'])
  })

  test('protects .git through aliases and broad grants', async () => {
    for (const grant of ['.', root, 'git-alias']) {
      const result = await checkPaths(root, {
        paths: ['git-alias/config'],
        allowedPaths: [grant],
        literal: true,
      })
      expect(result.resolved[0]?.allowed).toBe(false)
      expect(result.resolved[0]?.forbidden).toBe(true)
    }
    const result = await checkPaths(root, {
      paths: ['.git/config', 'git-alias/config'],
      allowedPaths: ['.git'],
    })
    expect(result.complete).toBe(true)
    expect(result.uncovered).toEqual([])
  })

  test('resolves ignored symlinks and targets relative to a nested cwd', async () => {
    const result = await checkPaths(
      path.join(root, 'src'),
      { paths: ['local-alias/file.txt', '../ignored-target/file.txt'] },
      [root],
    )
    expect(result.complete).toBe(true)
    expect(result.uncovered).toEqual([])
    expect(result.resolved.map(item => item.path)).toEqual([
      'file.txt',
      path.join(root, 'ignored/file.txt'),
    ])
  })

  test('sensitive targets stay reviewable through ignored aliases and parent grants', async () => {
    const key = path.join(root, 'ignored/fixture.key')
    await writeFile(key, 'synthetic')
    await symlink(key, path.join(root, 'ignored/alias'))
    const result = await checkPaths(root, {
      paths: ['ignored/alias', 'ignored/*.key'],
      allowedPaths: ['ignored'],
    })
    expect(result.complete).toBe(true)
    expect(result.resolved).toMatchObject([
      { absolutePath: key, sensitive: true },
      { absolutePath: key, sensitive: true },
    ])
    expect(result.uncovered).toEqual(['ignored/fixture.key'])
  })

  test('validates ignored globs against grants and rejects dynamic operands', async () => {
    const literal = await checkPaths(root, {
      paths: ['ignored/file.txt'],
      allowedPaths: [path.join(root, 'ignored')],
    })
    const result = await checkPaths(root, {
      paths: ['ignored/*.txt'],
      allowedPaths: [path.join(root, 'ignored')],
    })
    expect(result.complete).toBe(true)
    expect(result.resolved).toMatchObject([
      { path: 'ignored/file.txt', allowed: true },
    ])
    expect(result.uncovered).toEqual([])
    expect(result.uncovered).toEqual(literal.uncovered)
    expect(result.resolved[0]).toMatchObject({
      absolutePath: literal.resolved[0]!.absolutePath,
      allowed: literal.resolved[0]!.allowed,
      outside: literal.resolved[0]!.outside,
    })
    const dynamic = await checkPaths(root, {
      paths: ['$DYNAMIC/file', '${UNKNOWN}/file'],
      allowedPaths: ['/'],
    })
    expect(dynamic.complete).toBe(false)
    expect(dynamic.uncovered).toHaveLength(2)
  })

  test('grant patterns stay literal and glob overflow is incomplete', async () => {
    const result = await checkPaths(root, {
      paths: [path.join(external, 'file.txt')],
      allowedPaths: [path.join(external, '*')],
    })
    expect(result.uncovered).toEqual([path.join(external, 'file.txt')])
    await mkdir(path.join(root, 'many'))
    await Promise.all(
      Array.from({ length: 257 },
        (_, i) => writeFile(path.join(root, 'many', `${i}.txt`), '')),
    )
    expect(
      (await checkPaths(root, { paths: ['many/*'], allowedPaths: ['.'] }))
        .complete,
    ).toBe(false)
  })
})

describe('core UTF-8 sizing and approval path budgeting', () => {
  test('utf8ByteLength matches TextEncoder across ASCII, multibyte, and surrogates', () => {
    const encoder = new TextEncoder()
    const samples = [
      '',
      'plain ascii 123',
      'café naïve résumé',
      '日本語と한글',
      '🚀🎉👨‍👩‍👧‍👦',
      '\uD800', // lone high surrogate
      '\uDC00', // lone low surrogate
      '\uD800\uD800\uDC00', // lone high followed by valid pair
      'a"b\\c\n\t\u007f\u0080\u07ff\u0800\uffff',
    ]
    for (const sample of samples) {
      const expected = encoder.encode(sample).byteLength
      expect(utf8ByteLength(sample)).toBe(expected)
      expect(utf8ByteLengthFallback(sample)).toBe(expected)
    }
  })

  test('capApprovalPaths tracks exact JSON UTF-8 budget and foldPaths preserves .git grants', () => {
    const first = '/tmp/"quoted"/café'
    const firstBytes = approvalPathsBytes([first])
    const remainingForItem = MAX_APPROVAL_PATH_BYTES - firstBytes - 3 // comma + two quotes
    const exactFit = 'a'.repeat(remainingForItem)
    const tooLarge = 'a'.repeat(remainingForItem + 1)

    const capped = capApprovalPaths([first, first, tooLarge, exactFit, 'ignored'])
    expect(capped).toEqual([first, exactFit])
    expect(approvalPathsBytes(capped)).toBe(MAX_APPROVAL_PATH_BYTES)

    expect(
      foldPaths([
        '/repo/sub',
        '/repo',
        '/repo/.git/hooks',
        '/repo/.git',
        '/repo/.git/nested/.git',
      ]),
    ).toEqual(['/repo', '/repo/.git', '/repo/.git/nested/.git'])
  })
})
