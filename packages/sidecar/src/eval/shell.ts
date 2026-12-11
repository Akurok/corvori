import type { EvaluationRequest } from '@cv/core/interpreter/request'
import { MAX_MESSAGE_PART_BYTES, MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { z } from 'zod'

import { withAgentFiles } from '../agent-files/access'
import { workspaceRoots } from '../checkpoints/group'
import { sameScopes } from '../checkpoints/scope'
import { withWorkspaceOperation } from '../mcp/workspace/context'
import { runAuxiliaryWrite } from '../shell/auxiliary-write'
import { resolveShellDirectory, sandboxDirectoryScope, shellWriteScopes } from '../shell/directory'
import { shellWord, spawnShellPipes } from '../shell/launch'
import { prepareAuxiliaryShell } from '../shell/sandbox/auxiliary'
import { windowsDockerFallback } from '../shell/sandbox/docker-preview'
import { resolveShellCommand } from '../shell/scoped-command'
import { killProcessTree } from '../shell/system-shell'
import type { evaluationShellSchema } from './schemas'

export type EvaluationShell = z.infer<typeof evaluationShellSchema> & {
  allowedPaths?: string[]
}

export async function runEvaluationShell(
  input: EvaluationShell,
  args: string[],
  signal: AbortSignal,
  kind: EvaluationRequest['kind'],
): Promise<string> {
  try {
    const home = input.workspace.agentHome
    return await withAgentFiles(home?.homeId ?? home?.agentId, () => (
      withWorkspaceOperation(input.sessionId,
        () => runScopedShell(input, args, signal, kind))
    ))
  } catch {
    return 'Error: could not run shell command'
  }
}

async function runScopedShell(
  input: EvaluationShell,
  args: string[],
  signal: AbortSignal,
  kind: EvaluationRequest['kind'],
) {
  const resolved = await resolveEvaluationWorkspace(input)
  const { directory, scopes } = resolved
  const command = await resolveEvaluationCommand(input, args)
  const job = await prepareEvaluationShell(input, resolved, command, args)
  const launch = { input, directory, command, job, signal, kind }
  if (!input.unrestricted && input.readOnlyWorkspace) {
    try {
      return await launchEvaluation(launch)
    } finally {
      await job?.cleanup()
    }
  }

  return runAuxiliaryWrite({
    sessionId: input.sessionId,
    job,
    scopes,
    home: directory.environment.AGENT_DIR,
    signal,
    async revalidate() {
      const current = await resolveEvaluationWorkspace(input)
      const resolvedCommand = await resolveEvaluationCommand(input, args)
      if (
        current.directory.cwd !== directory.cwd || !sameScopes(scopes, current.scopes)
        || (typeof command === 'string' && resolvedCommand !== command)
      ) {
        throw new Error('Shell workspace changed while waiting to launch')
      }
    },
  }, (control) => launchEvaluation({ ...launch, ...control }))
}

async function resolveEvaluationWorkspace(input: EvaluationShell) {
  const directory = await resolveShellDirectory(input)
  const roots = [
    ...(await workspaceRoots(input.sessionId, input.workspace)),
    ...directory.roots,
    directory.cwd,
  ]
  const authority = await sandboxDirectoryScope(input, directory)
  const scopes = shellWriteScopes(roots, directory.environment, authority.grantedPaths)
  return { directory, roots, authority, scopes }
}

function resolveEvaluationCommand(input: EvaluationShell, args: string[]) {
  return args.length === 1
    ? resolveShellCommand({ ...input, command: args[0]! },
      !input.unrestricted && !!windowsDockerFallback())
    : { file: args[0], args: args.slice(1) }
}

async function prepareEvaluationShell(
  input: EvaluationShell,
  { directory, roots, authority }: Awaited<ReturnType<typeof resolveEvaluationWorkspace>>,
  command: Awaited<ReturnType<typeof resolveEvaluationCommand>>,
  args: string[],
) {
  return input.unrestricted
    ? undefined
    : await prepareAuxiliaryShell(
      {
        ...input,
        ...authority,
        cwd: directory.cwd,
        environment: directory.environment,
        command: typeof command === 'string'
          ? command
          : 'exec ' + args.map(shellWord).join(' '),
      },
      roots,
      typeof command === 'string' ? undefined : args,
    )
}

type EvaluationLaunch = {
  input: EvaluationShell
  directory: Awaited<ReturnType<typeof resolveShellDirectory>>
  command: Awaited<ReturnType<typeof resolveEvaluationCommand>>
  job: Awaited<ReturnType<typeof prepareEvaluationShell>>
  kind: EvaluationRequest['kind']
  signal: AbortSignal
  trackJob?: (pid?: number) => Promise<void>
  publish?: () => Promise<void>
}

async function launchEvaluation(
  { input, directory, command, job, kind, signal, trackJob, publish }: EvaluationLaunch,
) {
  signal.throwIfAborted()
  const child = spawnShellPipes({
    prepared: job?.prepared,
    command,
    cwd: directory.cwd,
    environment: directory.environment,
    shell: input.shell,
  }, 'ignore')
  const kill = () => killProcessTree(child.pid, () => child.kill())

  signal.addEventListener('abort', kill, { once: true })
  const output = collectOutput(child, kill, kind, publish).finally(
    () => signal.removeEventListener('abort', kill),
  )

  try {
    await trackJob?.(child.pid)
  } catch (error) {
    kill()
    await output.catch(() => {})
    throw error
  }
  return output
}

function collectOutput(
  child: ChildProcess,
  kill: () => void,
  kind: EvaluationRequest['kind'],
  onSuccess?: () => Promise<void>,
) {
  return new Promise<string>((resolve, reject) => {
    let output = ''
    let size = 0
    const limit = kind === 'message'
      ? MAX_MESSAGE_PART_BYTES
      : MAX_PROMPT_CONTENT_CHARS // prettier-ignore
    let oversized = false
    let failed = false

    const append = (text: string) => {
      if (oversized) return
      size += kind === 'message' ? Buffer.byteLength(text) : text.length
      if (size <= limit) {
        output += text
        return
      }
      oversized = true
      output = ''
      kill()
    }

    for (const pipe of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8')
      pipe?.on('data', (chunk: Buffer) => append(decoder.write(chunk)))
      pipe?.on('end', () => append(decoder.end()))
    }

    child.once('error', () => {
      failed = true
    })
    child.once('close', (code, signal) => {
      if (oversized) {
        resolve('Error: shell output exceeds the prompt size limit')
      } else if (failed) {
        resolve('Error: could not launch shell command')
      } else if (code === 0) {
        if (onSuccess) void onSuccess().then(() => resolve(output), reject)
        else resolve(output)
      } else {
        const status = signal
          ? `terminated by ${signal}`
          : `exited with status ${code}`
        resolve(
          `${output}${
            output && !output.endsWith('\n') ? '\n' : ''
          }Error: shell command ${status}`,
        )
      }
    })
  })
}
