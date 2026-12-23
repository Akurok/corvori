import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'

import { sidecarBuildEntry } from '../sidecar'
import type { RunnerConfig } from './config'
import { bun, type ProcessManager } from './processes'

export const nativeBrowserToken = process.send ? randomUUID() : undefined
export async function startSidecar(
  manager: ProcessManager,
  config: RunnerConfig,
) {
  // A fresh Bun process avoids stale module resolution after dependency installs.
  const root = config.packaged
    ? config.projectRoot
    : resolve(config.projectRoot, 'build', config.mode)
  if (!config.packaged) {
    await manager.run(
      'sidecar-build',
      bun(resolve(config.projectRoot, 'scripts/sidecar.ts'), '--build-only'),
      { cwd: config.projectRoot, env: { CORVORI_BUILD_ROOT: root } },
    )
  }

  const entry = sidecarBuildEntry(root)
  const sidecar = await manager.spawn('sidecar', [config.nodeBinary, entry], {
    env: {
      PATH: config.userPath ?? process.env.PATH,
      CORVORI_MANAGED: '1',
      CORVORI_AUTH_DIR: config.authDir,
      CORVORI_WORKER_DIR: dirname(entry),
      CHAT_DATA_DIR: config.dataDir,
      CHAT_SIDECAR_DATA_DIR: config.sidecarDataDir,
      CORVORI_NATIVE_BROWSER: nativeBrowserToken,
      SIDECAR_SECRET: config.sidecarSecret,
      CORVORI_BROWSER_BLOCKED_PORTS: [
        config.frontendPort,
        config.convexPort,
        config.convexSitePort,
        config.convexDashboardPort,
        config.sidecarPort,
      ].join(','),
      MCP_PORT: String(config.sidecarPort),
    },
    // Keep the sidecar available while Convex drains in-flight actions.
    shutdown: { order: 2, leaderOnly: true },
  })
  console.log(`Started sidecar server (pid ${sidecar.pid})`)
  return sidecar
}
