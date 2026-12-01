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

/** Relay raw bytes between independently launched processes as a single job. */
export async function spawnPipeline(
  stages: ShellLaunch[],
  boundaryFailure?: number,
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
          else if (writing) previous.brokenPipe()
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
      void exit.then((codes) =>
        callback(failedBoundary ? boundaryFailure! : codes.at(-1) ?? null)
      ),
  }
}

function pipelineOutput() {
  let pending = ''
  let listener: ((chunk: string) => void) | undefined

  return {
    read(stream: Readable) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        const chunk = text.replace(BARE_LINE_FEED_PATTERN, '\r\n')
        if (listener) listener(chunk)
        else pending += chunk
      })
      stream.on('error', () => {})
    },
    listen(callback: (chunk: string) => void) {
      listener = callback
      if (pending) callback(pending)
      pending = ''
    },
  }
}
