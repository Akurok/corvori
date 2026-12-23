import { chmodSync, existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { defaultNodeBinary, projectRoot } from './runner/config'

const buildRoot = resolve(
  process.env.CORVORI_BUILD_ROOT ?? join(projectRoot, 'build/dev'),
)
const SIDECAR_ENTRY = resolve(projectRoot, 'packages/sidecar/src/main.ts')

export function sidecarBuildEntry(root: string = buildRoot): string {
  return join(root, 'build/sidecar/main.js')
}

/** Restore the executable bit missing from node-pty's packaged macOS helper. */
function prepareMacPtyHelper() {
  if (process.platform !== 'darwin') return
  const helper = join(
    projectRoot,
    'node_modules/node-pty/prebuilds',
    'darwin-' + process.arch,
    'spawn-helper',
  )
  if (!existsSync(helper)) return
  const mode = statSync(helper).mode
  if (mode & 0o100) return
  try {
    chmodSync(helper, mode | 0o100)
  } catch (error) {
    console.warn(
      'Could not enable the macOS PTY helper. Shell commands may use pipes.',
      error,
    )
  }
}

/** Bundles the sidecar to plain JS so it can run under Node. */
export async function buildSidecar(root = buildRoot): Promise<string> {
  prepareMacPtyHelper()
  const entry = sidecarBuildEntry(root)
  const result = await Bun.build({
    entrypoints: [
      SIDECAR_ENTRY,
      resolve(
        projectRoot,
        'packages/sidecar/src/shell/sandbox/sandbox-check.ts',
      ),
      resolve(projectRoot, 'packages/sidecar/src/shell/sandbox/macos-preview.ts'),
      resolve(projectRoot, 'packages/sidecar/src/embedding-worker.ts'),
      resolve(projectRoot, 'packages/sidecar/src/eval/worker.ts'),
      resolve(projectRoot, 'packages/sidecar/src/exec/script-worker.ts'),
      resolve(
        projectRoot,
        'packages/sidecar/src/shell/sandbox/windows-preview.ts',
      ),
      resolve(projectRoot, 'packages/sidecar/src/mcp/external/stdio-supervisor.ts'), // prettier-ignore
    ],
    naming: '[name].[ext]',
    external: [
      '@hono/node-server',
      '@huggingface/transformers',
      '@anthropic-ai/sandbox-runtime',
      '@anthropic-ai/sandbox-runtime/*',
      '@modelcontextprotocol/sdk',
      '@microsoft/mxc-sdk/v1',
      '@mozilla/readability',
      'hono',
      'playwright',
      'ws',
      'linkedom',
      'node-pty',
      'png-chunks-encode',
      'png-chunks-extract',
      'sharp',
      'tinyglobby',
      'turndown',
      'zod',
      'quickjs-emscripten',
    ],
    format: 'esm',
    outdir: dirname(entry),
    sourcemap: 'linked',
    target: 'node',
  })
  if (!result.success) {
    throw new AggregateError(result.logs, 'Sidecar build failed')
  }
  return entry
}

/** The embedded Node downloaded by the runner, or the system one. */
export function resolveNodeBinary(): string {
  if (process.env.NODE_BINARY) return process.env.NODE_BINARY
  const embedded = defaultNodeBinary(resolve(projectRoot, 'bin'))
  return existsSync(embedded) ? embedded : 'node'
}

async function runSidecar() {
  if (!process.env.SIDECAR_SECRET?.trim()) {
    throw new Error(
      'SIDECAR_SECRET must match the backend; run ./start.sh or ./dev.sh to provision it automatically',
    )
  }
  const entry = await buildSidecar()
  const child = Bun.spawn({
    cmd: [resolveNodeBinary(), entry],
    cwd: projectRoot,
    env: {
      ...process.env,
      CHAT_SIDECAR_DATA_DIR: resolve(process.env.CHAT_DATA_DIR ?? '.data', 'sidecar'),
      CORVORI_WORKER_DIR: dirname(entry),
    },
    stderr: 'inherit',
    stdin: 'ignore',
    stdout: 'inherit',
  })

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => child.kill(signal))
  }
  process.exit(await child.exited)
}

if (import.meta.main) {
  if (process.argv.includes('--check-sandbox')) {
    const workers = dirname(await buildSidecar())
    const vendor = join(projectRoot, 'packages/sidecar/vendor')
    const child = Bun.spawn(
      [resolveNodeBinary(), join(workers, 'sandbox-check.js'), vendor],
      {
        env: { ...process.env, CORVORI_WORKER_DIR: workers },
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      },
    )
    process.exit(await child.exited)
  } else if (process.argv.includes('--build-only')) {
    await buildSidecar()
  } else {
    await runSidecar()
  }
}
