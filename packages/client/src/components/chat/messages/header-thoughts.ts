import { useActiveSession, useMessageStore, useUserProfile } from '@/hooks/chat'
import { canMutateMessage, type MessageRecord } from '@/lib/chat'
import { segmentGroupsFor } from '@/lib/chat/rows'
import { isReasoningUIPart } from '@/lib/chat/ui-parts'
import type { ReasoningAddress } from '@/lib/chat/work-layout'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import type { UIMessage } from 'ai'
import { useMemo, useRef, useSyncExternalStore } from 'react'

export type HeaderThought = HeaderThoughtSource & { canMutate: boolean }

export function thoughtKey(thought: HeaderThought) {
  const { message, record, segmentIndex, groupIndex } = thought
  return `${message.id}:v${record?.selectedVersion ?? 1}:${segmentIndex}:${groupIndex}`
}

type HeaderThoughtSource = {
  part: ReasoningPart
  message: UIMessage
  record?: MessageRecord
  segmentIndex: number
  groupIndex: number
}

export function useHeaderThoughts(
  addresses: readonly ReasoningAddress[] | undefined,
): HeaderThought[] {
  const store = useMessageStore()
  const session = useActiveSession()
  const profile = useUserProfile()
  const cacheRef = useRef<{
    addresses: readonly ReasoningAddress[] | undefined
    entries: { message?: UIMessage; record?: MessageRecord }[]
    result: HeaderThoughtSource[]
  }>({ addresses: undefined, entries: [], result: [] })

  const sources = useSyncExternalStore(store.subscribe, () => {
    const cache = cacheRef.current
    if (!addresses?.length) {
      if (cache.result.length === 0) return cache.result
      cache.addresses = addresses
      cache.entries = []
      cache.result = []
      return cache.result
    }

    if (
      cache.addresses === addresses
      && cache.entries.length === addresses.length
    ) {
      let unchanged = true
      for (let index = 0; index < addresses.length; index++) {
        const address = addresses[index]!
        const previous = cache.entries[index]
        const message = store.getMessage(address.messageId) ?? undefined
        const record = store.getMessageMetadata(address.messageId)
        if (previous?.message !== message || previous?.record !== record) {
          unchanged = false
          break
        }
      }
      if (unchanged) return cache.result
    }

    const nextEntries = addresses.map((address) => ({
      message: store.getMessage(address.messageId) ?? undefined,
      record: store.getMessageMetadata(address.messageId),
    }))

    const result: HeaderThoughtSource[] = []
    for (const [index, address] of addresses.entries()) {
      const { message, record } = nextEntries[index]!
      if (!message) continue
      const slice = segmentGroupsFor(message, record).find(
        (candidate) => candidate.segmentIndex === address.segmentIndex,
      )
      const group = slice?.groups[address.groupIndex]
      if (group?.type !== 'single' || !isReasoningUIPart(group.part)) continue
      result.push({
        part: group.part,
        message,
        record,
        segmentIndex: address.segmentIndex,
        groupIndex: address.groupIndex,
      })
    }

    cache.addresses = addresses
    cache.entries = nextEntries
    cache.result = result
    return result
  })

  return useMemo(
    () =>
      sources.map((item) => ({
        ...item,
        canMutate: canMutateMessage(item.message, item.record, session, profile),
      })),
    [sources, session, profile],
  )
}
