import { readJson, writeJson } from '@cv/core/atomic-json'
import { type DesktopInfo, type Preferences, preferences } from '@cv/core/desktop'
import { profilePaths } from '@cv/core/profile'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { privateAddress } from './policy'
import type { Ready } from './runner'

type Saved = Partial<Preferences> & {
  mode?: 'local' | 'remote'
  remote?: string
  bounds?: Electron.Rectangle
  pendingLan?: boolean
}
export const profile = profilePaths()
function readSettings() {
  try {
    return readJson<Saved>(profile.settings) ?? {}
  } catch {
    return {}
  }
}
export const saved = readSettings()
export function save(change: Saved) {
  const next = { ...saved, ...change }
  writeJson(profile.settings, next)
  Object.assign(saved, next)
}

function startup(enable?: boolean) {
  if (process.platform !== 'linux') {
    if (enable !== undefined) app.setLoginItemSettings({ openAtLogin: enable })
    return app.getLoginItemSettings().openAtLogin
  }
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
    'autostart/corvori.desktop')
  const path = process.env.APPIMAGE
  if (!path) {
    if (enable) throw new Error('Launch the AppImage to register startup.')
    return false
  }
  if (/[\r\n]/.test(path)) throw new Error('Invalid AppImage path')
  const escaped = path.replaceAll('%', '%%').replace(/["$`\\]/g, '\\$&').replaceAll('\\',
    '\\\\')
  const entry = `[Desktop Entry]\nType=Application\nName=Corvori\nExec="${escaped}"\n`
  if (enable) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, entry, { mode: 0o600 })
  } else if (enable === false) rmSync(file, { force: true })
  return existsSync(file) && readFileSync(file, 'utf8') === entry
}

export function setLogin(enabled: boolean) {
  if (!app.isPackaged) {
    throw new Error('Install the desktop application to register login.')
  }
  if (startup(enabled) !== enabled) throw new Error('System login registration failed.')
}

export function info(ready?: Ready): DesktopInfo {
  const hosts = ready?.hosts
  const addresses = hosts?.every(host => host === '0.0.0.0')
    ? Object.values(networkInterfaces()).flatMap(items =>
      (items ?? []).filter(item => !item.internal && privateAddress(item.address)).map(
        item => 'http://' + item.address + ':' + ready?.port,
      )
    )
    : []
  return {
    ...preferences(saved),
    login: app.isPackaged && startup(),
    version: app.getVersion(),
    dataDir: ready?.dataDir ?? profile.dataDir,
    network: hosts
      ? `Frontend ${hosts[0]} · Convex ${hosts[1]}${
        ready?.overridden ? ' · Explicit host settings override sharing.' : ''
      }`
      : undefined,
    addresses,
  }
}
