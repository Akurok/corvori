import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { sha256 } from '@cv/core/sha256'
import { MIXED_PIPELINE_VERSION, type SandboxLaunchCheck, SHELL_STAGE_DIAGNOSTICS_VERSION } from '@cv/core/shell/job-protocol'
import { shellLabel } from '@cv/core/shell/name'
import { SHELL_PAGE_CHARS, SHELL_TERM_TAIL_CHARS } from '@cv/core/shell/output-page'
import type { Context, Handler } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z, ZodError } from 'zod'

import { withAgentFiles } from '../agent-files/access'
import { workspaceRoots } from '../checkpoints/group'
import { checkpoints } from '../checkpoints/manager'
import { sameScopes } from '../checkpoints/scope'
import { withWorkspaceOperation, workspaceContextSchema } from '../mcp/workspace/context'
import { resolveShellDirectory, sandboxDirectoryScope, shellWriteScopes } from './directory'
import { qualifiedPipelineEngines } from './pipeline-qualification'
import { backgroundShellJob, killSessionShellJobs, killShellJob, listShellJobs, pollShellJob, resizeShellJob, shellJobPids, type ShellJobStream, startShellJob, subscribeShellJob, terminalShellEvidence, writeStdin } from './registry'
import { windowsDockerFallback } from './sandbox/docker-preview'
import { privateShellPaths } from './sandbox/private-paths'
import { sandboxReady, sandboxSetupDetail } from './sandbox/readiness'
import { sandboxRoots } from './sandbox/roots'
import { SandboxScopeError } from './sandbox/scope-error'
import { resolveShellCommand } from './scoped-command'
import { pumpShellJobStream } from './stream'
import { canBindSessionDir, isAbsoluteShellPath, shellPath } from './system-shell'

const jobFields = {
  sessionId: z.string(),
  jobId: z.string(),
}

const startSchema = z.strictObject({
  sessionId: z.string(),
  owner: z.string().optional(),
  messageId: z.string().optional(),
  messageCreatedAt: z.number().optional(),
  toolCallId: z.string().optional(),
  workspaceId: z.string(),
  workspace: workspaceContextSchema,
  command: z.string().min(1), // dprint-ignore
  scopedPaths: z.array(z.object({ alias: z.string(), target: z.string() })).optional(),
  bindSessionDir: z.literal(true).optional(),
  hostReview: z.string().optional(),
  cwd: z.string().optional(),
  allowedPaths: z.array(z.string()).optional(),
  background: z.boolean().optional(),
  cols: z.number().int().min(20).max(500).optional(),
  rows: z.number().int().min(5).max(300).optional(),
  shell: z.string().optional(),
  allowInteractiveShells: z.boolean().optional(),
})

const sandboxStartSchema = startSchema.extend({
  readOnlyWorkspace: z.literal(true).optional(),
  allowSandboxNetworkAccess: z.literal(true).optional(),
  mixedPipelinePrefixes: z.array(z.string()).max(MAX_APPROVAL_PATTERNS)
    .optional(),
  trackShellStages: z.literal(true).optional(),
  oneTimeCwd: z.string().optional(),
})

const pollSchema = z.object({
  ...jobFields,
  offset: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative().max(SHELL_PAGE_CHARS).optional(),
  tailChars: z
    .number()
    .int()
    .nonnegative()
    .max(SHELL_TERM_TAIL_CHARS)
    .optional(),
})

const streamSchema = z.object({
  ...jobFields,
  offset: z.coerce.number().min(0).default(0),
  // Ends the SSE response once this many payload bytes have been sent
  maxBytes: z.coerce.number().min(0).optional(),
})

const stdinSchema = z.object({
  ...jobFields,
  data: z.string(),
})

const killSchema = z.object(jobFields)

const resizeSchema = z.object({
  ...jobFields,
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(300),
})

const sessionSchema = z.object({ sessionId: z.string() })

const killSessionSchema = z.object({
  sessionId: z.string(),
  owner: z.string().optional(),
  includeBackground: z.boolean().optional(),
})

