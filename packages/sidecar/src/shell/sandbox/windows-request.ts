import { WindowsSandboxError } from '@anthropic-ai/sandbox-runtime'
import { buildShellCommandLine, joinWindowsCommandLine } from '@anthropic-ai/sandbox-runtime/dist/sandbox/mxc-sandbox-utils.js'
import type { ContainerRequest } from '@microsoft/mxc-sdk/v1'
import { copyFile, link, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join, parse, resolve } from 'node:path'

import { isOutside } from '../../mcp/workspace/access'
import type { PreparedShell } from '../launch'
import { shellInvocation } from '../system-shell'
import { windowsTerminal } from './windows-terminal'
import { mountedVolumes } from './windows-volumes'

export function windowsWorker() {
  return resolve(
    process.cwd(),
    process.env.CHAT_DATA_DIR || '.data',
    'build/sidecar/windows-preview.js',
  )
}

type WindowsLaunch = {
  roots: string[]
  hidden: string[]
  readonly: string[]
  exceptions: string[]
  writable: string[]
  cwd: string
  command: string
  shell?: string
  argv?: string[]
  interactive?: boolean
  allowNetwork: boolean
  env: NodeJS.ProcessEnv
  runtime: string
  temporary: string
}

/** A narrower read-only rule must not reopen a hidden subtree. */
function readable(path: string, hidden: string[], exceptions: string[]) {
  return hidden.every((deny) => {
    if (isOutside(deny, path)) return true
    return exceptions.some(
      (root) => root !== deny && !isOutside(deny, root) && !isOutside(root, path),
    )
  })
}

/** Keep Node startup within the job's read-only runtime directory. */
async function stageWindowsRuntime(runtime: string, temporary: string) {
  const bin = join(temporary, 'bin')
  await mkdir(bin)
  const node = join(bin, 'node.exe')
  await link(runtime, node).catch(() => copyFile(runtime, node))
  // Use OpenSSL defaults without reading a host-wide configuration file.
  const opensslConfig = join(bin, 'openssl.cnf')
  await writeFile(opensslConfig, '', { flag: 'wx' })
  return { bin, opensslConfig }
}

// PowerShell 7.6.2+ starts without drive-root read access, but its FileSystem
// provider still fails to normalize denied ancestor segments during startup and
// falls back to C:\ with $PWD unset. Seed the provider drive directly from the
// process working directory without interpolating host paths into script text.
const POWERSHELL_LOCATION_PRELUDE =
  'if (($null -eq $PWD -or $PWD.Path -ne [Environment]::CurrentDirectory) '
  + "-and [Environment]::CurrentDirectory -like '[A-Za-z]:\\*') { "
  + '$ExecutionContext.SessionState.Drive.Get('
  + '[Environment]::CurrentDirectory.Substring(0, 1)).CurrentLocation = '
  + "[Environment]::CurrentDirectory.Substring(3).TrimEnd('\\'); "
  + '$PWD = $ExecutionContext.SessionState.Path.CurrentLocation }'

/** Prepend provider-location initialization for sandboxed PowerShell jobs. */
function withPowerShellLocation(command: string) {
  return `${POWERSHELL_LOCATION_PRELUDE}\n${command}`
}

