import { privateShellPaths } from '@cv/sidecar/shell/sandbox/private-paths'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkCompatibility } from '~/scripts/runner/compatibility'
import { browserOrigins, getConfig, parseRunnerOptions, projectRoot } from '~/scripts/runner/config'
import { lockProfile, ProfileBusy } from '~/scripts/runner/lock'
import { assertPorts } from '~/scripts/runner/ports'

let root: string
const env = { ...process.env }
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'corvori-profile-')))
  process.env.CORVORI_PROFILE_DIR = join(root, 'profile')
  for (const name of [
    'CHAT_DATA_DIR',
    'FRONTEND_HOST',
    'CONVEX_INTERFACE',
    'FRONTEND_PORT',
    'FRONTEND_URL',
    'CONVEX_PORT',
    'CONVEX_SELF_HOSTED_URL',
    'CONVEX_SITE_PORT',
    'CONVEX_SITE_URL',
    'SIDECAR_PORT',
  ]) delete process.env[name]
})
afterEach(() => {
  process.env = { ...env }
  rmSync(root, { recursive: true, force: true })
})

test('keeps development and regular data, credentials and ports separate', () => {
  const dev = getConfig('dev')
  const start = getConfig('start')
  expect(start.dataDir).toBe(join(root, 'profile/data'))
  expect(dev.dataDir).toBe(join(projectRoot, '.data'))
  expect(dev.envFile).not.toBe(start.envFile)
  expect(dev.authDir).not.toBe(start.authDir)
  expect([dev.frontendPort, dev.convexPort, dev.convexSitePort, dev.sidecarPort]).toEqual(
    [5173, 4210, 4211, 4212],
  )
  expect([start.frontendPort, start.convexPort, start.convexSitePort, start.sidecarPort])
    .toEqual([4173, 3210, 3211, 3212])
})

test('selects the requested profile via --profile while preserving mode ports', () => {
  expect(parseRunnerOptions(['dev']).profile).toBe('dev')
  expect(parseRunnerOptions(['start']).profile).toBe('default')
  expect(parseRunnerOptions(['dev', '--profile=default']).profile).toBe('default')
  expect(parseRunnerOptions(['start', '--profile', 'dev']).profile).toBe('dev')
  expect(parseRunnerOptions(['--profile', 'dev', 'start'])).toMatchObject({
    mode: 'start',
    profile: 'dev',
  })
  expect(() => parseRunnerOptions(['dev', '--profile=prod'])).toThrow(
    'Invalid --profile value "prod"',
  )
  expect(() => parseRunnerOptions(['dev', '--profile'])).toThrow(
    'Invalid --profile value ""',
  )

  const devOnDefault = getConfig('dev', undefined, false, 'default')
  const start = getConfig('start')
  expect(devOnDefault.dataDir).toBe(start.dataDir)
  expect(devOnDefault.envFile).toBe(start.envFile)
  expect(devOnDefault.authDir).toBe(start.authDir)
  expect([
    devOnDefault.frontendPort,
    devOnDefault.convexPort,
    devOnDefault.convexSitePort,
    devOnDefault.sidecarPort,
  ]).toEqual([5173, 4210, 4211, 4212])

  const startOnDev = getConfig('start', undefined, false, 'dev')
  const dev = getConfig('dev')
  expect(startOnDev.dataDir).toBe(dev.dataDir)
  expect(startOnDev.envFile).toBe(dev.envFile)
  expect(startOnDev.authDir).toBe(dev.authDir)
  expect([
    startOnDev.frontendPort,
    startOnDev.convexPort,
    startOnDev.convexSitePort,
    startOnDev.sidecarPort,
  ]).toEqual([4173, 3210, 3211, 3212])
})

test('dev defaults to the local frontend and honors an explicit frontend origin', () => {
  process.env.FRONTEND_PORT = '5174'
  expect(browserOrigins(getConfig('dev')).frontendUrl).toBe('http://localhost:5174')

  process.env.FRONTEND_URL = 'https://dev.example.com'
  expect(browserOrigins(getConfig('dev')).frontendUrl).toBe('https://dev.example.com')
})

