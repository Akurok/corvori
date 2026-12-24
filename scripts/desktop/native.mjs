/* global process,console */
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? 'build/desktop/runtime')
const node = join(root,
  process.platform === 'win32' ? 'bin/node/node.exe' : 'bin/node/bin/node')
const home = mkdtempSync(join(tmpdir(), 'corvori-native-'))
const options = {
  cwd: root,
  stdio: 'inherit',
  timeout: 60000,
  env: {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CORVORI_PROFILE_DIR: home,
    CHAT_DATA_DIR: join(home, 'data'),
    CORVORI_WORKER_DIR: join(root, 'build/sidecar'),
  },
}
execFileSync(node, [
  '--input-type=module',
  '-e',
  `
  import sharp from 'sharp'
  import pty from 'node-pty'
  import { AutoModel, AutoTokenizer } from '@huggingface/transformers'
  import assert from 'node:assert/strict'
  assert.equal(typeof AutoModel, 'function')
  assert.equal(typeof AutoTokenizer, 'function')
  const png = await sharp({create:{width:8,height:8,channels:3,background:'blue'}}).png().toBuffer()
  assert.equal((await sharp(png).metadata()).width,8)
  const term=pty.spawn(process.execPath,['-e','process.exit(23)'],{cwd:process.env.HOME})
  assert.equal(await new Promise(resolve=>term.onExit(event=>resolve(event.exitCode))),23)
  // node-pty leaves its Windows ConPTY conout worker open after natural exit.
  process.exit(0)
`,
], options)
try {
  execFileSync(node, ['build/sidecar/sandbox-check.js'], options)
} catch (error) {
  // Only the sandbox probe can report an unsupported host to CI.
  if (error.status === 78) process.exit(78)
  throw error
}
console.log('Native image, terminal and sandbox checks passed.')
