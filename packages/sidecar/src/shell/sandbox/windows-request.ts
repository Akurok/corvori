import { WindowsSandboxError } from '@anthropic-ai/sandbox-runtime'
import { buildShellCommandLine, joinWindowsCommandLine } from '@anthropic-ai/sandbox-runtime/dist/sandbox/mxc-sandbox-utils.js'
import type { ContainerRequest } from '@microsoft/mxc-sdk/v1'
import { copyFile, link, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join, parse, resolve } from 'node:path'

import { isOutside } from '../../mcp/workspace/access'
import type { PreparedShell } from '../launch'
import { shellInvocation, shellPath } from '../system-shell'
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
  env: NodeJS.ProcessEnv
  runtime: string
  temporary: string
}

/** A narrower read-only rule must not reopen a hidden subtree. */
function readable(path: string, hidden: string[], exceptions: string[]) {
  return hidden.every((deny) => {
    if (isOutside(deny, path)) return true
    return exceptions.some(
      (root) =>
        root !== deny && !isOutside(deny, root) && !isOutside(root, path),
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

function windowsCommand(
  input: WindowsLaunch,
  executable: string,
  name: string,
  shell?: string,
) {
  if (!shell) return joinWindowsCommandLine([executable, ...input.argv!.slice(1)])
  if (name === 'cmd.exe') {
    const { args } = shellInvocation(input.command, shell)
    return buildShellCommandLine(
      { exe: executable, args: args.slice(0, -1) },
      input.command,
    )
  }

  // PowerShell can start at the denied drive root even with a process cwd.
  const cwd = input.cwd.replaceAll("'", "''")
  const script = `Set-Location -LiteralPath '${cwd}' -ErrorAction Stop\n`
    + input.command
  const { args } = shellInvocation(script, shell)
  return joinWindowsCommandLine([executable, ...args])
}

/** Compile a per-command BaseContainer request with explicit filesystem grants. */
export async function windowsRequest(
  input: WindowsLaunch,
): Promise<PreparedShell> {
  const shell = input.argv ? undefined : shellPath(input.shell)
  const executable = await realpath(shell ?? input.argv![0])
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
  const components = [
    'System32',
    'SysWOW64',
    'WinSxS',
    'WinSxS/Manifests',
    'WinSxS/Policies',
    'Globalization/ICU',
    'Microsoft.NET',
    'Microsoft.NET/assembly/GAC_MSIL',
    'Microsoft.NET/assembly/GAC_64',
    'assembly',
  ]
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

  const command = windowsCommand(input, executable, name, shell)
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
      egress: { default: 'deny' },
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
