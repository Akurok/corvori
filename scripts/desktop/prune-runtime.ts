import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { glob } from 'tinyglobby'

export type PruneTarget = {
  arch: string
  platform: NodeJS.Platform
}

type PackageManifest = {
  bin?: unknown
  dependencies?: Record<string, string>
  exports?: unknown
  imports?: unknown
  main?: unknown
  module?: unknown
  optionalDependencies?: Record<string, string>
}

const RUNTIME_SOURCE_GLOBS = [
  'scripts/**/*.{ts,js,mjs,cjs}',
  'build/sidecar/**/*.{js,mjs,cjs}',
  'packages/convex/src/**/*.{ts,tsx,js,mjs,cjs}',
  'packages/core/src/**/*.{ts,tsx,js,mjs,cjs}',
  'packages/client/server/**/*.{ts,js,mjs,cjs}',
]

const NON_RUNTIME_SUFFIXES = [
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.map',
  '.pdb',
  '.md',
  '.markdown',
]

const RESOLVE_SPECIFIER = /\.resolve\(\s*['"]([^./][^'"]*)['"]\s*\)/g
const transpiler = new Bun.Transpiler({ loader: 'tsx' })

/** Prunes client-only packages, foreign native binaries, and non-runtime files from staged node_modules. */
export async function pruneStagedRuntime(
  stageRoot: string,
  target: PruneTarget = { platform: process.platform, arch: process.arch },
) {
  const nodeModulesDir = join(stageRoot, 'node_modules')
  if (!existsSync(nodeModulesDir)) return

  const seeds = await scanSeedPackages(stageRoot)
  const excluded = excludedPackages(target.platform)
  const packages = await indexTopLevelPackages(nodeModulesDir)
  const reachable = await collectReachablePackages(packages, seeds, excluded)

  await removeUnreachablePackages(nodeModulesDir, packages, reachable)
  for (const name of reachable) {
    const dir = packages.get(name)
    if (dir) await prunePackageDirectory(name, dir, target)
  }
}

/** Extracts bare npm package names imported or resolved by staged runtime code. */
export async function scanSeedPackages(stageRoot: string): Promise<Set<string>> {
  const files = await glob(RUNTIME_SOURCE_GLOBS, { cwd: stageRoot })
  // Convex CLI is invoked directly via node_modules/convex/bin/main.js.
  const seeds = new Set<string>(['convex'])

  for (const rel of files) {
    const code = await readFile(join(stageRoot, rel), 'utf8')
    for (const imp of transpiler.scanImports(code)) {
      const pkg = toPackageName(imp.path)
      if (pkg) seeds.add(pkg)
    }
    for (const match of code.matchAll(RESOLVE_SPECIFIER)) {
      const pkg = toPackageName(match[1]!)
      if (pkg) seeds.add(pkg)
    }
  }
  return seeds
}

/** Converts a bare module specifier into its npm package name, or null for non-package imports. */
export function toPackageName(specifier: string): string | null {
  if (
    specifier.startsWith('.')
    || specifier.startsWith('/')
    || specifier.startsWith('node:')
    || specifier.startsWith('@cv/')
    || specifier.startsWith('~/')
    || specifier === 'bun'
    || specifier.startsWith('bun:')
  ) {
    return null
  }
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  }
  return parts[0] || null
}

function excludedPackages(platform: NodeJS.Platform): Set<string> {
  // Desktop sidecar runs under Node with onnxruntime-node, never browser WASM.
  const excluded = new Set<string>(['onnxruntime-web'])
  // MXC sandbox SDK is only used on Windows.
  if (platform !== 'win32') excluded.add('@microsoft/mxc-sdk')
  return excluded
}

async function indexTopLevelPackages(
  nodeModulesDir: string,
): Promise<Map<string, string>> {
  const packages = new Map<string, string>()
  const entries = await readdir(nodeModulesDir, { withFileTypes: true })

  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    const full = join(nodeModulesDir, entry.name)
    if (!entry.name.startsWith('@')) {
      if (existsSync(join(full, 'package.json'))) packages.set(entry.name, full)
      continue
    }
    const scoped = await readdir(full, { withFileTypes: true })
    for (const sub of scoped) {
      if (!sub.isDirectory()) continue
      const dir = join(full, sub.name)
      if (existsSync(join(dir, 'package.json'))) {
        packages.set(`${entry.name}/${sub.name}`, dir)
      }
    }
  }
  return packages
}

async function collectReachablePackages(
  packages: Map<string, string>,
  seeds: Set<string>,
  excluded: Set<string>,
): Promise<Set<string>> {
  const reachable = new Set<string>()
  const queue = [...seeds]

  while (queue.length > 0) {
    const name = queue.shift()!
    if (reachable.has(name) || excluded.has(name)) continue
    const dir = packages.get(name)
    if (!dir) continue
    reachable.add(name)

    const deps = await collectDependenciesRecursive(dir)
    for (const dep of deps) {
      if (!reachable.has(dep) && !excluded.has(dep)) queue.push(dep)
    }
  }
  return reachable
}

/** Collects dependencies from a package and any nested node_modules inside it. */
async function collectDependenciesRecursive(pkgDir: string): Promise<string[]> {
  const result: string[] = []
  const manifest = await readManifest(pkgDir)
  if (manifest) {
    result.push(
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.optionalDependencies ?? {}),
    )
  }

  const nestedDir = join(pkgDir, 'node_modules')
  if (!existsSync(nestedDir)) return result

  const nestedPackages = await indexTopLevelPackages(nestedDir)
  for (const dir of nestedPackages.values()) {
    result.push(...(await collectDependenciesRecursive(dir)))
  }
  return result
}

