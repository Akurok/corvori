export type ShellDenial = {
  access: 'filesystem' | 'network'
  operation: string
  target?: string
}

export function describeShellDenial(denial: ShellDenial) {
  return [denial.operation, denial.target].filter(Boolean).join(' ')
}

export type ShellRetry = { jobId: string }

/** Read the one-time retry from a shell tool input. */
export function shellRetry(input: unknown) {
  const retry = (input as { retry?: Partial<ShellRetry> } | null)?.retry
  if (typeof retry?.jobId !== 'string' || Object.keys(retry).length !== 1)
    return
  return {
    jobId: retry.jobId,
    label: 'Run once outside the sandbox',
    scope:
      'This retry grants your user account’s filesystem and network access.',
  }
}
