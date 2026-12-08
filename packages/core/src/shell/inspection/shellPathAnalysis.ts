import {
  type ChainSegment,
  expandShellControlSegment,
  type ShellToken,
  splitShellChain,
  tokenizeShell,
} from '../parse'
import { bunTestPathValues } from './bunPathArgs'
import { gitInspectionArgs } from './gitInspectionArgs'
import { gitSubcommandIndex, hasGitRefOperands } from './gitReadOnly'
import { grepPathValues } from './grepPathArgs'
import { jqQueryPaths } from './jqPathArgs'
import { listingPathValues } from './listingPathArgs'
import { isReadOnlySedScript } from './readOnlyArgs'
import {
  type RunnerInvocation,
  parseRunnerInvocation,
} from './runnerInvocation'
import {
  DEFAULT_SAFE_SHELL_PATTERNS,
  ENV_ASSIGNMENT,
  INTERPRETER_PROGRAMS,
  WRAPPER_PROGRAMS,
  isInterpreterPayloadFlag,
} from './shellConfig'
import { isShellLoopSegment, shellFileLoopPaths } from './shellFileLoop'
import { readOnlyShellQuery } from './shellQueries'
import {
  hasStaticSessionDirBinding,
  markSessionDirOperands,
} from './shellSessionDir'

export interface ShellPathAnalysis {
  /** Explicit path operands found in the command. */
  candidates: string[]
  /** Whether every segment's explicit path operands were classified. */
  complete: boolean
  /** Expand loop globs as filename patterns in a fixed directory. */
  fileLoop?: true
  /** Literal operands rooted in the sidecar's session directory. */
  sessionPaths?: string[]
}

/** Pattern arguments that are data rather than paths. */
// prettier-ignore
const PATTERN_ARG_FLAGS = new Set([
  ...['-path', '-ipath', '-wholename', '-iwholename', '-name', '-iname'],
  ...['-regex', '-iregex', '-lname', '-ilname'],
  ...['-e', '--regexp', '-g', '--glob', '--iglob'],
  ...['--exclude', '--exclude-dir', '--include', '--include-dir'],
])

const MAX_PATH_CANDIDATES = 32
const DEFAULT_SAFE_PROGRAMS = new Set(
  [...DEFAULT_SAFE_SHELL_PATTERNS].map((pattern) => pattern.split(' ')[0]!),
)

/** Safe programs whose arguments are data rather than filesystem operands. */
// prettier-ignore
const NO_PATH_PROGRAMS = new Set([
  ...['echo', 'printf', 'true', 'false', 'sleep', 'seq', 'expr', 'pwd', 'for', 'do', 'done'],
  ...['which', 'whereis', 'type', 'tr', 'column'],
  ...['date', 'cal', 'uptime', 'whoami', 'id', 'groups', 'hostname'],
  ...['uname', 'arch', 'nproc', 'free', 'ps'],
])

const GREP_PROGRAMS = new Set(['grep', 'egrep', 'fgrep', 'rg'])
interface SegmentPathAnalysis {
  values: string[]
  complete: boolean
}

interface Invocation {
  program: string
  args: ShellToken[]
  values: string[]
}

/** Analyze the explicit path operands of a shell command. */
export function analyzeShellPathCandidates(command: string): ShellPathAnalysis {
  const segments = splitShellChain(command)
  const loop = shellFileLoopPaths(segments)
  if (loop) {
    const candidates: string[] = []
    for (const path of loop) addPathCandidate(candidates, path)
    return {
      ...limitPathCandidates(candidates, true),
      ...(candidates.some((path) => path.includes('*')) && { fileLoop: true }),
    }
  }

  return analyzeSegmentPaths(command, segments)
}

