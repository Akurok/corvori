import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, join, win32 } from 'node:path'
import { promisify } from 'node:util'

import { isOutside } from '../../mcp/workspace/access'
import type { StartShellJobInput } from '../job-protocol'
import { type PreparedShell, shellWord } from '../launch'
import { pipelineEngine } from '../pipeline-engines'
import { shellInvocation, withBoundSessionDir } from '../system-shell'
import { type DockerEngine, prepareDockerPreview, windowsDockerFallback } from './docker-preview'
import type { TrackDockerEdit } from './docker-projection'
import { prepareGitQuery } from './git'
import { snapshotGitPaths } from './ignore-snapshot'
import { linuxPaths, previewAvailable, wrapPreview } from './preview-platform'
import { ensureSystemScratchRoot, privateShellPaths, shellJobDirectory } from './private-paths'
import { sandboxRoots } from './roots'
import { systemTools } from './system-tools'
import { stageWindowsGitStatus } from './windows-plan-git'
import { windowsRequest } from './windows-request'

const execute = promisify(execFile)

async function filesystemPolicy(
  scope: Awaited<ReturnType<typeof sandboxRoots>> & {
    runtime: string
    temporary: string
  },
  scratch: string,
  readOnly: boolean,
  privatePaths: string[],
  grants: string[],
) {
  const { roots, personal, runtime, runtimeReadOnly, temporary } = scope
  const emptyRepo = join(temporary, 'empty.git')
  const { git: executable } = await systemTools()
  await execute(executable, ['init', '--bare', '--quiet', emptyRepo])
  const workspaceRoots = [...new Set([...roots, ...personal])]

  const directories = await Promise.all(
    workspaceRoots.map(async (root) =>
      (await stat(root)).isDirectory() ? root : undefined
    ),
  )

  const snapshots = await Promise.all(
    directories
      .filter((root): root is string => !!root)
      .map((root) =>
        snapshotGitPaths(root, emptyRepo, personal.includes(root))
      ),
  )

  const granted = (path: string) =>
    grants.some((grant) => !isOutside(grant, path))

  const hidden = snapshots
    .flatMap((snapshot) => snapshot.hidden)
    .filter((path) => !granted(path))

  // Pin rules in ancestors of protected entries, even where no nested rule exists at launch.
  const rules = new Set<string>()
  for (const entry of hidden) {
    for (
      let parent = dirname(entry);
      workspaceRoots.some((root) => !isOutside(root, parent));
      parent = dirname(parent)
    ) {
      rules.add(join(parent, '.gitignore'))
    }
  }

  const blockedReads = [...hidden, ...privatePaths]
  const writableExceptions = [scratch, ...personal]
  // Linux mounts hidden storage over its host contents, leaving only explicit grants.
  const directoryMasks = process.platform === 'linux'
    ? blockedReads.filter((mask) =>
      writableExceptions.some(
        (path) => path !== mask && !isOutside(mask, path),
      )
    )
    : []
  const privateWrites = privatePaths.filter((path) =>
    roots.some((root) => !isOutside(root, path))
  )
  const protectedWrites = [...hidden, ...privateWrites].filter(
    (path) => !directoryMasks.includes(path),
  )
  const linux = process.platform === 'linux' ? linuxPaths() : undefined
  const executables = [runtime, ...(linux ? [linux.seccomp, linux.socat] : [])]

  return {
    readConfig: {
      denyOnly: [],
      literalDenyOnly: blockedReads,
      literalAllowWithinDeny: [
        ...workspaceRoots,
        scratch,
        ...executables.filter((path) =>
          blockedReads.some((parent) => !isOutside(parent, path))
        ),
      ],
    },
    writeConfig: {
      allowOnly: [],
      literalAllowOnly: [
        ...(process.platform === 'win32' ? [] : ['/dev/null']),
        scratch,
        ...(readOnly
          ? []
          : workspaceRoots.filter((root) => !runtimeReadOnly.includes(root))),
      ],
      denyWithinAllow: process.platform === 'darwin'
        ? ['**/.gitignore', '**/.git', '**/node_modules', '**/.venv']
        : [],
      literalDenyWithinAllow: [
        ...runtimeReadOnly,
        ...protectedWrites,
        ...rules,
        ...snapshots
          .flatMap((snapshot) => snapshot.readOnly)
          .filter(
            (path) =>
              !['node_modules', '.venv'].includes(basename(path))
              || !granted(path),
          ),
      ],
    },
  }
}

