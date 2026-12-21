import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { listen, notify } from './channel'
import { checkCompatibility, desktopSnapshot } from './compatibility'
import { serveFrontend, verifiedFrontend } from './frontend'
import { lockProfile, ProfileBusy, type ProfileLock } from './lock'

import { ensureConvexBinaries } from './binaries'
import { buildFrontendIfNeeded } from './build-cache'
import { browserOrigins, getConfig, parseRunnerOptions, profileFor, type RunnerConfig, type RunnerOptions } from './config'
import { deployUnvalidatedSchema, deployWithMigrations, prepareEnvironment, setConvexEnvironment, startBackend, startConvexDev } from './convex'
import { ensureDependencies } from './deps'
import { loadEnvFile } from './env-file'
import { assertPorts } from './ports'
import { finishesWithin, type ManagedProcess, ProcessManager } from './processes'
import { ensureSandboxHelpers } from './sandbox-helpers'
import { startSidecar } from './sidecar'
import { applyUpdateIfRequested, rollbackUpdate } from './update'

export async function run(args: string[]) {
  if (args.includes('--help') || args.includes('-h')) {
    printHelp()
    return
  }

  const options = parseRunnerOptions(args)
  const { mode } = options
  await loadEnvFile(profileFor(mode).envFile)
  options.update &&= process.env.AUTO_UPDATE !== 'false'
  const config = getConfig(mode, options.lan, args.includes('--packaged'))
  let lock: ProfileLock
  try {
    lock = lockProfile(config.dataDir)
  } catch (error) {
    if (error instanceof ProfileBusy) {
      notify({ type: 'failed', message: error.message, address: await error.address() })
    }
    throw error
  }
  try {
    await supervise(config, options, lock)
  } finally {
    lock.release()
  }
  notify({ type: 'stopped' })
}

