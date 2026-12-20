import type { ShellAnsiState, ShellToolOutput } from '../types/tools'
import { stripTerminalCodes } from './ansi'
import { describeShellDenial } from './retry'

export const SHELL_PAGE_CHARS = 24_000
export const SHELL_TERM_TAIL_CHARS = 48_000

const SANDBOX_NOTE =
  'This job ran in the sandbox (workspace-scoped filesystem, clean PATH/HOME, and possible network restrictions); exit errors may be caused by the command itself or by sandbox limits.'

/** Avoids cutting a UTF-16 surrogate pair at the page boundary. */
export function outputPrefixLength(text: string, limit: number): number {
  let end = Math.min(text.length, limit)
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return end
}

/** Strips terminal escapes while carrying their finite parser state between pages. */
export function plainOutputPage(
  text: string,
  initial: ShellAnsiState = 'text',
) {
  let state = initial
  let plain = ''
  for (const char of text) {
    if (state === 'osc') {
      if (char === '\x07') state = 'text'
      else if (char === '\x1b') state = 'oscEscape'
    } else if (state === 'oscEscape') {
      if (char === '\\' || char === '\x07') state = 'text'
      else if (char !== '\x1b') state = 'osc'
    } else if (state === 'csi') {
      if (char >= '@' && char <= '~') state = 'text'
    } else if (state === 'charset') {
      state = 'text'
    } else if (state === 'escape') {
      if (char === '[') state = 'csi'
      else if (char === ']') state = 'osc'
      else if (char >= ' ' && char <= '/') state = 'charset'
      else if (char !== '\x1b') state = 'text'
    } else if (char === '\x1b') {
      state = 'escape'
    } else {
      plain += char
    }
  }
  return { text: stripTerminalCodes(plain), state }
}

/** Formats a bounded result without including terminal scrollback. */
export function formatOutputPage(output: ShellToolOutput): string {
  const range = output.range
  const jobId = String(output.jobNumber ?? output.jobId)
  const failed = output.status === 'done'
    && output.exitCode !== null
    && output.exitCode !== 0
  const sandboxNote = output.sandboxed && (failed || output.retryCwd)
    && SANDBOX_NOTE
  const denials = output.sandboxDenials?.map(describeShellDenial).join(', ')
  const stage = output.retryStage
  const stageNote = stage
    ? `Sandboxed stage ${
      stage.index + 1
    } exited with code ${stage.exitCode}: ${stage.command.trimEnd()}. Additional access would apply to that stage.`
    : ''
  const retry = output.retryCwd
    && `Job ${jobId} ran in ${output.retryCwd}. ${stageNote ? stageNote + ' ' : ''}${
      denials ? 'The sandbox recorded ' + denials + '. ' : ''
    }If additional access is needed, request a one-time retry outside the sandbox with retry: { jobId: "${jobId}" }, the exact original cmd, this absolute cwd, and a desc explaining why. To run a different command instead, start a new shell call.`

  if (!range) {
    return [sandboxNote, output.text, retry].filter(Boolean).join('\n')
  }

  const status = output.status === 'background' ? 'running' : output.status
  const exit = output.exitCode === null ? '' : `; exit code ${output.exitCode}`

  const lines = [
    `Job ${jobId}: ${status}${exit}.`,
    `Output offsets ${range.startOffset}–${range.nextOffset}; next offset ${range.nextOffset}.`,
  ]
  if (sandboxNote) lines.push(sandboxNote)

  for (const gap of range.unavailable) {
    lines.push(`Output offsets ${gap.start}–${gap.end} are no longer retained.`)
  }
  if (range.skipped) {
    lines
      .push(
        `Earlier unread output offsets ${range.skipped.start}–${range.skipped.end} were skipped for this snapshot.`,
      )
  }
  lines.push(output.text || '(No new output.)')
  if (retry) lines.push(retry)

  if (range.hasMore) {
    const offset = range.replay ? `, offset: ${range.nextOffset}` : ''
    lines
      .push(
        `More unread output is available. Continue with shell_output({jobId: "${jobId}"${offset}, wait: 0}).`,
      )
  }

  return lines.join('\n')
}
