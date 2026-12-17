import { type CheckpointScope, overlaps } from './scope'

type Claim = {
  scopes?: CheckpointScope[]
  keys?: string[]
  exclusive?: boolean
}

type Request = {
  claim: () => Claim
  start: () => Promise<void>
  ready: boolean
  waited: boolean
}

export type OperationRunState = {
  waited: boolean
}

type OperationOptions = {
  prepare?: () => Promise<void>
  signal?: AbortSignal
}

function conflicts(a: Claim, b: Claim) {
  return (
    a.exclusive
    || b.exclusive
    || a.keys?.some((key) => b.keys?.includes(key))
    || overlaps(a.scopes ?? [], b.scopes ?? [])
  )
}

/** Claims every resource before starting work and lets disjoint requests pass. */
export class CheckpointOperations {
  private pending: Request[] = []
  private active = new Set<Claim>()

  run<T>(
    claim: () => Claim,
    operation: (state: OperationRunState) => Promise<T>,
    { prepare, signal }: OperationOptions = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const request: Request = {
        claim,
        ready: !prepare,
        waited: false,
        start: async () => {
          signal?.removeEventListener('abort', cancel)
          try {
            signal?.throwIfAborted()
            resolve(await operation({ waited: request.waited }))
          } catch (error) {
            reject(error)
          }
        },
      }
      const cancel = () => {
        this.pending = this.pending.filter((item) => item !== request)
        reject(signal?.reason)
        this.dispatch()
      }
      this.pending.push(request)
      signal?.addEventListener('abort', cancel, { once: true })
      if (prepare) {
        void prepare().then(
          () => {
            request.ready = true
            this.dispatch()
          },
          (error: unknown) => {
            signal?.removeEventListener('abort', cancel)
            this.pending = this.pending.filter((item) => item !== request)
            reject(error)
            this.dispatch()
          },
        )
      }
      this.dispatch()
      if (this.pending.includes(request)) request.waited = true
    })
  }

  private dispatch() {
    const earlier: Claim[] = []
    this.pending = this.pending.filter((request) => {
      const claim = request.claim()
      const busy = [...this.active, ...earlier].some((other) => conflicts(claim, other))
      if (!request.ready || busy) {
        earlier.push(claim)
        return true
      }
      this.active.add(claim)
      void Promise.resolve()
        .then(request.start)
        .finally(() => {
          this.active.delete(claim)
          this.dispatch()
        })
      return false
    })
  }
}

export type SnapshotTiming = {
  phase: 'begin' | 'finish'
  waitMs: number
  scanMs: number
  concurrent: number
}

export type SnapshotOptions = {
  concurrency?: number
  onTiming?: (timing: SnapshotTiming) => void
}

/** Limits disk-intensive scans after the workspace claim has been acquired. */
export class CheckpointScans {
  private active = 0
  private pending: Array<() => void> = []
  private readonly limit: number

  constructor(private readonly options: SnapshotOptions) {
    this.limit = options.concurrency ?? 4
    if (!Number.isInteger(this.limit) || this.limit < 1) {
      throw new Error('Checkpoint scan concurrency must be a positive integer')
    }
  }

  async run<T>(phase: SnapshotTiming['phase'], scan: () => Promise<T>) {
    const requested = performance.now()
    await this.acquire()
    const started = performance.now()
    const concurrent = this.active
    try {
      return await scan()
    } finally {
      this.release()
      this.options.onTiming?.({
        phase,
        concurrent,
        waitMs: started - requested,
        scanMs: performance.now() - started,
      })
    }
  }

  private acquire() {
    if (this.active >= this.limit) {
      return new Promise<void>((resolve) => this.pending.push(resolve))
    }
    this.active++
    return Promise.resolve()
  }

  private release() {
    const next = this.pending.shift()
    if (next) next()
    else this.active--
  }
}

export const groupKey = (id: string) => `group:${id}`
export const sessionKey = (id: string) => `session:${id}`
export const checkpointKey = (id: string) => `checkpoint:${id}`
