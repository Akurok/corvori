import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { APP_NAME } from './const'

export function regularProfile() {
  if (process.env.CORVORI_PROFILE_DIR) return resolve(process.env.CORVORI_PROFILE_DIR)
  const home = homedir()
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(home, 'AppData/Local'), APP_NAME)
  }
  if (process.platform === 'darwin') {
    return join(home, 'Library/Application Support', APP_NAME)
  }
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), APP_NAME)
}

export function profilePaths(devRoot?: string) {
  const root = devRoot ?? regularProfile()
  const dataDir = resolve(root, process.env.CHAT_DATA_DIR || (devRoot ? '.data' : 'data'))
  return {
    root,
    dataDir,
    envFile: join(root, '.env.local'),
    authDir: join(devRoot ? dataDir : root, 'provider-auth'),
    settings: join(root, 'settings.json'),
  }
}
