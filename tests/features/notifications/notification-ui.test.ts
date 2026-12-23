/// <reference types="bun-types" />
import { notificationBody, notificationRequestLabel, notificationTitle } from '@/lib/chat/notification-ui'
import {
  notificationBadgeLabel,
  notificationDocumentTitle,
} from '@/lib/notification-favicon'
import { chooseNotificationSurface } from '@/lib/notification-presence'
import { APP_NAME } from '@cv/core/const'
import { describe, expect, test } from 'bun:test'

const item = {
  actorName: 'Ada',
  preview: 'A concise answer',
}

describe('notification presentation', () => {
  test('uses previews for messages and completed turns', () => {
    expect(notificationBody({ ...item, kind: 'user_message' } as never)).toBe(
      'A concise answer',
    )
    expect(notificationBody({ ...item, kind: 'turn_completed' } as never)).toBe(
      'A concise answer',
    )
  })

  test('uses the required approval and error copy', () => {
    const approval = {
      ...item,
      kind: 'approval_required',
      requestState: 'pending',
    }
    const retry = {
      ...approval,
      approval: { description: 'Download **test page**', outsideSandbox: true },
    }
    expect(notificationBody(retry as never)).toBe('Download **test page**')
    expect(notificationTitle(retry as never)).toBe('Ada needs your approval')
    expect(notificationRequestLabel(retry as never)).toBeUndefined()
    expect(notificationBody(approval as never)).toBeUndefined()
    expect(notificationTitle(approval as never)).toBe('Ada needs your approval')
    expect(notificationRequestLabel(approval as never)).toBeUndefined()
    expect(notificationBody({ ...item, kind: 'turn_error' } as never)).toBe(
      "Ada's turn ended with an error",
    )
    expect(notificationBody({ ...item, kind: 'input_required' } as never)).toBe(
      'A concise answer',
    )
  })
})

describe('tab badge labels', () => {
  test('restores the base title at zero', () => {
    expect(notificationBadgeLabel(0)).toBe('')
    expect(notificationDocumentTitle(0)).toBe(APP_NAME)
  })

  test('shows single digits and clamps the favicon at 9+', () => {
    expect(notificationBadgeLabel(7)).toBe('7')
    expect(notificationBadgeLabel(10)).toBe('9+')
    expect(notificationDocumentTitle(42)).toBe(`(42) ${APP_NAME}`)
  })
})

describe('notification tab arbitration', () => {
  const background = {
    tabId: 'background',
    startedAt: 1,
    focused: false,
    sessionId: 'session_1',
  }

  test('a focused matching session suppresses every surface', () => {
    expect(
      chooseNotificationSurface(
        [
          background,
          {
            tabId: 'focused',
            startedAt: 2,
            focused: true,
            sessionId: 'session_2',
          },
        ],
        'background',
        'session_2',
      ),
    ).toBe('discard')
  })

  test('only the focused tab owns an in-app toast', () => {
    const peers = [
      background,
      {
        tabId: 'focused',
        startedAt: 2,
        focused: true,
        sessionId: 'session_1',
      },
    ]
    expect(chooseNotificationSurface(peers, 'focused', 'session_2')).toBe(
      'toast',
    )
    expect(chooseNotificationSurface(peers, 'background', 'session_2')).toBe(
      'none',
    )
  })

  test('the matching session is suppressed in both the viewing and background tabs', () => {
    const peers = [
      background,
      {
        tabId: 'focused',
        startedAt: 2,
        focused: true,
        sessionId: 'session_1',
      },
    ]
    for (const peer of peers) {
      expect(chooseNotificationSurface(peers, peer.tabId, 'session_1')).toBe(
        'discard',
      )
    }
  })

  test('a matching session in an unfocused tab still allows desktop delivery', () => {
    expect(
      chooseNotificationSurface([background], 'background', 'session_1'),
    ).toBe('desktop')
  })

  test('the oldest background tab owns the desktop alert', () => {
    const peers = [
      background,
      {
        tabId: 'newer',
        startedAt: 2,
        focused: false,
        sessionId: null,
      },
    ]
    expect(chooseNotificationSurface(peers, 'background', 'session_2')).toBe(
      'desktop',
    )
    expect(chooseNotificationSurface(peers, 'newer', 'session_2')).toBe('none')
  })
})
