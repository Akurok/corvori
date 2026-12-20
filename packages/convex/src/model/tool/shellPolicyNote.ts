export type ShellSandboxPolicy = {
  available: boolean
  docker: boolean
  backend?: string
  network: boolean
  hostRequests: boolean
}

/** Describes the effective default policy independent of individual grants. */
export function shellPolicyNote(
  policy: ShellSandboxPolicy & {
    unrestricted: boolean
    readOnly: boolean
  },
) {
  const mode = policy.readOnly ? ' Plan mode is active.' : ''
  const request = policy.hostRequests && !policy.readOnly
    ? ' If more access is needed, request the smallest command with sandbox: false and explain why in desc.'
    : ''
  if (policy.unrestricted) {
    return 'Shell policy allows unrestricted host execution by default.' + mode + request
  }
  if (!policy.available) {
    return 'The workspace shell sandbox is unavailable. Shell access still requires current permissions.'
      + mode
  }

  const backend = policy.docker ? 'Docker' : policy.backend === 'darwin'
    ? 'macOS'
    : policy.backend === 'win32'
    ? 'Windows'
    : policy.backend === 'linux'
    ? 'Linux'
    : 'native'
  const scope = policy.readOnly ? 'read-only workspace sandbox' : 'workspace sandbox'
  const environment = policy.docker ? '' : ' It uses an isolated PATH and HOME.'
  const network = policy.network ? 'enabled' : 'restricted'

  return `Shell normally uses the ${backend} ${scope}.${environment} Network access is ${network}. Approved paths and commands may have exceptions. Diagnose failures before attributing them to the sandbox.`
    + request
}
