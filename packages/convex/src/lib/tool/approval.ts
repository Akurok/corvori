import { getCommand } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import type { AgentAutoApprove } from '@cv/core/types/agents'
import type { ToolApprovals } from '@cv/core/types/tools'
import { isPathForbidden } from '@cv/core/workspace/path-policy'
import { isRelativeFilePath } from '@cv/core/workspace/personal'

import { gitSubcommandIndex } from '@cv/core/shell/inspection/gitReadOnly'
import { hasReadOnlyArguments } from '@cv/core/shell/inspection/readOnlyArgs'
import { parseRunnerInvocation } from '@cv/core/shell/inspection/runnerInvocation'
import { DEFAULT_SAFE_SHELL_PATTERNS, ENV_ASSIGNMENT, INTERPRETER_PROGRAMS, isInterpreterPayloadFlag, WRAPPER_PROGRAMS } from '@cv/core/shell/inspection/shellConfig'
import { extractPathCandidates } from '@cv/core/shell/inspection/shellPathAnalysis'
import { prettierCheckPattern, readOnlyShellQuery } from '@cv/core/shell/inspection/shellQueries'
import { expandShellControlSegment, type ShellToken, splitShellChain, tokenizeShell } from '@cv/core/shell/parse'

// TODO clean up these exports
export {
  foldPaths,
  isPathAllowed,
  isPathForbidden,
} from '@cv/core/workspace/path-policy'

export { DEFAULT_SAFE_SHELL_PATTERNS } from '@cv/core/shell/inspection/shellConfig'
export {
  analyzeShellPathCandidates,
  extractPathCandidates,
} from '@cv/core/shell/inspection/shellPathAnalysis'
export type { ShellPathAnalysis } from '@cv/core/shell/inspection/shellPathAnalysis'

/** Identifies file calls whose approval can grant access to a resolved path. */
export function isFileTool(name: string): boolean {
  return name === ToolNames.READ_FILE_TOOL_NAME || isFileMutationTool(name)
}

export function isFileMutationTool(name: string): boolean {
  return name === ToolNames.WRITE_FILE_TOOL_NAME
    || name === ToolNames.EDIT_FILE_TOOL_NAME
    || name === ToolNames.COPY_ATTACHMENT_TOOL_NAME
    || name === ToolNames.ATTACH_FILE_TOOL_NAME
}

export function fileToolPath(name: string, input: unknown) {
  const fields = input as { path?: unknown; destination?: unknown } | null
  if (name !== ToolNames.COPY_ATTACHMENT_TOOL_NAME) {
    return typeof fields?.path === 'string' ? fields.path : undefined
  }

  const destination = fields?.destination
  if (typeof destination !== 'string') return

  // Keep malformed scope prefixes visible to the path parser.
  const useSession = isRelativeFilePath(destination)
    && !/^(?:agent|workspace|session):/.test(destination)
  return useSession ? `session://${destination}` : destination
}

/**
 * Shell approval matching.
 *
 * A command is auto-approved only when every segment of its chain (split on
 * `&&`, `||`, `;`, `|`, `&` and quote-aware newlines) matches an allowed
 * pattern: either a built-in safe pattern or a user-approved word prefix.
 * Patterns are `program` or `program subcommand` for multi-command
 * programs (`git status`, `npm view`, etc), so `git status` is different from
 * `git checkout`. Wrapper programs (sudo, xargs, timeout, etc) keep their name
 * in the pattern and unwrap to the real program. Granting a wrapper alone
 * covers every wrapped command. Some safe programs (find, sed) are gated
 * on their arguments staying read-only (see read_only_args.ts).
 *
 * Commands containing command/process substitution or subshells are never
 * auto-approved. Output redirection is allowed only to /dev/null or another
 * file descriptor (e.g. `2>&1`).
 */
export interface ShellCommandAnalysis {
  /** Normalized and deduped pattern of a chain segment. */
  patterns: string[]
  /** Patterns covered by neither the built-in safe list nor the allowlist. */
  unapproved: string[]
  /** Whether this command was deemed unsafe to auto-approve. */
  unsafe: boolean
}

// TODO make the lists below more exhaustive

