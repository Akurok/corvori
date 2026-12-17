import type { ServerType } from '@hono/node-server'

export type SidecarShutdownDeps = {
  server: ServerType
  killShellJobs: () => void
  closeMcpRegistry: () => Promise<void>
  drainMcpOperations: () => Promise<void>
  drainEvaluations: () => Promise<void>
  drainCells: () => Promise<void>
  shutdownEmbeddings: () => Promise<void>
}

/** Drains sidecar resources and closes lingering HTTP sockets without waiting on keep-alive timeouts. */
export async function shutdownSidecar(
  deps: SidecarShutdownDeps,
): Promise<number> {
  const closed = closeServer(deps.server)
  closeIdleConnections(deps.server)
  deps.killShellJobs()

  const results = await Promise.allSettled([
    closeMcpAndDrain(deps),
    deps.drainEvaluations(),
    deps.drainCells(),
    deps.shutdownEmbeddings(),
  ])

  const failed = results.some((result) => result.status === 'rejected')
  if (failed) console.error('Sidecar shutdown cleanup failed')

  closeAllConnections(deps.server)
  await closed
  return failed ? 1 : 0
}

async function closeMcpAndDrain(deps: SidecarShutdownDeps) {
  let closeError: unknown
  try {
    await deps.closeMcpRegistry()
  } catch (error) {
    closeError = error
  }
  await deps.drainMcpOperations()
  if (closeError !== undefined) throw closeError
}

function closeServer(server: ServerType) {
  return new Promise<void>((resolve) => {
    try {
      server.close(() => resolve())
    } catch {
      resolve()
    }
  })
}

function closeIdleConnections(server: ServerType) {
  if ('closeIdleConnections' in server) server.closeIdleConnections()
}

function closeAllConnections(server: ServerType) {
  if ('closeAllConnections' in server) server.closeAllConnections()
}
