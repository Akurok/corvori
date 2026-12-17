import type { DynamicToolUIPart, FileUIPart, ReasoningUIPart, TextUIPart, ToolUIPart, UIDataTypes, UIMessagePart, UITools } from 'ai'

/** Checks whether a message part is a text part without loading the `ai` runtime. */
export function isTextUIPart(
  part: UIMessagePart<UIDataTypes, UITools>,
): part is TextUIPart {
  return part.type === 'text'
}

/** Checks whether a message part is a file part without loading the `ai` runtime. */
export function isFileUIPart(
  part: UIMessagePart<UIDataTypes, UITools>,
): part is FileUIPart {
  return part.type === 'file'
}

/** Checks whether a message part is a reasoning part without loading the `ai` runtime. */
export function isReasoningUIPart(
  part: UIMessagePart<UIDataTypes, UITools>,
): part is ReasoningUIPart {
  return part.type === 'reasoning'
}

/** Checks whether a message part is a tool part without loading the `ai` runtime. */
export function isToolUIPart<TOOLS extends UITools>(
  part: UIMessagePart<UIDataTypes, TOOLS>,
): part is ToolUIPart<TOOLS> | DynamicToolUIPart {
  return part.type.startsWith('tool-') || part.type === 'dynamic-tool'
}
