import type { DesktopPrompt, DesktopPromptRequest } from '@cv/core/desktop'
import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createPromptManager, type PromptContents, type PromptWindow } from '~/packages/desktop/src/prompts'

function fakeWindow() {
  const winEvents = new EventEmitter()
  const webEvents = new EventEmitter()
  const sent: Array<DesktopPrompt | null> = []
  let destroyed = false

  const webContents: PromptContents = {
    isDestroyed: () => destroyed,
    send(_channel, payload) {
      sent.push(payload)
    },
    once: (event, listener) => webEvents.once(event, listener),
    off: (event, listener) => webEvents.off(event, listener),
  }

  const win: PromptWindow = {
    isDestroyed: () => destroyed,
    webContents,
    once: (event, listener) => winEvents.once(event, listener),
    off: (event, listener) => winEvents.off(event, listener),
  }

  return {
    win,
    sent,
    emitWin: (event: 'hide' | 'closed') => winEvents.emit(event),
    emitWeb: (event: 'render-process-gone' | 'did-start-navigation') =>
      webEvents.emit(event),
    destroy() {
      destroyed = true
      winEvents.emit('closed')
    },
  }
}

const sample: DesktopPromptRequest = {
  title: 'Stop the server?',
  description: 'Switching servers will stop the local server on this computer.',
  confirmText: 'Switch server',
}

test('routes prompt to target window and verifies sender and id on response', async () => {
  const manager = createPromptManager(async () => false)
  const target = fakeWindow()
  const other = fakeWindow()

  const pending = manager.ask(target.win, sample)
  const active = manager.current(target.win.webContents)

  expect(active).toEqual({ ...sample, id: 1 })
  expect(manager.current(other.win.webContents)).toBeNull()
  expect(target.sent).toEqual([active])

  // Wrong sender and stale IDs must be ignored.
  manager.respond(other.win.webContents, 1, true)
  manager.respond(target.win.webContents, 99, true)
  expect(manager.current(target.win.webContents)).toEqual(active)

  manager.respond(target.win.webContents, 1, true)
  expect(await pending).toBe(true)
  expect(manager.current(target.win.webContents)).toBeNull()
  expect(target.sent).toEqual([active, null])
})

test('cancels pending prompt when window hides, navigates, or closes', async () => {
  const manager = createPromptManager(async () => true)
  const target = fakeWindow()

  const hidden = manager.ask(target.win, sample)
  target.emitWin('hide')
  expect(await hidden).toBe(false)
  expect(target.sent.at(-1)).toBeNull()

  const navigated = manager.ask(target.win, sample)
  target.emitWeb('did-start-navigation')
  expect(await navigated).toBe(false)

  const destroyed = manager.ask(target.win, sample)
  target.destroy()
  expect(await destroyed).toBe(false)
})

test('supersedes an earlier prompt and supports cancelAll and fallback', async () => {
  let fallbackCalls = 0
  const manager = createPromptManager(async () => {
    fallbackCalls++
    return true
  })
  const target = fakeWindow()

  const first = manager.ask(target.win, sample)
  const second = manager.ask(target.win, { ...sample, title: 'Second' })
  expect(await first).toBe(false)
  expect(manager.current(target.win.webContents)?.title).toBe('Second')

  manager.cancelAll()
  expect(await second).toBe(false)

  expect(await manager.ask(undefined, sample)).toBe(true)
  expect(fallbackCalls).toBe(1)
})
