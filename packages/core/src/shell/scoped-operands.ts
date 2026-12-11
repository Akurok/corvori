import { isScopedPath } from '../workspace/scoped-path'
import { pathValuesFromTokens } from './inspection/shellPathAnalysis'
import { shellBasename } from './name'
import { splitShellChain, tokenizeShell } from './parse'

type Operand = { start: number; end: number; path: string }

const guidance =
  'Use a scoped cwd or a root environment variable for paths in this shell command.'
const posix = /^(?:sh|bash|dash|zsh|ksh)(?:\.exe)?$/i
const powershell = /^(?:pwsh|powershell)(?:\.exe)?$/i
const control =
  /^(?:if|then|elif|else|fi|while|until|for|do|done|case|esac|function|eval|trap|Invoke-Expression|iex)$/i

/** Locate complete, static operands without interpreting shell code as paths. */
export function scopedShellOperands(
  command: string,
  shell?: string,
): Operand[] {
  if (!/(?:session|workspace|agent):\/\//.test(command)) return []
  const dialect = shell ? shellBasename(shell) : 'sh'
  const segments = splitShellChain(command)
  const operands: Operand[] = []
  for (const segment of segments) {
    const { start } = segment
    const tokens = tokenizeShell(segment.text)
    if (segment.redirectTargets?.some(hasScopedRedirect)) {
      throw new Error(guidance)
    }
    if (!tokens.some(({ value }) => isScopedPath(value))) continue
    const contiguous =
      command.slice(start, start + segment.text.length) === segment.text
    const simple = contiguous && !segment.hasSubstitution
      && !segment.hasRedirection
    const native = posix.test(dialect)
      || (powershell.test(dialect) && segments.length === 1)
    if (!simple || !native || control.test(tokens[0]?.value ?? '')) {
      throw new Error(guidance)
    }
    const powerShell = powershell.test(dialect)
    const selected = powerShell
      ? powerShellPaths(tokens)
      : classifiedPaths(tokens)
    operands.push(
      ...literalOperands(tokens, selected, start, segment.text, powerShell),
    )
  }
  return operands
}

function hasScopedRedirect(target: string) {
  const [word] = tokenizeShell(target)
  return !!word && isScopedPath(word.value)
}

function classifiedPaths(tokens: ReturnType<typeof tokenizeShell>) {
  const marks = new Map<number, string>()
  const marked = tokens.map((token, index) => {
    if (!isScopedPath(token.value)) return token
    let value = `./.corvori-path-argument/${index}`
    while (tokens.some((token) => token.value === value)) value += '_'
    marks.set(index, value)
    return { ...token, value }
  })
  const { values, complete } = pathValuesFromTokens(marked)
  const selected = new Set(
    [...marks].filter(([, value]) => values.includes(value)).map(([index]) =>
      index
    ),
  )
  const fileMutation = /^(?:cp|mv|mkdir|rmdir|rm|touch|install)$/.test(
    tokens[0]?.value ?? '',
  )
  if (!complete && selected.size && !fileMutation) throw new Error(guidance)
  return selected
}

function powerShellPaths(tokens: ReturnType<typeof tokenizeShell>) {
  const supported =
    /^(?:cat|ls|Get-Content|Get-Item|Get-ChildItem|Test-Path|Resolve-Path)$/i
      .test(tokens[0]?.value ?? '')
  if (!supported) throw new Error(guidance)
  const selected = new Set<number>()
  for (const [index, token] of tokens.entries()) {
    if (!isScopedPath(token.value)) continue
    const previous = tokens[index - 1]?.value
    if (index !== 1 && !/^-(?:Literal)?Path$/i.test(previous ?? '')) {
      throw new Error(guidance)
    }
    selected.add(index)
  }
  return selected
}

function literalOperands(
  tokens: ReturnType<typeof tokenizeShell>,
  selected: Set<number>,
  base: number,
  text: string,
  powerShell: boolean,
) {
  const operands: Operand[] = []
  let cursor = 0
  for (const [index, token] of tokens.entries()) {
    const start = text.indexOf(token.raw, cursor)
    cursor = start + token.raw.length
    if (!selected.has(index)) continue
    if (!index || !literal(token.raw, token.value, powerShell)) {
      throw new Error(guidance)
    }
    operands.push({
      start: base + start,
      end: base + cursor,
      path: token.value,
    })
  }
  return operands
}

function literal(raw: string, value: string, powerShell: boolean) {
  if (raw === `'${value}'` && !value.includes("'")) return true
  if (raw === `"${value}"`) return !/["$`\\]/.test(value)
  return raw === value && !/[\s$`\\'"*?[\]{}<>()#]/.test(value)
    && (!powerShell || !value.includes('@'))
}
