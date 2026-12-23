import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { browserOrigins, type RunnerConfig } from './config'
import type { ProcessManager } from './processes'

export async function verifiedFrontend(port: number, key: string) {
  const challenge = randomBytes(32).toString('hex')
  const url = 'http://127.0.0.1:' + port
  const response = await fetch(url, {
    headers: { 'X-Corvori-Challenge': challenge },
    redirect: 'error',
    signal: AbortSignal.timeout(1500),
  })
  await response.body?.cancel()
  const expected = createHmac('sha256', key).update(challenge).digest('hex')
  return response.ok && response.headers.get('x-corvori-proof') === expected
    ? url
    : undefined
}

export function serveFrontend(
  manager: ProcessManager,
  config: RunnerConfig,
  key: string,
) {
  return manager.spawn('frontend', [
    process.execPath,
    '--no-env-file',
    '--no-install',
    join(config.clientRoot, 'server/static.ts'),
  ], {
    cwd: config.clientRoot,
    env: {
      FRONTEND_HOST: config.frontendHost,
      FRONTEND_PORT: String(config.frontendPort),
      CORVORI_ENDPOINTS: JSON.stringify(browserOrigins(config)),
      CORVORI_BROWSER_PORT: String(config.sidecarPort),
      CORVORI_PROOF: key,
      CORVORI_CONVEX_INTERNAL_URL: config.convexInternalUrl,
    },
  })
}