function analyzeSegmentPaths(
  command: string,
  segments: ChainSegment[],
): ShellPathAnalysis {
  const candidates: string[] = []
  const sessionPaths: string[] = []
  const canBind =
    command.includes('SESSION_DIR') &&
    !command.includes('\0') &&
    hasStaticSessionDirBinding(segments)
  const operands = canBind ? new Map<string, string>() : undefined
  let complete = true

  for (const segment of segments) {
    if (segment.hasSubstitution) {
      complete = false
      continue
    }
    if (!segment.text) continue
    if (isShellLoopSegment(segment.text)) complete = false

    for (const text of expandShellControlSegment(segment.text)) {
      const analysis = pathValuesFromSegment(text, operands)
      complete &&= analysis.complete
      for (const value of analysis.values) {
        const suffix = operands?.get(value)
        if (suffix === undefined) addPathCandidate(candidates, value)
        else if (!sessionPaths.includes(suffix)) sessionPaths.push(suffix)
      }
    }
  }

  const withinLimit =
    candidates.length + sessionPaths.length <= MAX_PATH_CANDIDATES
  const result = limitPathCandidates(candidates, complete && withinLimit)
  const scopedCandidates = sessionPaths.slice(
    0,
    MAX_PATH_CANDIDATES - result.candidates.length,
  )

  return scopedCandidates.length
    ? { ...result, sessionPaths: scopedCandidates }
    : result
}

function limitPathCandidates(candidates: string[], complete: boolean) {
  return {
    candidates: candidates.slice(0, MAX_PATH_CANDIDATES),
    complete: complete && candidates.length <= MAX_PATH_CANDIDATES,
  }
}

export function extractPathCandidates(command: string): string[] {
  const { candidates, sessionPaths = [] } = analyzeShellPathCandidates(command)
  return [...candidates, ...sessionPaths]
}

function pathValuesFromSegment(
  text: string,
  sessionOperands?: Map<string, string>,
): SegmentPathAnalysis {
  let tokens = tokenizeShell(text)
  if (sessionOperands) tokens = markSessionDirOperands(tokens, sessionOperands)
  return pathValuesFromTokens(tokens)
}

export function pathValuesFromTokens(
  tokens: ShellToken[],
): SegmentPathAnalysis {
  const query = readOnlyShellQuery(tokens)
  if (query) return { values: query.paths, complete: true }

  const invocation = invocationFromTokens(tokens)
  if (!invocation) return { values: [], complete: false }
  return pathValuesFromInvocation(invocation)
}

function pathValuesFromInvocation(
  invocation: Invocation,
  depth = 0,
): SegmentPathAnalysis {
  const { program, args, values } = invocation
  if (depth > 4) return { values, complete: false }
  const runner = parseRunnerInvocation(program, args)
  if (runner) return mergePathValues(values, runnerPathValues(runner, depth))
  if (
    INTERPRETER_PROGRAMS.has(program) ||
    hasInterpreterPayload(program, args)
  ) {
    return {
      values: [...values, ...interpreterPathValues(program, args)],
      complete: true,
    }
  }
  if (program === 'sed') return mergePathValues(values, sedPathValues(args))
  const words = args.map((token) => token.value)
  if (GREP_PROGRAMS.has(program)) {
    return mergePathValues(values, grepPathValues(program, words))
  }
  const listing = listingPathValues(program, words)
  if (listing) return mergePathValues(values, listing)
  if (program === 'jq') {
    const paths = jqQueryPaths(words)
    if (paths) return { values: [...values, ...paths], complete: true }
  }
  if (program === 'find') return mergePathValues(values, findPathValues(args))
  if (NO_PATH_PROGRAMS.has(program)) return { values, complete: true }
  if (program === 'git') {
    return mergePathValues(values, gitPathValues(args))
  }
  if (!DEFAULT_SAFE_PROGRAMS.has(program)) {
    return {
      values: [...values, ...genericPathValues(args)],
      complete: false,
    }
  }

  return { values: [...values, ...genericPathValues(args)], complete: true }
}

