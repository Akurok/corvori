import type { UpdateStatus } from '@cv/core/desktop'
import { DEFAULT_UPDATE_FEED_URL, parseRelease } from '@cv/core/update/source'
import { isNewer } from '@cv/core/update/version'
import { app, BrowserWindow, dialog, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { applyDesktopUpdate } from './update-flow'

let available: UpdateStatus | undefined
let checking: Promise<UpdateStatus> | undefined
export function check() {
  return checking ??= load().finally(() => {
    checking = undefined
  })
}

async function load(): Promise<UpdateStatus> {
  const response = await fetch(DEFAULT_UPDATE_FEED_URL, {
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) {
    throw new Error('Release check failed. Check your connection and retry.')
  }
  const release = parseRelease(await response.json())
  if (!release) throw new Error('Invalid release information.')
  const current = app.getVersion()
  const url = 'https://github.com/danji6/corvori/releases/tag/'
    + encodeURIComponent(release.tag)
  return available = {
    current,
    latest: release.version,
    notes: release.notes,
    publishedAt: release.publishedAt,
    url,
    available: isNewer(current, release.version),
  }
}

async function manual(release: UpdateStatus) {
  const answer = await dialog.showMessageBox({
    message: 'Install version ' + release.latest + ' manually',
    detail:
      'Back up your profile, quit Corvori, then install the matching desktop package from the release page.',
    buttons: ['Later', 'Open release'],
    cancelId: 0,
  })
  if (answer.response === 1) await shell.openExternal(release.url!)
}

export async function update(prepare: () => Promise<boolean>, installing: () => void) {
  const release = available ?? await check()
  if (!release.available) return
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, 'automatic-updates'))) {
    return manual(release)
  }
  await applyDesktopUpdate({
    confirm: () => confirmUpdate(release),
    download: () => download(release),
    prepare,
    beforeInstall: installing,
  })
}

async function confirmUpdate(release: UpdateStatus) {
  const answer = await dialog.showMessageBox({
    message: `Update Corvori ${release.current} to ${release.latest}?`,
    detail: (release.notes ?? '')
      + '\n\nAfter download, any desktop-owned workspace will stop and its database will be backed up. Corvori will restart.',
    buttons: ['Later', 'Update and restart'],
    cancelId: 0,
    defaultId: 0,
  })
  return answer.response === 1
}

async function download(release: UpdateStatus) {
  const { autoUpdater } = await import('electron-updater')
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  const status = await autoUpdater.checkForUpdates()
  if (!status?.isUpdateAvailable || status.updateInfo.version !== release.latest) {
    await manual(release)
    return undefined
  }
  const win = BrowserWindow.getFocusedWindow()
  const progress = ({ percent }: { percent: number }) => {
    if (win && !win.isDestroyed()) {
      win.setProgressBar(percent / 100)
      win.setTitle('Downloading Corvori · ' + Math.round(percent) + '%')
    }
  }
  autoUpdater.on('download-progress', progress)
  try {
    const files = await autoUpdater.downloadUpdate()
    if (!files.length) throw new Error('No verified update was downloaded.')
  } finally {
    autoUpdater.off('download-progress', progress)
    if (win && !win.isDestroyed()) {
      win.setProgressBar(-1)
      win.setTitle('Corvori')
    }
  }
  return () => autoUpdater.quitAndInstall(false, true)
}