async function supervise(
  config: RunnerConfig,
  options: RunnerOptions,
  lock: ProfileLock,
) {
  config.trustAny = options.trustAny
  config.exposeUrl = options.exposeUrl
  process.env.RUST_LOG = config.rustLog

  if (!options.schemaValidation) {
    console.warn(
      'Starting with schema validation disabled (skipping migrations).',
    )
  }

  if (config.trustAny || config.exposeUrl) {
    console.log(
      config.trustAny
        ? 'Exposing auth to ANY origin (insecure).'
        : `Exposing auth to external origin: ${config.exposeUrl}`,
    )
    console.log(
      `Ensure these ports are reachable from the visitor (firewall/NAT): `
        + `${config.frontendPort} (frontend), ${config.convexPort} (convex), `
        + `${config.convexSitePort} (http actions).`,
    )
    console.log(
      'Traffic is unencrypted unless using a TLS proxy. See docs/https.md.',
    )
  }

  const manager = new ProcessManager({
    cwd: config.projectRoot,
    env: process.env,
    filterLogs: options.filterLogs,
    isolateProcessGroups: true,
    track: lock.track,
    logDir: config.logDir,
    mode: options.mode,
  })

  let backup = false
  const stop = (snapshot = false) => {
    if (manager.stopping) return
    backup = snapshot
    void manager.stopAll()
  }
  const interrupt = () => stop()
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  listen(config, stop)
  try {
    await launch(config, manager, options, lock)
  } catch (error) {
    if (!manager.stopping) throw error
  } finally {
    await manager.stopAll()
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
  if (backup) {
    if (manager.hasProcess('convex-backend') || manager.hasProcess('sidecar')) {
      throw new Error('Services are still stopping. Backup cancelled.')
    }
    await desktopSnapshot(config)
  }
}

async function launch(
  config: RunnerConfig,
  manager: ProcessManager,
  options: RunnerOptions,
  lock: ProfileLock,
) {
  await assertPorts(config)
  console.log(
    `Listening addresses: frontend ${config.frontendHost}, Convex ${config.convexInterface}. Explicit host settings override LAN sharing.`,
  )
  notify({ type: 'progress', stage: 'Checking local files' })
  if (config.packaged) {
    for (const path of [
      config.nodeBinary,
      config.convexBinary,
      join(config.frontendDist, 'index.html'),
      join(config.projectRoot, 'build/sidecar/main.js'),
      join(config.projectRoot, 'node_modules/convex/bin/main.js'),
    ]) {
      if (!existsSync(path)) {
        throw new Error('Missing ' + path + '. Reinstall Corvori Desktop.')
      }
    }
    process.env.PATH = dirname(config.nodeBinary) + delimiter + (process.env.PATH ?? '')
  } else {
    checkCompatibility(config)
    if (options.rollback) await rollbackUpdate(config)
    else if (
      await applyUpdateIfRequested(config, { enabled: options.update }) === 'relaunch'
    ) return
    await ensureDependencies(manager, config, { enabled: options.install })
    await ensureSandboxHelpers(config, { enabled: options.install })
    await ensureConvexBinaries(config)
  }
  if (manager.stopping) return
  const mark = checkCompatibility(config)
  const setup = !existsSync(join(config.dataDir, 'convex.sqlite3'))
  await prepareEnvironment(config)
  const origins = browserOrigins(config)
  process.env.VITE_CONVEX_URL = origins.convexUrl
  process.env.VITE_CONVEX_SITE_URL = origins.siteUrl
  mark('pending')
  notify({ type: 'progress', stage: 'Starting local services' })
  if (config.mode === 'dev') await dev(config, manager, () => mark('complete'))
  else await start(config, manager, options, lock, setup, () => mark('complete'))
}

async function start(
  config: RunnerConfig,
  manager: ProcessManager,
  options: RunnerOptions,
  lock: ProfileLock,
  setup: boolean,
  complete: () => void,
) {
  const [sidecar, backend] = await parallel(
    readySidecar(manager, config, 30_000),
    deployToBackend(manager, config, 30_000, options.schemaValidation),
  )

  if (!config.packaged) {
    await buildFrontendIfNeeded(manager, config, { force: options.forceBuild })
  }
  notify({ type: 'progress', stage: 'Opening workspace' })
  const key = randomBytes(32).toString('hex')
  const preview = await serveFrontend(manager, config, key)
  const port = config.frontendPort
  const url = 'http://127.0.0.1:' + port
  await waitForService(manager, preview, url, 30000)
  if (!await verifiedFrontend(port, key)) {
    throw new Error('Could not verify local frontend')
  }
  backend.finishStartup()
  complete()
  lock.ready(port, key)
  console.log('Corvori ready at http://localhost:' + port)
  const hosts = [config.frontendHost, config.convexInterface]
  const overridden = !!(process.env.FRONTEND_HOST || process.env.CONVEX_INTERFACE)
  notify({ type: 'ready', port, key, hosts, overridden, dataDir: config.dataDir, setup })
  await manager.waitForAnyExit([sidecar, backend, preview])
}

async function dev(config: RunnerConfig, manager: ProcessManager, complete: () => void) {
  const [sidecar, backend] = await parallel(
    readySidecar(manager, config, 60_000),
    readyBackend(manager, config, 60_000),
    restartDashboard(manager, config),
  )

  await deployWithMigrations(manager, config)
  complete()
  const convexDev = await startConvexDev(manager, config)
  const vite = await startFrontend(config, manager)
  backend.finishStartup()

  await manager.waitForAnyExit([sidecar, backend, convexDev, vite])
}

function startFrontend(config: RunnerConfig, manager: ProcessManager) {
  const args = [
    config.nodeBinary,
    join(config.projectRoot, 'node_modules/vite/bin/vite.js'),
    '--clearScreen',
    'false',
    '--host',
    config.frontendHost,
    '--port',
    String(config.frontendPort),
    '--strictPort',
  ]
  return manager.spawn('vite-dev', args, {
    cwd: config.clientRoot,
    env: { CORVORI_CONVEX_INTERNAL_URL: config.convexInternalUrl },
  })
}

function parallel<T extends readonly Promise<unknown>[]>(...tasks: T) {
  for (const task of tasks) {
    void task.catch(() => {})
  }
  return Promise.all(tasks)
}

async function readySidecar(
  manager: ProcessManager,
  config: RunnerConfig,
  timeoutMs: number,
) {
  const sidecar = await startSidecar(manager, config)
  await sidecar.waitForLine('Local server running on', timeoutMs)
  await waitForService(
    manager,
    sidecar,
    `http://127.0.0.1:${config.sidecarPort}/health`,
    timeoutMs,
  )
  console.log('Sidecar server ready.')
  return sidecar
}

async function readyBackend(
  manager: ProcessManager,
  config: RunnerConfig,
  timeoutMs: number,
) {
  const backend = await startBackend(manager, config, timeoutMs)
  console.log(`Started Convex backend (pid ${backend.pid})`)
  await waitForService(
    manager,
    backend,
    `${config.convexInternalUrl}/version`,
    timeoutMs,
  )
  console.log('Backend ready.')

  await setConvexEnvironment(config)
  return backend
}

async function deployToBackend(
  manager: ProcessManager,
  config: RunnerConfig,
  timeoutMs: number,
  schemaValidation: boolean,
) {
  const backend = await readyBackend(manager, config, timeoutMs)
  notify({ type: 'progress', stage: 'Checking database migrations' })
  if (schemaValidation) {
    await deployWithMigrations(manager, config)
  } else {
    await deployUnvalidatedSchema(manager, config)
  }
  return backend
}

async function restartDashboard(manager: ProcessManager, config: RunnerConfig) {
  if (!(await runDocker(config, ['info', '--format', '{{.ServerVersion}}']))) {
    console.error('Docker is not running, skipping Convex dashboard.')
    return
  }

  await startDashboard(manager, config)
}

async function startDashboard(manager: ProcessManager, config: RunnerConfig) {
  const dashboard = await manager.spawn(
    'convex-dashboard',
    [
      'docker',
      'run',
      '--rm',
      '--name',
      config.convexDashboardContainer,
      '-p',
      `127.0.0.1:${config.convexDashboardPort}:6791`,
      '-e',
      `NEXT_PUBLIC_DEPLOYMENT_URL=${browserOrigins(config).convexUrl}`,
      config.convexDashboardImage,
    ],
    // Tear down the dev UI container alongside backend/sidecar instead of gating them.
    { shutdown: { parallel: true } },
  )
  console.log(`Started Convex dashboard (pid ${dashboard.pid})`)

  try {
    await waitForService(
      manager,
      dashboard,
      `http://localhost:${config.convexDashboardPort}`,
      60_000,
    )
    if (manager.stopping) return

    console.log(
      `Convex dashboard ready at http://localhost:${config.convexDashboardPort}.`,
    )
  } catch {
    if (!manager.stopping) {
      console.error('Convex dashboard unavailable; continuing without it.')
    }
  }
}

async function runDocker(config: RunnerConfig, args: string[]) {
  try {
    const child = Bun.spawn({
      cmd: ['docker', ...args],
      cwd: config.projectRoot,
      stderr: 'ignore',
      stdout: 'ignore',
    })
    if (await finishesWithin(child.exited, 5_000)) {
      return (await child.exited) === 0
    }

    child.kill('SIGKILL')
    console.warn(
      `Timed out running docker ${args[0]} for the Convex dashboard.`,
    )
  } catch {
    // Docker may be unavailable.
  }
  return false
}

async function waitForService(
  manager: ProcessManager,
  child: ManagedProcess,
  url: string,
  timeoutMs: number,
) {
  const controller = new AbortController()
  try {
    await Promise.race([
      waitForHttp(url, timeoutMs, true, controller.signal),
      manager.waitForAnyExit([child]),
    ])
  } finally {
    controller.abort()
  }
}

export async function waitForHttp(
  url: string,
  timeoutMs: number,
  requireOk: boolean,
  cancel?: AbortSignal,
) {
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = cancel ? AbortSignal.any([deadline, cancel]) : deadline
  while (!signal.aborted) {
    try {
      const response = await fetch(url, { signal })
      if (!requireOk || response.ok) return
    } catch {
      // Retry until timeout.
    }
    await sleep(1000)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function printHelp() {
  console.log(`Usage: bun --no-env-file scripts/runner.ts [dev|start] [options]

Modes:
  dev      Start local Convex, dashboard, sidecar, convex dev, and Vite.
  start    Use the same per-user workspace and LAN setting as Desktop.

Options:
  --rebuild               Force a frontend production build in start mode.
  --no-install            Skip the automatic dependency install.
  --no-update             Skip the update check (same as AUTO_UPDATE=false).
  --rollback              Restore the tree and database saved by the last update.
  --expose[=<origin>]     Trust an external frontend origin for auth so a remote
                          browser can sign in. With a value, e.g.
                          --expose=https://app.example.com, only that origin is
                          trusted. No value trusts any origin (insecure).
  --log-filters=off       Show all child-process log lines in start mode.
  --lan                   Bind frontend and Convex to all IPv4 interfaces once.
                          Includes reachable VPNs. Restrict firewall access to
                          trusted devices. Plain HTTP is unencrypted.
  --local-only            Use loopback for this launch (the initial default).
                          Explicit bind addresses override both flags.
  --no-schema-validation  Skip migrations and run without schema validation.
  -h, --help              Show this help.

Updates (releases only):
  AUTO_UPDATE=true        Install a newer release without prompting.
  AUTO_UPDATE=false       Never check for updates.
  UPDATE_FEED_URL         Release feed to check.

Reverse proxy / HTTPS (see docs/https.md), set in .env.local:
  FRONTEND_URL            Public frontend origin, e.g. https://chat.example.com
  CONVEX_SELF_HOSTED_URL  Public backend origin, e.g. https://convex.example.com
  CONVEX_SITE_URL         Public HTTP actions origin
  CONVEX_INTERFACE        Backend bind address (set 127.0.0.1 behind a proxy)
  CONVEX_PORT             Backend port
  CONVEX_SITE_PORT        HTTP actions port
  FRONTEND_PORT           Web client port
  SIDECAR_PORT            Local sidecar port
  FRONTEND_HOST           Frontend bind address (default 127.0.0.1)
  NODE_ACTION_USER_TIMEOUT_SECS
                          Backend Node action timeout in seconds
                          (default: 1800; keep above the stream engine's
                          5-minute handoff window)

Start ports 4173/3210/3211/3212. Dev ports 5173/4210/4211/4212, dashboard 6791.
Logs live under data/logs in the user profile or .data/logs in development.`)
}
