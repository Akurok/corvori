import {
  type DockerEngine,
  prepareDockerPreview,
  windowsDockerFallback,
} from '@cv/sidecar/shell/sandbox/docker-preview'
import { projectDockerWorkspace } from '@cv/sidecar/shell/sandbox/docker-projection'
import {
  sandboxReady,
  sandboxSetupDetail,
} from '@cv/sidecar/shell/sandbox/readiness'
import { expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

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
  const { directory, temporary, source, hidden, readonly, root, policy } =
    await fixture()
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
    await writeFile(source, 'host edit')
    await expect(view.publish()).rejects.toThrow(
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

test.skipIf(!process.env.CORVORI_DOCKER_TEST_IMAGE)(
  'the Docker launcher streams output, hides host files, and enforces Plan mode',
  async () => {
    const { directory, temporary, source, root, policy } = await fixture()
    const execute = promisify(execFile)
    try {
      let engine: DockerEngine = {
        file: 'docker',
        host: 'unix:///var/run/docker.sock',
        image: process.env.CORVORI_DOCKER_TEST_IMAGE!,
        env: { PATH: process.env.PATH },
      }
      if (process.platform === 'win32') {
        if (!(await sandboxReady())) throw new Error(sandboxSetupDetail())
        const selected = windowsDockerFallback()
        if (!selected) throw new Error('The sidecar did not select Docker')
        engine = selected
      }
      await execute('git', ['init', '--quiet'], {
        cwd: root,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        },
      })
      policy.readonly.push(join(root, '.git'))
      for (const readOnly of [false, true]) {
        const jobDir = join(temporary, readOnly ? 'read-only' : 'writable')
        await mkdir(jobDir)
        const job = await prepareDockerPreview(engine, {
          temporary: jobDir,
          cwd: root,
          policy,
          readOnly,
          command:
            'set -e; test ! -e private.txt; test ! -e PRIVATE.TXT; test ! -e ../sibling.txt; ' +
            (readOnly
              ? 'git --no-optional-locks status --short --untracked-files=no; if echo changed > file.txt; then exit 1; fi; '
              : 'printf updated > file.txt; ') +
            'cat file.txt',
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
