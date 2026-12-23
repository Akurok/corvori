import { APP_ID } from '@cv/core/const'
import { SCHEMA_MIGRATION_VERSION, type SchemaMigrationState } from '@cv/core/migration-version'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

import { browserOrigins, type RunnerConfig } from './config'
import { loadEnvFile, readEnvFile, updateEnvFile } from './env-file'
import { commandResult, green, output, type ProcessManager } from './processes'

// The backend gets the Convex URLs from flags
const runnerOwnedEnvVars = new Set([
  'CONVEX_CLOUD_URL',
  'CONVEX_SITE_URL',
  'INSTANCE_SECRET',
  'CONVEX_SELF_HOSTED_ADMIN_KEY',
  'CORVORI_PROFILE_DIR',
  'CHAT_DATA_DIR',
  'CORVORI_AUTH_DIR',
])

export async function prepareEnvironment(config: RunnerConfig) {
  await loadEnvFile(config.envFile)

  const instanceSecret = process.env.INSTANCE_SECRET ?? randomBytes(32).toString('hex')
  if (!process.env.INSTANCE_SECRET) {
    console.log('Generated new instance secret.')
  }

  const adminKey = await deriveAdminKey(config, instanceSecret)
  const betterAuthSecret = process.env.BETTER_AUTH_SECRET
    ?? randomBytes(32).toString('hex')

  config.instanceSecret = instanceSecret
  config.convexSelfHostedAdminKey = adminKey
  config.betterAuthSecret = betterAuthSecret
  config.sidecarSecret = process.env.SIDECAR_SECRET ?? randomBytes(32).toString('hex')

  const origins = browserOrigins(config)
  await updateEnvFile(
    config.envFile,
    {
      BETTER_AUTH_SECRET: betterAuthSecret,
      SIDECAR_SECRET: config.sidecarSecret,
      CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey,
      INSTANCE_SECRET: instanceSecret,
      VITE_CONVEX_SITE_URL: origins.siteUrl,
      VITE_CONVEX_URL: origins.convexUrl,
    },
    ['CONVEX_DEPLOYMENT'],
  )
}

export async function deriveAdminKey(
  config: RunnerConfig,
  instanceSecret: string,
) {
  return output(
    [
      config.convexBinary,
      'keygen',
      'admin-key',
      '--instance-name',
      config.convexInstanceName,
      '--instance-secret',
      instanceSecret,
    ],
    { cwd: config.projectRoot },
  )
}

export function convexBackendEnvironment(config: RunnerConfig) {
  return {
    DISABLE_BEACON: process.env.DISABLE_BEACON ?? 'true',
    DOCUMENT_RETENTION_DELAY: config.convexDocumentRetentionDelay,
  }
}

export async function startBackend(
  manager: ProcessManager,
  config: RunnerConfig,
  timeoutMs = 60000,
) {
  if (!config.instanceSecret) {
    throw new Error('INSTANCE_SECRET was not prepared')
  }

  await mkdir(join(config.dataDir, 'storage'), { recursive: true })
  const origins = browserOrigins(config)
  const backend = await manager.spawn(
    'convex-backend',
    [
      config.convexBinary,
      '--instance-name',
      config.convexInstanceName,
      '--instance-secret',
      config.instanceSecret,
      '--interface',
      config.convexInterface,
      '--port',
      String(config.convexPort),
      '--site-proxy-port',
      String(config.convexSitePort),
      // Origins for generated links (file storage) and the JWT issuer to point
      // at. Necessary when using a proxy.
      '--convex-origin',
      origins.convexUrl,
      '--convex-site',
      origins.siteUrl,
      '--local-storage',
      join(config.dataDir, 'storage'),
      join(config.dataDir, 'convex.sqlite3'),
    ],
    {
      env: {
        ...convexBackendEnvironment(config),
        RUST_LOG: config.rustLog + ',common::http=info',
        NODE_ACTION_USER_TIMEOUT_SECS: config.convexNodeActionTimeoutSecs,
      },
      // The backend drains on SIGINT and manages its own executor.
      shutdown: { order: 1, signal: 'SIGINT', leaderOnly: true },
    },
  )
  // Only trust an HTTP response after this child has bound both sockets.
  await Promise.all(
    ['backend listening on', 'backend_http_proxy listening on'].map(text =>
      backend.waitForLine(text, timeoutMs)
    ),
  )
  return backend
}

export async function setConvexEnvironment(config: RunnerConfig) {
  if (!config.betterAuthSecret || !config.sidecarSecret) {
    throw new Error('Convex credentials were not prepared')
  }

  const origins = browserOrigins(config)
  const env = await readEnvFile(config.envFile)
  const values = new Map<string, string>()

  for (const [key, value] of Object.entries(env)) {
    if (runnerOwnedEnvVars.has(key)) continue
    values.set(key, process.env[key] ?? value)
  }
  values.set('BETTER_AUTH_SECRET', config.betterAuthSecret)
  values.set('SIDECAR_SECRET', config.sidecarSecret)
  values.set('SITE_URL', origins.siteUrl)
  values.set('FRONTEND_URL', origins.frontendUrl)
  values.set('CORVORI_MODE', config.mode)
  values.set('SIDECAR_URL', `http://127.0.0.1:${config.sidecarPort}`)

  const changes = [...values].map(([name, value]) => ({ name, value }))
  await convexEnv(config, changes)
  for (const [name, _] of values) {
    console.log(`${green('✔')} Successfully set ${name}`)
  }
}

