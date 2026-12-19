import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { isOutside } from '../../mcp/workspace/access'
import type { PreparedShell, ShellEnvironment } from '../launch'
import { dockerGuestPath, type DockerPublisher, projectDockerWorkspace, type ProjectionPolicy } from './docker-projection'

const execute = promisify(execFile)
const imageTag = 'docker.io/library/node:24.22.3-bookworm'

type Connection = { file: string; host: string; env: NodeJS.ProcessEnv }

export type DockerEngine = Connection & { image: string }

export type DockerLaunch = {
  temporary: string
  cwd: string
  command: string
  environment?: ShellEnvironment
  policy: ProjectionPolicy
  readOnly?: boolean
  allowNetwork?: boolean
}

let fallback: DockerEngine | undefined
export function windowsDockerFallback() {
  return fallback
}

export function selectWindowsDockerFallback(engine: DockerEngine) {
  fallback = engine
}

function dockerArgs(connection: Connection, args: string[]) {
  return ['--host', connection.host, ...args]
}

async function docker(connection: Connection, args: string[], timeout = 15000) {
  const { stdout } = await execute(
    connection.file,
    dockerArgs(connection, args),
    {
      env: connection.env,
      timeout,
      windowsHide: true,
    },
  )
  return stdout.trim()
}

/** Only use the local Docker Desktop service, and never pull an image during a job. */
export async function probeWindowsDocker(
  temporary: string,
): Promise<DockerEngine> {
  const programFiles = process.env.ProgramFiles
  if (!programFiles) throw new Error('Cannot locate Docker Desktop on Windows')

  const file = await realpath(
    path.join(programFiles, 'Docker/Docker/resources/bin/docker.exe'),
  )
  const connection = {
    file,
    host: 'npipe:////./pipe/docker_engine',
    env: {
      SystemRoot: process.env.SystemRoot,
      DOCKER_CONFIG: temporary,
    },
  } // dprint-ignore
  if ((await docker(connection, ['info', '--format', '{{.OSType}}'])) !== 'linux') {
    throw new Error('Docker Desktop must be running Linux containers')
  }

  const image = await docker(connection, [
    'image',
    'inspect',
    imageTag,
    '--format',
    '{{.Id}}',
  ]).catch(() => '')

  if (!/^sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error(
      `Docker sandbox image is missing. Pull ${imageTag} in Docker Desktop.`,
    )
  }

  return { ...connection, image }
}

/** Docker parses --mount as a CSV record. Quote the pathname field as a unit. */
function bindMount(source: string, destination: string, readOnly: boolean) {
  const field = (value: string) => `"${value.replaceAll('"', '""')}"`
  return [
    'type=bind',
    field(`source=${source}`),
    field(`target=${destination}`),
    ...(readOnly ? ['readonly'] : []),
  ].join(',')
}

async function mountArgs(
  launch: DockerLaunch,
  staged: (target: string) => string,
) {
  const args: string[] = []
  for (const root of launch.policy.roots) {
    await lstat(staged(root))
    const readOnly = !!launch.readOnly
      || !launch.policy.writable.some((target) => !isOutside(target, root))
    args.push(
      '--mount',
      bindMount(staged(root), dockerGuestPath(root), readOnly),
    )
  }
  return args
}

function childEnvironment(values?: ShellEnvironment) {
  const args = [
    '--env',
    'HOME=/tmp',
    '--env',
    'GIT_CONFIG_GLOBAL=/dev/null',
    '--env',
    'GIT_CONFIG_NOSYSTEM=1',
    '--env',
    'GIT_TERMINAL_PROMPT=0',
  ]
  for (const name of ['WORKSPACE_DIR', 'SESSION_DIR', 'AGENT_DIR'] as const) {
    const target = values?.[name]
    if (target) args.push('--env', `${name}=${dockerGuestPath(target)}`)
  }
  return args
}

/** Create a container before attaching so cancellation always has an owned target to stop. */
export async function prepareDockerPreview(
  engine: DockerEngine,
  launch: DockerLaunch,
) {
  engine = {
    ...engine,
    env: { ...engine.env, DOCKER_CONFIG: launch.temporary },
  }
  const view = await projectDockerWorkspace(
    launch.temporary,
    launch.policy,
    launch.readOnly,
  )
  const mounts = await mountArgs(launch, view.staged)
  const name = `corvori-job-${randomUUID()}`
  const remove = () => docker(engine, ['container', 'rm', '--force', name])
  let removed = false
  try {
    await docker(engine, [
      'container',
      'create',
      '--pull=never',
      '--name',
      name,
      '--interactive',
      launch.allowNetwork ? '--network=bridge' : '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--init',
      ...(process.platform === 'linux'
        ? ['--user', `${process.getuid!()}:${process.getgid!()}`]
        : []),
      '--tmpfs',
      '/tmp:nosuid,nodev',
      '--workdir',
      dockerGuestPath(launch.cwd),
      ...childEnvironment(launch.environment),
      ...mounts,
      '--entrypoint',
      '/bin/bash',
      engine.image,
      '-c',
      launch.command,
    ])
  } catch (error) {
    await remove().catch(() => {})
    throw error
  }
  const cleanup = async () => {
    if (removed) return
    await remove()
    removed = true
  }
  const prepared: PreparedShell = {
    file: engine.file,
    args: dockerArgs(engine, [
      'container',
      'start',
      '--attach',
      '--interactive',
      name,
    ]),
    env: engine.env,
    cwd: launch.temporary,
    pipeOnly: true,
  }
  const publish: DockerPublisher | undefined = launch.readOnly
    ? undefined
    : async (track, coordinate) => {
      const status = await docker(engine, [
        'container',
        'inspect',
        name,
        '--format',
        '{{.State.Status}} {{.State.ExitCode}}',
      ])
      if (status !== 'exited 0') {
        throw new Error('Docker sandbox did not exit successfully')
      }
      await cleanup()
      await view.publish(track, coordinate)
    }
  return { prepared, cleanup, publish }
}
