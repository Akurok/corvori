import type { Readable, Writable } from 'node:stream'

import { type ShellLaunch, spawnPreparedShellPipes } from './launch'
import type { ShellJobProcess } from './pty'
import { killProcessTree } from './system-shell'

const BARE_LINE_FEED_PATTERN = /(?<!\r)\n/g

type PipelineChild = ReturnType<typeof spawnPreparedShellPipes>

function observeChild(child: PipelineChild) {
  const started = new Promise<Error | undefined>((resolve) => {
    child.once('spawn', () => resolve(undefined))
    child.on('error', resolve)
  })

  let closed = false
  const exit = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      closed = true
      resolve(code)
    })
  })

  return {
    child,
    started,
    exit,
    brokenPipe: () => {
      if (
        process.platform !== 'linux' || closed || !child.pid
        || child.exitCode !== null
      ) return
      // libuv connects child stdio with a socket pair. Signal a writer before closing a full socket.
      try {
        process.kill(-child.pid, 'SIGPIPE')
      } catch { /* the group already exited */ }
    },
    kill: () => {
      if (!closed) killProcessTree(child.pid, () => child.kill())
    },
  }
}

/** Close the producer's output if the consumer stops reading before EOF. */
function connect(
  source: Readable,
  sink: Writable,
  stopProducer: (writing: boolean) => void,
) {
  const closeSource = (writing: boolean) => {
    if (!source.destroyed && !source.readableEnded) {
      stopProducer(writing || source.readableLength > 0)
    }
    source.unpipe(sink)
    source.destroy()
  }

  sink.on('error', () => closeSource(true))
  sink.once('close', () => closeSource(false))
  source.on('error', () => sink.destroy())
  source.pipe(sink)
}

type PipelineOptions = {
  onStageExit: (index: number, code: number | null) => void
  onPipeClosed: (producer: number) => void
}

/** Relay raw bytes between independently launched processes as a single job. */
export async function spawnPipeline(
  stages: ShellLaunch[],
  boundaryFailure?: number,
  options?: PipelineOptions,
): Promise<ShellJobProcess> {
  const children: ReturnType<typeof observeChild>[] = []
  const kill = () => children.forEach((stage) => stage.kill())
  const output = pipelineOutput()
  let failedBoundary = false

  try {
    for (const [index, stage] of stages.entries()) {
      const previous = children.at(-1)
      const child = spawnPreparedShellPipes(stage, previous ? 'pipe' : 'ignore')
      const process = observeChild(child)
      children.push(process)

      if (boundaryFailure !== undefined) {
        void process.exit.then(code => {
          if (code !== boundaryFailure) return
          failedBoundary = true
          kill()
        })
      }

      if (previous) {
        // Select-Object -First stops the upstream PowerShell pipeline, including native children.
        connect(previous.child.stdout, child.stdin!, writing => {
          if (boundaryFailure !== undefined) previous.kill()
          else if (writing) {
            options?.onPipeClosed(index - 1)
            previous.brokenPipe()
          }
        })
      }
      output.read(child.stderr)
      if (index === stages.length - 1) output.read(child.stdout)
      else child.stdout.on('error', () => {})
    }

    const errors = await Promise.all(children.map(({ started }) => started))
    const failed = errors.find(Boolean)
    if (failed) throw failed
  } catch (error) {
    kill()
    await Promise.all(children.map((stage) => stage.exit))
    throw error
  }

  const pids = children.flatMap(({ child }) => child.pid ? [child.pid] : [])
  const exit = Promise.all(children.map((stage) => stage.exit))

  return {
    mode: 'pipe',
    pid: pids[0],
    pids,
    write: () => {},
    resize: () => {},
    kill,
    onData: output.listen,
    onExit: (callback) =>
      void exit.then((codes) => {
        codes.forEach((code, index) => options?.onStageExit(index, code))
        callback(failedBoundary ? boundaryFailure! : codes.at(-1) ?? null)
      }),
  }
}

function pipelineOutput() {
  let pending = ''
  let listener: ((chunk: string) => void) | undefined

  function append(text: string) {
    const chunk = text.replace(BARE_LINE_FEED_PATTERN, '\r\n')
    if (listener) listener(chunk)
    else pending += chunk
  }

  return {
    append,
    read(stream: Readable) {
      stream.setEncoding('utf8').on('data', append)
      stream.on('error', () => {})
    },
    listen(callback: (chunk: string) => void) {
      listener = callback
      if (pending) callback(pending)
      pending = ''
    },
  }
}

type SequenceOptions = {
  signal?: AbortSignal
  trackStage?: (pid: number) => Promise<void>
  onStageExit: (index: number, code: number | null) => void
}

/** Run each stage only after its predecessor exits successfully. */
export async function spawnSequence(
  stages: (() => Promise<ShellLaunch>)[],
  { signal, trackStage, onStageExit }: SequenceOptions,
): Promise<ShellJobProcess> {
  const output = pipelineOutput()
  const pids: number[] = []
  let stopped = false

  function start(launch: ShellLaunch) {
    const child = spawnPreparedShellPipes(launch, 'ignore')
    const process = observeChild(child)
    if (child.pid) pids.push(child.pid)
    output.read(child.stdout)
    output.read(child.stderr)
    return process
  }

  const first = await stages[0]!()
  signal?.throwIfAborted()
  let current = start(first)
  const failed = await current.started
  if (failed) {
    await current.exit
    throw failed
  }

  const exit = run()
  async function run() {
    try {
      for (const [index, prepare] of stages.entries()) {
        if (index > 0) {
          if (stopped) return null
          const launch = await prepare()
          if (stopped) return null
          current = start(launch)
          const failed = await current.started
          if (failed) throw failed
          if (current.child.pid) await trackStage?.(current.child.pid)
        }

        const code = await current.exit
        if (stopped) return null
        onStageExit(index, code)
        if (code !== 0) return code
      }
      return 0
    } catch (error) {
      current.kill()
      await current.exit
      if (stopped) return null
      const detail = error instanceof Error ? error.message : 'Unknown error'
      output.append(`\nCould not start the next shell command: ${detail}\n`)
      return 1
    }
  }

  return {
    mode: 'pipe',
    pid: pids[0],
    pids,
    write: () => {},
    resize: () => {},
    kill: () => {
      stopped = true
      current.kill()
    },
    onData: output.listen,
    onExit: (callback) => void exit.then(callback),
  }
}
