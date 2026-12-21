import { analyzeShellCommand, analyzeShellPathCandidates, foldPaths, isPathAllowed, isPathForbidden, isShellCommandAutoApproved, isToolAutoApproved } from '@cv/convex/lib/tool/approval'
import { describe, expect, test } from 'bun:test'

describe('unsafe constructs', () => {
  test('command substitution is never auto-approved', () => {
    expect(isShellCommandAutoApproved('echo $(rm -rf /)', [])).toBe(false)
    expect(isShellCommandAutoApproved('echo `date`', [])).toBe(false)
    expect(isShellCommandAutoApproved('echo "$(date)"', [])).toBe(false)
    expect(isShellCommandAutoApproved('cat <(ls)', [])).toBe(false)
  })

  test('subshells are never auto-approved', () => {
    expect(isShellCommandAutoApproved('(cd /tmp && ls)', [])).toBe(false)
  })

  test('output redirection requires approval except /dev/null and fd dups', () => {
    expect(isShellCommandAutoApproved('ls > out.txt', [])).toBe(false)
    expect(isShellCommandAutoApproved('ls >> out.txt', [])).toBe(false)
    expect(isShellCommandAutoApproved('ls > /dev/null', [])).toBe(true)
    expect(isShellCommandAutoApproved('ls 2> /dev/null', [])).toBe(true)
    expect(isShellCommandAutoApproved('ls 2>&1', [])).toBe(true)
    expect(isShellCommandAutoApproved('ls &> out.txt', [])).toBe(false)
  })

  test('redirect-blocked commands still report rememberable patterns', () => {
    const analysis = analyzeShellCommand('git checkout x > log.txt', [])
    expect(analysis.unsafe).toBe(true)
    expect(analysis.unapproved).toEqual(['git checkout'])
  })

  test('substitution-blocked segments yield no rememberable pattern', () => {
    const analysis = analyzeShellCommand('echo $(whoami)', [])
    expect(analysis.unsafe).toBe(true)
    expect(analysis.unapproved).toEqual([])
  })

  test('empty commands are not auto-approved', () => {
    expect(isShellCommandAutoApproved('', [])).toBe(false)
    expect(isShellCommandAutoApproved('   ', [])).toBe(false)
  })
})

describe('wrappers and prefixes', () => {
  test('wrapped commands require a matching wrapper prefix', () => {
    expect(isShellCommandAutoApproved('sudo rm -rf /', ['rm'])).toBe(false)
    expect(isShellCommandAutoApproved('xargs rm', ['rm'])).toBe(false)
    expect(isShellCommandAutoApproved('sudo rm -rf /', ['sudo'])).toBe(true)
    expect(isShellCommandAutoApproved('xargs rm', ['xargs'])).toBe(true)
    expect(analyzeShellCommand('timeout 5 rm x', []).patterns).toEqual([
      'timeout rm',
    ])
    expect(analyzeShellCommand('sudo git push', []).patterns).toEqual([
      'sudo git push',
    ])
  })

  test('env assignments are skipped', () => {
    expect(isShellCommandAutoApproved('NODE_ENV=test ls', [])).toBe(true)
    expect(analyzeShellCommand('env FOO=1 git status', []).patterns).toEqual([
      'env git status',
    ])
  })

  test('quoted interpreter payloads approve the executable', () => {
    const { patterns } = analyzeShellCommand("sh -c 'rm -rf /'", [])
    expect(patterns).toEqual(['sh'])
    expect(isShellCommandAutoApproved("sh -c 'rm -rf /'", ['sh'])).toBe(true)
    expect(
      analyzeShellCommand('node -e "console.log(1)"', []).patterns,
    ).toEqual(['node'])
    expect(analyzeShellCommand("python -c 'print(1)'", []).patterns).toEqual([
      'python',
    ])
    expect(
      analyzeShellCommand("bash -O extglob -c 'echo first'", []).patterns,
    ).toEqual(['bash'])
    expect(
      analyzeShellCommand(
        'bun -e "import { value } from \'./module\'\nconsole.log(value)"',
        [],
      ).patterns,
    ).toEqual(['bun'])
    expect(isShellCommandAutoApproved('bun -e "console.log(1)"', ['bun'])).toBe(
      true,
    )
    expect(
      analyzeShellCommand('bun --eval="console.log(1)"', []).patterns,
    ).toEqual(['bun'])
  })

  test('unquoted scripts and non-interpreter subcommands stay precise', () => {
    expect(analyzeShellCommand('node script.js', []).patterns).toEqual([
      'node script.js',
    ])
    expect(analyzeShellCommand('python script.py', []).patterns).toEqual([
      'python script.py',
    ])
    expect(analyzeShellCommand('git "checkout" main', []).patterns).toEqual([
      'git checkout',
    ])
    expect(analyzeShellCommand('bun test "focused test"', []).patterns).toEqual(
      ['bun test'],
    )
    expect(
      analyzeShellCommand('bun --cwd src test widget.test.ts', []).patterns,
    ).toEqual(['bun test'])
    expect(
      isShellCommandAutoApproved('bun --cwd src test widget.test.ts', [
        'bun test',
      ]),
    ).toBe(true)
    expect(
      isShellCommandAutoApproved('bun --cwd src format widget.ts', [
        'bun test',
      ]),
    ).toBe(false)
    expect(isShellCommandAutoApproved('bun --preload setup.ts pm ls', [])).toBe(
      false,
    )
    expect(analyzeShellCommand('bun run "build"', []).patterns).toEqual([
      'bun run build',
    ])
  })
})

