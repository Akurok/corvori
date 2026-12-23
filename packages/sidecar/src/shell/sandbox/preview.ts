import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { isOutside } from '../../mcp/workspace/access'
import { userShellEnvironment } from '../environment'
import type { StartShellJobInput } from '../job-protocol'
import { type PreparedShell, shellWord } from '../launch'
import { pipelineEngine } from '../pipeline-engines'
import { shellInvocation, shellPath, withBoundSessionDir } from '../system-shell'
import { writableCaches } from './cache-paths'
import { linuxPreview } from './linux-preview'
import { macosPreview, previewAvailable } from './preview-platform'
import { ensureSystemScratchRoot, privateShellPaths } from './private-paths'
import { sandboxRoots } from './roots'
import { SandboxScopeError } from './scope-error'
import { windowsRequest } from './windows-request'

type FilesystemInput = {
  input: StartShellJobInput
  roots: string[]
  scratch: string
  env: NodeJS.ProcessEnv
  useCaches: boolean
}

async function filesystemPolicy(
  { input, roots, scratch, env, useCaches }: FilesystemInput,
) {
  const cache = input.readOnlyWorkspace || !useCaches ? [] : await writableCaches(env)
  const { roots: main, personal, runtimeReadOnly } = await sandboxRoots(
    [...roots, ...(input.grantedPaths ?? []), ...cache],
    input.environment,
  )
  const privatePaths = await privateShellPaths([...main, ...personal], input.environment)
  const privateCwd = privatePaths.some((path) => !isOutside(path, input.cwd))
  const ownCwd = personal.some((path) => !isOutside(path, input.cwd))
  if (privateCwd && !ownCwd) {
    throw new SandboxScopeError(input.cwd, 'private Corvori storage')
  }

  return {
    roots: main,
    privateCwd,
    privatePaths,
    exceptions: [scratch, ...personal],
    writable: [
      scratch,
      ...(input.readOnlyWorkspace ? [] : [...main, ...personal]),
    ],
    readOnly: runtimeReadOnly,
    privateWrites: privatePaths.filter((path) =>
      main.some((root) => !isOutside(root, path))
    ),
  }
}

export type SandboxPreview = {
  prepared: PreparedShell
  tag?: string
  cleanup: () => Promise<void>
}

/** Run jobs against the live filesystem with native write limits. */
export async function preparePreview(
  input: StartShellJobInput,
  roots: string[],
  options: { argv?: string[]; useCaches?: boolean } = {},
): Promise<SandboxPreview> {
  if (!previewAvailable()) throw new Error('Shell sandbox is unavailable')
  const runtime = await realpath(
    (process.versions.bun && process.env.NODE_BINARY) || process.execPath,
  )
  const temporary = await mkdtemp(join(await ensureSystemScratchRoot(), 'job-'))
  const cleanup = () => rm(temporary, { recursive: true, force: true })

  try {
    const scratch = join(temporary, 'tmp')
    await mkdir(scratch)
    const env = {
      ...userShellEnvironment(input.environment),
      TERM: 'xterm-256color',
      TMPDIR: scratch,
      TEMP: scratch,
      TMP: scratch,
    }
    const permissions = await filesystemPolicy({
      input,
      roots,
      scratch,
      env,
      useCaches: options.useCaches !== false,
    })
    const prepared = await prepareNative(input, permissions, runtime, temporary, env,
      options.argv)
    return { ...prepared, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export type FilesystemPolicy = Awaited<ReturnType<typeof filesystemPolicy>>

async function prepareNative(
  input: StartShellJobInput,
  policy: FilesystemPolicy,
  runtime: string,
  temporary: string,
  env: NodeJS.ProcessEnv,
  argv?: string[],
) {
  const command = input.boundSessionDir
    ? withBoundSessionDir(input.command, input.boundSessionDir)
    : input.command
  const allowNetwork = input.allowSandboxNetworkAccess !== false
  if (process.platform === 'linux' && argv) {
    return { prepared: await linuxPreview(policy, temporary, env, argv, allowNetwork) }
  }
  if (process.platform === 'win32') {
    const prepared = await windowsRequest({
      ...policy,
      runtime,
      env,
      temporary,
      cwd: input.cwd,
      shell: input.shell,
      command,
      argv,
      interactive: !!input.allowInteractiveShells,
      allowNetwork,
    })
    return { prepared }
  }
  return preparePosix(input, policy, runtime, temporary, env, command, allowNetwork)
}

async function preparePosix(
  input: StartShellJobInput,
  policy: FilesystemPolicy,
  runtime: string,
  temporary: string,
  env: NodeJS.ProcessEnv,
  command: string,
  allowNetwork: boolean,
) {
  const engine = await pipelineEngine(input.shell || '/bin/bash', policy.writable)
  const shell = engine ? '/bin/sh' : shellPath(input.shell)
  if (
    !['/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/sh', '/usr/bin/bash', '/usr/bin/zsh']
      .includes(shell)
  ) {
    throw new Error('The sandbox requires a supported system shell')
  }
  const invocation = engine && shellInvocation(command, engine.path)
  if (process.platform === 'linux') {
    const argv = invocation && engine
      ? [engine.executable, ...invocation.args]
      : [shell, '-c', command]
    return { prepared: await linuxPreview(policy, temporary, env, argv, allowNetwork) }
  }
  const commandId = randomUUID()
  const prepared = await macosPreview({
    command: 'export TMPDIR=' + shellWord(env.TMPDIR!) + '\n' + (invocation
      ? 'exec ' + [engine.executable, ...invocation.args].map(shellWord).join(' ')
      : command),
    commandId,
    binShell: shell,
    allowGitConfig: true,
    needsNetworkRestriction: !allowNetwork,
    privateWrites: policy.privateWrites,
    writeExceptions: policy.writable,
    readConfig: {
      denyOnly: [],
      literalDenyOnly: policy.privatePaths,
      literalAllowWithinDeny: policy.exceptions,
    },
    writeConfig: {
      allowOnly: [],
      literalAllowOnly: ['/dev/null', ...policy.writable],
      denyWithinAllow: [],
      literalDenyWithinAllow: policy.readOnly,
    },
  }, temporary, runtime, env, input.cwd)
  const profile = prepared.args[prepared.args.indexOf('-p') + 1]
  const tag = profile?.match(/; LogTag: (CMD64_[\w+/=]+_END_\w+_SBX)/)?.[1]
  return {
    prepared,
    tag: tag?.startsWith('CMD64_' + Buffer.from(commandId).toString('base64') + '_END_')
      ? tag
      : undefined,
  }
}
