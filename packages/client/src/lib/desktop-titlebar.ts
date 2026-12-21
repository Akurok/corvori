/** Identify window chrome independently of the privileged local bridge. */
export const desktopPlatform = typeof navigator === 'undefined'
  ? undefined
  : /\bCorvoriDesktop\/(darwin|win32|linux)\b/.exec(navigator.userAgent)?.[1]

export function installTitlebar() {
  if (!desktopPlatform) return
  const root = document.documentElement
  root.dataset.desktop = desktopPlatform
  if (desktopPlatform === 'darwin') return

  // Keep the system caption icons legible when the app overrides the OS theme.
  const theme = document.createElement('meta')
  theme.name = 'theme-color'
  const update = () => {
    theme.content = root.classList.contains('dark') ? '#000000' : '#ffffff'
  }
  update()
  document.head.append(theme)
  new MutationObserver(update).observe(root, { attributeFilter: ['class'] })
}
