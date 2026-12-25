import { APP_ID, APP_NAME } from '@cv/core/const'
import { REPO_OWNER } from '@cv/core/update/source'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { defaultNodeBinary, projectRoot } from '../runner/config'
import { stage } from './stage'

const base = join(projectRoot, 'build/desktop')
const application = join(base, 'app')
const applicationId = `com.${APP_ID}.desktop`
const icon = join(application, 'icon.png')
const source = join(projectRoot, 'packages/desktop/src')
const manifest = await Bun.file(join(projectRoot, 'package.json')).json()
const node = defaultNodeBinary(join(projectRoot, 'bin'))

async function run(command: string[]) {
  const child = Bun.spawn(command, {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: { ...process.env, CORVORI_BUN: process.execPath },
  })
  if (await child.exited) throw new Error('Failed to run ' + command[0])
}

async function build() {
  await mkdir(application, { recursive: true })
  const result = await Bun.build({
    entrypoints: ['main.ts', 'launcher.ts', 'preload.ts'].map(name => join(source, name)),
    target: 'node',
    format: 'cjs',
    naming: '[name].cjs',
    external: ['electron'],
    outdir: application,
  })
  if (!result.success) throw new AggregateError(result.logs)
  await run([
    existsSync(node) ? node : process.execPath,
    join(projectRoot, 'node_modules/vite/bin/vite.js'),
    'build',
    '--config',
    'packages/desktop/vite.config.ts',
    '--outDir',
    join(application, 'renderer'),
    '--emptyOutDir',
  ])
  await sharp(join(projectRoot, 'packages/client/public/favicon.png'))
    .resize(512, 512, { fit: 'contain', background: '#00000000' })
    .toFile(icon)
  await writeFile(join(application, 'package.json'), JSON.stringify({
    name: `${APP_ID}-desktop`,
    productName: APP_NAME,
    desktopName: `${applicationId}.desktop`,
    version: manifest.version,
    main: 'main.cjs',
    author: APP_NAME,
    description: `${APP_NAME} workspace`,
  }))
}

async function pack() {
  const signed = !!process.env.CSC_LINK
  const automatic = signed || process.platform === 'linux'
  const flag = join(base, 'automatic-updates')
  if (automatic) await writeFile(flag, 'enabled')
  else await rm(flag, { force: true })
  const config = {
    appId: applicationId,
    productName: APP_NAME,
    electronVersion:
      (await Bun.file(join(projectRoot, 'node_modules/electron/package.json')).json())
        .version,
    directories: { app: application, output: join(base, 'release') },
    asar: true,
    files: ['*.cjs', 'renderer/**', 'icon.png'],
    extraResources: [{
      from: stage,
      to: 'runtime',
      filter: [
        'bin/**',
        'build/sidecar/**',
        'packages/**',
        'scripts/**',
        '*.json',
        '!**/.env*',
        '!**/node_modules/**',
      ],
    }, ...(automatic ? [{ from: flag, to: 'automatic-updates' }] : [])],
    publish: { provider: 'github', owner: REPO_OWNER, repo: APP_ID },
    artifactName: `${APP_NAME}-\${version}-\${os}-\${arch}.\${ext}`,
    icon: join(application, 'icon.png'),
    win: { target: ['nsis'] },
    nsis: { uninstallDisplayName: APP_NAME },
    mac: {
      target: signed ? ['dmg', 'zip'] : ['dmg'],
      category: 'public.app-category.productivity',
      notarize: signed,
    },
    linux: { target: ['AppImage'], category: 'Office', icon, syncDesktopName: true },
  }
  const file = join(base, 'builder.mjs')
  await writeFile(file,
    `import {beforeBuild,afterPack} from '../../scripts/desktop/resources.mjs'
export default {...${JSON.stringify(config)},beforeBuild,afterPack}`)
  await run([
    node,
    join(projectRoot, 'node_modules/electron-builder/cli.js'),
    '--config',
    file,
    '--publish',
    'never',
  ])
}
if (process.argv.includes('--package')) {
  if (!process.argv.includes('--staged')) {
    await run([process.execPath, '--no-env-file', 'scripts/desktop/stage.ts'])
  }
  await build()
  await pack()
} else {
  await build()
  if (!process.argv.includes('--build-only')) {
    const electron = join(projectRoot, 'node_modules/electron')
    if (!existsSync(join(electron, 'path.txt'))) {
      await run([
        existsSync(node) ? node : process.execPath,
        join(electron, 'install.js'),
      ])
    }
    const binary = join(electron, 'dist',
      (await readFile(join(electron, 'path.txt'), 'utf8')).trim())
    await run([binary, application])
  }
}
