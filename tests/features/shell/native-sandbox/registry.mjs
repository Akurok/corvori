import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import process from 'node:process'

const [access, protectedFile] = process.argv.slice(2)
assert.throws(() => readFileSync(protectedFile), {
  code: /^(EACCES|EPERM|ENOENT)$/,
})

const url = 'https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz'
const request = globalThis.fetch(url, {
  signal: globalThis.AbortSignal.timeout(6000),
})
if (access === 'online') {
  const response = await request
  assert.equal(response.status, 200)
  const bytes = new Uint8Array(await response.arrayBuffer())
  assert.deepEqual([...bytes.slice(0, 2)], [0x1f, 0x8b])
} else {
  assert.equal(access, 'offline')
  await assert.rejects(request)
}
