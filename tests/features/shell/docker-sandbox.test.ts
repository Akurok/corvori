import type { PollResult } from '@cv/core/shell/job-protocol'
import { type DockerEngine, prepareDockerPreview } from '@cv/sidecar/shell/sandbox/docker-preview'
import { projectDockerWorkspace } from '@cv/sidecar/shell/sandbox/docker-projection'
import { expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { nativeShellSidecar } from '~/tests/helpers/native-shell-sidecar'

async function fixture() {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'corvori-docker-test-')),
  )
  const root = join(directory, 'repo')
  const temporary = join(directory, 'job')
  await Promise.all([mkdir(root), mkdir(temporary)])
  const source = join(root, 'file.txt')
  const hidden = join(root, 'private.txt')
  const readonly = join(root, '.gitignore')
  await Promise.all([
    writeFile(source, 'original'),
    writeFile(hidden, 'private fixture'),
    writeFile(readonly, 'private.txt\n'),
    writeFile(join(directory, 'sibling.txt'), 'outside'),
  ])
  const policy = {
    roots: [root],
    writable: [root],
    hidden: [hidden],
    readonly: [readonly],
    readExceptions: [],
  }
  return { directory, root, temporary, source, hidden, readonly, policy }
}

test('Docker publishes only authorized regular-file edits', async () => {
  const { directory, temporary, source, hidden, readonly, root, policy } = await fixture()
  try {
    const view = await projectDockerWorkspace(temporary, policy)
    await expect(readFile(view.staged(hidden))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await writeFile(view.staged(source), 'updated')
    await mkdir(join(view.staged(root), 'src'))
    await writeFile(join(view.staged(root), 'src', 'new.txt'), 'new')
    await writeFile(view.staged(readonly), 'changed rules')
    await expect(view.publish()).rejects.toThrow('protected workspace file')
    expect(await readFile(source, 'utf8')).toBe('original')
    await writeFile(view.staged(readonly), 'private.txt\n')
    await view.publish()
    expect(await readFile(source, 'utf8')).toBe('updated')
    expect(await readFile(join(root, 'src', 'new.txt'), 'utf8')).toBe('new')
    expect(await readFile(hidden, 'utf8')).toBe('private fixture')
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
})

test('Docker publication preserves a host change made after the job started', async () => {
  const { directory, temporary, source, root, policy } = await fixture()
  try {
    const view = await projectDockerWorkspace(temporary, policy)
    await writeFile(view.staged(source), 'container edit')
    await writeFile(join(view.staged(root), 'new.txt'), 'container addition')
    const added = join(root, 'new.txt')
    await expect(view.publish(undefined, async (targets, apply) => {
      expect(targets.sort()).toEqual([source, added].sort())
      await writeFile(source, 'host edit')
      await apply()
    })).rejects.toThrow(
      'Workspace changed during the Docker job',
    )
    expect(await readFile(source, 'utf8')).toBe('host edit')
    await expect(readFile(join(root, 'new.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
})

const dockerEnabled = !!process.env.CORVORI_DOCKER_TEST_IMAGE
const windows = process.platform === 'win32'
const execute = promisify(execFile)

async function initializeDockerWorkspace(cwd: string) {
  await execute('git', ['init', '--quiet'], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    },
  })
  await copyFile(
    new URL('./native-sandbox/registry.mjs', import.meta.url),
    join(cwd, 'registry.mjs'),
  )
}

function dockerCommand(readOnly: boolean, allowNetwork: boolean) {
  return (
    'set -e; test ! -e private.txt; test ! -e PRIVATE.TXT; test ! -e ../sibling.txt; '
    + `node registry.mjs ${allowNetwork ? 'online' : 'offline'} private.txt; `
    + (readOnly
      ? 'git --no-optional-locks status --short --untracked-files=no; if (echo changed > file.txt) 2>/dev/null; then exit 1; fi; '
      : 'printf updated > file.txt; ')
    + 'cat file.txt'
  )
}

const launchModes = [
  { readOnly: false, allowNetwork: true },
  { readOnly: true, allowNetwork: true },
  { readOnly: true, allowNetwork: false },
]

test.skipIf(!dockerEnabled || windows)(
  'the Docker launcher streams output, hides host files, and enforces Plan mode',
  async () => {
    const { directory, temporary, source, root, policy } = await fixture()
    try {
      const engine: DockerEngine = {
        file: 'docker',
        host: 'unix:///var/run/docker.sock',
        image: process.env.CORVORI_DOCKER_TEST_IMAGE!,
        env: { PATH: process.env.PATH },
      }
      await initializeDockerWorkspace(root)
      policy.readonly.push(join(root, '.git'))
      for (const { readOnly, allowNetwork } of launchModes) {
        const jobDir = await mkdtemp(join(temporary, 'launch-'))
        const job = await prepareDockerPreview(engine, {
          temporary: jobDir,
          cwd: root,
          policy,
          readOnly,
          allowNetwork,
          command: dockerCommand(readOnly, allowNetwork),
        })
        try {
          const { file, args, cwd, env } = job.prepared
          const { stdout } = await execute(file, args, {
            cwd,
            env,
            timeout: 15000,
          })
          expect(stdout).toBe('updated')
          if (readOnly) expect(job.publish).toBeUndefined()
          else {
            expect(await readFile(source, 'utf8')).toBe('original')
            await job.publish!()
          }
          expect(await readFile(source, 'utf8')).toBe('updated')
        } finally {
          await job.cleanup()
        }
      }
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  },
  60000,
)

async function sidecarRequest<T>(url: string, endpoint: string, body?: object) {
  const response = await fetch(url + endpoint, {
    headers: {
      Authorization: 'Bearer corvori-test-sidecar-credential',
      'Content-Type': 'application/json',
    },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(await response.text())
  return (await response.json()) as T
}

async function runDockerShellJob(
  url: string,
  root: string,
  { readOnly, allowNetwork }: (typeof launchModes)[number],
) {
  const sessionId = 'windows-docker-test'
  const workspaceId = 'workspace'
  const start = await sidecarRequest<{ jobId: string }>(
    url,
    '/shell/sandbox/start',
    {
      sessionId,
      workspaceId,
      workspace: {
        workspaceId,
        revision: 1,
        path: root,
        label: 'fixture',
        sources: [{ id: 'source', path: root, label: 'fixture' }],
      },
      cwd: root,
      command: dockerCommand(readOnly, allowNetwork),
      readOnlyWorkspace: readOnly || undefined,
      allowSandboxNetworkAccess: allowNetwork || undefined,
    },
  )
  const deadline = Date.now() + 15000
  do {
    const job = await sidecarRequest<PollResult>(url, '/shell/poll', {
      sessionId,
      jobId: start.jobId,
      offset: 0,
    })
    if (job.status === 'done') return job
    await Bun.sleep(100)
  } while (Date.now() < deadline)
  throw new Error('Docker shell job did not finish')
}

test.skipIf(!windows || !dockerEnabled)(
  'the packaged Windows sidecar falls back to Docker and isolates shell jobs',
  async () => {
    const { directory, root, source } = await fixture()
    let sidecar: Awaited<ReturnType<typeof nativeShellSidecar>> | undefined
    try {
      await initializeDockerWorkspace(root)
      sidecar = await nativeShellSidecar(
        join(directory, 'sidecar'),
        'pipe',
        { cwd: root },
      )
      const { sandbox } = await sidecarRequest<{
        sandbox: {
          automaticShellExecution: boolean
          backend?: string
          detail?: string
        }
      }>(sidecar.url, '/shell/info')
      expect(sandbox.automaticShellExecution, sandbox.detail).toBe(true)
      expect(sandbox.backend).toBe('docker')
      for (const mode of launchModes) {
        const job = await runDockerShellJob(sidecar.url, root, mode)
        expect({ exitCode: job.exitCode, text: job.chunk.trim() }).toEqual({
          exitCode: 0,
          text: 'updated',
        })
        expect(job.sandboxed).toBe(true)
        expect(await readFile(source, 'utf8')).toBe('updated')
      }
    } finally {
      await sidecar?.close()
      await rm(directory, { force: true, recursive: true })
    }
  },
  90000,
)
