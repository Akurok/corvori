import type { Placement } from './browser-engine'

export const SIDEBAR_COLLAPSED_WIDTH = 13 // Tailwind spacing units (4px each)
export const TITLEBAR_HEIGHT = SIDEBAR_COLLAPSED_WIDTH * 4

export type RunnerEvent =
  | { type: 'progress'; stage: string }
  | {
    type: 'ready'
    nativeBrowserToken?: string
    sidecarPort?: number
    port: number
    key: string
    dataDir: string
    setup: boolean
    lanEnabled: boolean
    publicDeployment: boolean
  }
  | { type: 'failed'; message: string; address?: string }
  | { type: 'activity'; busy: boolean | null }
  | { type: 'stopped' }

export type RunnerRequest = { type: 'stop' | 'snapshot' | 'activity' }

export type Preferences = {
  tray: boolean
  login: boolean
  minimized: boolean
  lanEnabled: boolean
  nativeDecorations: boolean
}

export type DesktopInfo = Preferences & {
  version: string
  dataDir: string
  isLocal: boolean
  publicDeployment: boolean
}

export type UpdateStatus = {
  current: string
  available: boolean
  latest?: string
  notes?: string
  publishedAt?: string
  url?: string
}

export type DesktopPromptRequest = {
  title: string
  description: string
  confirmText: string
  cancelText?: string
  variant?: 'primary' | 'destructive'
}

export type DesktopPrompt = DesktopPromptRequest & {
  id: number
}

export type BrowserShortcut =
  | { token: string; action: 'address' }
  | { token: string; action: 'open'; url: string }

export type DesktopBridge = {
  browserView: (bounds?: Placement) => Promise<boolean>
  onBrowserShortcut(listener: (shortcut: BrowserShortcut) => void): () => void
  info(): Promise<DesktopInfo>
  preference(key: keyof Preferences, value: boolean): Promise<void>
  folder(): Promise<void>
  changeServer(): Promise<void>
  check(): Promise<UpdateStatus>
  update(): Promise<void>
  onPrompt(listener: (prompt: DesktopPrompt | null) => void): () => void
  respondPrompt(id: number, confirmed: boolean): Promise<void>
}

declare global {
  interface Window {
    corvori?: DesktopBridge
  }
}

export type SavedPreferences = Partial<Preferences> & { pendingLan?: boolean }

export function preferences(value: SavedPreferences): Preferences {
  return {
    tray: value.tray !== false,
    minimized: value.minimized === true,
    login: value.login === true,
    // An interrupted sharing change must restart on loopback.
    lanEnabled: value.pendingLan === undefined && value.lanEnabled === true,
    nativeDecorations: value.nativeDecorations === true,
  }
}