/** Compile a per-command BaseContainer request with explicit filesystem grants. */
export async function windowsRequest(
  input: WindowsLaunch,
): Promise<PreparedShell> {
  const shell = input.argv
    ? undefined
    : shellInvocation(input.command, input.shell)
  const executable = await realpath(shell?.file ?? input.argv![0])
  const name = basename(executable).toLowerCase()
  const { drives, denied } = await mountedVolumes()
  const required = [
    input.cwd,
    input.runtime,
    executable,
    ...input.roots,
    ...input.readonly,
    ...input.writable,
    ...input.hidden,
  ]
  const volumes = new Set(drives.map(drive => drive.toUpperCase()))

  const unsupported = required.map(path => parse(path).root.toUpperCase())
    .find(root => !volumes.has(root))
  if (unsupported) {
    throw new WindowsSandboxError('backend_unsupported',
      'MXC requires a mounted NTFS volume for this workspace and its sandbox files. Unsupported volume: '
        + unsupported)
  }

  const system = input.env.SystemRoot
  if (!system) throw new Error('Missing Windows system directory')
  const components = ['System32', 'SysWOW64', 'WinSxS', 'Globalization/ICU']
  const systemReads = await Promise.all(components.map(async (directory) => {
    const path = join(system, directory)
    if (await stat(path).then((info) => info.isDirectory(), () => false)) {
      return path
    }
  }))
  const reads = [
    ...input.readonly,
    ...systemReads.filter((path) => path !== undefined),
  ]

  if (shell) {
    if (!['cmd.exe', 'powershell.exe', 'pwsh.exe'].includes(name)) {
      throw new Error('Unsupported Windows sandbox shell')
    }
    const shellHome = dirname(executable)
    if (
      input.roots.some(
        (root) => !isOutside(root, shellHome) || !isOutside(shellHome, root),
      )
    ) {
      throw new Error('The Windows shell installation overlaps the workspace')
    }
    reads.push(shellHome)
  }

  const isPowerShell = shell && (name === 'pwsh.exe' || name === 'powershell.exe')
  const shellArgs = isPowerShell
    ? shellInvocation(withPowerShellLocation(input.command), executable).args
    : shell?.args

  const command = shell && name === 'cmd.exe'
    ? buildShellCommandLine(
      { exe: executable, args: shell.args.slice(0, -1) },
      input.command,
    )
    : joinWindowsCommandLine([
      executable,
      ...(shellArgs ?? input.argv!.slice(1)),
    ])
  const { bin, opensslConfig } = await stageWindowsRuntime(
    input.runtime,
    input.temporary,
  )
  const exceptions = [...input.exceptions, bin]
  const request: ContainerRequest = {
    command,
    workingDirectory: input.cwd,
    containment: { type: 'processcontainer' },
    filesystem: {
      readonlyPaths: [...new Set([...reads, bin])].filter(
        (path) =>
          !input.writable.includes(path)
          && readable(path, input.hidden, exceptions),
      ),
      readwritePaths: input.writable,
      deniedPaths: [...denied, ...input.hidden],
    },
    network: {
      egress: { default: input.allowNetwork ? 'allow' : 'deny' },
      ingress: {
        default: 'deny',
        hostLoopback: 'deny',
      },
    },
    environment: {
      ...input.env,
      PATH: [bin, input.env.PATH].filter(Boolean).join(delimiter),
      OPENSSL_CONF: opensslConfig,
      // Node otherwise tries to stat the denied drive root during module resolution.
      NODE_OPTIONS: '--preserve-symlinks-main --preserve-symlinks',
    },
    inheritDefaultEnvironment: false,
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  }

  const { probe } = await import('@microsoft/mxc-sdk/v1')
  const facts = probe(request)
  if (
    facts.error
    || facts.tier !== 'base-container'
    || facts.needsDaclAugmentation
    || !facts.probes.baseContainerSupportsDenyPaths
  ) {
    throw new WindowsSandboxError('backend_unsupported',
      'Windows BaseContainer cannot enforce this workspace policy. Request the command again for approval.')
  }

  const policy = join(input.temporary, 'policy.json')
  await writeFile(policy, JSON.stringify(request), { flag: 'wx', mode: 0o600 })
  const worker = windowsWorker()

  return {
    file: input.runtime,
    args: [worker, policy],
    terminal: (columns, rows) => windowsTerminal(request, columns, rows),
    // MXC 1.0.1 runs ProcessContainer PTYs through wxc-exec.exe under ConPTY,
    // which prints a false pwsh <7.7 error on any non-zero exit. Default
    // non-interactive jobs to MXC's native pipe transport.
    ...(!input.interactive && { preferPipe: true as const }),
    cwd: dirname(worker),
    env: {
      SystemRoot: process.env.SystemRoot,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: dirname(input.runtime),
    },
  }
}
