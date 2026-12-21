import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export function regularProfile() {
  if (process.env.CORVORI_PROFILE_DIR) return resolve(process.env.CORVORI_PROFILE_DIR)
  const home = homedir()
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(home, 'AppData/Local'), 'Corvori')
  }
  if (process.platform === 'darwin') {
    return join(home, 'Library/Application Support/Corvori')
  }
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'Corvori')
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
