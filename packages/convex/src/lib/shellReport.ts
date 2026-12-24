import type { ShellReportPart } from '@cv/core/types/tools'
import { block } from '@cv/core/utils/blocks'

const SHELL_REPORT_TAG = 'shell-report'

export const SHELL_REPORT_PART_TYPE = SHELL_REPORT_TAG

/** Prefix of the resolved report text block (see INJECTED_BLOCK_PREFIXES). */
export const SHELL_REPORT_PREFIX = `<${SHELL_REPORT_TAG} `

export function isShellReportPart(part: unknown): part is ShellReportPart {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && part.type === SHELL_REPORT_PART_TYPE
  )
}

/** Renders a report part as the text block the provider sees. */
export function toShellReportBlock(part: ShellReportPart): string {
  return block(SHELL_REPORT_TAG, `$ ${part.command}\n\n${part.text}`, {
    job: String(part.jobNumber ?? part.jobId),
    status: part.status,
    ...(part.exitCode != null && { 'exit-code': String(part.exitCode) }),
  })
}
