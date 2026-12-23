const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const themeTokens = [
  'background',
  'foreground',
  'muted',
  'muted-foreground',
  'border',
  'primary',
  'primary-foreground',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
]

const VISUALIZE_HEIGHT = 'corvori:visualize:height'
const THEME = 'corvori:visualize:theme'

/** Reads only the public visualization colors from the current chat scope. */
function visualizeTheme(frame: HTMLIFrameElement) {
  const styles = getComputedStyle(frame)
  const colors: Record<string, string> = {}
  for (const token of themeTokens) {
    const name = token.startsWith('chart-') ? token : 'base-' + token
    const color = styles.getPropertyValue('--' + name).trim()
    if (CSS.supports('color', color)) colors['--' + token] = color
  }
  return {
    type: THEME,
    colors,
    scheme: styles.colorScheme === 'dark' ? 'dark' : 'light',
  }
}

type Theme = ReturnType<typeof visualizeTheme>

/** Sets the policy and installs the resize bridge before loading agent markup. */
function visualizeDocument(html: string, theme: Theme) {
  const colors = Object.entries(theme.colors)
    .map(([token, color]) => token + ':' + color)
    .join(';').replaceAll('<', '\\3c ')
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<style>
:root { color-scheme: ${theme.scheme}; ${colors} }
* { box-sizing: border-box }
body { display: flow-root; margin: 0; font: 14px/1.5 system-ui, sans-serif;
  color: var(--foreground, CanvasText); overflow-wrap: anywhere }
img, svg, canvas { max-width: 100% }
:where(button, input, select, textarea) { font: inherit; accent-color: var(--primary) }
:where(button) { padding: .35em .9em; border-radius: 2em;
  border: 1px solid var(--border, ButtonBorder);
  background: var(--background, ButtonFace); color: inherit }
:where(button:enabled:hover) { border-color: var(--primary); cursor: pointer }
:where(button[aria-pressed="true"]) {
  background: var(--primary, Highlight); color: var(--primary-foreground, HighlightText) }
:where(button:disabled) { opacity: .55 }
</style>
<script>
addEventListener('message', event => {
  if (event.source !== parent || event.data?.type !== '${THEME}') return;
  const style = document.documentElement.style;
  style.colorScheme = event.data.scheme;
  for (const [name, value] of Object.entries(event.data.colors)) {
    style.setProperty(name, value);
  }
});
addEventListener('DOMContentLoaded', () => {
  const report = () => parent.postMessage({
    type: '${VISUALIZE_HEIGHT}',
    height: Math.ceil(Math.max(document.body.getBoundingClientRect().height,
      document.body.scrollHeight))
  }, '*');
  new ResizeObserver(report).observe(document.body);
  report();
});
</script></head><body>${html}</body></html>`
}

/** Keeps frame size and theme in sync without resetting interactive state. */
export function mountVisualization(frame: HTMLIFrameElement, html: string) {
  function onResize(event: MessageEvent) {
    if (event.source !== frame.contentWindow || event.origin !== 'null') return
    if (event.data?.type !== VISUALIZE_HEIGHT) return
    const { height } = event.data
    if (!Number.isFinite(height)) return
    frame.style.height = Math.min(1200, Math.max(48, Math.ceil(height))) + 'px'
  }

  function syncTheme() {
    frame.contentWindow?.postMessage(visualizeTheme(frame), '*')
  }

  const observer = new MutationObserver(syncTheme)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  })
  window.addEventListener('stylechange', syncTheme)
  window.addEventListener('message', onResize)
  frame.srcdoc = visualizeDocument(html, visualizeTheme(frame))

  return () => {
    observer.disconnect()
    window.removeEventListener('stylechange', syncTheme)
    window.removeEventListener('message', onResize)
  }
}
