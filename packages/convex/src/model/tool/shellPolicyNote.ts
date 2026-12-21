import type { SandboxAvailability } from '@cv/core/shell/job-protocol'

export type ShellSandboxPolicy = {
  available: boolean
  status?: SandboxAvailability['status']
  network: boolean
}

/** Describe the effective default policy independent of individual grants. */
export function shellPolicyNote(
  policy: ShellSandboxPolicy & {
    unrestricted: boolean
    readOnly: boolean
  },
) {
  if (policy.readOnly) {
    return 'Plan mode requires a read-only shell sandbox.'
  }
  if (policy.unrestricted || policy.status === 'unsupported') {
    return 'Sandboxing is off. An explicit sandbox: false still requires fresh approval.'
  }
  if (!policy.available) {
    return 'The workspace shell sandbox is temporarily unavailable. Sandboxed jobs cannot start.'
  }
  const network = policy.network ? 'enabled' : 'restricted'
  return `Sandboxing is on. Network access is ${network}. `
    + 'Writes are limited to workspace, session, agent directories, approved folders, caches and scratch space.'
}
