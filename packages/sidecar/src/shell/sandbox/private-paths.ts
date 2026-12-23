import { realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { APP_ID } from '@cv/core/const'
import { regularProfile } from '@cv/core/profile'
import { dataRoot } from '../../agent-files/storage'
import { isOutside } from '../../mcp/workspace/access'
import { ensurePlainDirectory } from '../../session-files/storage'
import type { ShellEnvironment } from '../launch'
import { SandboxScopeError } from './scope-error'

function installationData() {
  return resolve(process.env.CHAT_DATA_DIR || '.data')
}

async function systemScratchRoot() {
  const uid = process.getuid?.()
  const name = uid === undefined
    ? `${APP_ID}-shell-scratch`
    : `${APP_ID}-shell-scratch-${uid}`
  return join(await realpath(tmpdir()), name)
}

/** Place scratch outside writable workspace roots when storage needs a write deny. */
export async function ensureSystemScratchRoot() {
  const root = await systemScratchRoot()
  await ensurePlainDirectory(root)
  const uid = process.getuid?.()
  if (uid !== undefined) {
    const directory = await stat(root)
    if (directory.uid !== uid || (directory.mode & 0o077) !== 0) {
      throw new Error('Shell temporary storage must be private')
    }
  }
  return root
}

/** Keep service state, other jobs and on-disk credentials private even with broad reads. */
export async function privateShellPaths(
  roots: string[],
  env?: ShellEnvironment,
) {
  const data = installationData()
  const sidecar = process.env.CHAT_SIDECAR_DATA_DIR
    ? dataRoot()
    : join(data, 'sidecar')
  const storage = [
    data,
    sidecar,
    regularProfile(),
    ...(process.env.CORVORI_AUTH_DIR ? [process.env.CORVORI_AUTH_DIR] : []),
  ]
  const personal = [env?.SESSION_DIR, env?.AGENT_DIR]
  const hidden = new Set<string>()

  const credentials = [
    resolve('.env'),
    resolve('.env.local'),
    data + '.owner.json',
    data + '.lock',
  ]
  const candidates = [...storage, ...credentials, await systemScratchRoot()]
  const resolved = await Promise.all(
    candidates.map((path) =>
      realpath(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    ),
  )

  for (let i = 0; i < candidates.length; i++) {
    const canonical = resolved[i]
    if (!canonical) continue
    const path = candidates[i]!
    for (const root of roots) {
      if (isOutside(canonical, root)) continue
      const ownDirectory = personal.some((dir) => dir && !isOutside(dir, root))
      if (storage.includes(path) && ownDirectory && root !== canonical) continue
      throw new SandboxScopeError(
        root,
        'private Corvori storage or credentials',
      )
    }
    hidden.add(canonical)
  }
  return [...hidden]
}
