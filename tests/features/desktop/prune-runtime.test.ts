import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pruneStagedRuntime, toPackageName } from '~/scripts/desktop/prune-runtime'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'corvori-prune-runtime-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeFixture(relativePath: string, content = '') {
  const full = join(root, relativePath)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content)
}

async function writePkg(
  name: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  const base = join('node_modules', name)
  await writeFixture(join(base, 'package.json'), JSON.stringify({ name, ...manifest }))
  for (const [rel, content] of Object.entries(files)) {
    await writeFixture(join(base, rel), content)
  }
}

describe('pruneStagedRuntime', () => {
  test('normalizes bare package specifiers and ignores internal imports', () => {
    expect(toPackageName('zod/v4')).toBe('zod')
    expect(toPackageName('@scope/pkg/sub/file.js')).toBe('@scope/pkg')
    expect(toPackageName('./local')).toBeNull()
    expect(toPackageName('node:fs')).toBeNull()
    expect(toPackageName('bun:sqlite')).toBeNull()
    expect(toPackageName('@cv/core/const')).toBeNull()
  })

  test('keeps reachable runtime packages and strips client-only and browser packages', async () => {
    await writeFixture(
      'build/sidecar/main.js',
      `import { a } from 'used-pkg'
       import { createRequire } from 'node:module'
       const req = createRequire(import.meta.url)
       req.resolve('@scope/resolved-pkg/package.json')`,
    )
    await writeFixture('packages/convex/src/app.ts', `import 'convex-dep'`)

    await writePkg('convex', {}, {
      'bin/main.js': '',
      'dist/cli.js': '',
      'dist/cli.js.map': '',
      'dist/cli.d.ts': '',
      'docs/readme.md': '',
      'src/internal.ts': '',
    })
    await writePkg('used-pkg', {
      dependencies: { 'transitive-dep': '1.0.0', 'onnxruntime-web': '1.0.0' },
    }, {
      'dist/index.js': '',
      'node_modules/nested-pkg/package.json': JSON.stringify({
        name: 'nested-pkg',
        dependencies: { 'hoisted-from-nested': '1.0.0' },
      }),
      'node_modules/nested-pkg/index.js': '',
    })
    await writePkg('transitive-dep', {}, { 'index.js': '' })
    await writePkg('hoisted-from-nested', {}, { 'index.js': '' })
    await writePkg('onnxruntime-web', {}, { 'dist/ort.wasm': '' })
    await writePkg('@scope/resolved-pkg', {
      exports: { '.': './dist/index.js', './src': './src/entry.ts' },
    }, { 'dist/index.js': '', 'src/entry.ts': '' })
    await writePkg('convex-dep', {}, { 'index.js': '' })
    await writePkg('@hugeicons/core-free-icons', {}, { 'dist/icon.js': '' })
    await writePkg('react-aria', {}, { 'dist/index.js': '' })

    await pruneStagedRuntime(root, { platform: 'win32', arch: 'x64' })

    expect(existsSync(join(root, 'node_modules/convex/bin/main.js'))).toBe(true)
    expect(existsSync(join(root, 'node_modules/convex/dist/cli.js'))).toBe(true)
    expect(existsSync(join(root, 'node_modules/convex/dist/cli.js.map'))).toBe(false)
    expect(existsSync(join(root, 'node_modules/convex/dist/cli.d.ts'))).toBe(false)
    expect(existsSync(join(root, 'node_modules/convex/docs'))).toBe(false)
    expect(existsSync(join(root, 'node_modules/convex/src'))).toBe(false)

    expect(existsSync(join(root, 'node_modules/used-pkg/dist/index.js'))).toBe(true)
    expect(existsSync(join(root, 'node_modules/transitive-dep/index.js'))).toBe(true)
    expect(existsSync(join(root, 'node_modules/hoisted-from-nested/index.js'))).toBe(true)
    expect(existsSync(join(root, 'node_modules/@scope/resolved-pkg/src/entry.ts'))).toBe(
      true,
    )
    expect(existsSync(join(root, 'node_modules/convex-dep/index.js'))).toBe(true)

    expect(existsSync(join(root, 'node_modules/onnxruntime-web'))).toBe(false)
    expect(existsSync(join(root, 'node_modules/@hugeicons'))).toBe(false)
    expect(existsSync(join(root, 'node_modules/react-aria'))).toBe(false)
  })

  test('prunes foreign platform binaries and debug symbols for win32-x64', async () => {
    await writeFixture(
      'build/sidecar/main.js',
      `import 'onnxruntime-node'
       import '@microsoft/mxc-sdk/v1'
       import 'node-pty'
       import '@anthropic-ai/sandbox-runtime'`,
    )

    await writePkg('onnxruntime-node', {}, {
      'bin/napi-v6/win32/x64/onnxruntime.dll': '',
      'bin/napi-v6/win32/arm64/onnxruntime.dll': '',
      'bin/napi-v6/linux/x64/libonnxruntime.so.1': '',
    })
    await writePkg('@microsoft/mxc-sdk', {}, {
      'dist/index.js': '',
      'bin/x64/wxc-exec.exe': '',
      'bin/x64/mxc_ffi.dll': '',
      'bin/x64/lxc-exec': '',
      'bin/x64/libmxc_ffi.so': '',
      'bin/x64/_manifest/spdx.json': '',
      'bin/arm64/wxc-exec.exe': '',
    })
    await writePkg('node-pty', {}, {
      'lib/index.js': '',
      'prebuilds/win32-x64/conpty.node': '',
      'prebuilds/win32-x64/conpty.pdb': '',
      'prebuilds/win32-arm64/conpty.node': '',
      'prebuilds/darwin-arm64/pty.node': '',
      'third_party/conpty/OpenConsole.exe': '',
      'src/win/conpty.cc': '',
    })
    await writePkg('@anthropic-ai/sandbox-runtime', {}, {
      'dist/index.js': '',
      'vendor/srt-win/x64/srt-win.exe': '',
      'vendor/srt-win/arm64/srt-win.exe': '',
      'vendor/seccomp/x64/apply-seccomp': '',
    })

    await pruneStagedRuntime(root, { platform: 'win32', arch: 'x64' })

    expect(
      existsSync(
        join(root, 'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll'),
      ),
    ).toBe(true)
    expect(
      existsSync(join(root, 'node_modules/onnxruntime-node/bin/napi-v6/win32/arm64')),
    ).toBe(false)
    expect(existsSync(join(root, 'node_modules/onnxruntime-node/bin/napi-v6/linux')))
      .toBe(false)

    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk/bin/x64/wxc-exec.exe')))
      .toBe(true)
    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk/bin/x64/mxc_ffi.dll')))
      .toBe(true)
    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk/bin/x64/lxc-exec')))
      .toBe(false)
    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk/bin/x64/_manifest')))
      .toBe(false)
    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk/bin/arm64'))).toBe(
      false,
    )

    expect(
      existsSync(join(root, 'node_modules/node-pty/prebuilds/win32-x64/conpty.node')),
    ).toBe(true)
    expect(existsSync(join(root, 'node_modules/node-pty/prebuilds/win32-x64/conpty.pdb')))
      .toBe(false)
    expect(existsSync(join(root, 'node_modules/node-pty/prebuilds/win32-arm64'))).toBe(
      false,
    )
    expect(existsSync(join(root, 'node_modules/node-pty/third_party'))).toBe(false)

    expect(
      existsSync(
        join(root,
          'node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe'),
      ),
    ).toBe(true)
    expect(
      existsSync(
        join(root, 'node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/arm64'),
      ),
    ).toBe(false)
    expect(
      existsSync(join(root, 'node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp')),
    ).toBe(false)
  })

  test('drops @microsoft/mxc-sdk and Windows sandbox vendor binaries on linux', async () => {
    await writeFixture(
      'build/sidecar/windows-preview.js',
      `import '@microsoft/mxc-sdk/v1'
       import '@anthropic-ai/sandbox-runtime'`,
    )
    await writePkg('@microsoft/mxc-sdk', {}, { 'dist/index.js': '' })
    await writePkg('@anthropic-ai/sandbox-runtime', {}, {
      'dist/index.js': '',
      'vendor/seccomp/x64/apply-seccomp': '',
      'vendor/seccomp/arm64/apply-seccomp': '',
      'vendor/srt-win/x64/srt-win.exe': '',
    })

    await pruneStagedRuntime(root, { platform: 'linux', arch: 'x64' })

    expect(existsSync(join(root, 'node_modules/@microsoft/mxc-sdk'))).toBe(false)
    expect(
      existsSync(
        join(root,
          'node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp/x64/apply-seccomp'),
      ),
    ).toBe(true)
    expect(
      existsSync(
        join(root, 'node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp/arm64'),
      ),
    ).toBe(false)
    expect(
      existsSync(join(root, 'node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win')),
    ).toBe(false)
  })
})
