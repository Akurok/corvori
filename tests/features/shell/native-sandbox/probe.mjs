/* global process, console */
import { readJobDenials } from '@cv/sidecar/shell/sandbox/denials'
import { prepareProbeCommand } from '@cv/sidecar/shell/sandbox/diagnostic-command'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

const windows = process.platform === 'win32'
process.env.CHAT_DATA_DIR = resolve('.data')
process.env.PATH = dirname(process.execPath) + delimiter + process.env.PATH

const root = await realpath(await mkdtemp(join(tmpdir(), 'corvori-native-')))
const workspace = join(root, 'workspace')
const outside = join(root, 'outside')
const home = join(root, 'home')
// MXC builds its temporary directory from the host LOCALAPPDATA.
const cache = windows
  ? join(home, '.bun', 'install', 'cache')
  : process.platform === 'darwin'
  ? join(home, 'Library', 'Caches')
  : join(home, '.custom-cache')

async function run(command) {
  const launch = await prepareProbeCommand({
    command,
    commandId: randomUUID(),
    cwd: workspace,
    shell: windows ? 'cmd.exe' : '/bin/bash',
  })
  const started = Date.now()
  return { ...await launch(), started }
}

try {
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.XDG_CACHE_HOME = cache
  await Promise.all([
    mkdir(workspace),
    mkdir(outside),
    mkdir(cache, { recursive: true }),
  ])
  await writeFile(join(workspace, '.gitignore'), 'ignored/\n')
  await writeFile(join(outside, 'sample'), 'external')
  await symlink(outside, join(workspace, 'external'), windows ? 'junction' : 'dir')
  await writeFile(join(workspace, 'probe.cjs'), `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const path = require('node:path')
    const os = require('node:os')
    const denied = fn => assert.throws(fn, { code: /^(EACCES|EPERM|EROFS)$/ })
    const cache = ${JSON.stringify(cache)}
    assert.equal(os.homedir(), ${JSON.stringify(home)})
    assert.equal(fs.readFileSync('external/sample', 'utf8'), 'external')
    if (process.argv[2] === 'write') {
      // Keep a single intentional denial per job for log attribution.
      denied(() => fs.writeFileSync('external/sample', 'changed'))
      fs.mkdirSync('ignored')
      fs.writeFileSync('ignored/marker', 'workspace')
      fs.writeFileSync(path.join(cache, 'marker'), 'cache')
      fs.writeFileSync(path.join(os.tmpdir(), 'marker'), 'temporary')
      process.exit(23)
    }
    denied(() => fs.writeFileSync(path.join(process.env.HOME, 'external-write'), 'outside cache'))
    assert.equal(fs.readFileSync('ignored/marker', 'utf8'), 'workspace')
    assert.equal(fs.readFileSync(path.join(cache, 'marker'), 'utf8'), 'cache')
    assert.equal(fs.existsSync(path.join(os.tmpdir(), 'marker')), false)
  `)
  const write = await run('node probe.cjs write')
  assert.equal(write.status, 23, JSON.stringify(write))
  if (process.platform === 'darwin') {
    assert(write.tag)
    const denials = await readJobDenials([write.tag], write.started)
    assert(
      denials.some(event => event.target === join(outside, 'sample')),
      JSON.stringify(denials),
    )
  }
  const read = await run('node probe.cjs read')
  assert.equal(read.status, 0, JSON.stringify(read))
  assert.equal(await readFile(join(workspace, 'ignored', 'marker'), 'utf8'), 'workspace')
  assert.equal(await readFile(join(outside, 'sample'), 'utf8'), 'external')
  console.log(
    'Native write boundaries, home, cache and ignored file persistence verified',
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
