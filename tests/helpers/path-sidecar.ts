import { checkPaths } from '@cv/sidecar/mcp/workspace/check-paths'
import { directSensitivePaths } from '@cv/sidecar/shell/sandbox/direct-access'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

/** Exercise file and shell approval requests without touching a running sidecar. */
export async function startPathSidecar() {
  const root = await createTempDirectory('approval-sidecar-')
  await mkdir(path.join(root, 'src'))
  await mkdir(path.join(root, '.git'))
  await writeFile(path.join(root, 'src', 'file.txt'), 'fixture')
  const requests: Array<{ name: string; arguments: Record<string, unknown> }> = []
  let available = true
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (!available) return new Response('Unavailable', { status: 503 })
      const route = new URL(request.url).pathname
      if (route === '/shell/info') {
        return Response.json({
          shell: '/bin/bash',
          sandbox: { platform: 'linux', availability: { status: 'available' } },
        })
      }
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      if (route === '/workspace/check-paths' || route === '/shell/sandbox/check') {
        const args = await request.json() as Record<string, unknown>
        requests.push({ name: route, arguments: args })
        if (route === '/workspace/check-paths') {
          return Response.json(await checkPaths(root, {
            paths: args.paths as string[],
            allowedPaths: args.allowedPaths as string[],
            literal: true,
          }))
        }
        const sensitivePaths = await directSensitivePaths(String(args.command), root)
        return Response.json({ ready: true, cwd: root, sensitivePaths })
      }
      if (route !== '/mcp') return new Response(null, { status: 404 })
      const body = (await request.json()) as {
        id?: number
        method: string
        params: { name: string; arguments: Record<string, unknown> }
      }
      if (body.id === undefined) return new Response(null, { status: 202 })
      if (body.method === 'initialize') {
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'test', version: '1' },
          },
        })
      }
      requests.push(body.params)
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] },
      })
    },
  })
  const previous = process.env.SIDECAR_URL
  process.env.SIDECAR_URL = `http://localhost:${server.port}`
  return {
    root,
    requests,
    setAvailable(value: boolean) {
      available = value
    },
    async close() {
      server.stop(true)
      if (previous === undefined) delete process.env.SIDECAR_URL
      else process.env.SIDECAR_URL = previous
      await rm(root, { recursive: true, force: true })
    },
  }
}