/** Programs whose first non-flag argument is part of the pattern. */
// dprint-ignore
const SUBCOMMAND_PROGRAMS = new Set([
  ...['git', 'gh', 'svn', 'hg', 'jj'],
  ...['npm', 'pnpm', 'yarn', 'bun', 'bunx', 'npx', 'deno', 'node', 'turbo', 'nx'],
  ...['python', 'python3', 'pip', 'pip3', 'uv', 'uvx', 'poetry'],
  ...['cargo', 'rustup', 'go', 'gem', 'bundle', 'rake', 'composer'],
  ...['mvn', 'gradle', 'dotnet', 'make', 'just', 'mise', 'asdf'],
  ...['docker', 'podman', 'docker-compose', 'kubectl', 'helm', 'terraform'],
  ...['aws', 'gcloud', 'az', 'fly', 'flyctl', 'vercel', 'netlify'],
  ...['supabase', 'firebase', 'convex', 'stripe'],
  ...['systemctl', 'apt', 'apt-get', 'dnf', 'yum', 'zypper', 'pacman', 'brew', 'snap', 'flatpak'],
])

/** Programs whose selected subcommands need a second subcommand for safety. */
const NESTED_SUBCOMMAND_PROGRAMS = new Map([
  ['git', new Set(['stash', 'worktree', 'reflog'])],
  ['bun', new Set(['pm'])],
  ['uv', new Set(['cache', 'pip', 'python', 'tool'])],
])

const VERSION_OR_HELP = /^(-v|-V|--version|-h|--help)$/

export function analyzeShellCommand(
  command: string,
  allowlist: string[],
): ShellCommandAnalysis {
  const prefixes = allowlist.map((entry) =>
    tokenizeShell(entry).map((token) => token.value)
  )
  const patterns: string[] = []
  const unapproved: string[] = []
  let unsafe = false

  for (const segment of splitShellChain(command)) {
    if (segment.hasRiskyRedirect) unsafe = true
    if (segment.hasSubstitution) {
      unsafe = true // Patterns derived from substitutions are unreliable
      continue
    }
    if (!segment.text) continue

    for (const text of expandShellControlSegment(segment.text)) { // dprint-ignore
      const { pattern, parts, builtInSafe, scopedParts } = patternFromSegment(text)
      if (!pattern) continue
      if (!patterns.includes(pattern)) patterns.push(pattern)

      const covered = builtInSafe
        || prefixes.some(
          (prefix) =>
            matchesCommandPrefix(parts, prefix)
            || matchesScopedPattern(scopedParts, prefix),
        )
      if (!covered && !unapproved.includes(pattern)) unapproved.push(pattern)
    }
  }

  return { patterns, unapproved, unsafe }
}

/** Matches complete words in a normalized command identity. */
function matchesCommandPrefix(parts: string[], prefix: string[]): boolean {
  return (
    prefix.length > 0
    && prefix.length <= parts.length
    && prefix.every((word, index) => word === parts[index])
  )
}

function matchesScopedPattern(
  parts: string[] | null,
  prefix: string[],
): boolean {
  return parts?.length === prefix.length && matchesCommandPrefix(parts, prefix)
}

export function isShellCommandAutoApproved(
  command: string,
  allowlist: string[],
): boolean {
  const { patterns, unapproved, unsafe } = analyzeShellCommand(
    command,
    allowlist,
  )
  return !unsafe && patterns.length > 0 && unapproved.length === 0
}

export function isReadOnlyShellCommand(command: string): boolean {
  return isShellCommandAutoApproved(command, [])
}

/** Session approvals widened by the agent's own auto-approve allowlist. */
export function mergeToolApprovals(
  session: ToolApprovals | undefined,
  agent: AgentAutoApprove | undefined,
): ToolApprovals | undefined {
  if (!agent?.tools?.length && !agent?.shell?.length && !agent?.paths?.length) {
    return session
  }
  return {
    ...(session?.mode && { mode: session.mode }),
    tools: unionLists(session?.tools, agent.tools),
    shell: unionLists(session?.shell, agent.shell),
    paths: unionLists(session?.paths, agent.paths),
  }
}

export function isUnrestrictedAccess(
  approvals: ToolApprovals | undefined,
): boolean {
  return approvals?.mode === 'unrestricted'
}

function unionLists(
  a: string[] | undefined,
  b: string[] | undefined,
): string[] | undefined {
  if (!a?.length) return b
  if (!b?.length) return a
  return [...new Set([...a, ...b])]
}