/** Inspect a trusted runner's explicit inputs without treating its task as a file. */
function runnerPathValues(
  runner: RunnerInvocation,
  depth: number,
): SegmentPathAnalysis {
  let analysis: SegmentPathAnalysis
  if (runner.kind === 'bun-test') {
    analysis = bunTestPathValues(runner.args.map((token) => token.value))
  } else if (runner.target) {
    analysis = executedPathValues(runner.target, runner.args, depth + 1)
  } else {
    analysis = { values: genericPathValues(runner.args), complete: true }
  }
  return {
    values: [...runner.values, ...analysis.values],
    complete: runner.complete && analysis.complete,
  }
}

function executedPathValues(
  target: ShellToken,
  args: ShellToken[],
  depth: number,
): SegmentPathAnalysis {
  const program = target.value
  const remoteScript = /^(?:https?:\/\/|file:|link:|workspace:)/.test(program)
  const executablePath =
    !program.startsWith('@') && /[\\/]|\.(?:[cm]?[jt]s|py)$/.test(program)
  const values = executablePath && !remoteScript ? [program] : []
  const known =
    DEFAULT_SAFE_PROGRAMS.has(program) ||
    INTERPRETER_PROGRAMS.has(program) ||
    parseRunnerInvocation(program, args)
  const analysis = known
    ? pathValuesFromInvocation({ program, args, values }, depth)
    : { values: [...values, ...genericPathValues(args)], complete: depth <= 4 }
  return { ...analysis, complete: analysis.complete && !remoteScript }
}

/** Distinguish Git queries from their explicit filesystem operands. */
function gitPathValues(args: ShellToken[]): SegmentPathAnalysis {
  const words = args.map((token) => token.value)
  const index = gitSubcommandIndex(words)
  const inspection = gitInspectionArgs(words[index], words.slice(index + 1))
  if (!inspection && !hasGitRefOperands(words)) {
    return { values: genericPathValues(args), complete: true }
  }

  const globals = args.slice(0, index)
  const directories = globals
    .filter((token) => token.value.startsWith('-C') && token.value.length > 2)
    .map((token) => token.value.slice(2))
  return {
    values: [
      ...genericPathValues(globals),
      ...directories,
      ...(inspection?.values ?? []),
    ],
    complete: inspection?.complete ?? true,
  }
}

/** Locate the effective program through simple wrapper and env prefixes. */
function invocationFromTokens(tokens: ShellToken[]): Invocation | null {
  const values: string[] = []
  let i = 0

  while (i < tokens.length) {
    const token = tokens[i++]!
    const envPath = envAssignmentValue(token.value)
    if (envPath !== null) {
      values.push(envPath)
      continue
    }

    if (INTERPRETER_PROGRAMS.has(token.value)) {
      return { program: token.value, args: tokens.slice(i), values }
    }
    if (!WRAPPER_PROGRAMS.has(token.value)) {
      return { program: token.value, args: tokens.slice(i), values }
    }

    while (i < tokens.length) {
      const prefix = tokens[i]!.value
      const prefixEnv = envAssignmentValue(prefix)
      if (prefixEnv !== null) {
        values.push(prefixEnv)
        i++
      } else if (/^\d/.test(prefix)) {
        i++
      } else if (prefix.startsWith('-')) {
        return null
      } else break
    }
  }

  return null
}

function mergePathValues(
  prefix: string[],
  analysis: SegmentPathAnalysis,
): SegmentPathAnalysis {
  return {
    values: [...prefix, ...analysis.values],
    complete: analysis.complete,
  }
}

function envAssignmentValue(token: string): string | null {
  if (!ENV_ASSIGNMENT.test(token)) return null
  return token.slice(token.indexOf('=') + 1)
}

