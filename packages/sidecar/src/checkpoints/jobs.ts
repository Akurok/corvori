import type { CaptureGroup } from './types'

export class CaptureJobs {
  private publishing = new Map<string, number>()

  retain(groupId: string | undefined) {
    if (!groupId) return () => {}
    this.publishing.set(groupId, (this.publishing.get(groupId) ?? 0) + 1)
    return () => {
      const count = this.publishing.get(groupId) ?? 0
      if (count > 1) this.publishing.set(groupId, count - 1)
      else this.publishing.delete(groupId)
    }
  }

  /** Checks both persisted process identities and jobs owned by this sidecar. */
  async has(group: CaptureGroup) {
    const { hasRunningCaptureJobs } = await import('../shell/registry')
    return (
      this.publishing.has(group.id)
      || (group.shellPids ?? []).some(processAlive)
      || hasRunningCaptureJobs(group.id)
    )
  }
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
