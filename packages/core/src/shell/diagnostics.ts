export type ShellDenial = {
  access: 'filesystem' | 'network'
  operation: string
  target?: string
}

export function describeShellDenial(denial: ShellDenial) {
  return [denial.operation, denial.target].filter(Boolean).join(' ')
}

/** macOS shells probe these devices even on unrelated command failures. */
export function isShellDeviceProbe(denial: ShellDenial) {
  return denial.access === 'filesystem' && denial.operation === 'file-write-data'
    && (denial.target === '/dev/tty' || denial.target === '/dev/dtracehelper')
}

export function shellDenialCategory(denial: ShellDenial) {
  if (denial.access === 'network') return 'network'
  return denial.operation.startsWith('file-write-') ? 'write' : 'read'
}

const DEVICE_PROBE = /^\/dev(?:\/(?:tty\w*|pts(?:\/\d+)?|dtracehelper|autofs_nowait))?$/
const RUNTIME_PROBE =
  /(?:\/dyld(?:\/|$)|^\/usr\/share\/locale(?:\/|$)|\/(?:\.GlobalPreferences[^/]*\.plist|\.CFUserTextEncoding)$)/

function denialRank(denial: ShellDenial) {
  const category = shellDenialCategory(denial)
  if (category === 'network') return 0
  const target = denial.target ?? ''
  if (DEVICE_PROBE.test(target) || RUNTIME_PROBE.test(target)) return 4
  if (category === 'write') return 1
  if (/^(?:\/System\/|\/usr\/|\/Library\/Preferences\/)/.test(target)) return 3
  return 2
}

/** Rank the preview while preserving every recorded denial and ties in log order. */
export function rankShellDenials(denials: readonly ShellDenial[]) {
  return [...denials].sort((a, b) => denialRank(a) - denialRank(b))
}

export type ShellFailedStage = {
  command: string
  index: number
  operator: '|' | '&&'
  exitCode: number
}

export type ShellDiagnostics = {
  sandboxDenials?: ShellDenial[]
  failedSandboxStages?: ShellFailedStage[]
}
