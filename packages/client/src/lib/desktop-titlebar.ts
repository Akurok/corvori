/** Identify window chrome independently of the privileged local bridge. */
export const desktopPlatform = typeof navigator === 'undefined'
  ? undefined
  : /\bCorvoriDesktop\/(darwin|win32|linux)\b/.exec(navigator.userAgent)?.[1]

export function installTitlebar() {
  if (!desktopPlatform) return
  const root = document.documentElement
  root.dataset.desktop = desktopPlatform

  // Match Electron's resize background and caption buttons to the app theme.
  const theme = document.createElement('meta')
  theme.name = 'theme-color'
  const update = () => {
    theme.content = getComputedStyle(document.body).backgroundColor
  }
  update()
  document.head.append(theme)
  window.addEventListener('stylechange', update)
  new MutationObserver(update).observe(root, { attributeFilter: ['class'] })
}
