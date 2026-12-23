import { readJson, writeJson } from '@cv/core/atomic-json'
import { APP_NAME } from '@cv/core/const'
import { compareVersions, parseVersion } from '@cv/core/update/version'
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunnerConfig } from './config'

type State = { version: string; phase: 'pending' | 'complete' }

export function checkCompatibility(config: RunnerConfig) {
  const file = join(config.dataDir, 'release-state.json')
  const db = join(config.dataDir, 'convex.sqlite3')
  const state = readJson<State>(file)
  const version = readJson<{ version: string }>(join(config.projectRoot, 'package.json'))
    ?.version
  if (!version || !parseVersion(version)) throw new Error('Missing release version')
  if (state) {
    if (!parseVersion(state.version) || !['pending', 'complete'].includes(state.phase)) {
      throw new Error('Invalid database release state')
    }
    if (compareVersions(state.version, version) > 0) {
      throw new Error(`This database needs ${APP_NAME} ${state.version} or later.`)
    }
    if (state.phase === 'complete' && !existsSync(db)) {
      throw new Error('Missing database. Restore the matching profile backup.')
    }
  }
  if (existsSync(db)) {
    if (!config.instanceSecret || !config.betterAuthSecret) {
      throw new Error('Missing database identity. Restore the matching .env.local.')
    }
    const reader = new Database(db, { readonly: true })
    try {
      if (!reader.query('SELECT name FROM sqlite_master LIMIT 1').get()) {
        throw new Error('Empty database. Restore the matching backup.')
      }
    } finally {
      reader.close()
    }
  }
  return (phase: State['phase']) => writeJson(file, { version, phase })
}

export async function desktopSnapshot(config: RunnerConfig) {
  checkCompatibility(config)
  if (!existsSync(join(config.dataDir, 'convex.sqlite3'))) {
    throw new Error('Missing database. Backup cancelled.')
  }
  const target = config.dataDir + '.backup-' + Date.now()
  await mkdir(target, { mode: 0o700 })
  for (const name of [
    'convex.sqlite3',
    'convex.sqlite3-wal',
    'convex.sqlite3-shm',
    'release-state.json',
    'storage',
    'sidecar',
  ]) {
    const source = join(config.dataDir, name)
    if (existsSync(source)) {
      await cp(source, join(target, name), { recursive: true, verbatimSymlinks: true })
    }
  }
  await cp(config.envFile, join(target, '.env.local'))
  if (existsSync(config.authDir)) {
    await cp(config.authDir, join(target, 'provider-auth'), {
      recursive: true,
      verbatimSymlinks: true,
    })
  }
  writeJson(join(target, 'snapshot.json'), {
    dataDir: config.dataDir,
    release: readJson(join(target, 'release-state.json')),
  })
}