function pathOperands(command: string) {
  return analyzeShellPathCandidates(command).candidates
}

describe('shell path operands', () => {
  test('treats Bun eval source as opaque data', () => {
    expect(
      analyzeShellPathCandidates(
        'bun -e "import { value } from \'./module\'\nconsole.log(value)"',
      ),
    ).toEqual({ candidates: [], complete: true })
  })

  test('collects path operands without executable names', () => {
    expect(pathOperands('cat .env && ls dist')).toEqual([
      '.env',
      'dist',
    ])
  })

  test('includes --flag=value and env assignment values, skips bare flags', () => {
    expect(pathOperands('grep -rn --file=.env.local foo')).toEqual([
      '.env.local',
      'foo',
    ])
    expect(pathOperands('DOTENV_PATH=.env ls -la')).toEqual(['.env'])
  })

  test('keeps glob tokens for sidecar expansion', () => {
    expect(pathOperands('cat .env*')).toEqual(['.env*'])
  })

  test('skips redirect leftovers and dedupes', () => {
    expect(pathOperands('wc -l < notes.txt')).toEqual(['notes.txt'])
    expect(pathOperands('ls a; ls a')).toEqual(['a'])
  })

  test('skips match-pattern flag arguments', () => {
    expect(
      pathOperands("find src -name '*.ts' -not -path '*/dist/*'"),
    ).toEqual(['src'])
    expect(pathOperands('grep --exclude-dir=.git foo src')).toEqual([
      'src',
    ])
  })

  test('classifies the reported sed and grep chain precisely', () => {
    const command = 'cd /home/user/projects/example && '
      + "sed -n '120,152p' packages/convex/src/model/session/workspaceActions.ts && "
      + 'grep -n "postWorkspaceSidecar\\|requireAdminWorkspaceAction" -A 20 '
      + 'packages/convex/src/model/session/workspaceActions.ts | '
      + "sed -n '/function postWorkspaceSidecar/,/^}/p;"
      + "/function requireAdminWorkspaceAction/,/^}/p'"

    expect(analyzeShellPathCandidates(command)).toEqual({
      candidates: [
        '/home/user/projects/example',
        'packages/convex/src/model/session/workspaceActions.ts',
      ],
      complete: true,
    })
  })

  test('distinguishes expressions, option values, and quoted paths', () => {
    expect(
      pathOperands("sed -n -e '/error/p' 'logs/app output.log'"),
    ).toEqual(['logs/app output.log'])
    expect(
      pathOperands("grep -e '/tmp/value' -A 20 'src/input file.ts'"),
    ).toEqual(['src/input file.ts'])
    expect(pathOperands("grep --include '*.ts' needle src")).toEqual([
      'src',
    ])
    expect(
      pathOperands("rg -g '*.ts' 'needle/value' packages tests"),
    ).toEqual(['packages', 'tests'])
    expect(pathOperands('cat "/tmp/private file"')).toEqual([
      '/tmp/private file',
    ])
  })

  test('fails closed for ambiguous path semantics', () => {
    expect(analyzeShellPathCandidates('custom-tool "some data"')).toEqual({
      candidates: ['some data'],
      complete: false,
    })
    expect(analyzeShellPathCandidates("sed 'w /tmp/output' input.txt")).toEqual(
      {
        candidates: ['input.txt'],
        complete: false,
      },
    )
  })
})

