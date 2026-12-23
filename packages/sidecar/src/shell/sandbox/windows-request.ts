import { buildShellCommandLine, joinWindowsCommandLine } from '@anthropic-ai/sandbox-runtime/dist/sandbox/mxc-sandbox-utils.js'
import type { ContainerRequest } from '@microsoft/mxc-sdk/v1'
import { realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { previewWorker } from './worker'

import type { PreparedShell } from '../launch'
import { shellInvocation, shellPath } from '../system-shell'
import { windowsTerminal } from './windows-terminal'
import { mountedVolumes } from './windows-volumes'

export function windowsWorker() {
  return previewWorker('windows')
}

type WindowsLaunch = {
  roots: string[]
  privateCwd: boolean
  privatePaths: string[]
  readOnly: string[]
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
  const program = shell?.file ?? shellPath(input.argv![0])
  const executable = await realpath(resolve(input.cwd, program))
  const name = basename(executable).toLowerCase()
  const { drives, denied } = await mountedVolumes()
  const required = [
    input.cwd,
    input.runtime,
    executable,
    ...input.roots,
    ...input.readOnly,
    ...input.writable,
    ...input.privatePaths,
  ]
  const volumes = new Set(drives.map(drive => drive.toUpperCase()))

  const unsupported = required.map(path => parse(path).root.toUpperCase())
    .find(root => !volumes.has(root))
  if (unsupported) {
    throw new Error(
      'MXC requires a mounted NTFS volume for this workspace and its sandbox files. Unsupported volume: '
        + unsupported,
    )
  }

  if (shell && !['cmd.exe', 'powershell.exe', 'pwsh.exe'].includes(name)) {
    throw new Error('Unsupported Windows sandbox shell')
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
  const environment = Object.fromEntries(
    Object.entries(input.env).filter(([, value]) => value !== undefined),
  )
  if (input.privateCwd) {
    // MXC denies lstat on private ancestors when Node resolves scripts and imports.
    environment.NODE_OPTIONS = '--preserve-symlinks-main --preserve-symlinks'
  }

  const request: ContainerRequest = {
    command,
    workingDirectory: input.cwd,
    containment: { type: 'processcontainer' },
    filesystem: {
      readonlyPaths: [...new Set([...drives, ...input.readOnly, ...input.exceptions])]
        .filter((path) => !input.writable.includes(path)),
      readwritePaths: input.writable,
      deniedPaths: [...denied, ...input.privatePaths],
    },
    network: {
      egress: { default: input.allowNetwork ? 'allow' : 'deny' },
      ingress: {
        default: 'deny',
        hostLoopback: 'deny',
      },
    },
    environment,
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
    throw new Error(
      'Windows BaseContainer could not enforce this workspace policy.',
    )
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
