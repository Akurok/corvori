import { APP_NAME } from '@cv/core/const'
import type { DesktopPrompt, DesktopPromptRequest } from '@cv/core/desktop'

export type PromptFn = (request: DesktopPromptRequest) => Promise<boolean>

export type PromptContents = {
  isDestroyed(): boolean
  send(channel: string, payload: DesktopPrompt | null): void
  once(
    event: 'render-process-gone' | 'did-start-navigation',
    listener: () => void,
  ): unknown
  off(
    event: 'render-process-gone' | 'did-start-navigation',
    listener: () => void,
  ): unknown
}

export type PromptWindow = {
  isDestroyed(): boolean
  webContents: PromptContents
  once(event: 'hide' | 'closed', listener: () => void): unknown
  off(event: 'hide' | 'closed', listener: () => void): unknown
}

type PendingPrompt = {
  prompt: DesktopPrompt
  target: PromptWindow
  settle: (confirmed: boolean) => void
  cleanup: () => void
}

/** Coordinates in-app confirmation prompts between Electron main and trusted windows. */
export function createPromptManager(fallback: PromptFn) {
  let nextId = 1
  let pending: PendingPrompt | undefined

  function clear(confirmed: boolean, notifyRenderer = true) {
    const active = pending
    if (!active) return
    pending = undefined
    active.cleanup()
    if (
      notifyRenderer && !active.target.isDestroyed()
      && !active.target.webContents.isDestroyed()
    ) {
      active.target.webContents.send('prompt', null)
    }
    active.settle(confirmed)
  }

  function ask(target: PromptWindow | undefined, request: DesktopPromptRequest) {
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
      return fallback(request)
    }
    clear(false)
    const prompt: DesktopPrompt = { ...request, id: nextId++ }
    return new Promise<boolean>(resolve => {
      const cancel = () => clear(false)
      target.once('hide', cancel)
      target.once('closed', cancel)
      target.webContents.once('render-process-gone', cancel)
      target.webContents.once('did-start-navigation', cancel)
      pending = {
        prompt,
        target,
        settle: resolve,
        cleanup() {
          if (!target.isDestroyed()) {
            target.off('hide', cancel)
            target.off('closed', cancel)
          }
          if (!target.webContents.isDestroyed()) {
            target.webContents.off('render-process-gone', cancel)
            target.webContents.off('did-start-navigation', cancel)
          }
        },
      }
      target.webContents.send('prompt', prompt)
    })
  }

  function current(sender: unknown) {
    return pending && pending.target.webContents === sender ? pending.prompt : null
  }

  function respond(sender: unknown, id: number, confirmed: boolean) {
    if (typeof id !== 'number' || typeof confirmed !== 'boolean') {
      throw new Error('Invalid prompt response')
    }
    if (!pending || pending.prompt.id !== id || pending.target.webContents !== sender) {
      return
    }
    clear(confirmed)
  }

  return {
    ask,
    current,
    respond,
    cancelAll: () => clear(false),
  }
}

export function allowStopPrompt(
  busy: boolean | null,
  action: string,
): DesktopPromptRequest {
  return {
    title: busy ? 'Work is still running' : 'Could not check for active work',
    description: 'Stopping the server will interrupt ongoing activity.',
    confirmText: action,
    variant: 'destructive',
  }
}

export function switchServerPrompt(busy: boolean | null): DesktopPromptRequest {
  if (busy === true) {
    return {
      title: 'Work is still running',
      description:
        'Switching servers will stop the local server and interrupt ongoing activity.',
      confirmText: 'Switch server',
      variant: 'destructive',
    }
  }
  return {
    title: 'Stop the server?',
    description: busy === null
      ? 'Could not check for active work. Switching servers will stop the local server and could interrupt ongoing activity.'
      : 'Switching servers will stop the local server on this computer.',
    confirmText: 'Switch server',
    variant: busy === null ? 'destructive' : undefined,
  }
}

export function httpServerPrompt(origin: string): DesktopPromptRequest {
  return {
    title: 'Connect to ' + origin + '?',
    description:
      'Traffic on this server is unencrypted and sensitive data could be exposed to anyone intercepting it.',
    confirmText: 'Connect anyway',
    variant: 'destructive',
  }
}

export function terminalRunningPrompt(address: string): DesktopPromptRequest {
  return {
    title: `${APP_NAME} is running in a terminal`,
    description: address,
    confirmText: 'Open in browser',
  }
}
