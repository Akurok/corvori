import { stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { isOutside } from '../../mcp/workspace/access'
import type { PreparedShell } from '../launch'
import type { FilesystemPolicy } from './preview'
import { linuxPaths } from './preview-platform'

/** Hide only Corvori's own storage, restoring the current job's authorized subtrees. */
async function privateMounts(policy: FilesystemPolicy, temporary: string) {
  const args: string[] = []
  const hidden = policy.privatePaths.filter(path =>
    !policy.privatePaths.some(parent => parent !== path && !isOutside(parent, path))
  )
  const blocked = join(temporary, 'blocked')
  await writeFile(blocked, '', { flag: 'wx', mode: 0 })
  for (const path of hidden) {
    if (!(await stat(path)).isDirectory()) {
      args.push('--ro-bind', blocked, path)
      continue
    }
    args.push('--tmpfs', path)
    for (const child of policy.exceptions) {
      if (isOutside(path, child)) continue
      const writable = policy.writable.includes(child)
      args.push(writable ? '--bind' : '--ro-bind', child, child)
    }
    args.push('--remount-ro', path)
  }
  return args
}

/** Bind each writable ancestor so a rename cannot move a protected mount aside. */
function writableMounts(policy: FilesystemPolicy) {
  const roots = policy.writable.filter(path =>
    policy.privatePaths.every(root => isOutside(root, path))
  )
  const mounts = new Set(roots)
  for (const path of [...policy.readOnly, ...policy.privatePaths]) {
    const root = roots.find(parent => !isOutside(parent, path))
    if (!root || root === path) continue
    for (let dir = dirname(path); dir !== root; dir = dirname(dir)) {
      mounts.add(dir)
    }
  }
  return [...mounts].sort()
}

/** Mount the live checkout without introducing synthetic files into the working tree. */
export async function linuxPreview(
  policy: FilesystemPolicy,
  temporary: string,
  env: NodeJS.ProcessEnv,
  argv: string[],
  allowNetwork: boolean,
): Promise<PreparedShell> {
  const paths = linuxPaths()
  if (!paths) throw new Error('Missing Linux sandbox helpers')
  const args = [
    '--new-session',
    '--die-with-parent',
    '--unshare-user',
    '--unshare-pid',
    '--cap-drop',
    'ALL',
    ...(process.getuid?.() === 0 ? ['--cap-add', 'CAP_SETFCAP'] : []),
    ...(!allowNetwork ? ['--unshare-net'] : []),
    '--ro-bind',
    '/',
    '/',
  ]
  for (const path of writableMounts(policy)) args.push('--bind', path, path)
  for (const path of policy.readOnly) args.push('--ro-bind', path, path)
  args.push(...await privateMounts(policy, temporary))
  args.push('--dev', '/dev', '--proc', '/proc', '--', paths.seccomp, ...argv)
  return { file: paths.bwrap, args, env: { ...env, SRT_ALLOW_NESTED_USERNS: '0' } }
}
