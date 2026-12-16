import { shellBasename } from './name'

const NON_LITERAL_DIRECT_CHARACTER_PATTERN = /[^a-zA-Z0-9_.,@%+=:/ \t-]/
const HORIZONTAL_SPACE_PATTERN = /[ \t]+/
const TRAILING_HORIZONTAL_SPACE_PATTERN = /[ \t]+$/
const LEADING_HORIZONTAL_SPACE_PATTERN = /^[ \t]+/

const CMD_METACHARACTER_PATTERN = /[&|<>()]/
const ASSIGNMENT_WORD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/

const SHELL_TOKEN_PATTERN =
  /[ \t]*(?:(\|\||&&|\|)|(?:(2>&1)|'([^'\p{Cc}\u2018-\u201b]*)'|"([^"$`%!^\p{Cc}\u201c-\u201f]*)"|([a-zA-Z0-9_.,@+=:/\\-]+))(?=[ \t|&]|$))/uy

const POSIX_SHELLS = ['sh', 'bash', 'zsh']
const EXTRA_UNIX_SHELLS = ['dash', 'ksh', 'fish']
const FISH_KEYWORDS = new Set([
  'and',
  'or',
  'not',
  'begin',
  'switch',
  'command',
  'builtin',
  'exec',
])
const FISH_QUOTED_ESCAPE_PATTERN = /[\\]/
const PREFIX_SHELLS = [...POSIX_SHELLS, 'cmd', 'pwsh', 'powershell']

const SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'case',
  'esac',
  'for',
  'foreach',
  'while',
  'until',
  'do',
  'done',
  'select',
  'function',
  'time',
  'coproc',
  'repeat',
  'nocorrect',
  'noglob',
  'end',
])

// Separate shell invocations cannot carry changes to shell state forward.
const STATEFUL_COMMANDS = new Set([
  '.',
  'alias',
  'autoload',
  'bg',
  'bind',
  'break',
  'builtin',
  'cd',
  'chdir',
  'command',
  'continue',
  'declare',
  'dirs',
  'disable',
  'disown',
  'emulate',
  'enable',
  'eval',
  'exec',
  'exit',
  'export',
  'fc',
  'fg',
  'getopts',
  'hash',
  'history',
  'jobs',
  'let',
  'limit',
  'local',
  'logout',
  'mapfile',
  'popd',
  'pushd',
  'read',
  'readarray',
  'readonly',
  'rehash',
  'return',
  'set',
  'setopt',
  'shift',
  'shopt',
  'source',
  'suspend',
  'trap',
  'typeset',
  'ulimit',
  'umask',
  'unalias',
  'unfunction',
  'unhash',
  'unlimit',
  'unset',
  'unsetopt',
  'wait',
  'zmodload',
])

type Operator = '|' | '&&' | '||'

type LiteralStage = {
  command: string
  words: string[]
  redirectStderr: boolean
}

type LiteralCommands = {
  stages: LiteralStage[]
  operator?: Operator | 'mixed'
}

/** Restrict privileged invocations to literal words, without shell expansion or control operators. */
export function directShellWords(command: string): string[] | undefined {
  if (!command || NON_LITERAL_DIRECT_CHARACTER_PATTERN.test(command)) return
  const words = command.trim().split(HORIZONTAL_SPACE_PATTERN)
  return words[0] ? words : undefined
}

export function isLiteralShellCommand(command: string, shell: string) {
  return !!literalCommands(command, shellBasename(shell), false)
}

/** Authorize a host launch only when every literal command has an explicit grant. */
export function hasShellPrefixGrant(
  command: string,
  grants: string[] = [],
  shell?: string,
  qualified = false,
) {
  return Boolean(coveringShellPrefixes(command, grants, shell, qualified))
}

/** Returns the literal prefixes used to cover a complete command. */
export function coveringShellPrefixes(
  command: string,
  grants: string[],
  shell?: string,
  qualified = false,
) {
  if (!grants.length) return

  const name = shell && shellBasename(shell)
  if (
    name && !PREFIX_SHELLS.includes(name)
    && !(qualified && EXTRA_UNIX_SHELLS.includes(name))
  ) return

  const stages = literalCommands(command, name, true,
    !!name && EXTRA_UNIX_SHELLS.includes(name))?.stages
  const prefixes = literalPrefixes(grants, name)

  if (!stages) return
  const covering = new Set<string>()
  for (const { words } of stages) {
    const matches = prefixes.filter(({ words: prefix }) => matchesPrefix(words, prefix))
    if (!matches.length) return
    for (const { grant } of matches) covering.add(grant)
  }
  return covering
}

export function supportsMixedPipelineShell(shell: string, platform: string) {
  const name = shellBasename(shell)
  if (platform === 'win32') return name === 'cmd'

  return (platform === 'darwin' || platform === 'linux')
    && POSIX_SHELLS.includes(name)
}