describe('isToolAutoApproved', () => {
  test('shell uses the analyzer even without session approvals', () => {
    expect(isToolAutoApproved('shell', { cmd: 'ls' }, undefined)).toBe(true)
    expect(isToolAutoApproved('shell', { cmd: 'rm x' }, undefined)).toBe(
      false,
    )
    expect(
      isToolAutoApproved('shell', { cmd: 'rm x' }, { shell: ['rm'] }),
    ).toBe(true)
  })

  test('other tools match by name', () => {
    expect(isToolAutoApproved('lookup', undefined, undefined)).toBe(false)
    expect(
      isToolAutoApproved('lookup', undefined, { tools: ['lookup'] }),
    ).toBe(true)
    expect(
      isToolAutoApproved('lookup', undefined, { tools: ['update'] }),
    ).toBe(false)
  })
})

describe('isPathAllowed', () => {
  test('matches exact grants', () => {
    expect(isPathAllowed('build', ['build'])).toBe(true)
    expect(isPathAllowed('dist', ['build'])).toBe(false)
    expect(isPathAllowed('build', [])).toBe(false)
  })

  test('a directory grant covers nested paths', () => {
    expect(isPathAllowed('build/binaries', ['build'])).toBe(true)
    expect(isPathAllowed('build/binaries/app', ['build'])).toBe(true)
    expect(isPathAllowed('/tmp/cache/x', ['/tmp/cache'])).toBe(true)
    expect(isPathAllowed('$HOME/.ssh/id_rsa', ['$HOME/.ssh'])).toBe(true)
  })

  test('a nested grant does not cover its parent or siblings', () => {
    expect(isPathAllowed('build', ['build/binaries'])).toBe(false)
    expect(isPathAllowed('build/logs', ['build/binaries'])).toBe(false)
  })

  test('prefixes only match at path boundaries', () => {
    expect(isPathAllowed('build-cache', ['build'])).toBe(false)
    expect(isPathAllowed('/tmp/cached', ['/tmp/cache'])).toBe(false)
  })
})

describe('foldCoveredPaths', () => {
  test('drops paths a broader entry already covers', () => {
    expect(foldPaths(['/home/x/.repos', '/home/x/.repos/project'])).toEqual([
      '/home/x/.repos',
    ])
    expect(foldPaths(['/home/x/.repos/project', '/home/x/.repos'])).toEqual([
      '/home/x/.repos',
    ])
  })

  test('keeps siblings and boundary near-misses', () => {
    expect(foldPaths(['build', 'build-cache', 'dist'])).toEqual([
      'build',
      'build-cache',
      'dist',
    ])
  })

  test('collapses duplicates', () => {
    expect(foldPaths(['/tmp/a.c', '/tmp/a.c'])).toEqual(['/tmp/a.c'])
  })

  test('keeps the outermost entry of a deep chain', () => {
    expect(foldPaths(['/a/b/c', '/a', '/a/b'])).toEqual(['/a'])
  })
})

describe('forbidden .git access', () => {
  test('flags any path with a .git segment', () => {
    expect(isPathForbidden('.git')).toBe(true)
    expect(isPathForbidden('.git/config')).toBe(true)
    expect(isPathForbidden('repo/.git/HEAD')).toBe(true)
    expect(isPathForbidden('./.git')).toBe(true)
    expect(isPathForbidden('repo\\.git\\HEAD')).toBe(true)
  })

  test('leaves lookalikes untouched', () => {
    expect(isPathForbidden('.gitignore')).toBe(false)
    expect(isPathForbidden('.github/workflows/ci.yml')).toBe(false)
    expect(isPathForbidden('src/git/client.ts')).toBe(false)
    expect(isPathForbidden('digit.txt')).toBe(false)
  })

  test.each([
    'cat .git/config',
    'rm -rf .git',
    'ls && cat repo/.git/HEAD',
    'grep --file=.git/config x',
    "sed -n '1p' .git/config",
    'find .git -type f',
  ])('recognizes explicit Git metadata operands in %s', command => {
    expect(pathOperands(command).some(isPathForbidden)).toBe(true)
  })

  test.each([
    'cat .gitignore',
    'ls .github',
    'git status',
    "find . -maxdepth 2 -type d -not -path '*/node_modules/*' -not -path '*/.git/*'",
    'grep -rn --exclude-dir=.git foo .',
    "rg -g '!.git/' pattern",
    "grep -e '.git/' src/x.ts",
    "sed -n '/.git/p' app.log",
    "grep '/.git/' src/app.ts",
  ])('ignores lookalikes and exclusion patterns in %s', command => {
    expect(pathOperands(command).some(isPathForbidden)).toBe(false)
  })
})
