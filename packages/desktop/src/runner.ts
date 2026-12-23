import type { RunnerEvent, RunnerRequest } from '@cv/core/desktop'
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export type Ready = Extract<RunnerEvent, { type: 'ready' }>

export class StartupError extends Error {
  constructor(
    message: string,
    readonly address?: string,
  ) {
    super(message)
  }
}

export function startRunner(
  progress: (stage: string) => void,
  failed: (error: Error) => void,
  lan?: boolean,
) {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'runtime')
    : process.cwd()
  const bun = app.isPackaged
    ? join(root, 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun')
    : process.env.CORVORI_BUN!

  const args = [
    '--no-env-file',
    '--no-install',
    'scripts/runner.ts',
    'start',
    '--no-update',
  ]

  if (app.isPackaged) args.push('--packaged')
  if (lan !== undefined) args.push(lan ? '--lan' : '--local-only')

  const child = spawn(bun, args, {
    cwd: root,
    // Let the runner drain its own service groups if Electron's group exits.
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  })

  const ready = Promise.withResolvers<Ready>()
  const exit = Promise.withResolvers<boolean>()

  let active = false
  let stopped = false
  let stopping: Promise<void> | undefined
  let activity: ((busy: boolean | null) => void) | undefined
  let error: Error | undefined

  function send(request: RunnerRequest) {
    return child.send(request, (err) => {
      if (err) activity?.(null)
    })
  }

  child.on('message', (event: RunnerEvent) => {
    switch (event.type) {
      case 'progress':
        progress(event.stage)
        break
      case 'ready':
        active = true
        ready.resolve(event)
        break
      case 'activity':
        activity?.(event.busy)
        break
      case 'failed':
        error = new StartupError(event.message, event.address)
        break
      case 'stopped':
        stopped = true
    }
  })
  child.on('error', () => {
    error = new Error(
      'Could not launch the bundled runner. Try reinstalling the desktop app.',
    )
  })
  child.once('close', (code) => {
    const reason = error ?? new Error('Local services stopped unexpectedly.')
    activity?.(null)
    exit.resolve(code === 0 && stopped)
    ready.reject(reason)
    if (active && !stopping) failed(reason)
  })

  return {
    ready: ready.promise,
    busy() {
      if (!active || !child.connected) return Promise.resolve(null)
      return new Promise<boolean | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 8000)
        activity = (value) => {
          clearTimeout(timer)
          resolve(value)
        }
        send({ type: 'activity' })
      })
    },
    stop(snapshot = false) {
      if (!stopping) {
        stopping = exit.promise.then((clean) => {
          if (!clean) {
            throw (
              error
                ?? new Error('Shutdown did not complete. Check local service logs.')
            )
          }
        })
        if (child.connected) send({ type: snapshot ? 'snapshot' : 'stop' })
      }
      return stopping
    },
  }
}
