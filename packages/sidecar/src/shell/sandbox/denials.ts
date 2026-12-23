import type { ShellDenial } from '@cv/core/shell/diagnostics'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execute = promisify(execFile)

const SEATBELT_TAG_PATTERN = /^CMD64_[\w+/=]+_END_\w+_SBX$/ // dprint-ignore
const SEATBELT_EVENT_PATTERN = /^Sandbox: [^\n]+? deny(?:\(\d+\))? (file-read-data|file-write-[\w-]+|network-outbound)(?: ([^\r\n]*))?\n(CMD64_[\w+/=]+_END_\w+_SBX)$/

/** Accept one complete unified-log event with both the native sender and the job tag. */
export function seatbeltDenial(record: {
  processID?: number
  processImagePath?: string
  eventMessage?: string
}) {
  if (
    record.processID !== 0
    && record.processImagePath !== '/usr/libexec/sandboxd'
  ) {
    return
  }

  const message = record.eventMessage
  if (typeof message !== 'string' || message.length > 8192) return

  const match = SEATBELT_EVENT_PATTERN.exec(message.trim())
  if (!match) return

  const [, operation, target, tag] = match
  const access = operation === 'network-outbound' ? 'network' : 'filesystem'
  const denial: ShellDenial = {
    access,
    operation,
    ...(target && { target: target.slice(0, 512) }),
  }

  return { tag, denial }
}

export type TaggedShellDenial = { tag: string; denial: ShellDenial }

/** Collect evidence from each sandboxed stage under its own native tag. */
export async function readTaggedJobDenials(
  jobTags: string[],
  started: number,
): Promise<TaggedShellDenial[]> {
  const tags = new Set(jobTags.filter((tag) => SEATBELT_TAG_PATTERN.test(tag)))
  if (!tags.size) return []

  const tagPredicate = [...tags].map((tag) => `eventMessage ENDSWITH "${tag}"`)
    .join(' OR ')
  const predicate = '(processID == 0 OR processImagePath == "/usr/libexec/sandboxd")'
    + ` AND (${tagPredicate})`

  // Seatbelt can commit an event to the unified log after the child exits.
  // Recheck the same native tags briefly before reporting an unexplained exit.
  const deadline = Date.now() + 1800
  for (;;) {
    const seconds = Math.ceil((Date.now() - started) / 1000) + 2
    const result = await execute(
      '/usr/bin/log',
      [
        'show',
        '--last',
        seconds + 's',
        '--style',
        'ndjson',
        '--predicate',
        predicate,
      ],
      // A cold unified-log store can take several seconds to answer.
      { timeout: 6000, maxBuffer: 256 * 1024 },
    ).catch(() => undefined)

    if (!result) return []
    const denials = parseJobDenials(result.stdout, tags)
    if (denials.length || Date.now() >= deadline) return denials
    await delay(200)
  }
}

function parseJobDenials(output: string, tags: Set<string>) {
  const events: TaggedShellDenial[] = []
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue
    let event
    try {
      event = seatbeltDenial(JSON.parse(line))
    } catch {
      continue
    }
    if (!event || !tags.has(event.tag)) continue
    events.push(event)
  }
  return events
}

export function uniqueShellDenials(events: TaggedShellDenial[]) {
  const denials = new Map<string, ShellDenial>()
  for (const { denial } of events) {
    denials.set(denial.operation + '\0' + (denial.target ?? ''), denial)
  }
  return [...denials.values()]
}

export async function readJobDenials(tags: string[], started: number) {
  return uniqueShellDenials(await readTaggedJobDenials(tags, started))
}
