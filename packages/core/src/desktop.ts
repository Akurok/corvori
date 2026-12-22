export type RunnerEvent =
  | { type: 'progress'; stage: string }
  | {
    type: 'ready'
    port: number
    key: string
    hosts: string[]
    overridden: boolean
    dataDir: string
    setup: boolean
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
}

export type DesktopInfo = Preferences & {
  version: string
  dataDir: string
  network?: string
  addresses: string[]
}

export type UpdateStatus = {
  current: string
  available: boolean
  latest?: string
  notes?: string
  publishedAt?: string
  url?: string
}

export type DesktopBridge = {
  info(): Promise<DesktopInfo>
  preference(key: keyof Preferences, value: boolean): Promise<void>
  folder(): Promise<void>
  changeServer(): Promise<void>
  check(): Promise<UpdateStatus>
  update(): Promise<void>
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
  }
}