function runtimeEnvironment(runtime: string, path: string, scratch: string) {
  if (process.platform !== 'win32') {
    return { PATH: path + ':/usr/sbin:/sbin:' + dirname(runtime) }
  }

  const systemRoot = process.env.SystemRoot
  if (!systemRoot) throw new Error('Missing Windows system directory')

  return {
    PATH: [dirname(runtime), path, join(systemRoot, 'System32')].join(
      delimiter,
    ),
    SystemRoot: systemRoot,
    windir: systemRoot,
    SystemDrive: win32.parse(systemRoot).root.slice(0, -1),
    LOCALAPPDATA: scratch,
    APPDATA: scratch,
    ComSpec: join(systemRoot, 'System32/cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    USERPROFILE: scratch,
    TEMP: scratch,
    TMP: scratch,
  }
}

export type SandboxPreview = {
  prepared: PreparedShell
  backend?: 'docker'
  tag?: string
  cleanup: () => Promise<void>
  publish?: (track?: TrackDockerEdit) => Promise<void>
}

/** Prepare a job for the qualified sandbox backend. */
export async function preparePreview(
  input: StartShellJobInput,
  roots: string[],
  directArgv?: string[],
  docker?: DockerEngine,
): Promise<SandboxPreview> {
  docker ??= windowsDockerFallback()
  if (!previewAvailable()) {
    throw new Error('Shell sandbox preview is unavailable')
  }

  const runtime = await realpath(
    (process.versions.bun && process.env.NODE_BINARY) || process.execPath,
  )

  if (
    process.platform === 'linux'
    && process.versions.bun
    && !process.env.NODE_BINARY
  ) {
    throw new Error(
      'The Linux sandbox worker requires the packaged Node runtime',
    )
  }

  const grants = input.grantedPaths ?? []
  const authorizedRoots = [...new Set([...roots, ...grants])]
  const scope = await sandboxRoots(authorizedRoots, input.environment)
  const { roots: workspaceRoots } = scope
  const windows = process.platform === 'win32'
  const shell = input.shell || '/bin/bash'

  const engine = !windows
    ? await pipelineEngine(shell, authorizedRoots)
    : undefined
  if (
    !windows && !engine
    && !['/bin/sh', '/bin/bash', '/bin/zsh', 'bash', 'zsh', 'sh'].includes(
      shell,
    )
  ) {
    throw new Error('The sandbox preview requires a system shell')
  }

  const binShell = engine
    ? '/bin/sh'
    : shell.startsWith('/')
    ? shell
    : '/bin/' + shell
  const jobs = shellJobDirectory()
  await mkdir(jobs, { recursive: true, mode: 0o700 })
  const temporary = await realpath(await mkdtemp(join(jobs, 'job-')))
  let detachedScratch: string | undefined
  let removeGitAlias: (() => Promise<void>) | undefined

  const cleanup = async () => {
    await removeGitAlias?.()
    const paths = detachedScratch ? [temporary, detachedScratch] : [temporary]
    await Promise.all(
      paths.map((path) => rm(path, { recursive: true, force: true })),
    )
  }

  try {
    const jobsOverlapWorkspace = workspaceRoots.some(
      (root) => !isOutside(root, jobs),
    )
    if (process.platform !== 'linux' && jobsOverlapWorkspace) {
      detachedScratch = await mkdtemp(
        join(await ensureSystemScratchRoot(), 'job-'),
      )
    }
    const scratch = detachedScratch ?? join(temporary, 'tmp')
    if (!detachedScratch) await mkdir(scratch)
    const tools = await systemTools()
    const env = {
      ...input.environment,
      HOME: scratch,
      TMPDIR: scratch,
      TERM: 'xterm-256color',
      ...runtimeEnvironment(runtime, tools.path, scratch),
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
    }
    const original = input.boundSessionDir
      ? withBoundSessionDir(input.command, input.boundSessionDir)
      : input.command
    const git = prepareGitQuery(
      input.command,
      docker ? '/usr/bin/git' : tools.git,
    )
    const permissions = await filesystemPolicy(
      { ...scope, runtime, temporary },
      scratch,
      !!input.readOnlyWorkspace || (!windows && !!git),
      await privateShellPaths(
        [...workspaceRoots, ...scope.personal],
        input.environment,
      ),
      grants,
    )
    if (docker) {
      const command = directArgv
        ? 'exec ' + directArgv.map(shellWord).join(' ')
        : (git?.command ?? original)
      const job = await prepareDockerPreview(docker, {
        command,
        cwd: input.cwd,
        environment: input.environment,
        temporary,
        readOnly: !!input.readOnlyWorkspace,
        policy: {
          roots: workspaceRoots,
          readExceptions: scope.personal,
          hidden: permissions.readConfig.literalDenyOnly,
          writable: permissions.writeConfig.literalAllowOnly.filter(
            (target) => target !== scratch,
          ),
          readonly: permissions.writeConfig.literalDenyWithinAllow,
        },
      })
      return {
        ...job,
        backend: 'docker',
        cleanup: async () => {
          await job.cleanup()
          await cleanup()
        },
      }
    }
    if (windows) {
      const status = input.readOnlyWorkspace && git?.subcommand === 'status'
        ? await stageWindowsGitStatus(
          input.cwd,
          git.argv,
          scratch,
          workspaceRoots,
          permissions.readConfig.literalDenyOnly,
        )
        : undefined
      removeGitAlias = status?.cleanup
      const prepared = await windowsRequest({
        roots: workspaceRoots,
        runtime,
        env,
        temporary,
        cwd: status?.cwd ?? input.cwd,
        shell: input.shell,
        command: original,
        argv: status?.argv ?? git?.argv ?? directArgv,
        hidden: permissions.readConfig.literalDenyOnly,
        exceptions: permissions.readConfig.literalAllowWithinDeny,
        readonly: [
          ...permissions.readConfig.literalAllowWithinDeny,
          ...permissions.writeConfig.literalDenyWithinAllow,
        ],
        // Git for Windows opens the projected worktree as a directory. Give
        // MXC the exact scratch subdirectory as well as its writable parent.
        writable: [
          ...permissions.writeConfig.literalAllowOnly,
          ...(status ? [status.stagedRoot] : []),
        ],
      })
      return { prepared, cleanup }
    }
    const invocation = engine && shellInvocation(original, engine.path)
    const command = git?.command ?? (invocation
      ? 'exec ' + [invocation.file, ...invocation.args].map(shellWord).join(' ')
      : original)
    const policy = {
      // Override the library's default TMPDIR inside the sandbox.
      command: 'export TMPDIR="$HOME"\n' + command,
      commandId: randomUUID(),
      binShell,
      needsNetworkRestriction: true,
      ...permissions,
    }
    const prepared = await wrapPreview(policy, temporary, runtime, env)
    const tag = process.platform === 'darwin'
      ? prepared.args
        .at(-1)
        ?.match(/; LogTag: (CMD64_[\w+/=]+_END_\w+_SBX)/)?.[1]
      : undefined
    const trustedTag = tag?.startsWith(
        'CMD64_' + Buffer.from(policy.commandId).toString('base64') + '_END_',
      )
      ? tag
      : undefined
    return {
      tag: trustedTag,
      prepared,
      cleanup,
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
