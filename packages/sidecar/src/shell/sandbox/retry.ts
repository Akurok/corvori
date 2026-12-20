import type { StartShellJobInput } from '../job-protocol'
import type { ScopedShellRetry } from '../stage-retry'
import { isAbsoluteShellPath, shellPath } from '../system-shell'

function identity(
  job: StartShellJobInput,
  resolvedShell = shellPath(job.shell),
) {
  return JSON.stringify([
    job.sessionId,
    job.owner,
    job.workspaceId,
    job.revision,
    job.agentId,
    job.homeId,
    job.command,
    job.cwd,
    job.shell,
    resolvedShell,
    job.boundSessionDir,
    job.authority,
    [...(job.grantedPaths ?? [])].filter((path) => path !== job.cwd).sort(),
    job.readOnlyWorkspace,
    job.allowSandboxNetworkAccess,
  ])
}

/** Bind a single replay to the failed process and the authority used to launch it. */
export class ShellRetryAuthorization {
  readonly cwd: string
  readonly oneTimeCwd?: string
  readonly shell?: { path: string; interactive?: true }
  private readonly command: string
  private readonly original: string
  private spent = false
  private requestedToolCallId?: string

  constructor(
    input: StartShellJobInput,
    readonly scoped?: ScopedShellRetry,
  ) {
    this.cwd = input.cwd
    this.command = input.command
    this.oneTimeCwd = input.oneTimeCwd
    const path = shellPath(input.shell)
    const reviewShell = scoped?.plan.engine?.path ?? path
    if (isAbsoluteShellPath(reviewShell)) {
      this.shell = {
        path: reviewShell,
        ...(input.allowInteractiveShells && { interactive: true }),
      }
    }
    this.original = identity(input, path)
  }

  get available() {
    return !this.spent
  }

  private check(input: StartShellJobInput) {
    if (this.spent) {
      throw new Error('This job already used its one-time retry')
    }
    if (input.cwd !== this.cwd) {
      throw new Error('Use the absolute working directory of the failed job')
    }
    if (input.command !== this.command) {
      throw new Error(
        'A sandbox retry must repeat the exact command from the failed job',
      )
    }
    if (identity(input) !== this.original) {
      throw new Error('The original shell invocation or workspace has changed')
    }
    if (!input.toolCallId || !input.retry) {
      throw new Error('Missing retry request')
    }
    return input.toolCallId
  }

  request(input: StartShellJobInput) {
    this.requestedToolCallId = this.check(input)
  }

  consume(input: StartShellJobInput) {
    const toolCallId = this.check(input)
    if (this.requestedToolCallId !== toolCallId) {
      throw new Error('This retry request has expired')
    }
    this.spent = true
    return this.scoped
  }
}
