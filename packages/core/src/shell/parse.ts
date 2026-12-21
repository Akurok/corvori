export interface ChainSegment {
  text: string
  start: number
  hasSubstitution: boolean
  hasRiskyRedirect: boolean
  hasRedirection: boolean
  redirectTargets?: string[]
  andThen?: true
  separator: 'list' | 'operator' | 'end'
}

export interface ShellToken {
  value: string
  quoted: boolean
  raw: string
}

/** Keeps a loop's `do` keyword from hiding an inline body command. */
export function expandShellControlSegment(text: string): string[] {
  const match = /^do\s+([\s\S]+)$/.exec(text)
  return match ? ['do', match[1]!] : [text]
}

/** Split a command into chain segments, tracking unsafe constructs. */
export function splitShellChain(command: string): ChainSegment[] {
  const segments: ChainSegment[] = []
  let text = ''
  let hasSubstitution = false
  let hasRiskyRedirect = false
  let hasRedirection = false
  let redirectTargets: string[] | undefined
  let segmentStart = 0

  const flush = (separator: ChainSegment['separator'], andThen = false) => {
    const trimmed = text.trim()
    if (trimmed || hasSubstitution || hasRedirection) {
      segments.push({
        text: trimmed,
        start: segmentStart + text.length - text.trimStart().length,
        hasSubstitution,
        hasRiskyRedirect,
        hasRedirection,
        ...(redirectTargets && { redirectTargets }),
        ...(andThen && { andThen: true }),
        separator,
      })
    }
    text = ''
    hasSubstitution = false
    hasRiskyRedirect = false
    hasRedirection = false
    redirectTargets = undefined
  }

  let i = 0
  while (i < command.length) {
    const ch = command[i]!
    const next = command[i + 1]

    if (ch === "'") {
      const end = command.indexOf("'", i + 1)
      text += command.slice(i, end === -1 ? undefined : end + 1)
      i = end === -1 ? command.length : end + 1
    } else if (ch === '\\') {
      text += command.slice(i, i + 2)
      i += 2
    } else if (ch === '"') {
      const scanned = scanDoubleQuoted(command, i)
      text += scanned.text
      hasSubstitution ||= scanned.hasSubstitution
      i = scanned.next
    } else if (ch === '#' && atWordBoundary(text)) {
      const end = command.indexOf('\n', i + 1)
      i = end === -1 ? command.length : end
    } else if (startsSubstitution(ch, next)) {
      hasSubstitution = true
      text += ch
      i++
    } else if (ch === '<' && next === '<') {
      hasRedirection = true
      const heredoc = consumeHeredoc(command, i)
      if (heredoc.consumed) {
        i = heredoc.next
        flush('list')
        segmentStart = i
      } else {
        text += command.slice(i, heredoc.next)
        i = heredoc.next
      }
    } else if (ch === '\n' || ch === ';') {
      flush('list')
      i++
      segmentStart = i
    } else if (ch === '|') {
      flush('operator')
      i += next === '|' ? 2 : 1
      segmentStart = i
    } else if (ch === '>' || (ch === '&' && next === '>')) {
      hasRedirection = true
      if (ch === '>') text = text.replace(/(^|\s)\d+$/, '$1')
      const { target, risky, next: end } = consumeRedirect(command,
        ch === '>' ? i : i + 1)
      hasRiskyRedirect ||= risky
      if (target) (redirectTargets ??= []).push(target)
      i = end
    } else if (ch === '&') {
      flush('operator', next === '&')
      i += next === '&' ? 2 : 1
      segmentStart = i
    } else if (ch === '<') {
      const { target } = consumeRedirect(command, i)
      if (target) (redirectTargets ??= []).push(target)
      text += ch
      i++
    } else {
      text += ch
      i++
    }
  }
  flush('end')

  return segments
}

function atWordBoundary(text: string) {
  if (!text) return true
  if (!/\s$/.test(text)) return false
  let escapeCount = 0
  while (text[text.length - 2 - escapeCount] === '\\') escapeCount++
  return escapeCount % 2 === 0
}

