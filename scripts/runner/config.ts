import { readJson } from '@cv/core/atomic-json'
import { preferences, type SavedPreferences } from '@cv/core/desktop'
import { isLocalNetworkHostname } from '@cv/core/local-network'
import { profilePaths } from '@cv/core/profile'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export type RunnerMode = 'dev' | 'start'
export type RunnerProfile = 'default' | 'dev'

/** Binary versions a release runs on. The bootstrap scripts read the same file. */
export type PinnedVersions = {
  bun: string
  bunMinimum: string
  convexBackend: string
  node: string
}

export type RunnerOptions = {
  filterLogs: boolean
  forceBuild: boolean
  install: boolean
  lan?: boolean
  mode: RunnerMode
  profile: RunnerProfile
  rollback: boolean
  schemaValidation: boolean
  update: boolean
}

export type BrowserOrigins = {
  convexUrl: string
  frontendUrl: string
  siteUrl: string
}

export type RunnerConfig = {
  packaged: boolean
  authDir: string
  betterAuthSecret?: string
  sidecarSecret?: string
  binDir: string
  clientRoot: string
  convexBinary: string
  convexDashboardContainer: string
  convexDashboardImage: string
  convexDashboardPort: number
  convexInstanceName: string
  convexDocumentRetentionDelay: string
  convexInterface: string
  convexInternalUrl: string
  convexNodeActionTimeoutSecs: string
  convexPort: number
  convexRoot: string
  convexSelfHostedAdminKey?: string
  convexSelfHostedUrl: string
  convexSitePort: number
  convexSiteUrl: string
  dataDir: string
  envFile: string
  frontendHost: string
  frontendPort: number
  frontendDist: string
  frontendUrl: string
  instanceSecret?: string
  lanEnabled: boolean
  logDir: string
  /** False when the user pointed the runner at their own Convex binary. */
  manageConvexBinary: boolean
  /** False when the user pointed the runner at their own Node binary. */
  manageNodeBinary: boolean
  mode: RunnerMode
  profile: RunnerProfile
  userPath?: string
  nodeBinary: string
  nodeVersion: string
  projectRoot: string
  publicDeployment: boolean
  releaseTag: string
  rustLog: string
  sidecarRoot: string
  sidecarDataDir: string
  sidecarPort: number
}

export const projectRoot = resolve(import.meta.dir, '../..')

export function defaultProfile(mode: RunnerMode): RunnerProfile {
  return mode === 'dev' ? 'dev' : 'default'
}

export function profileFor(target: RunnerProfile | RunnerMode) {
  return profilePaths(target === 'dev' ? projectRoot : undefined)
}

function savedLan(file: string) {
  try {
    return preferences(readJson<SavedPreferences>(file) ?? {}).lanEnabled
  } catch {
    return false
  }
}

function isPublicOrigin(value: string) {
  const hostname = URL.parse(value)?.hostname.replace(/^\[|\]$/g, '')
  return !!hostname && !isLocalNetworkHostname(hostname)
}

/** Reads the pins from disk. An update swaps the file, so callers that run
 * after one must re-read rather than use {@link versions}. */
export function readVersions(root: string = projectRoot): PinnedVersions {
  return JSON.parse(
    readFileSync(resolve(root, 'versions.json'), 'utf8'),
  ) as PinnedVersions
}

export const versions = readVersions()

function parseMode(args: string[]): RunnerMode {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--profile') {
      i++
      continue
    }
    if (args[i] === 'dev' || args[i] === 'start') return args[i] as RunnerMode
  }
  return 'dev'
}

function parseProfile(args: string[], mode: RunnerMode): RunnerProfile {
  let value: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--profile') value = args[++i] ?? ''
    else if (arg.startsWith('--profile=')) value = arg.slice('--profile='.length)
  }
  if (value === undefined) return defaultProfile(mode)
  if (value === 'default' || value === 'dev') return value
  throw new Error(`Invalid --profile value "${value}". Expected "default" or "dev".`)
}

export function parseRunnerOptions(args: string[]): RunnerOptions {
  const mode = parseMode(args)
  const profile = parseProfile(args, mode)
  const schemaValidation = !args.includes('--no-schema-validation')
  if (!schemaValidation && mode !== 'start') {
    throw new Error('--no-schema-validation is only supported in start mode')
  }

  return {
    filterLogs: !args.includes('--log-filters=off'),
    forceBuild: args.includes('--rebuild'),
    install: !args.includes('--no-install'),
    lan: args.includes('--local-only') ? false : args.includes('--lan') || undefined,
    mode,
    profile,
    rollback: args.includes('--rollback'),
    schemaValidation,
    update: !args.includes('--no-update'),
  }
}

