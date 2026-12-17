import { isKatexLoaded, loadKatex, renderMathHtml } from '@/lib/katex/render'
import { useEffect, useState } from 'react'

/** Whether a `code` element's className marks it as math */
export function matchMathClass(className?: string): boolean | null {
  if (!className) return null
  if (/\bmath-display\b/.test(className)) return true
  if (/\bmath-inline\b/.test(className)) return false
  return null
}

/** Renders LaTeX via the shared lazily-loaded KaTeX cache. */
export function KatexMath({
  latex,
  display,
}: {
  latex: string
  display: boolean
}) {
  const [ready, setReady] = useState(isKatexLoaded)

  useEffect(() => {
    if (ready) return
    let active = true
    void loadKatex().then(() => {
      if (active) setReady(true)
    })
    return () => {
      active = false
    }
  }, [ready])

  return (
    <span
      className={display ? 'katex-display-wrap' : 'katex-inline-wrap'}
      dangerouslySetInnerHTML={{ __html: renderMathHtml(latex, display) }}
    />
  )
}