function interpreterPathValues(program: string, args: ShellToken[]): string[] {
  const values: string[] = []

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (isInterpreterPayloadFlag(program, token.value)) {
      if (!token.value.includes('=')) i++
      continue
    }
    if (
      (program === 'python' || program === 'python3') &&
      token.value === '-m'
    ) {
      i++
      continue
    }
    if (!token.value.startsWith('-')) values.push(token.value)
  }

  return values
}

function hasInterpreterPayload(program: string, args: ShellToken[]): boolean {
  return args.some((token) => isInterpreterPayloadFlag(program, token.value))
}

function sedPathValues(args: ShellToken[]): SegmentPathAnalysis {
  const values: string[] = []
  const scripts: string[] = []
  let hasScriptSource = false
  let complete = true

  for (let i = 0; i < args.length; i++) {
    const value = args[i]!.value
    if (value === '--') {
      if (!hasScriptSource && i + 1 < args.length) {
        scripts.push(args[++i]!.value)
      }
      values.push(...args.slice(i + 1).map((token) => token.value))
      break
    }
    if (value === '-e' || value === '--expression') {
      if (i + 1 >= args.length) return { values, complete: false }
      scripts.push(args[++i]!.value)
      hasScriptSource = true
      continue
    }
    if (value.startsWith('--expression=')) {
      scripts.push(value.slice('--expression='.length))
      hasScriptSource = true
      continue
    }
    if (value === '-f' || value === '--file') {
      if (i + 1 >= args.length) return { values, complete: false }
      values.push(args[++i]!.value)
      hasScriptSource = true
      complete = false
      continue
    }
    if (value.startsWith('--file=')) {
      values.push(value.slice('--file='.length))
      hasScriptSource = true
      complete = false
      continue
    }
    if (value.startsWith('-') && value.length > 1) {
      const attached = sedAttachedExpression(value)
      if (attached !== null) {
        scripts.push(attached)
        hasScriptSource = true
      }
      continue
    }
    if (!hasScriptSource) {
      scripts.push(value)
      hasScriptSource = true
    } else values.push(value)
  }

  if (scripts.some((script) => !isReadOnlySedScript(script))) complete = false
  return { values, complete }
}

function sedAttachedExpression(value: string): string | null {
  for (let i = 1; i < value.length; i++) {
    if (value[i] === 'e') return value.slice(i + 1) || null
    if (!'nrEszu'.includes(value[i]!)) return null
  }
  return null
}

function findPathValues(args: ShellToken[]): SegmentPathAnalysis {
  const values: string[] = []
  const complete = !args.some((token) =>
    /^(-delete|-exec(dir)?|-ok(dir)?|-fprint0?|-fprintf|-fls)$/.test(
      token.value,
    ),
  )

  for (const token of args) {
    const value = token.value
    if (value === '-H' || value === '-L' || value === '-P') continue
    if (value.startsWith('-') || value === '!' || value === '(') break
    values.push(value)
  }

  return { values, complete }
}

function genericPathValues(args: ShellToken[]): string[] {
  const values: string[] = []
  let skipNext = false
  let optionsEnded = false

  for (const token of args) {
    const value = token.value
    if (skipNext) {
      skipNext = false
      continue
    }
    if (value === '--') {
      optionsEnded = true
      continue
    }
    if (optionsEnded) {
      values.push(value)
      continue
    }
    if (PATTERN_ARG_FLAGS.has(value)) {
      skipNext = true
      continue
    }
    const equal = value.indexOf('=')
    if (value.startsWith('--') && equal !== -1) {
      if (!PATTERN_ARG_FLAGS.has(value.slice(0, equal))) {
        values.push(value.slice(equal + 1))
      }
    } else {
      const envPath = envAssignmentValue(value)
      if (envPath !== null) values.push(envPath)
      else if (!value.startsWith('-')) values.push(value)
    }
  }

  return values
}

function addPathCandidate(candidates: string[], value: string) {
  if (!value || value === '-' || candidates.includes(value)) return
  if (/^[<>]+$/.test(value)) return
  candidates.push(value)
}