export function getConfig(
  mode: RunnerMode,
  lan?: boolean,
  packaged = false,
  profile: RunnerProfile = defaultProfile(mode),
): RunnerConfig {
  const { envFile, authDir, dataDir, settings } = profileFor(profile)
  const sidecarDataDir = join(dataDir, 'sidecar')
  const base = mode === 'dev' ? 4210 : 3210
  const frontendPort = numberEnv(
    'FRONTEND_PORT',
    mode === 'start' ? 4173 : 5173,
  )
  const sidecarPort = numberEnv('SIDECAR_PORT', base + 2)
  const convexDashboardPort = numberEnv('CONVEX_DASHBOARD_PORT', 6791)
  const convexInstanceName = process.env.CONVEX_INSTANCE_NAME ?? 'chat'
  const convexPort = numberEnv('CONVEX_PORT', base)
  const convexSitePort = numberEnv('CONVEX_SITE_PORT', base + 1)

  // Where the backend actually listens, used by the CLI and health checks. The
  // public URLs below are what a browser talks to, which differ once a reverse
  // proxy terminates TLS in front of the backend.
  const convexInternalUrl = `http://127.0.0.1:${convexPort}`
  const convexSelfHostedUrl = process.env.CONVEX_SELF_HOSTED_URL
    ?? `http://localhost:${convexPort}`
  const convexSiteUrl = process.env.CONVEX_SITE_URL
    ?? `http://localhost:${convexSitePort}`
  const frontendUrl = process.env.FRONTEND_URL ?? `http://localhost:${frontendPort}`
  const publicDeployment = mode === 'start'
    && [frontendUrl, convexSelfHostedUrl, convexSiteUrl].some(isPublicOrigin)
  const requestedLan = lan ?? (mode === 'start' && savedLan(settings))
  const lanEnabled = requestedLan && !publicDeployment
  const host = lanEnabled ? '0.0.0.0' : '127.0.0.1'
  const binDir = resolve(projectRoot, 'bin')
  const clientRoot = resolve(projectRoot, 'packages/client')
  const convexRoot = projectRoot
  const sidecarRoot = resolve(projectRoot, 'packages/sidecar')

  return {
    authDir,
    packaged,
    betterAuthSecret: process.env.BETTER_AUTH_SECRET,
    binDir,
    clientRoot,
    convexBinary: (!packaged && process.env.CONVEX_BINARY)
      || join(binDir, executableName('convex')),
    convexDashboardContainer: process.env.CONVEX_DASHBOARD_CONTAINER
      ?? `convex-dashboard-${convexInstanceName}`,
    convexDashboardImage: process.env.CONVEX_DASHBOARD_IMAGE
      ?? 'ghcr.io/get-convex/convex-dashboard:latest',
    convexDashboardPort,
    convexInstanceName,
    convexDocumentRetentionDelay: process.env.DOCUMENT_RETENTION_DELAY
      ?? String(60 * 60 * 24 * 2),
    convexInterface: process.env.CONVEX_INTERFACE ?? host,
    convexInternalUrl,
    // This must stay above the stream engine's time window (see STREAM_WINDOW_MS)
    convexNodeActionTimeoutSecs: process.env.ACTION_TIMEOUT_SECS ?? String(30 * 60),
    convexPort,
    convexRoot,
    convexSelfHostedAdminKey: process.env.CONVEX_SELF_HOSTED_ADMIN_KEY,
    convexSelfHostedUrl,
    convexSitePort,
    convexSiteUrl,
    dataDir,
    envFile,
    frontendHost: process.env.FRONTEND_HOST ?? host,
    frontendPort,
    frontendDist: resolve(clientRoot, 'dist'),
    frontendUrl,
    instanceSecret: process.env.INSTANCE_SECRET,
    lanEnabled,
    logDir: resolve(dataDir, 'logs'),
    manageConvexBinary: !process.env.CONVEX_BINARY,
    manageNodeBinary: !process.env.NODE_BINARY,
    mode,
    profile,
    userPath: process.env.PATH,
    nodeBinary: (!packaged && process.env.NODE_BINARY) || defaultNodeBinary(binDir),
    nodeVersion: process.env.RUNNER_NODE_VERSION ?? versions.node,
    projectRoot,
    publicDeployment,
    releaseTag: process.env.RELEASE_TAG ?? versions.convexBackend,
    rustLog: process.env.RUST_LOG
      ?? (mode === 'start'
        ? 'warn,local_backend=error,model::components::config=error'
        : 'info,keybroker::broker=warn'),
    sidecarRoot,
    sidecarDataDir,
    sidecarPort,
  }
}

export function browserOrigins(config: RunnerConfig): BrowserOrigins {
  const local = config.mode === 'dev'

  // Dev mode keeps the Convex endpoints on localhost.
  return {
    convexUrl: local
      ? `http://localhost:${config.convexPort}`
      : config.convexSelfHostedUrl,
    frontendUrl: config.frontendUrl,
    siteUrl: local
      ? `http://localhost:${config.convexSitePort}`
      : config.convexSiteUrl,
  }
}

export function executableName(name: string) {
  return process.platform === 'win32' ? `${name}.exe` : name
}

export function defaultNodeBinary(binDir: string) {
  return process.platform === 'win32'
    ? join(binDir, 'node', 'node.exe')
    : join(binDir, 'node', 'bin', 'node')
}

function numberEnv(name: string, fallback: number) {
  const raw = process.env[name]
  if (!raw) return fallback

  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be a number, got "${raw}"`)
  }
  return value
}
