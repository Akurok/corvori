import type { RunnerEvent, RunnerRequest } from '@cv/core/desktop'
import type { RunnerConfig } from './config'
import { convexRunCommand } from './convex'
import { commandResult } from './processes'

export function notify(event: RunnerEvent) {
  if (process.connected) process.send?.(event)
}

async function busy(config: RunnerConfig) {
  const [result, response] = await Promise.all([
    commandResult(convexRunCommand(config, 'desktop:_busy'), { cwd: config.projectRoot }),
    fetch('http://127.0.0.1:' + config.sidecarPort + '/host/activity', {
      headers: { Authorization: 'Bearer ' + config.sidecarSecret },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    }),
  ])
  if (result.exitCode || !response.ok) return null
  const backend = JSON.parse(result.stdout)
  const sidecar = await response.json()
  return typeof backend === 'boolean' && typeof sidecar === 'boolean'
    ? backend || sidecar
    : null
}

export function listen(config: RunnerConfig, stop: (snapshot: boolean) => void) {
  if (!process.send) return
  process.on('disconnect', () => stop(false))
  process.on('message', (event: RunnerRequest) => {
    if (event.type === 'activity') {
      void busy(config).catch(() => null).then(busy => notify({ type: 'activity', busy }))
    } else if (event.type === 'stop' || event.type === 'snapshot') {
      stop(event.type === 'snapshot')
    }
  })
  if (!process.connected) stop(false)
}
