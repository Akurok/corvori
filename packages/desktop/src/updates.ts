import { APP_NAME } from '@cv/core/const'
import type { UpdateStatus } from '@cv/core/desktop'
import { DEFAULT_UPDATE_FEED_URL, parseRelease, releaseTagUrl } from '@cv/core/update/source'
import { isNewer } from '@cv/core/update/version'
import { app, BrowserWindow, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PromptFn } from './prompts'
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
  const url = releaseTagUrl(release.tag)

  return available = {
    current,
    latest: release.version,
    notes: release.notes,
    publishedAt: release.publishedAt,
    url,
    available: isNewer(current, release.version),
  }
}

async function manual(release: UpdateStatus, ask: PromptFn) {
  const confirmed = await ask({
    title: 'Install version ' + release.latest + ' manually', // dprint-ignore
    description: `Back up your profile, quit ${APP_NAME}, then install a desktop package from the release page.`,
    confirmText: 'Open release',
    cancelText: 'Later',
  })
  if (confirmed) await shell.openExternal(release.url!)
}

export async function update(
  prepare: () => Promise<boolean>,
  installing: () => void,
  ask: PromptFn,
) {
  const release = available ?? await check()
  if (!release.available) return
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, 'automatic-updates'))) {
    return manual(release, ask)
  }
  await applyDesktopUpdate({
    confirm: () => confirmUpdate(release, ask),
    download: () => download(release, ask),
    prepare,
    beforeInstall: installing,
  })
}

function confirmUpdate(release: UpdateStatus, ask: PromptFn) {
  const description = [
    release.notes?.trim(),
    'After download, any desktop workspace will stop and its database will be backed up.',
  ].filter(Boolean).join('\n\n')
  return ask({
    title: `Update ${APP_NAME} ${release.current} to ${release.latest}?`,
    description,
    confirmText: 'Update and restart',
    cancelText: 'Later',
  })
}

async function download(release: UpdateStatus, ask: PromptFn) {
  const { autoUpdater } = await import('electron-updater')
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  const status = await autoUpdater.checkForUpdates()
  if (!status?.isUpdateAvailable || status.updateInfo.version !== release.latest) {
    await manual(release, ask)
    return undefined
  }
  const win = BrowserWindow.getFocusedWindow()
  const progress = ({ percent }: { percent: number }) => {
    if (win && !win.isDestroyed()) {
      win.setProgressBar(percent / 100)
      win.setTitle('Downloading · ' + Math.round(percent) + '%')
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
      win.setTitle(APP_NAME)
    }
  }
  return () => autoUpdater.quitAndInstall(false, true)
}
