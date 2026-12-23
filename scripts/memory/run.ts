import { resolve } from 'node:path'
import { resolveNodeBinary } from '../sidecar'

const build = await Bun.build({
  entrypoints: [resolve(import.meta.dir, 'benchmark.ts')],
  external: ['@huggingface/transformers'],
  target: 'node',
  outdir: 'node_modules/.cache/corvori-memory',
  naming: 'benchmark.mjs',
})
if (!build.success) throw new AggregateError(build.logs, 'Benchmark build failed')

const run = Bun.spawn([
  resolveNodeBinary(),
  build.outputs[0].path,
  ...process.argv.slice(2),
], {
  stdout: 'inherit',
  stderr: 'inherit',
})
process.exitCode = await run.exited
