import type { StartShellJobInput } from '../job-protocol'

function identity(job: StartShellJobInput) {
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
    job.boundSessionDir,
    job.authority,
    [...(job.grantedPaths ?? [])].filter((path) => path !== job.cwd).sort(),
    job.githubQuery,
    job.readOnlyWorkspace,
  ])
}

/** Bind a single replay to the failed process and the authority used to launch it. */
export class ShellRetryAuthorization {
  readonly cwd: string
  private readonly original: string
  private spent = false
  private requestedToolCallId?: string

  constructor(input: StartShellJobInput) {
    this.cwd = input.cwd
    this.original = identity(input)
  }

  get available() {
    return !this.spent
  }

  private check(input: StartShellJobInput) {
    if (this.spent) {
      throw new Error('This job already used its one-time retry')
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
  }
}
