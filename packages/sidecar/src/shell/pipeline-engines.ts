import type { PipelineEngine } from '@cv/core/shell/job-protocol'
import { shellBasename } from '@cv/core/shell/name'
import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'

import { isOutside } from '../mcp/workspace/access'

const execute = promisify(execFile)

const WINDOWS = process.platform === 'win32'
const VERSION_PATTERN = /^(?:5\.1\.|7\.)/
const SPACE_PATTERN = /\s+/
const VERSION_LINE_PATTERN = /[^\r\n]+/

type InstalledPipelineEngine = PipelineEngine & { executable: string }

export const qualifiedEngines = new WeakSet<PipelineEngine>()

const cached = new Map<
  string,
  { identity: string; probe: Promise<InstalledPipelineEngine | undefined> }
>()

function candidates(name: string) {
  if (WINDOWS) {
    if (name === 'powershell' && process.env.SystemRoot) {
      return [
        join(process.env.SystemRoot,
          'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ]
    }
    if (name === 'pwsh' && process.env.ProgramFiles) {
      return [join(process.env.ProgramFiles, 'PowerShell/7/pwsh.exe')]
    }
    return []
  }
  if (!['dash', 'ksh', 'fish'].includes(name)) return []
  return ['/bin', '/usr/bin', '/opt/homebrew/bin', '/usr/local/bin'].map(dir =>
    join(dir, name)
  )
}

function installedTarget(path: string, target: string) {
  const directories = WINDOWS ? [dirname(path)] : [
    '/bin',
    '/usr/bin',
    '/usr/local/bin',
    '/usr/local/Cellar',
    '/opt/homebrew/bin',
    '/opt/homebrew/Cellar',
  ]
  return directories.some(dir => !isOutside(dir, target))
}

async function probeEngine(
  path: string,
  executable: string,
  name: string,
  identity: string,
): Promise<InstalledPipelineEngine | undefined> {
  const options = {
    timeout: WINDOWS ? 30000 : 5000,
    cwd: dirname(path),
    windowsHide: true,
  }
  let version = identity
  if (WINDOWS) {
    const { stdout } = await execute(executable, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$PSVersionTable.PSVersion.ToString(); Write-Output 2,10 | Sort-Object | Select-Object -Last 1',
    ], options)
    const lines = stdout.trim().split(SPACE_PATTERN)
    if (lines[1] !== '10' || !VERSION_PATTERN.test(lines[0]!)) return
    version = lines[0]!
  } else {
    const args = name === 'fish' ? ['--no-config', '-c'] : ['-c']
    const check = await execute(executable, [...args, "printf 'verified' | /bin/cat"],
      options)
    if (check.stdout !== 'verified') return
    if (name !== 'dash') {
      const flags = name === 'fish'
        ? ['--version']
        : ['-c', 'echo ${.sh.version}']
      const result = await execute(executable, flags, options)
      version = result.stdout.match(VERSION_LINE_PATTERN)?.[0] || identity
    }
  }
  return { name, path, version, executable }
}

/** Resolve installed engines only from system installation directories. */
export async function pipelineEngine(
  shell: string,
  roots: string[] = [],
): Promise<InstalledPipelineEngine | undefined> {
  const name = shellBasename(shell)
  for (const path of candidates(name)) {
    if (
      shell !== name && shell.toLowerCase() !== name + '.exe'
      && relative(shell, path) !== ''
    ) continue

    const target = await realpath(path).catch(() => undefined)

    if (!target || !installedTarget(path, target)) {
      continue
    }
    if (roots.some(root => !isOutside(root, target) || !isOutside(root, path))) {
      return
    }

    const info = await stat(target).catch(() => undefined)
    if (!info?.isFile()) continue

    const identity = [
      target,
      info.dev,
      info.ino,
      info.size,
      info.ctimeMs,
    ].join(':')

    let entry = cached.get(path)
    if (entry?.identity !== identity) {
      entry = {
        identity,
        probe: probeEngine(path, target, name, identity)
          .catch(() => undefined),
      }
      cached.set(path, entry)
    }

    const engine = await entry.probe
    if (engine) return engine
  }
}

export async function installedPipelineEngines() {
  const names = WINDOWS ? ['powershell', 'pwsh'] : ['dash', 'ksh', 'fish']
  const result = await Promise.all(names.map(name => pipelineEngine(name)))
  return result.filter((engine) => engine !== undefined)
}
