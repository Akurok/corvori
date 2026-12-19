import type { LinuxSandboxParams } from '@anthropic-ai/sandbox-runtime/dist/sandbox/linux-sandbox-utils.js'
import { linuxSandboxHelpers } from '@cv/core/shell/linux-helpers'
import { accessSync, constants, existsSync } from 'node:fs'
import { access, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import type { PreparedShell } from '../launch'
import { windowsWorker } from './windows-request'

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
    worker: join(dataDir, 'build/sidecar/linux-preview.js'),
  }
}

/** Check the launch dependencies before running the packaged isolation probe. */
export function previewAvailable() {
  const override = process.env.CORVORI_SHELL_SANDBOX_PREVIEW
  // dprint-ignore
  if (override === '0' || (process.versions.bun && override !== '1')) return false
  if (process.platform === 'darwin') return existsSync('/usr/bin/sandbox-exec')
  if (process.platform === 'win32') return existsSync(windowsWorker())
  if (process.platform !== 'linux') return false

  const paths = linuxPaths()
  if (!paths || !existsSync(paths.worker)) return false

  try {
    accessSync(paths.seccomp, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Expose the installed shell and runtime without opening host user directories. */
export function runtimeReadPaths(
  runtime: string,
  shell: string,
  allowNetwork: boolean,
) {
  if (process.platform === 'win32') return [runtime]
  const linux = linuxPaths()
  const common = [
    runtime,
    shell,
    '/bin',
    '/usr/bin',
    '/usr/lib',
    '/usr/libexec',
  ]
  if (process.platform === 'darwin') {
    return [
      ...common,
      '/System/Library',
      '/private/etc/ssl/openssl.cnf',
      '/private/etc/ssl/cert.pem',
      '/private/var/select/sh',
      ...(allowNetwork ? ['/private/etc/hosts', '/private/etc/resolv.conf'] : []),
      ...['/opt/homebrew', '/usr/local'].flatMap((base) =>
        ['bin', 'lib', 'Cellar', 'opt', 'share/terminfo'].map((dir) =>
          join(base, dir)
        )
      ),
      '/dev/null',
      '/dev/urandom',
      '/dev/random',
      '/dev/tty',
    ]
  }
  return [
    ...common,
    '/lib',
    '/lib64',
    '/usr/lib64',
    '/sbin',
    '/usr/sbin',
    '/etc/ld.so.cache',
    '/etc/ssl/certs',
    ...(allowNetwork
      ? ['/etc/hosts', '/etc/nsswitch.conf', '/etc/resolv.conf']
      : []),
    '/usr/share/terminfo',
    ...(linux ? [linux.seccomp] : []),
  ]
}

export async function wrapPreview(
  policy: LinuxSandboxParams,
  temporary: string,
  runtime: string,
  env: NodeJS.ProcessEnv,
): Promise<PreparedShell> {
  if (process.platform === 'darwin') {
    const { wrapCommandWithSandboxMacOS } = await import(
      '@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js'
    )
    const command = wrapCommandWithSandboxMacOS({
      ...policy,
      readConfig: policy.readConfig,
      writeConfig: policy.writeConfig,
      allowPty: true,
    })
    return { file: '/bin/sh', args: ['-c', command], env }
  }
  const linux = linuxPaths()
  if (!linux) throw new Error('Missing Linux sandbox helpers')
  await access(linux.seccomp, constants.X_OK)
  const file = join(temporary, 'policy.json')
  await writeFile(
    file,
    JSON.stringify({
      ...policy,
      bwrapPath: linux.bwrap,
      socatPath: linux.socat,
      ripgrepConfig: { command: linux.ripgrep },
      seccompConfig: { applyPath: linux.seccomp },
    }),
    { mode: 0o600 },
  )
  return { file: runtime, args: [linux.worker, file], env }
}