/** Reports the default shell and resolves an optional configured shell. */
export const shellInfo: Handler = async (c) => {
  try {
    const ready = await sandboxReady()
    const docker = !!windowsDockerFallback()
    const shell = shellPath()
    const configured = c.req.query('shell')
    const selected = configured ? shellPath(configured) : shell
    return c.json({
      shell,
      ...(isAbsoluteShellPath(selected) && { selectedShell: selected }),
      label: shellLabel(shell),
      sandbox: {
        automaticShellExecution: ready,
        platform: process.platform,
        ...(docker && { backend: 'docker' }),
        ...(ready && !docker
          && {
            mixedPipelineVersion: MIXED_PIPELINE_VERSION,
            oneTimeCwdGrant: true,
            ...(process.platform !== 'win32'
              && { stageDiagnosticsVersion: SHELL_STAGE_DIAGNOSTICS_VERSION }),
            pipelineEngines: await qualifiedPipelineEngines(configured),
          }),
        detail: ready ? undefined : sandboxSetupDetail(),
      },
    })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

type StartRequest = z.infer<typeof sandboxStartSchema>

async function resolveLaunch(input: StartRequest, sandbox: boolean) {
  const directory = await resolveShellDirectory(input)
  const expectedCwd = input.scopedPaths?.find(({ alias }) => alias === input.cwd)?.target
  const changedCwd = (input.oneTimeCwd && input.oneTimeCwd !== directory.cwd)
    || (expectedCwd && expectedCwd !== directory.cwd)
  if (changedCwd) {
    throw new Error('Shell working directory changed before launch')
  }

  const roots = [
    ...new Set([
      ...(await workspaceRoots(input.sessionId, input.workspace)),
      ...directory.roots,
      directory.cwd,
    ]),
  ]

  const scope = sandbox
    ? await sandboxDirectoryScope(input, directory)
    : { grantedPaths: [] }

  const command = await resolveShellCommand(input, sandbox && !!windowsDockerFallback())
  const launch = {
    ...input,
    command,
    // Keep an attributed stage identical to the text reviewed by the user.
    trackShellStages: command === input.command && 'trackShellStages' in input
      ? input.trackShellStages
      : undefined,
    sandbox: sandbox ? (true as const) : undefined,
    ...scope,
    agentId: input.workspace.agentHome?.agentId,
    homeId: input.workspace.agentHome?.homeId,
    revision: input.workspace.revision,
    authority: JSON.stringify([
      input.workspace.folderId,
      input.workspace.agentHome?.revision,
      [...roots].sort(),
      [...(input.allowedPaths ?? [])]
        .filter((path) => path !== directory.cwd)
        .sort(),
      input.allowInteractiveShells ?? false,
      directory.environment,
    ]),
    cwd: directory.cwd,
    environment: directory.environment,
    boundSessionDir: input.bindSessionDir && canBindSessionDir(input.shell)
      ? directory.environment.SESSION_DIR
      : undefined,
  }

  if (input.hostReview) {
    if (
      sandbox || windowsDockerFallback() || !await sandboxReady()
      || input.hostReview !== await hostLaunchKey(launch)
    ) {
      throw new Error('Shell command, mode or working directory changed after approval')
    }
  }
  return { launch, roots }
}

type LaunchMode = 'host' | 'sandbox'

async function shellLaunch(c: Context, mode: LaunchMode) {
  try {
    const sandbox = mode !== 'host'
    const schema = sandbox ? sandboxStartSchema : startSchema
    const input = schema.parse(await c.req.json())

    const result = await withAgentFiles(
      input.workspace.agentHome?.homeId ?? input.workspace.agentHome?.agentId,
      () =>
        withWorkspaceOperation(input.sessionId, async () => {
          const { launch, roots } = await resolveLaunch(input, sandbox)
          if (launch.sandbox && launch.readOnlyWorkspace) {
            return startShellJob(launch, roots, { scopes: [], groupId: null },
              c.req.raw.signal)
          }
          return queueShellLaunch(input, { launch, roots }, sandbox, c.req.raw.signal)
        }),
    )

    return c.json(result)
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

async function queueShellLaunch(
  input: StartRequest,
  initial: Awaited<ReturnType<typeof resolveLaunch>>,
  sandbox: boolean,
  signal: AbortSignal,
) {
  const { launch, roots } = initial
  const scopes = shellWriteScopes(roots, launch.environment, launch.grantedPaths)
  const staged = sandbox && !!windowsDockerFallback()
  const writes = staged ? [] : scopes
  const manager = checkpoints()
  return manager.write(input.sessionId, writes, async (writer) => {
    let current = initial
    if (writer.waited) {
      current = await resolveLaunch(input, sandbox)
      const currentScopes = shellWriteScopes(
        current.roots,
        current.launch.environment,
        current.launch.grantedPaths,
      )
      if (
        current.launch.authority !== launch.authority
        || current.launch.cwd !== launch.cwd
        || current.launch.command !== launch.command
        || !sameScopes(scopes, currentScopes)
      ) {
        throw new Error('Shell workspace changed while waiting to launch')
      }
    }
    const resolved = current.launch
    if (!staged && resolved.environment.AGENT_DIR) {
      await writer.reserveDirectory(resolved.environment.AGENT_DIR)
    }
    signal.throwIfAborted()
    const started = await startShellJob(resolved, current.roots, {
      scopes: writes,
      groupId: writer.groupId,
      trackStage: (pid) => manager.trackProcess(writer.groupId, writes, pid),
      finish: (pids) => manager.finishJob(input.sessionId, ...pids),
    }, signal)
    try {
      await writer.trackJob(...shellJobPids(started.jobId, input.sessionId))
      signal.throwIfAborted()
      return started
    } catch (error) {
      killShellJob(started.jobId, input.sessionId)
      throw error
    }
  }, { signal })
}

async function hostLaunchKey(
  launch: Awaited<ReturnType<typeof resolveLaunch>>['launch'],
) {
  return sha256(JSON.stringify([
    launch.workspaceId,
    launch.revision,
    launch.authority,
    launch.cwd,
    launch.command,
    launch.boundSessionDir,
    shellPath(launch.shell),
  ]))
}

export const reviewHostShell: Handler = async (c) => {
  try {
    if (windowsDockerFallback() || !await sandboxReady()) {
      throw new Error('Host shell requests are unavailable in this mode')
    }
    const input = startSchema.parse(await c.req.json())
    const { launch } = await withAgentFiles(
      input.workspace.agentHome?.homeId ?? input.workspace.agentHome?.agentId,
      () => withWorkspaceOperation(input.sessionId, () => resolveLaunch(input, false)),
    )
    return c.json({
      cwd: launch.cwd,
      shell: shellPath(launch.shell),
      key: await hostLaunchKey(launch),
    })
  } catch (error) {
    return jobError(c, error)
  }
}

export const startShell: Handler = (c) => shellLaunch(c, 'host')
export const checkSandboxLaunch: Handler = async (c) => {
  try {
    const input = startSchema.parse(await c.req.json())
    if (!(await sandboxReady())) return c.json<SandboxLaunchCheck>({ ready: false })
    const { launch, roots } = await resolveLaunch(input, true)
    const scope = await sandboxRoots(
      [...roots, ...launch.grantedPaths],
      launch.environment,
    )
    await privateShellPaths(
      [...scope.roots, ...scope.personal],
      launch.environment,
    )
    return c.json<SandboxLaunchCheck>({ ready: true })
  } catch (error) {
    return c.json<SandboxLaunchCheck>({
      ready: false,
      ...(error instanceof SandboxScopeError && { scopeError: error.message }),
    })
  }
}

export const startSandboxShell: Handler = async (c) => {
  if (!(await sandboxReady())) {
    return c.json( // dprint-ignore
      { error: 'Shell sandbox unavailable. Request the command again for approval.' },
      409,
    )
  }
  return shellLaunch(c, 'sandbox')
}

export const pollShell: Handler = async (c) => {
  try {
    const input = pollSchema.parse(await c.req.json())
    await terminalShellEvidence(input.jobId, input.sessionId)
    return c.json(
      pollShellJob(input.jobId, input.sessionId, input.offset, input),
    )
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const streamShell: Handler = (c) => {
  let stream: ShellJobStream
  let maxBytes: number | undefined
  try {
    const parsed = streamSchema.parse({
      sessionId: c.req.query('sessionId'),
      jobId: c.req.query('jobId'),
      offset: c.req.query('offset'),
      maxBytes: c.req.query('maxBytes'),
    })
    maxBytes = parsed.maxBytes
    stream = subscribeShellJob(parsed.jobId, parsed.sessionId, parsed.offset)
  } catch (err: unknown) {
    return jobError(c, err)
  }
  return streamSSE(c, (sse) => pumpShellJobStream(sse, stream, maxBytes))
}

export const shellStdin: Handler = async (c) => {
  try {
    const input = stdinSchema.parse(await c.req.json())
    writeStdin(input.jobId, input.sessionId, input.data)
    return c.json({ ok: true })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const killShell: Handler = async (c) => {
  try {
    const input = killSchema.parse(await c.req.json())
    killShellJob(input.jobId, input.sessionId)
    return c.json({ ok: true })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const backgroundShell: Handler = async (c) => {
  try {
    const input = killSchema.parse(await c.req.json())
    backgroundShellJob(input.jobId, input.sessionId)
    return c.json({ ok: true })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const resizeShell: Handler = async (c) => {
  try {
    const input = resizeSchema.parse(await c.req.json())
    resizeShellJob(input.jobId, input.sessionId, input.cols, input.rows)
    return c.json({ ok: true })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const listShell: Handler = async (c) => {
  try {
    const input = sessionSchema.parse(await c.req.json())
    return c.json({ jobs: listShellJobs(input.sessionId) })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

export const killSessionShell: Handler = async (c) => {
  try {
    const input = killSessionSchema.parse(await c.req.json())
    const killed = killSessionShellJobs(
      input.sessionId,
      input.includeBackground ?? false,
      input.owner,
    )
    return c.json({ killed })
  } catch (err: unknown) {
    return jobError(c, err)
  }
}

function jobError(c: Context, err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  const status = err instanceof ZodError
    ? 400
    : message.includes('not found')
    ? 404
    : 500
  return c.json({ error: message }, status)
}
