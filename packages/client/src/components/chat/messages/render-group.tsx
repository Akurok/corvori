import type { PartMetadata, UIMessageType } from '@/lib/chat'
import type { FileLinkPart, PartGroup, PlanLinkPart, ShellReportPart, SubagentReportPart } from '@/lib/chat/parts'
import { isFileLinkPart, isPlanLinkPart, isShellReportPart, isSubagentReportPart } from '@/lib/chat/parts'
import type { TranscriptLinkPreview } from '@cv/convex/validators/linkPreviews'
import { isReasoningUIPart, isTextUIPart, isToolUIPart, type UIMessage } from 'ai'
import { memo } from 'react'

import { READ_ATTACHMENT_TOOL_NAME, SHELL_TOOL_NAME, TASK_TOOL_NAME } from '@cv/core/tool-names'
import { SubagentReportBlock } from '../subagents/subagent-report-block'
import { FileBlock } from './file-block'
import { FileLinkBlock } from './file-link-block'
import { PlanLinkBlock } from './plan-link-block'
import { ReasoningBlock } from './reasoning-block'
import { SummaryBlock } from './summary-block'
import { TextBlock } from './text-block'
import { FileChangeGroupBlock } from './tools/file-change-group-block'
import { ReadAttachmentBlock } from './tools/read-attachment-block'
import { ReadFileBlock } from './tools/read-file-block'
import { ShellGroupBlock } from './tools/shell-group-block'
import { SubagentGroupBlock } from './tools/subagent-group-block'
import { ToolPartBlock } from './tools/tool-part-block'

export type RenderGroupProps = {
  message: UIMessage
  group: PartGroup
  /** The segment holding this group (part indices are intra-segment). */
  segmentIndex?: number
  /** Position of this group within its segment, which addresses the block. */
  groupIndex: number
  inWorkGroup?: boolean
  type?: UIMessageType
  version?: number
  attachmentIds?: Record<string, string>
  partMeta?: PartMetadata
  linkPreviews?: TranscriptLinkPreview[]
}

export const RenderGroup = memo(function RenderGroup(props: RenderGroupProps) {
  const { group, attachmentIds, partMeta } = props

  if (group.type === 'files') {
    return <FileBlock parts={group.parts} attachmentIds={attachmentIds} />
  }

  if (group.type === 'tools') {
    if (group.toolName === 'file_change') {
      return (
        <FileChangeGroupBlock
          parts={group.parts}
          messageId={props.message.id}
          toolErrors={partMeta?.toolErrors}
        />
      )
    }
    if (group.toolName === SHELL_TOOL_NAME) {
      return (
        <ShellGroupBlock
          parts={group.parts}
          messageId={props.message.id}
          toolErrors={partMeta?.toolErrors}
          alwaysExpand={props.message.role === 'user'}
        />
      )
    }
    if (group.toolName === TASK_TOOL_NAME) {
      return (
        <SubagentGroupBlock
          parts={group.parts}
          messageId={props.message.id}
          toolErrors={partMeta?.toolErrors}
        />
      )
    }
    if (group.toolName === READ_ATTACHMENT_TOOL_NAME) {
      return (
        <ReadAttachmentBlock
          parts={group.parts}
          messageId={props.message.id}
          toolErrors={partMeta?.toolErrors}
        />
      )
    }
    return (
      <ReadFileBlock
        parts={group.parts}
        messageId={props.message.id}
        toolErrors={partMeta?.toolErrors}
      />
    )
  }

  const { part } = group

  if (isFileLinkPart(part)) {
    return <FileLinkBlock path={(part as FileLinkPart).path} />
  }

  if (isPlanLinkPart(part)) {
    return <PlanLinkBlock status={(part as PlanLinkPart).snapshot.status} />
  }

  if (isSubagentReportPart(part)) {
    return <SubagentReportBlock part={part as SubagentReportPart} />
  }

  if (isShellReportPart(part)) {
    return (
      <ShellGroupBlock
        parts={[part as ShellReportPart]}
        messageId={props.message.id}
      />
    )
  }

  if (isReasoningUIPart(part)) {
    return (
      <ReasoningBlock
        part={part}
        messageId={props.message.id}
        segmentIndex={props.segmentIndex ?? 0}
        groupIndex={props.groupIndex}
        inWorkGroup={props.inWorkGroup}
        version={props.version}
      />
    )
  }

  if (isToolUIPart(part) && part.type !== 'dynamic-tool') {
    const forceError = Boolean(partMeta?.toolErrors?.includes(part.toolCallId))
    return (
      <ToolPartBlock
        part={part}
        messageId={props.message.id}
        forceError={forceError}
      />
    )
  }

  const { message, type } = props

  if (isTextUIPart(part)) {
    switch (type) {
      case 'summary':
        return <SummaryBlock message={message} />
      default:
        return (
          <TextBlock
            part={part}
            segmentIndex={props.segmentIndex ?? 0}
            index={group.index}
            linkPreviews={props.linkPreviews}
          />
        )
    }
  }

  return null
})
