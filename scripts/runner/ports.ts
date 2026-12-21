import { createServer } from 'node:net'
import type { RunnerConfig } from './config'

export async function assertPorts(config: RunnerConfig, maintenance = false) {
  const bindings: [number, string][] = [
    [config.convexPort, config.convexInterface],
    [config.convexSitePort, config.convexInterface],
    [config.sidecarPort, '127.0.0.1'],
  ]
  if (!maintenance) bindings.push([config.frontendPort, config.frontendHost])
  if (!maintenance && config.mode === 'dev') {
    bindings.push([config.convexDashboardPort, '127.0.0.1'])
  }
  const seen = new Set<number>()
  for (const [port, host] of bindings) {
    if (seen.has(port)) throw new Error('Duplicate port ' + port)
    seen.add(port)
    await new Promise<void>((resolve, reject) => {
      const server = createServer()
      server.once('error', () =>
        reject(
          new Error(
            `Port ${port} is unavailable on ${host}. Stop the other service or change ports.`,
          ),
        ))
      server.listen({ host, port, exclusive: true }, () => server.close(() => resolve()))
    })
  }
}
