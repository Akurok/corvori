import type { ReplyTarget } from '@/lib/chat'

import { ReplyReferences } from '../messages/reply-references'

type ComposerReplyProps = {
  targets: readonly ReplyTarget[]
  onCancel: (target: ReplyTarget) => void
}

/** Shows the draft's references above the message input. */
export function ComposerReply({ targets, onCancel }: ComposerReplyProps) {
  return (
    <div data-slot='composer-reply' className='order-first w-full px-2 pt-1'>
      <ReplyReferences quotes={targets} draft onRemoveAt={(index) => onCancel(targets[index])} />
    </div>
  )
}
