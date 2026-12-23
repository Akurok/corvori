import { homedir } from 'node:os'
import { join } from 'node:path'

import type { ShellEnvironment } from './launch'

const variables = [
  'PATH',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TERM',
  'COLORTERM',
  'USER',
  'USERNAME',
  'LOGNAME',
  'SHELL',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'PATHEXT',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramData',
]

/** Pass user lookup and profile settings without exporting the service environment. */
export function userShellEnvironment(roots?: ShellEnvironment): NodeJS.ProcessEnv {
  const env = Object.fromEntries(variables.map((name) => [name, process.env[name]]))
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith('LC_')) env[name] = value
  }
  if (process.platform === 'win32') {
    env.PATHEXT ??= '.COM;.EXE;.BAT;.CMD'
    if (env.SystemRoot) env.ComSpec ??= join(env.SystemRoot, 'System32/cmd.exe')
  }
  return {
    ...env,
    HOME: homedir(),
    ...roots,
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
  }
}
