import {
  linuxHelperAsset,
  linuxHelperCache,
  linuxHelperNames,
  linuxHelpersIn,
} from '@cv/core/shell/linux-helpers'
import { DEFAULT_UPDATE_FEED_URL } from '@cv/core/update/source'
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { output } from '~/scripts/runner/processes'
import { installLinuxSandboxHelpers } from '~/scripts/runner/sandbox-helpers'

const arch = 'x64'
const asset = linuxHelperAsset(arch)
const assetUrl = `https://example.test/${asset}`
const checksumUrl = 'https://example.test/checksums.txt'
let root: string
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'corvori-sandbox-helpers-'))
})

afterEach(async () => {
  fetchMock?.mockRestore()
  await rm(root, { recursive: true, force: true })
})

function mockRelease(archive: ArrayBuffer, checksum: string) {
  const reply = async (url: Parameters<typeof fetch>[0]) => {
    switch (url) {
      case DEFAULT_UPDATE_FEED_URL:
        return Response.json({
          tag_name: 'v1.0.0',
          assets: [
            { name: asset, browser_download_url: assetUrl },
            { name: 'checksums.txt', browser_download_url: checksumUrl },
          ],
        })
      case checksumUrl:
        return new Response(`${checksum}  ${asset}\n`)
      case assetUrl:
        return new Response(archive)
      default:
        throw new Error(`Unexpected URL ${url}`)
    }
  }
  fetchMock = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(reply, { preconnect: fetch.preconnect }),
  )
  return fetchMock
}

test.skipIf(process.platform !== 'linux')(
  'installs a verified helper archive once and reuses the complete cache',
  async () => {
    const bundle = join(root, 'bundle')
    await mkdir(join(bundle, 'sources'), { recursive: true })
    for (const name of linuxHelperNames) {
      await writeFile(join(bundle, name), 'fixture', { mode: 0o755 })
    }
    const archivePath = join(root, asset)
    await output(['tar', '-czf', archivePath, '-C', bundle, '.'], { cwd: root })
    const archive = await Bun.file(archivePath).arrayBuffer()
    const checksum = createHash('sha256')
      .update(new Uint8Array(archive))
      .digest('hex')
    const fetch = mockRelease(archive, checksum)

    await Promise.all([
      installLinuxSandboxHelpers(root, arch),
      installLinuxSandboxHelpers(root, arch),
    ])
    const cached = linuxHelperCache(root, arch)
    expect(linuxHelpersIn(cached)?.bwrap).toBe(join(cached, 'bwrap'))
    expect(await readdir(join(root, 'sandbox-helpers'))).toEqual(['linux-x64'])

    fetch.mockClear()
    await installLinuxSandboxHelpers(root, arch)
    expect(fetch).not.toHaveBeenCalled()
  },
)

test('rejects a mismatched checksum before extracting or publishing the helpers', async () => {
  mockRelease(new ArrayBuffer(1), 'a'.repeat(64))

  await expect(installLinuxSandboxHelpers(root, arch)).rejects.toThrow(
    `Checksum mismatch for ${asset}`,
  )
  expect(await readdir(root)).toEqual([])
})