export async function deployConvex(
  manager: ProcessManager,
  config: RunnerConfig,
  processName = 'convex-deploy',
  cwd = config.convexRoot,
) {
  // Convex prefixes component paths with "./" even across Windows drives.
  const crossDrive = isAbsolute(relative(cwd, config.convexRoot))
  await manager.run(
    processName,
    [
      config.nodeBinary,
      join(config.projectRoot, 'node_modules/convex/bin/main.js'),
      'deploy',
      '--url',
      config.convexInternalUrl,
      '--admin-key',
      config.convexSelfHostedAdminKey ?? '',
      '--typecheck',
      'disable',
      '--codegen',
      'disable',
    ],
    { cwd, env: { CORVORI_CONVEX_PRESERVE_SYMLINKS: crossDrive ? '1' : '0' } },
  )
}

type MigrationDeployment = {
  complete(): Promise<void>
  deploy(phase: 'migration' | 'strict'): Promise<void>
  migrate(): Promise<void>
}

/** Deploys migration code permissively, migrates, then verifies strict schema. */
export async function runMigrationDeployment(ops: MigrationDeployment) {
  await ops.deploy('migration')
  try {
    await ops.migrate()
  } catch (migrationError) {
    try {
      await ops.deploy('strict')
    } catch (strictError) {
      throw new AggregateError(
        [migrationError, strictError],
        'Migration failed and strict schema validation could not be restored',
        { cause: strictError },
      )
    }
    throw migrationError
  }
  await ops.deploy('strict')
  await ops.complete()
}

export type MigrationBootMode = 'migrate' | 'strict'

/** Chooses a safe boot path from the last strictly completed release. */
export function migrationBootMode(
  state: SchemaMigrationState | undefined,
  targetVersion: number = SCHEMA_MIGRATION_VERSION,
): MigrationBootMode {
  if (!state) return 'migrate'

  const newestVersion = Math.max(state.version, state.targetVersion)
  if (newestVersion > targetVersion) {
    throw new Error(
      `Database schema version ${newestVersion} is newer than this app's version ${targetVersion}`,
    )
  }
  if (
    state.phase === 'complete'
    && state.version === targetVersion
    && state.targetVersion === targetVersion
  ) {
    return 'strict'
  }
  return 'migrate'
}

/** Produces the isolated schema source used only by the migration deploy. */
export function disableSchemaValidation(source: string) {
  const enabled = 'const schemaValidation = true'
  if (!source.includes(enabled)) {
    throw new Error('Could not locate the schema validation declaration')
  }
  return source.replace(enabled, 'const schemaValidation = false')
}

/** Deploys strictly on ordinary boots and runs the recovery path when needed. */
export async function deployWithMigrations(
  manager: ProcessManager,
  config: RunnerConfig,
) {
  const state = await readDeployedReleaseState(config)

  if (migrationBootMode(state) === 'strict') {
    console.log('Schema migrations are current.')
    await deployConvex(manager, config)
    return
  }

  await runMigrationDeployment({
    complete: () => completeRelease(config),
    deploy: (phase) =>
      phase === 'migration'
        ? deployUnvalidatedSchema(manager, config, 'convex-deploy-migrations')
        : deployConvex(manager, config),
    migrate: () => runMigrations(manager, config),
  })
}

const releaseStateFunction = 'migrations:_getReleaseState'

export function convexRunCommand(config: RunnerConfig, functionName: string) {
  return [
    config.nodeBinary,
    join(config.projectRoot, 'node_modules/convex/bin/main.js'),
    'run',
    functionName,
    '--url',
    config.convexInternalUrl,
    '--admin-key',
    config.convexSelfHostedAdminKey ?? '',
    '--typecheck',
    'disable',
    '--codegen',
    'disable',
  ]
}

async function readDeployedReleaseState(
  config: RunnerConfig,
): Promise<SchemaMigrationState | undefined> {
  const result = await commandResult(
    convexRunCommand(config, releaseStateFunction),
    { cwd: config.convexRoot },
  )
  return parseDeployedReleaseState(result)
}

export function parseDeployedReleaseState(
  result: Awaited<ReturnType<typeof commandResult>>,
): SchemaMigrationState | undefined {
  if (result.exitCode !== 0) {
    if (result.stderr.includes(`Could not find function for '${releaseStateFunction}'`)) {
      return undefined
    }
    throw new Error(`Could not read schema migration state: ${result.stderr.trim()}`)
  }

  // Convex prints no stdout when the query returns null.
  const stdout = result.stdout.trim()
  if (!stdout) return undefined
  const value: unknown = JSON.parse(stdout)
  if (value === null) return undefined
  if (!isSchemaMigrationState(value)) {
    throw new Error('The deployed schema migration state is invalid')
  }
  return value
}

