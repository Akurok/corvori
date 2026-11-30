import type { Id } from '@cv/convex/_generated/dataModel'
import type { WindowMessage } from '@cv/convex/model/chat/queries'

type MessageFactory = (time: number, segments?: number) => WindowMessage

/** Models a small restored window and older history with large rendered text. */
export function clampedWindow(message: MessageFactory, full = false) {
  return Array.from({ length: 22 }, (_, time) =>
    clampedMessage(message, time, full),
  )
}

function clampedMessage(message: MessageFactory, time: number, full: boolean) {
  const row = message(time, time === 8 ? 3 : 1)
  row.sender = { type: 'agent', id: 'same-agent' as Id<'agents'> }
  row.segments.forEach((segment) => {
    segment.sizeBytes =
      time === 8
        ? [69650, 69402, 18227][segment.segmentIndex]
        : time < 8
          ? full
            ? 45000
            : 13000
          : 4000
    segment.parts =
      time === 8 && segment.segmentIndex < 2
        ? [
            {
              type: 'tool-read_file',
              toolCallId: `call8:${segment.segmentIndex}`,
              state: 'output-available',
              input: { path: 'a.ts' },
              output: 'contents',
            },
          ]
        : [{ type: 'text', text: `History ${time}` }]
  })
  return row
}
