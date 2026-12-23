type UpdateSteps = {
  confirm(): Promise<boolean>
  download(): Promise<(() => void) | undefined>
  prepare(): Promise<boolean>
  beforeInstall(): void
}

/** Recheck work after the download, right before shutdown and backup. */
export async function applyDesktopUpdate(steps: UpdateSteps) {
  if (!await steps.confirm()) return
  const install = await steps.download()
  if (!install || !await steps.prepare()) return
  steps.beforeInstall()
  install()
}