test('sharing defaults to loopback and stays private after an interrupted restart', () => {
  const profile = process.env.CORVORI_PROFILE_DIR!
  mkdirSync(profile)
  const settings = join(profile, 'settings.json')
  writeFileSync(settings, 'invalid')
  expect(getConfig('start').convexInterface).toBe('127.0.0.1')
  const options = parseRunnerOptions(['start', '--lan'])
  expect(getConfig('start', options.lan).frontendHost).toBe('0.0.0.0')
  expect(getConfig('start').frontendHost).toBe('127.0.0.1')
  process.env.FRONTEND_HOST = '127.0.0.1'
  process.env.FRONTEND_URL = 'http://192.168.1.10:4173'
  process.env.CONVEX_PORT = '6123'
  writeFileSync(settings, '{"lanEnabled":true}')
  expect(getConfig('start').frontendHost).toBe('127.0.0.1')
  expect(getConfig('start').convexInterface).toBe('0.0.0.0')
  expect(getConfig('start').convexPort).toBe(6123)
  for (const pendingLan of [false, true]) {
    writeFileSync(settings, JSON.stringify({ lanEnabled: true, pendingLan }))
    expect(getConfig('start').convexInterface).toBe('127.0.0.1')
    expect(getConfig('start', true).convexInterface).toBe('0.0.0.0')
  }
})

test('public deployment URLs disable LAN sharing even when previously enabled', () => {
  const profile = process.env.CORVORI_PROFILE_DIR!
  mkdirSync(profile)
  writeFileSync(join(profile, 'settings.json'), '{"lanEnabled":true}')

  process.env.FRONTEND_URL = 'https://app.example.com'
  process.env.CONVEX_SELF_HOSTED_URL = 'https://srv.example.com'
  process.env.CONVEX_SITE_URL = 'https://site.example.com'

  for (const lan of [undefined, true]) {
    expect(getConfig('start', lan)).toMatchObject({
      publicDeployment: true,
      lanEnabled: false,
      frontendHost: '127.0.0.1',
      convexInterface: '127.0.0.1',
    })
  }
})

test('explicit bind addresses take precedence for a public deployment', () => {
  process.env.CONVEX_SITE_URL = 'https://site.example.com'
  process.env.FRONTEND_HOST = '0.0.0.0'
  process.env.CONVEX_INTERFACE = '0.0.0.0'

  expect(getConfig('start')).toMatchObject({
    publicDeployment: true,
    lanEnabled: false,
    frontendHost: '0.0.0.0',
    convexInterface: '0.0.0.0',
  })
})

test('locks the canonical directory across aliases and port changes', async () => {
  const data = join(root, 'data')
  const alias = join(root, 'alias')
  mkdirSync(data)
  symlinkSync(data, alias, 'junction')
  const lock = lockProfile(data)
  try {
    process.env.CHAT_DATA_DIR = alias
    process.env.CONVEX_PORT = '5123'
    expect(() => lockProfile(getConfig('dev').dataDir)).toThrow(ProfileBusy)
  } finally {
    lock.release()
  }
  writeFileSync(data + '.owner.json', JSON.stringify({ pid: 99999999, children: [] }))
  lockProfile(alias).release()
})

test('does not trust an unrelated HTTP server or stop it', async () => {
  let requests = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests++
      return new Response('ok')
    },
  })
  try {
    const config = { ...getConfig('start'), convexPort: server.port! }
    await expect(assertPorts(config)).rejects.toThrow(String(server.port))
    expect(requests).toBe(0)
    expect((await fetch(server.url)).ok).toBe(true)
  } finally {
    server.stop(true)
  }
})

test('a broad workspace excludes the profile and blocks direct access', async () => {
  const profile = process.env.CORVORI_PROFILE_DIR!
  mkdirSync(profile)
  expect(await privateShellPaths([root])).toContain(profile)
  await expect(privateShellPaths([join(profile, 'desktop')])).rejects.toThrow()
})

test('rejects newer releases and unreadable existing databases', () => {
  const config = {
    ...getConfig('start'),
    dataDir: root,
    instanceSecret: 'test',
    betterAuthSecret: 'test',
  }
  const file = join(root, 'release-state.json')
  writeFileSync(file, JSON.stringify({ version: '999.0.0', phase: 'pending' }))
  expect(() => checkCompatibility(config)).toThrow('or later')
  rmSync(file)
  writeFileSync(join(root, 'convex.sqlite3'), 'invalid')
  expect(() => checkCompatibility(config)).toThrow()
})