function isSchemaMigrationState(value: unknown): value is SchemaMigrationState {
  if (!value || typeof value !== 'object') return false
  const state = value as Record<string, unknown>
  return (
    state.key === 'schema'
    && (state.phase === 'migrating' || state.phase === 'complete')
    && typeof state.targetVersion === 'number'
    && typeof state.updatedAt === 'number'
    && typeof state.version === 'number'
  )
}

async function completeRelease(config: RunnerConfig) {
  const result = await commandResult(
    convexRunCommand(config, 'migrations:_completeRelease'),
    { cwd: config.convexRoot },
  )
  if (result.exitCode !== 0) {
    throw new Error(
      `Could not finalize schema migration: ${result.stderr.trim()}`,
    )
  }
}

/** Deploys a temporary copy so the tracked schema always remains strict. */
export async function deployUnvalidatedSchema(
  manager: ProcessManager,
  config: RunnerConfig,
  processName = 'convex-deploy-unvalidated',
) {
  const tempParent = join(config.dataDir, 'tmp')
  await mkdir(tempParent, { recursive: true })
  const root = await mkdtemp(join(tempParent, 'convex-unvalidated-'))

  try {
    const sourceRoot = join(config.convexRoot, 'packages/convex/src')
    const functionsRoot = join(root, 'packages/convex/src')

    await cp(sourceRoot, functionsRoot, { recursive: true })
    await cp(
      join(config.projectRoot, 'packages/core/src'),
      join(root, 'packages/core/src'),
      { recursive: true },
    )
    await linkMigrationDependencies(config.convexRoot, root)
    await writeFile(
      join(root, 'convex.json'),
      `${JSON.stringify({ functions: 'packages/convex/src' }, null, 2)}\n`,
    )
    await writeFile(
      join(root, 'package.json'),
      `${
        JSON.stringify(
          {
            name: `${APP_ID}-unvalidated-deploy`,
            private: true,
            type: 'module',
            dependencies: { convex: '*' },
          },
          null,
          2,
        )
      }\n`,
    )
    await writeFile(
      join(root, 'tsconfig.json'),
      `${
        JSON.stringify(
          {
            compilerOptions: {
              module: 'ESNext',
              moduleResolution: 'bundler',
              paths: {
                '@cv/convex/*': ['./packages/convex/src/*'],
                '@cv/core/*': ['./packages/core/src/*'],
              },
              target: 'ES2022',
            },
          },
          null,
          2,
        )
      }\n`,
    )

    const schemaPath = join(functionsRoot, 'schema.ts')
    const schema = await readFile(schemaPath, 'utf8')
    await chmod(schemaPath, 0o600)
    await writeFile(schemaPath, disableSchemaValidation(schema))

    await deployConvex(manager, config, processName, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** Preserve dependency lookup from the copied Convex and core sources. */
export async function linkMigrationDependencies(
  sourceRoot: string,
  migrationRoot: string,
) {
  const directories = ['', 'packages/convex', 'packages/core']
  for (const directory of directories) {
    const source = join(sourceRoot, directory, 'node_modules')
    if (existsSync(source)) {
      const target = join(migrationRoot, directory, 'node_modules')
      await symlink(source, target, 'junction')
    }
  }
}

/** Runs db migrations for the current release. */
export async function runMigrations(
  manager: ProcessManager,
  config: RunnerConfig,
) {
  await manager.run(
    'convex-migrate',
    convexRunCommand(config, 'migrations:_applyRelease'),
    { cwd: config.convexRoot },
  )
}

export async function startConvexDev(
  manager: ProcessManager,
  config: RunnerConfig,
) {
  const convexDev = await manager.spawn(
    'convex-dev',
    [
      config.nodeBinary,
      join(config.projectRoot, 'node_modules/convex/bin/main.js'),
      'dev',
      '--url',
      config.convexInternalUrl,
      '--admin-key',
      config.convexSelfHostedAdminKey ?? '',
    ],
    { cwd: config.convexRoot },
  )
  await convexDev.waitForLine('functions ready', 120_000)
  return convexDev
}

async function convexEnv(
  config: RunnerConfig,
  changes: { name: string; value: string }[],
) {
  const response = await fetch(
    `${config.convexInternalUrl}/api/update_environment_variables`,
    {
      body: JSON.stringify({ changes }),
      headers: {
        Authorization: `Convex ${config.convexSelfHostedAdminKey ?? ''}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      redirect: 'error',
    },
  )

  if (!response.ok) {
    const details = (await response.text()).trim()
    throw new Error(
      `Failed to set Convex environment variables (${response.status}): ${details}`,
    )
  }
}
