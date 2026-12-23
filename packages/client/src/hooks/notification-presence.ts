import {
  type NotificationPeer,
  type NotificationSurface,
  chooseNotificationSurface,
  pageIsFocused,
} from '@/lib/notification-presence'
import { generateId } from '@/lib/utils'
import { APP_ID } from '@cv/core/const'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type PresenceMessage = {
  type: 'presence' | 'probe' | 'leave'
  tabId: string
  startedAt: number
  focused: boolean
  focusedAt: number
  sessionId: string | null
  at: number
}

type Peer = Omit<PresenceMessage, 'type'>

/** Tracks live same origin tabs and arbitrates which one surfaces each alert. */
export function useTabPresence(userId: string, activeSessionId: string | null) {
  const [tabId] = useState(generateId)
  const [startedAt] = useState(Date.now)
  const [revision, setRevision] = useState(0)
  const peers = useRef(new Map<string, Peer>())
  const channel = useRef<BroadcastChannel | null>(null)
  const sessionRef = useRef(activeSessionId)
  const focusedAt = useRef(startedAt)

  useEffect(() => {
    sessionRef.current = activeSessionId
  }, [activeSessionId])

  const announce = useCallback(
    (type: PresenceMessage['type'] = 'presence') => {
      channel.current?.postMessage({
        type,
        tabId,
        startedAt,
        focused: pageIsFocused(),
        focusedAt: focusedAt.current,
        sessionId: sessionRef.current,
        at: Date.now(),
      } satisfies PresenceMessage)
    },
    [startedAt, tabId],
  )

  useEffect(() => {
    const next =
      'BroadcastChannel' in window
        ? new BroadcastChannel(`${APP_ID}-notification-presence:${userId}`)
        : null
    channel.current = next

    const onMessage = (event: MessageEvent<PresenceMessage>) => {
      const message = event.data
      if (!message || message.tabId === tabId) return
      const previous = peers.current.get(message.tabId)

      if (
        !previous ||
        previous.focused !== message.focused ||
        previous.focusedAt !== message.focusedAt ||
        previous.sessionId !== message.sessionId ||
        message.type === 'leave'
      ) {
        setRevision((value) => value + 1)
      }

      if (message.type === 'leave') peers.current.delete(message.tabId)
      else peers.current.set(message.tabId, message)
      if (message.type === 'probe') announce()
    }
    if (next) next.onmessage = onMessage

    announce()

    const interval = window.setInterval(() => {
      announce()
      setRevision((value) => value + 1)
    }, 4_000)

    const onState = () => {
      if (pageIsFocused()) focusedAt.current = Date.now()
      announce()
      setRevision((value) => value + 1)
    }

    const onUnload = () => announce('leave')

    window.addEventListener('focus', onState)
    window.addEventListener('blur', onState)
    window.addEventListener('pagehide', onUnload)
    document.addEventListener('visibilitychange', onState)

    return () => {
      announce('leave')
      window.clearInterval(interval)
      window.removeEventListener('focus', onState)
      window.removeEventListener('blur', onState)
      window.removeEventListener('pagehide', onUnload)
      document.removeEventListener('visibilitychange', onState)
      next?.close()
      channel.current = null
    }
  }, [announce, tabId, userId])

  useEffect(() => announce(), [activeSessionId, announce])

  const surfaceFor = useCallback(
    (sessionId: string, approvalSessionId?: string): NotificationSurface => {
      const now = Date.now()

      const own: Peer = {
        tabId,
        startedAt,
        focused: pageIsFocused(),
        focusedAt: focusedAt.current,
        sessionId: sessionRef.current,
        at: now,
      }

      const live: NotificationPeer[] = [
        own,
        ...[...peers.current.values()].filter((peer) => now - peer.at < 10_000),
      ]

      return chooseNotificationSurface(live, own.tabId, sessionId, approvalSessionId)
    },
    [startedAt, tabId],
  )

  const probe = useCallback(async () => {
    announce('probe')
    // Give peer tabs a brief window to answer the probe
    await new Promise((resolve) => window.setTimeout(resolve, 75))
  }, [announce])

  return useMemo(
    () => ({ probe, surfaceFor, revision }),
    [probe, surfaceFor, revision],
  )
}
