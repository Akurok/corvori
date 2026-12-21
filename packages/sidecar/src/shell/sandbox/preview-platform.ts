import type { wrapCommandWithSandboxMacOS } from '@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js'
import { linuxSandboxHelpers } from '@cv/core/shell/linux-helpers'
import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import type { PreparedShell } from '../launch'
import { windowsWorker } from './windows-request'

const execute = promisify(execFile)

export function macosWorker() {
  return resolve(process.env.CHAT_DATA_DIR || '.data', 'build/sidecar/macos-preview.js')
}

let linuxRuntime: ReturnType<typeof findLinuxPaths>

export function linuxPaths() {
  return (linuxRuntime ??= findLinuxPaths())
}

function findLinuxPaths() {
  const root = process.cwd()
  const dataDir = resolve(root, process.env.CHAT_DATA_DIR || '.data')
  const helpers = linuxSandboxHelpers(
    join(root, 'packages/sidecar/vendor'),
    dataDir,
  )
  if (!helpers) return

  const sdk = dirname(
    createRequire(import.meta.url).resolve(
      '@anthropic-ai/sandbox-runtime/package.json',
    ),
  )
  return {
    ...helpers,
    seccomp: join(sdk, 'vendor/seccomp', process.arch, 'apply-seccomp'),
  }
}

/** Check the launch dependencies before running the packaged isolation probe. */
export function previewAvailable() {
  const override = process.env.CORVORI_SHELL_SANDBOX_PREVIEW
  // dprint-ignore
  if (override === '0' || (process.versions.bun && override !== '1')) return false
  if (process.platform === 'darwin') {
    return existsSync('/usr/bin/sandbox-exec') && existsSync(macosWorker())
  }
  if (process.platform === 'win32') return existsSync(windowsWorker())
  if (
    process.platform !== 'linux' || (process.versions.bun && !process.env.NODE_BINARY)
  ) return false

  const paths = linuxPaths()
  if (!paths) return false

  try {
    accessSync(paths.seccomp, constants.X_OK)
    return true
  } catch {
    return false
  }
}

type PreviewPolicy = Parameters<typeof wrapCommandWithSandboxMacOS>[0] & {
  privateWrites: string[]
  writeExceptions: string[]
}

export async function macosPreview(
  policy: PreviewPolicy,
  temporary: string,
  runtime: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<PreparedShell> {
  const file = join(temporary, 'policy.json')
  await writeFile(file, JSON.stringify(policy), { mode: 0o600 })
  const { stdout } = await execute(runtime, [macosWorker(), file], {
    cwd,
    env: { PATH: '/usr/bin:/bin', HOME: env.HOME },
    timeout: 5000,
  })
  return { file: '/usr/bin/env', args: JSON.parse(stdout), env }
}
