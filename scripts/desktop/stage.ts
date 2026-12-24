import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, rm } from 'node:fs/promises'
import { delimiter, dirname, join, relative } from 'node:path'
import { glob } from 'tinyglobby'
import { ensureConvexBinaries } from '../runner/binaries'
import { defaultNodeBinary, executableName, getConfig, projectRoot, versions } from '../runner/config'
import { output } from '../runner/processes'
import { buildSidecar } from '../sidecar'
import { pruneStagedRuntime } from './prune-runtime'

export const stage = join(projectRoot, 'build/desktop/runtime')

async function copy(source: string, target = source) {
  const path = join(stage, target)
  await mkdir(dirname(path), { recursive: true })
  await copyFile(join(projectRoot, source), path)
}

async function dependencies() {
  const files = await glob([
    'packages/*/package.json',
    'patches/*.patch',
    'package.json',
    'bun.lock',
  ], { cwd: projectRoot })
  for (const file of files) await copy(file)
  await output([
    process.execPath,
    '--no-env-file',
    'install',
    '--production',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--linker',
    'hoisted',
    '--backend',
    'copyfile',
  ], { cwd: stage })
  for (const path of ['node_modules/@cv', 'node_modules/.bin', 'bun.lock', 'patches']) {
    await rm(join(stage, path), { recursive: true, force: true })
  }
}

/** Ensures node-pty has a runnable native addon for the staged platform. */
async function prepareNodePty(node: string) {
  const ptyDir = join(stage, 'node_modules/node-pty')
  const prebuild = join(ptyDir, 'prebuilds', `${process.platform}-${process.arch}`)
  if (existsSync(prebuild)) {
    if (process.platform === 'darwin') {
      await chmod(join(prebuild, 'spawn-helper'), 0o755)
    }
    return
  }
  const nodeDir = dirname(node)
  const nodeGyp = process.platform === 'win32'
    ? join(nodeDir, 'node_modules/npm/node_modules/node-gyp/bin/node-gyp.js')
    : join(
      dirname(nodeDir),
      'lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js',
    )
  const env = {
    ...process.env,
    PATH: `${nodeDir}${delimiter}${process.env.PATH ?? ''}`,
  }
  await output([node, nodeGyp, 'rebuild'], { cwd: ptyDir, env })
  await output([node, join(ptyDir, 'scripts/post-install.js')], { cwd: ptyDir, env })
}

async function runtimes() {
  if (Bun.version !== versions.bun) throw new Error('Stage with Bun ' + versions.bun)
  const binDir = join(projectRoot, 'bin')
  const config = {
    ...getConfig('start'),
    dataDir: join(projectRoot, 'build/desktop'),
    nodeBinary: defaultNodeBinary(binDir),
    convexBinary: join(binDir, executableName('convex')),
    manageNodeBinary: true,
    manageConvexBinary: true,
    nodeVersion: versions.node,
    releaseTag: versions.convexBackend,
  }
  await ensureConvexBinaries(config)
  for (const binary of [config.nodeBinary, config.convexBinary]) {
    await copy(relative(projectRoot, binary))
  }
  await copyFile(process.execPath, join(stage, 'bin', executableName('bun')))
  if (process.platform === 'linux') {
    const name = 'linux-' + process.arch
    const vendor = join(stage, 'packages/sidecar/vendor', name)
    await mkdir(vendor, { recursive: true })
    await output([
      'tar',
      '-xzf',
      join(projectRoot, '.data/sandbox-helpers', name + '.tar.gz'),
      '-C',
      vendor,
    ], { cwd: stage })
  }
  return config.nodeBinary
}

export async function stageSources() {
  const files = await glob([
    'versions.json',
    'convex.json',
    'tsconfig.json',
    'scripts/runner.ts',
    'scripts/sidecar.ts',
    'scripts/runner/*.ts',
    'packages/{convex,core}/src/**/*.{ts,js,json,wasm}',
    'packages/client/server/*.ts',
  ], { cwd: projectRoot })
  for (const file of files) await copy(file)
  await buildSidecar(stage)
}

async function main() {
  await rm(stage, { recursive: true, force: true })
  await dependencies()
  const node = await runtimes()
  await prepareNodePty(node)
  await stageSources()
  await pruneStagedRuntime(stage)
  await output([
    node,
    join(projectRoot, 'node_modules/vite/bin/vite.js'),
    'build',
    '--outDir',
    join(stage, 'packages/client/dist'),
  ], {
    cwd: join(projectRoot, 'packages/client'),
    env: { CORVORI_STATIC: '1' },
  })
  console.log('Staged', stage)
}
if (import.meta.main) await main()
