import { pathValuesFromTokens } from './inspection/shellPathAnalysis'
import { type ChainSegment, type ShellToken, splitShellChain, tokenizeShell } from './parse'

const inspection = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'sed',
  'grep',
  'rg',
  'jq',
  'cut',
  'strings',
  'od',
  'xxd',
  'bat',
])
const modification = new Set([
  'rm',
  'mkdir',
  'rmdir',
  'unlink',
  'mv',
  'cp',
  'tee',
  'touch',
  'chmod',
  'chown',
  'truncate',
  'install',
])
const powershell = new Set([
  'get-content',
  'set-content',
  'add-content',
  'clear-content',
  'remove-item',
  'move-item',
  'copy-item',
])

type FileStep = {
  targets: string[]
  cd?: string | null
  mayContinueOnFailure?: boolean
}

/** Quoted tildes and single-quoted variables are literal relative paths. */
function pathWord({ value, raw }: ShellToken) {
  const literalHome = value.startsWith('~') && !raw.startsWith('~')
  const literalVariable = value.startsWith('$') && /^(?:'|\\)/.test(raw)
  return literalHome || literalVariable ? './' + value : value
}

function operands(program: string, invocation: ShellToken[]): string[] {
  if (inspection.has(program)) {
    const tokens = invocation.map(token => ({ ...token, value: pathWord(token) }))
    return pathValuesFromTokens(tokens).values
  }
  if (modification.has(program) || powershell.has(program) || program === 'type') {
    return invocation.slice(1).map(pathWord).filter(path => path && !path.startsWith('-'))
  }
  return []
}

function directoryChange(segment: ChainSegment, invocation: ShellToken[]) {
  const args = invocation.slice(invocation[1]?.value === '--' ? 2 : 1)
  if (segment.hasSubstitution || args.length !== 1) return null
  if (!segment.andThen && segment.separator !== 'list') return null
  const path = pathWord(args[0]!)
  return path.startsWith('-') ? null : path
}

/** Preserve command order so the sidecar can resolve relative paths after cd. */
export function directShellFileTargets(command: string): FileStep[] {
  const steps: FileStep[] = []
  for (const segment of splitShellChain(command)) {
    const tokens = tokenizeShell(segment.text)
    let index = 0
    while (/^(?:env|command|[A-Za-z_][\w]*=.*)$/.test(tokens[index]?.value ?? '')) {
      index++
    }
    const invocation = tokens.slice(index)
    const program = invocation[0]?.value.split(/[\\/]/).at(-1)?.toLowerCase()
    const targets = program ? operands(program, invocation) : []
    for (const target of segment.redirectTargets ?? []) {
      const [word] = tokenizeShell(target)
      if (word) targets.push(pathWord(word))
    }
    if (targets.length) steps.push({ targets })
    if (program === 'cd' || program === 'chdir') {
      steps.push({
        targets: [],
        cd: directoryChange(segment, invocation),
        mayContinueOnFailure: segment.separator === 'list',
      })
    }
  }
  return steps
}
