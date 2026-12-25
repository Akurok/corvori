import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Electron shares a hidden and resized native form with a spectator', async () => {
  const root = await mkdtemp(join(tmpdir(), 'browser-electron-'))
  let redirects = 0
  const restricted = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      redirects++
      return new Response('private')
    },
  })
  const site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === '/status') {
        return new Response(request.headers.get('cookie') ? 'signed in' : 'guest')
      }
      return new Response(
        `<body style="height:200vh"><input id=t><button onclick="this.textContent=t.value">Click</button><a href="${restricted.url}">Other</a></body>`,
        {
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'fixture=yes; Max-Age=3600; HttpOnly; Path=/',
          },
        },
      )
    },
  })
  try {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, 'native-fixture.ts')],
      target: 'node',
      external: ['electron', 'playwright'],
      format: 'cjs',
      outdir: root,
      naming: 'app.cjs',
    })
    if (!result.success) throw new AggregateError(result.logs)
    const executable: string = createRequire(import.meta.url)('electron')
    for (const mode of ['initial', 'restore']) {
      const token = randomUUID()
      const child = Bun.spawn([
        executable,
        join(root, 'app.cjs'),
        token,
        site.url.origin,
        mode,
      ], {
        env: { ...process.env, CHAT_DATA_DIR: root, CORVORI_NATIVE_BROWSER: token },
        stdout: 'inherit',
        stderr: 'inherit',
      })
      expect(await child.exited).toBe(0)
    }
    expect(redirects).toBe(0)
  } finally {
    await site.stop(true)
    await restricted.stop(true)
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 80000)