function scanDoubleQuoted(command: string, start: number) {
  let hasSubstitution = false
  let i = start + 1
  while (i < command.length && command[i] !== '"') {
    if (command[i] === '\\') i += 2
    else {
      if (command[i] === '`' || (command[i] === '$' && command[i + 1] === '(')) {
        hasSubstitution = true
      }
      i++
    }
  }
  const next = Math.min(i + 1, command.length)
  return { text: command.slice(start, next), hasSubstitution, next }
}

function consumeRedirect(command: string, i: number) {
  let j = i + 1
  if (command[j] === '>') j++

  if (command[j] === '&') {
    j++
    let digits = ''
    while (/\d/.test(command[j] ?? '')) digits += command[j++]
    if (digits) return { next: j, risky: false }
  }

  while (command[j] === ' ' || command[j] === '\t') j++
  const start = j
  while (j < command.length && !/[\s|&;<>]/.test(command[j]!)) {
    if (command[j] === '"') j = scanDoubleQuoted(command, j).next
    else if (command[j] === "'") {
      const end = command.indexOf("'", j + 1)
      j = end < 0 ? command.length : end + 1
    } else j += command[j] === '\\' ? 2 : 1
  }
  const target = command.slice(start, j)

  return { next: j, risky: target !== '/dev/null', target }
}

function consumeHeredoc(command: string, i: number) {
  let j = i + 2
  const stripLeadingTabs = command[j] === '-'
  if (stripLeadingTabs) j++

  while (command[j] === ' ' || command[j] === '\t') j++

  let delimiter = ''
  if (command[j] === "'" || command[j] === '"') {
    const quote = command[j]
    const end = command.indexOf(quote, j + 1)
    delimiter = command.slice(j + 1, end === -1 ? undefined : end)
    j = end === -1 ? command.length : end + 1
  } else {
    while (j < command.length && !/[\s|&;<>]/.test(command[j]!)) {
      if (command[j] === '\\' && j + 1 < command.length) {
        delimiter += command[j + 1]
        j += 2
      } else {
        delimiter += command[j]
        j++
      }
    }
  }

  if (!delimiter) return { next: j, consumed: false }

  const bodyStart = command.indexOf('\n', j)
  if (bodyStart === -1) return { next: command.length, consumed: true }

  const terminator = new RegExp(
    `^${stripLeadingTabs ? '\\t*' : ''}${escapeRegExp(delimiter)}$`,
  )

  let pos = bodyStart + 1
  while (pos <= command.length) {
    const lineEnd = command.indexOf('\n', pos)
    const end = lineEnd === -1 ? command.length : lineEnd
    if (terminator.test(command.slice(pos, end))) {
      return { next: Math.min(end + 1, command.length), consumed: true }
    }
    if (lineEnd === -1) break
    pos = lineEnd + 1
  }

  return { next: command.length, consumed: true }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Split a segment into words while retaining quote provenance. */
export function tokenizeShell(text: string): ShellToken[] {
  const tokens: ShellToken[] = []
  let current: string | null = null
  let quoted = false
  let start = 0
  let i = 0
  const append = (chunk: string) => (current = (current ?? '') + chunk)
  const flush = () => {
    if (current !== null) {
      tokens.push({ value: current, quoted, raw: text.slice(start, i) })
    }
    current = null
    quoted = false
  }

  while (i < text.length) {
    if (current === null) start = i
    const ch = text[i]!
    if (ch === "'") {
      const end = text.indexOf("'", i + 1)
      quoted = true
      append(text.slice(i + 1, end === -1 ? undefined : end))
      i = end === -1 ? text.length : end + 1
    } else if (ch === '"') {
      let j = i + 1
      let chunk = ''
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < text.length) {
          chunk += text[j + 1]!
          j += 2
        } else chunk += text[j++]!
      }
      quoted = true
      append(chunk)
      i = j + 1
    } else if (ch === '\\') {
      append(text[i + 1] ?? '')
      i += 2
    } else if (/\s/.test(ch)) {
      flush()
      i++
    } else {
      append(ch)
      i++
    }
  }
  flush()

  return tokens
}

/** Recognizes command substitution, process substitution, and subshell syntax. */
function startsSubstitution(character: string, next: string | undefined) {
  if (character === '`') return true
  if (character === '$' && next === '(') return true
  if ((character === '<' || character === '>') && next === '(') return true
  return character === '(' || character === ')'
}
