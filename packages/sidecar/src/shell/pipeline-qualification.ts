import type { PipelineEngine } from '@cv/core/shell/job-protocol'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { launchShellJob } from './job-launch'
import type { StartShellJobInput } from './job-protocol'
import { installedPipelineEngines, pipelineEngine, qualifiedEngines } from './pipeline-engines'

import { powerShellBytePipes } from './powershell/pipeline'

const qualifications = new WeakMap<PipelineEngine, Promise<boolean>>()

type ProbeJob = Awaited<ReturnType<typeof launchShellJob>>

// EncodedCommand can serialize an engine error as CLIXML. Keep the error
// message ahead of any embedded source excerpt when reporting a fixed probe.
const XML_ELEMENT_PATTERN = /<[^>]*>/g
const PS_ANSI_PATTERN = /_x001B_\[[\d;]*m/g
const PS_NEWLINE_PATTERN = /_x000[DA]_/g

async function expectOutput(job: ProbeJob, expected: string) {
  const timer = setTimeout(() => job.proc.kill(), 30000)
  try {
    let output = ''
    job.proc.onData(chunk => output += chunk)
    const code = await new Promise(job.proc.onExit)
    if (!job.sandbox || code !== 0 || output.trim() !== expected) {
      const message = output.replace(XML_ELEMENT_PATTERN, ' ')
        .replace(PS_ANSI_PATTERN, '').replace(PS_NEWLINE_PATTERN, ' ')
      throw new Error('Probe expected ' + expected + ', exited ' + code
        + ' with output ' + message.slice(0, 2000))
    }
  } finally {
    clearTimeout(timer)
    await job.sandbox?.cleanup()
  }
}

async function qualifyBytes(engine: PipelineEngine, input: StartShellJobInput) {
  await writeFile(join(input.cwd, 'probe.cjs'), [
    "if (process.argv[2] === 'write') process.stdout.write(Buffer.from([0,255,128,10]))",
    "else process.stdout.write(require('node:fs').readFileSync(0).toString('hex'))",
  ].join('\n'), { flag: 'wx' })
  const job = await launchShellJob({
    ...input,
    command: 'node probe.cjs write | node probe.cjs read',
    mixedPipelinePrefixes: ['node probe.cjs write'],
  }, [input.cwd], { qualifying: engine })
  await expectOutput(job, '00ff800a')
}

/** Exercise the installed engine and native backend together before advertising it. */
async function qualify(engine: PipelineEngine) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'corvori-pipe-')))
  try {
    await writeFile(join(cwd, 'protected'), 'qualified')
    const windows = process.platform === 'win32'
    const command = windows
      ? 'Write-Output protected | Get-Item | Select-Object -ExpandProperty Length'
      : '/bin/cat protected | /bin/cat'
    // Use different literal producer and consumer prefixes, even for the same executable.
    const grant = windows ? 'Get-Item' : '/bin/cat protected'
    const input: StartShellJobInput = {
      shell: engine.path,
      command,
      sandbox: true,
      cwd,
      sessionId: 'qualification',
      workspaceId: 'qualification',
      mixedPipelinePrefixes: [grant],
    }
    await expectOutput(await launchShellJob(input, [cwd], { qualifying: engine }),
      windows ? '9' : 'qualified')
    if (windows && powerShellBytePipes(engine.version)) {
      try {
        await qualifyBytes(engine, input)
        engine.nativeBytePipes = true
      } catch (error) {
        engine.nativeBytePipes = false
        console.warn('PowerShell native byte check failed', engine.name,
          error instanceof Error ? error.message : 'Probe unavailable')
      }
    }
    qualifiedEngines.add(engine)
    return true
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function qualifiedPipelineEngines(shell?: string) {
  const [installed, selected] = await Promise.all([
    installedPipelineEngines(),
    shell ? pipelineEngine(shell) : undefined,
  ])
  const engines = selected && !installed.includes(selected)
    ? [...installed, selected]
    : installed
  const qualified = await Promise.all(engines.map(engine => {
    let checked = qualifications.get(engine)
    if (!checked) {
      checked = qualify(engine).catch((error: unknown) => {
        // An incompatible engine must not block every subsequent shell lookup.
        setTimeout(() => qualifications.delete(engine), 60_000).unref()
        console.warn('Pipeline qualification failed', engine.name,
          error instanceof Error
            ? error.message.slice(0, 2200)
            : 'Probe unavailable')
        return false
      })
      qualifications.set(engine, checked)
    }
    return checked
  }))
  return engines.filter((_, position) => qualified[position]).map(
    ({ name, path, version, nativeBytePipes }) => ({
      name,
      path,
      version,
      nativeBytePipes,
    }),
  )
}
