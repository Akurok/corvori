import { join } from 'node:path'

import { ensureConvexBinaries } from './runner/binaries'
import { checkCompatibility } from './runner/compatibility'
import { getConfig, profileFor, type RunnerConfig } from './runner/config'
import { prepareEnvironment, startBackend } from './runner/convex'
import { loadEnvFile } from './runner/env-file'
import { lockProfile } from './runner/lock'
import { waitForHttp } from './runner/main'
import { assertPorts } from './runner/ports'
import { ProcessManager } from './runner/processes'

/**
 * Writes Convex's `_generated` folder without starting the whole app.
 * Own the dev profile while using its temporary backend.
 */
async function main() {
  await loadEnvFile(profileFor('dev').envFile)
  const config = getConfig('dev')

  const lock = lockProfile(config.dataDir)
  const manager = new ProcessManager({
    cwd: config.projectRoot,
    track: lock.track,
    env: process.env,
    filterLogs: false,
    logDir: config.logDir,
    mode: 'dev',
  })

  try {
    await assertPorts(config, true)
    checkCompatibility(config)
    await ensureConvexBinaries(config)
    await prepareEnvironment(config)
    await startBackend(manager, config)
    await waitForHttp(`${config.convexInternalUrl}/version`, 60_000, true)
    await codegen(manager, config)
  } finally {
    await manager.stopAll()
    lock.release()
  }
}

function codegen(manager: ProcessManager, config: RunnerConfig) {
  return manager.run(
    'convex-codegen',
    [
      config.nodeBinary,
      join(config.projectRoot, 'node_modules/convex/bin/main.js'),
      'codegen',
      '--url',
      config.convexInternalUrl,
      '--admin-key',
      config.convexSelfHostedAdminKey ?? '',
      '--typecheck',
      'disable',
    ],
    // Convex writes through a temporary directory and warns when it lands on
    // another filesystem than the project
    { cwd: config.convexRoot, env: { CONVEX_TMPDIR: join(config.dataDir, 'tmp') } }, // prettier-ignore
  )
}

await main()
