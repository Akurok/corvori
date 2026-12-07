import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConfigurationRequest, createProtocolConnection, DiagnosticRefreshRequest, ExitNotification, InitializedNotification, InitializeRequest, type ProtocolConnection, ShutdownRequest, StreamMessageReader, StreamMessageWriter, WorkspaceFoldersRequest } from 'vscode-languageserver-protocol/node'
import { projectRoot } from '~/scripts/runner/config'

const workspace = { name: 'corvori', uri: pathToFileURL(projectRoot).href }

/** Run a probe in a fresh native TypeScript language server. */
export async function withTypeScriptServer<T>(
  run: (connection: ProtocolConnection) => Promise<T>,
) {
  const compiler = join(projectRoot, 'node_modules/typescript-native/bin/tsc')
  const child = spawn('node', [compiler, '--lsp', '--stdio'], {
    cwd: projectRoot,
    stdio: ['pipe', 'pipe', 'inherit'],
    signal: AbortSignal.timeout(180_000),
  })
  const finished = once(child, 'close').catch(() => undefined)
  const connection = createProtocolConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  )
  connection.onRequest(ConfigurationRequest.type,
    ({ items }) => items.map(() => null))
  connection.onRequest(WorkspaceFoldersRequest.type, () => [workspace])
  connection.onRequest(DiagnosticRefreshRequest.type, () => {})
  connection.listen()

  try {
    await initialize(connection)
    const result = await run(connection)
    await connection.sendRequest(ShutdownRequest.type)
    await connection.sendNotification(ExitNotification.type)
    await finished
    return result
  } finally {
    connection.dispose()
    child.kill()
    await finished
  }
}

async function initialize(connection: ProtocolConnection) {
  await connection.sendRequest(InitializeRequest.type, {
    processId: process.pid,
    rootUri: workspace.uri,
    workspaceFolders: [workspace],
    capabilities: {
      workspace: { configuration: true, workspaceFolders: true },
      textDocument: {
        completion: { completionItem: { snippetSupport: true } },
        diagnostic: {},
      },
    },
  })
  await connection.sendNotification(InitializedNotification.type, {})
}
