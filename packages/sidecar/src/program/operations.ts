import { PROGRAM_LIMITS, type ProgramInput, type ProgramReply, type ProgramState } from '@cv/core/workspace/program'
import { Worker } from 'node:worker_threads'

export type WorkerResult = { state: ProgramState; resultJson?: string }

type Cell = {
  worker: Worker
  state: ProgramState
  resultJson?: string
  idle: Promise<void>
  ready?: () => void
  timer?: ReturnType<typeof setTimeout>
  watchdog?: ReturnType<typeof setTimeout>
}

const cells = new Map<string, Cell>()
// A Convex action can spend its entire five-minute window waiting on a shell job.
const ordinaryLease = 10 * 60_000
const approvalLease = 7 * 24 * 60 * 60 * 1000

function expire(id: string, cell: Cell, delay: number) {
  clearTimeout(cell.timer)
  cell.timer = setTimeout(() => {
    if (cells.get(id) === cell) void cancelCell(id)
  }, delay)
  cell.timer.unref()
}

function waitForWorker(cell: Cell) {
  cell.idle = new Promise((resolve) => {
    cell.ready = resolve
  })
  cell.watchdog = setTimeout(() => {
    void cell.worker.terminate()
  }, 5000)
  cell.watchdog.unref()
}

function update(id: string, cell: Cell, { state, resultJson }: WorkerResult) {
  if (cells.get(id) !== cell || cell.state.state !== 'running') return
  clearTimeout(cell.watchdog)
  cell.state = state
  cell.resultJson = resultJson
  cell.ready?.()
  cell.ready = undefined
  if (state.state !== 'running') {
    void cell.worker.terminate()
    expire(id, cell, ordinaryLease)
  }
}

export async function startCell(id: string, input: ProgramInput) {
  const existing = cells.get(id)
  if (existing) {
    await existing.idle
    return existing.state
  }
  if (cells.size >= PROGRAM_LIMITS.calls) {
    throw new Error('Workspace program capacity reached')
  }

  const worker = new Worker(new URL('./program-worker.js', import.meta.url), {
    workerData: input,
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
  })
  const cell: Cell = {
    worker,
    state: { state: 'running', calls: [] },
    idle: Promise.resolve(),
  }

  cells.set(id, cell)
  waitForWorker(cell)
  expire(id, cell, ordinaryLease)
  worker.on('message', (result: WorkerResult) => update(id, cell, result))
  worker.once('error', () => update(id, cell, {
    state: { state: 'failed', error: 'Workspace program failed' },
  }))
  worker.once('exit', () => {
    if (cells.get(id) === cell && cell.state.state === 'running') {
      update(id, cell, {
        state: { state: 'failed', error: 'Workspace program stopped' },
      })
    }
  })

  await cell.idle
  return cell.state
}

export async function advanceCell(
  id: string,
  replies: ProgramReply[],
  parked: boolean,
): Promise<ProgramState> {
  const cell = cells.get(id)
  if (!cell) return { state: 'lost' }
  while (cell.ready) await cell.idle
  if (cell.state.state !== 'running') return cell.state
  expire(id, cell, parked ? approvalLease : ordinaryLease)
  const pending = new Set(cell.state.calls.map(call => call.sequence))
  const fresh = replies.filter(reply => pending.has(reply.sequence))
  if (fresh.length) {
    waitForWorker(cell)
    cell.worker.postMessage(fresh)
    await cell.idle
  }
  return cell.state
}

export async function cancelCell(id: string) {
  const cell = cells.get(id)
  if (!cell) return
  clearTimeout(cell.timer)
  clearTimeout(cell.watchdog)
  cells.delete(id)
  cell.state = { state: 'failed', error: 'Workspace program cancelled' }
  cell.ready?.()
  cell.ready = undefined
  await cell.worker.terminate()
}

export function cellResult(id: string) {
  return cells.get(id)?.resultJson
}

export async function drainCells() {
  await Promise.all([...cells.keys()].map(cancelCell))
}