/** Whether a tool call should skip approval given the session allowlist. */
export function isToolAutoApproved(
  name: string,
  input: unknown,
  approvals: ToolApprovals | undefined,
): boolean {
  if (isUnrestrictedAccess(approvals)) return true
  if (name === ToolNames.SHELL_TOOL_NAME) {
    const command = getCommand(input)
    return (
      command !== null
      && isShellCommandAutoApproved(command, approvals?.shell ?? [])
    )
  }

  return approvals?.tools?.includes(name) ?? false
}

/** Whether an explicit path operand references a forbidden path. */
export function commandReferencesForbiddenPath(command: string): boolean {
  return extractPathCandidates(command).some(isPathForbidden)
}

/**
 * Index of the subcommand token in `rest`, skipping global flags and
 * values of flags that accept values (e.g. `git -C dir status` → `status`).
 */
function subcommandIndex(program: string, rest: ShellToken[]): number {
  if (program === 'git') {
    return gitSubcommandIndex(rest.map((token) => token.value))
  }
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!.value
    if (ENV_ASSIGNMENT.test(token)) continue
    // pacman is special as its operation is itself a flag (`-Q`)
    if (program === 'pacman') return i
    if (token.startsWith('-')) continue
    return i
  }
  return -1
}

/** Derive the allowlist pattern for one chain segment. */
function patternFromSegment(text: string) {
  const tokens = tokenizeShell(text)
  const query = readOnlyShellQuery(tokens)
  if (query) {
    return {
      pattern: query.parts.join(' '),
      parts: query.parts,
      builtInSafe: true,
      scopedParts: null,
    }
  }

  const names: string[] = []
  let program: string | null = null
  let hasOpaquePayload = false
  let i = 0

  while (i < tokens.length) {
    const token = tokens[i]!
    i++
    if (ENV_ASSIGNMENT.test(token.value)) continue
    names.push(token.value)
    if (hasQuotedInterpreterArgument(token.value, tokens.slice(i))) {
      program = token.value
      hasOpaquePayload = true
      break
    }
    if (!WRAPPER_PROGRAMS.has(token.value)) {
      program = token.value
      break
    }
    // Skip the wrapper's own flags / numeric args (e.g. `timeout 5`).
    while (
      i < tokens.length
      && (tokens[i]!.value.startsWith('-')
        || /^\d/.test(tokens[i]!.value)
        || ENV_ASSIGNMENT.test(tokens[i]!.value))
    ) i++
  }

  const rest = tokens.slice(i)
  const runner = program && !hasOpaquePayload
    ? parseRunnerInvocation(program, rest)
    : null
  if (runner) names.push(...runner.parts)
  else if (program && SUBCOMMAND_PROGRAMS.has(program)) {
    const subIndex = subcommandIndex(program, rest)
    const sub = subIndex === -1 ? undefined : rest[subIndex]
    if (sub && !hasOpaquePayload) {
      names.push(sub.value)
      const nested = NESTED_SUBCOMMAND_PROGRAMS.get(program)
      if (nested?.has(sub.value)) {
        const nestedSub = rest
          .slice(subIndex + 1)
          .find(
            (token) =>
              !token.value.startsWith('-') && !ENV_ASSIGNMENT.test(token.value),
          )
        if (nestedSub) names.push(nestedSub.value)
      }
    }
  }

  const helpOnly = program !== null
    && rest.length > 0
    && rest.every((token) => VERSION_OR_HELP.test(token.value))

  const pattern = names.join(' ')
  const readOnly = program !== null
    && DEFAULT_SAFE_SHELL_PATTERNS.has(pattern)
    && hasReadOnlyArguments(
      program,
      rest.map((token) => token.value),
    )
  const scopedParts = prettierCheckPattern(tokens)
  return {
    pattern: scopedParts?.join(' ') ?? pattern,
    parts: names,
    builtInSafe: helpOnly || readOnly,
    scopedParts,
  }
}

function hasQuotedInterpreterArgument(
  program: string,
  args: ShellToken[],
): boolean {
  if (program === 'bun' && parseRunnerInvocation(program, args)) return false
  if (INTERPRETER_PROGRAMS.has(program)) {
    return args.some((token) => token.quoted)
  }

  return args.some((token, index) => {
    if (!isInterpreterPayloadFlag(program, token.value)) return false
    return token.value.includes('=')
      ? token.quoted
      : args[index + 1]?.quoted === true
  })
}