/** Classify literal stages by their own saved prefix. */
export function mixedShellStages(
  command: string,
  grants: string[] = [],
  shell?: string,
) {
  if (!grants.length || !shell) return
  const plan = literalShellStages(command, grants, shell)
  if (!plan?.matchingPrefixes.length || plan.stages.every(stage => stage.host)) return
  return plan
}

/** Classify stages even when they all need sandboxing. */
export function literalShellStages(
  command: string,
  grants: string[],
  shell: string,
) {
  const name = shellBasename(shell)
  if (
    name !== 'cmd' && !POSIX_SHELLS.includes(name)
    && !EXTRA_UNIX_SHELLS.includes(name)
  ) return

  const parsed = literalCommands(command, name, true, true)
  const operator = parsed?.operator
  if (!parsed || (operator !== '|' && operator !== '&&')) return
  if (operator === '&&' && !supportsSplitSequence(name, parsed.stages)) return

  const prefixes = literalPrefixes(grants, name)
  const matchingPrefixes = new Set<string>()
  const stages = parsed.stages.map((stage) => {
    const match = prefixes.find(({ words }) => matchesPrefix(stage.words, words))
    if (match) matchingPrefixes.add(match.grant)

    return { ...stage, host: !!match }
  })

  return { operator, stages, matchingPrefixes: [...matchingPrefixes] }
}

function supportsSplitSequence(shell: string, stages: LiteralStage[]) {
  return POSIX_SHELLS.includes(shell)
    && stages.every(({ words }) => !STATEFUL_COMMANDS.has(words[0]!))
}

/** Conservative prefilter before invoking the engine parser on agent input. */
export function literalPowerShellCandidate(command: string, grant = false) {
  const parsed = literalCommands(command, 'pwsh', !grant, true)
  return parsed && (parsed.operator === undefined || parsed.operator === '|')
    && parsed.stages.every(stage =>
      !['using', 'param', 'begin', 'process', 'end', 'clean', 'dynamicparam']
        .includes(stage.words[0]!.toLowerCase())
    )
}

function literalPrefixes(grants: string[], shell: string | undefined) {
  return grants.flatMap((grant) => {
    const words = literalCommands(grant, shell, false)?.stages[0]?.words
    return words ? [{ grant, words }] : []
  })
}

function matchesPrefix(words: string[], prefix: string[]) {
  return prefix.every((word, index) => words[index] === word)
}

/** Match a conservative common shell grammar without evaluating the command. */
function literalCommands(
  source: string,
  shell: string | undefined,
  operators: boolean,
  splitting = false,
): LiteralCommands | undefined {
  const singleQuotes = !!shell && shell !== 'cmd'
  const windowsQuotes = shell === 'cmd' || shell === 'pwsh'
    || shell === 'powershell'

  const token = new RegExp(SHELL_TOKEN_PATTERN)
  const text = source.replace(TRAILING_HORIZONTAL_SPACE_PATTERN, '')
  const stages: LiteralStage[] = []
  let start = 0
  let words: string[] = []
  let redirected = false
  let operator: LiteralCommands['operator']

  function finishStage(end: number) {
    const command = source.slice(start, end).replace(
      LEADING_HORIZONTAL_SPACE_PATTERN,
      '',
    )
    stages.push({ command, words, redirectStderr: redirected })
    words = []
    redirected = false
  }

  while (token.lastIndex < text.length) {
    const match = token.exec(text)
    if (!match) return

    const [, separator, redirect, single, double, plain] = match
    if (separator || redirect) {
      if (!operators || !words.length) return

      if (separator) {
        const next = separator as Operator
        operator = operator && operator !== next ? 'mixed' : next
        // Keep the stage's source bytes, including spaces before the operator.
        finishStage(token.lastIndex - separator.length)
        start = token.lastIndex
      } else {
        if (redirected) return
        redirected = true
      }
      continue
    }

    if (redirected || (single !== undefined && !singleQuotes)) return

    // cmd reparses pipeline stages. Keep quoted shell metacharacters sandboxed.
    if (shell === 'cmd' && double && CMD_METACHARACTER_PATTERN.test(double)) {
      return
    }

    if (shell === 'fish') {
      // Fish treats backslashes inside single quotes as escapes too.
      if (FISH_QUOTED_ESCAPE_PATTERN.test(single ?? double ?? '')) return
      if (!words.length && FISH_KEYWORDS.has(plain ?? '')) return
    }

    const unescaped = double ?? plain
    if (!windowsQuotes && unescaped?.includes('\\')) return
    if (double?.endsWith('\\') || plain?.startsWith('@')) return

    const word = (single ?? double ?? plain)!
    const startsCommand = !words.length
    if (startsCommand && (!word || ASSIGNMENT_WORD_PATTERN.test(word))) return
    if (splitting && startsCommand && SHELL_KEYWORDS.has(plain ?? '')) return
    if (splitting && shell === 'zsh' && plain?.startsWith('=')) return

    words.push(word)
  }

  if (!words.length) return

  finishStage(source.length)
  return { stages, operator }
}