async function readManifest(pkgDir: string): Promise<PackageManifest | null> {
  try {
    const raw = await readFile(join(pkgDir, 'package.json'), 'utf8')
    return JSON.parse(raw) as PackageManifest
  } catch {
    return null
  }
}

async function removeUnreachablePackages(
  nodeModulesDir: string,
  packages: Map<string, string>,
  reachable: Set<string>,
) {
  for (const [name, dir] of packages) {
    if (!reachable.has(name)) {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const entries = await readdir(nodeModulesDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.name.startsWith('@') || !entry.isDirectory()) continue
    const scopeDir = join(nodeModulesDir, entry.name)
    if ((await readdir(scopeDir)).length === 0) {
      await rm(scopeDir, { recursive: true, force: true })
    }
  }
}

async function prunePackageDirectory(
  pkgName: string,
  pkgDir: string,
  target: PruneTarget,
) {
  await prunePlatformAssets(pkgName, pkgDir, target)

  const manifest = await readManifest(pkgDir)
  if (manifest) {
    await pruneUnusedPackageSubdirs(pkgDir, manifest)
  }
  await pruneNonRuntimeFiles(pkgDir)
}

async function pruneUnusedPackageSubdirs(
  pkgDir: string,
  manifest: PackageManifest,
) {
  const entrypoints = JSON.stringify({
    bin: manifest.bin,
    exports: manifest.exports,
    imports: manifest.imports,
    main: manifest.main,
    module: manifest.module,
  })
  const docsDir = join(pkgDir, 'docs')
  if (existsSync(docsDir) && !mentionsSubdir(entrypoints, 'docs')) {
    await rm(docsDir, { recursive: true, force: true })
  }
  const srcDir = join(pkgDir, 'src')
  const hasDist = existsSync(join(pkgDir, 'dist'))
  if (hasDist && existsSync(srcDir) && !mentionsSubdir(entrypoints, 'src')) {
    await rm(srcDir, { recursive: true, force: true })
  }
}

function mentionsSubdir(serializedEntrypoints: string, subdir: string) {
  return new RegExp(`["./]${subdir}/`).test(serializedEntrypoints)
}

async function prunePlatformAssets(
  pkgName: string,
  pkgDir: string,
  target: PruneTarget,
) {
  if (pkgName === 'onnxruntime-node') {
    await pruneOnnxRuntimeNode(pkgDir, target)
  } else if (pkgName === '@microsoft/mxc-sdk') {
    await pruneMxcSdk(pkgDir, target)
  } else if (pkgName === 'node-pty') {
    await pruneNodePty(pkgDir, target)
  } else if (pkgName === '@anthropic-ai/sandbox-runtime') {
    await pruneSandboxRuntime(pkgDir, target)
  }
}

async function pruneOnnxRuntimeNode(pkgDir: string, target: PruneTarget) {
  const napiDir = join(pkgDir, 'bin/napi-v6')
  if (!existsSync(napiDir)) return
  await keepOnlyEntry(napiDir, target.platform)
  const platformDir = join(napiDir, target.platform)
  if (existsSync(platformDir)) await keepOnlyEntry(platformDir, target.arch)
}

async function pruneMxcSdk(pkgDir: string, target: PruneTarget) {
  const binDir = join(pkgDir, 'bin')
  if (!existsSync(binDir)) return
  const sdkArch = target.arch === 'arm64' ? 'arm64' : 'x64'
  await keepOnlyEntry(binDir, sdkArch)

  const archDir = join(binDir, sdkArch)
  if (!existsSync(archDir)) return
  for (const entry of await readdir(archDir, { withFileTypes: true })) {
    const keep = entry.isFile() && /\.(dll|exe)$/i.test(entry.name)
    if (!keep) {
      await rm(join(archDir, entry.name), { recursive: true, force: true })
    }
  }
}

async function pruneNodePty(pkgDir: string, target: PruneTarget) {
  const prebuildsDir = join(pkgDir, 'prebuilds')
  if (existsSync(prebuildsDir)) {
    await keepOnlyEntry(prebuildsDir, `${target.platform}-${target.arch}`)
  }
  for (const subdir of ['third_party', 'deps', 'src', 'typings']) {
    await rm(join(pkgDir, subdir), { recursive: true, force: true })
  }
}

async function pruneSandboxRuntime(pkgDir: string, target: PruneTarget) {
  const vendorDir = join(pkgDir, 'vendor')
  if (!existsSync(vendorDir)) return
  const arch = target.arch === 'arm64' ? 'arm64' : 'x64'

  if (target.platform === 'linux') {
    await keepOnlyEntry(vendorDir, 'seccomp')
    const seccompDir = join(vendorDir, 'seccomp')
    if (existsSync(seccompDir)) await keepOnlyEntry(seccompDir, arch)
  } else if (target.platform === 'win32') {
    await keepOnlyEntry(vendorDir, 'srt-win')
    const winDir = join(vendorDir, 'srt-win')
    if (existsSync(winDir)) await keepOnlyEntry(winDir, arch)
  } else {
    await rm(vendorDir, { recursive: true, force: true })
  }
}

async function keepOnlyEntry(dir: string, keepName: string) {
  for (const entry of await readdir(dir)) {
    if (entry !== keepName) {
      await rm(join(dir, entry), { recursive: true, force: true })
    }
  }
}

/** Removes type declarations, sourcemaps, debug symbols, and docs, plus empty directories. */
async function pruneNonRuntimeFiles(dir: string): Promise<boolean> {
  let hasEntries = false
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const kept = await pruneNonRuntimeFiles(full)
      if (!kept) await rm(full, { recursive: true, force: true })
      else hasEntries = true
      continue
    }
    const lower = entry.name.toLowerCase()
    if (NON_RUNTIME_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
      await rm(full, { force: true })
    } else {
      hasEntries = true
    }
  }
  return hasEntries
}
