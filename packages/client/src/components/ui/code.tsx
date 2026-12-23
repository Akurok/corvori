import { useCode } from '@/hooks/code'
import { useDebouncedState } from '@/hooks/debounce'
import { diffGutters, parseDiffLines } from '@/lib/shiki/diff'
import { diffTextParts } from '@/lib/shiki/intraline'
import { cn } from '@/lib/utils'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { CopyButton } from './copy-button'
import { LoadingIndicator } from './loading-indicator'
import { Surface } from './surface'

export type CodeProps = CodeContainerProps & {
  text?: string
  language?: string
  delay?: number
  noCopyButton?: boolean
  noLoadingIndicator?: boolean
  /** Whether to apply syntax highlighting. */
  highlighting?: boolean
}

export type CodeContainerProps = React.HTMLAttributes<HTMLDivElement> & {
  innerClassName?: string
  innerStyle?: React.CSSProperties
  copyValue?: string
  lineNumberValue?: string
  hugParent?: boolean
  wordWrap?: boolean
  lineNumbers?: boolean
  /** Use edge-to-edge rows for a unified diff. */
  diff?: boolean
}

export function Code({
  text,
  language = 'typescript',
  delay = 0,
  noCopyButton = false,
  noLoadingIndicator = false,
  diff = false,
  highlighting = true,
  ...props
}: CodeProps) {
  const [debouncedText, setDebouncedText] = useDebouncedState(text, delay)
  const code = useCode(highlighting ? debouncedText : undefined, language, diff)

  useEffect(() => {
    setDebouncedText(text)
  }, [text, setDebouncedText])

  const showPlainDiff = !code && diff && text !== undefined
  if (!highlighting || showPlainDiff) {
    return (
      <CodeContainer
        diff={diff}
        copyValue={noCopyButton ? undefined : text}
        lineNumberValue={text}
        {...props}
      >
        <PlainCode text={text ?? ''} diff={diff} />
      </CodeContainer>
    )
  }

  if (!code) {
    return (
      <CodePlaceholder
        text={text}
        noLoadingIndicator={noLoadingIndicator}
        {...props}
      />
    )
  }

  return (
    <CodeContainer
      diff={diff}
      dangerouslySetInnerHTML={{ __html: code }}
      copyValue={noCopyButton ? undefined : text}
      lineNumberValue={text}
      {...props}
    />
  )
}

export function CodeContainer({
  children,
  className,
  innerClassName,
  innerStyle,
  copyValue,
  lineNumberValue,
  dangerouslySetInnerHTML,
  hugParent = false,
  wordWrap = false,
  lineNumbers = false,
  diff = false,
  ...props
}: CodeContainerProps) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const surfaceInset = useCodeSurfaceInset(surfaceRef, {
    enabled: Boolean(copyValue),
    content: dangerouslySetInnerHTML?.__html ?? copyValue,
    wordWrap,
    lineNumbers,
    diff,
    innerClassName,
  })

  const lineNumberSource = lineNumberValue ?? copyValue
  const lineNumberDigits = lineNumbers && lineNumberSource
    ? Math.max(2, String(lineNumberSource.split('\n').length).length)
    : undefined

  const codeSurfaceStyle = lineNumberDigits
    ? ({
      '--line-number-digits': lineNumberDigits,
      ...innerStyle,
    } as React.CSSProperties)
    : innerStyle

  const surfaceClassName = cn(
    copyValue && 'col-start-1 row-start-1',
    copyValue && !diff && 'pr-12',
    diff && 'bg-m3-surface-container rounded-md p-0',
    wordWrap
      && 'overflow-x-hidden wrap-anywhere whitespace-pre-wrap [&_.line]:wrap-anywhere [&_code]:wrap-anywhere [&_code]:whitespace-pre-wrap [&_pre]:wrap-anywhere [&_pre]:whitespace-pre-wrap',
    lineNumbers && 'shiki-numbered',
    innerClassName,
  )

  // Prettier removes this...
  const newline = '\n'

  return (
    <div
      data-slot='code-container'
      className={cn(
        'group/code relative isolate grid min-h-17 items-center overflow-clip rounded-2xl',
        !hugParent && 'max-w-[calc(100%-var(--spacing)*5)]',
        diff && 'min-h-0 items-stretch rounded-md',
        className,
      )}
      {...props}
    >
      {dangerouslySetInnerHTML
        ? (
          <CodeSurface
            ref={surfaceRef}
            data-word-wrap={wordWrap || undefined}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: needed for Shiki to work
            dangerouslySetInnerHTML={dangerouslySetInnerHTML}
            className={surfaceClassName}
            style={codeSurfaceStyle}
          />
        )
        : (
          <CodeSurface
            ref={surfaceRef}
            data-word-wrap={wordWrap || undefined}
            className={surfaceClassName}
            style={codeSurfaceStyle}
          >
            {children}
          </CodeSurface>
        )}
      {copyValue && (
        <div
          data-slot='code-copy-overlay'
          className={cn(
            'pointer-events-none z-10 col-start-1 row-start-1 flex justify-end self-stretch',
            copyValue.includes(newline) ? 'items-start' : 'items-center',
          )}
          style={surfaceInset.top || surfaceInset.right || surfaceInset.bottom
            ? {
              paddingTop: surfaceInset.top || undefined,
              paddingRight: surfaceInset.right || undefined,
              paddingBottom: surfaceInset.bottom || undefined,
            }
            : undefined}
        >
          <CopyButton
            value={copyValue}
            className={cn(
              'bg-m3-surface-container/90 pointer-events-auto mr-2 opacity-0 backdrop-blur-sm group-hover/code:opacity-100 [@media(hover:none)]:opacity-100',
              copyValue.includes(newline) && 'sticky top-2 my-2',
            )}
            tooltipSide='left'
          />
        </div>
      )}
    </div>
  )
}

/**
 * Renders raw code using the same `.shiki`/`.line` structure Shiki emits.
 * This allows pre-highlighted code to render exactly the same.
 */
export function PlainCode({
  text,
  diff = false,
}: {
  text: string
  diff?: boolean
}) {
  const parsed = useMemo(
    () => (diff ? parseDiffLines(text) : undefined),
    [diff, text],
  )
  const lines = (parsed?.code ?? text).split('\n')
  const gutters = parsed ? diffGutters(parsed.lines, parsed.hasHunks) : []
  return (
    <pre
      className={cn('shiki', diff && 'shiki-diff')}
      style={diff
        ? ({
          '--code-gutter-chars': gutters[0]?.length ?? 1,
        } as React.CSSProperties)
        : undefined}
    >
      <code>
        {lines.map((line, index) => {
          const type = parsed?.lines[index]?.type
          return (
            <Fragment key={index}>
              <span
                className={cn(
                  'line',
                  type && type !== 'context' && `diff-${type}`,
                )}
                data-gutter={diff ? gutters[index] : undefined}
              >
                <span
                  className="code-gutter"
                  aria-hidden="true"
                  data-gutter={diff ? gutters[index] : undefined}
                />
                <span className="code-content">
                  {diff
                    ? diffTextParts(line, parsed?.lines[index]?.changes).map(
                        (part, index) =>
                          part.changed ? (
                            <span key={index} className="diff-change">
                              {part.text}
                            </span>
                          ) : (
                            part.text
                          ),
                      )
                    : line}
                </span>
              </span>
              {index < lines.length - 1 ? '\n' : null}
            </Fragment>
          )
        })}
      </code>
    </pre>
  )
}

function CodeSurface({
  className,
  ...props
}: { className?: string } & React.ComponentProps<'div'>) {
  return (
    <Surface
      data-slot='code-surface'
      className={cn(
        'w-full min-w-0 overflow-auto p-4 text-sm outline-none focus:outline-none focus-visible:outline-none [&>pre]:bg-transparent [&>pre]:outline-none',
        className,
      )}
      {...props}
    />
  )
}

const OVERLAY_SCROLLBAR_CLEARANCE = 10

type SurfaceInset = {
  top: number
  right: number
  bottom: number
}

const ZERO_INSET: SurfaceInset = { top: 0, right: 0, bottom: 0 }

/** Computes layout scrollbar width or overlay fallback for one scrollable axis. */
function axisScrollbarInset(rawTrack: number, scrollable: boolean): number {
  // Ignore 1px subpixel rounding jitter at fractional display scales.
  if (rawTrack > 1) return rawTrack
  return scrollable ? OVERLAY_SCROLLBAR_CLEARANCE : 0
}

/** Measures border and scrollbar insets so overlay controls stay inside the scrollport. */
function measureSurfaceInset(surface: HTMLElement): SurfaceInset {
  if (surface.offsetWidth === 0 && surface.offsetHeight === 0) return ZERO_INSET

  const style = getComputedStyle(surface)
  const borderTop = parseFloat(style.borderTopWidth) || 0
  const borderRight = parseFloat(style.borderRightWidth) || 0
  const borderBottom = parseFloat(style.borderBottomWidth) || 0

  const rawRight = surface.offsetWidth - surface.clientLeft - surface.clientWidth
    - borderRight
  const rawBottom = surface.offsetHeight - surface.clientTop - surface.clientHeight
    - borderBottom

  return {
    top: borderTop,
    right: borderRight
      + axisScrollbarInset(rawRight, surface.scrollHeight > surface.clientHeight + 1),
    bottom: borderBottom
      + axisScrollbarInset(rawBottom, surface.scrollWidth > surface.clientWidth + 1),
  }
}

type SurfaceInsetOptions = {
  enabled: boolean
  content?: unknown
  wordWrap: boolean
  lineNumbers: boolean
  diff: boolean
  innerClassName?: string
}

/** Tracks the code surface's border and scrollbar insets while a copy button is shown. */
function useCodeSurfaceInset(
  surfaceRef: React.RefObject<HTMLDivElement | null>,
  { enabled, content, wordWrap, lineNumbers, diff, innerClassName }: SurfaceInsetOptions,
): SurfaceInset {
  const [inset, setInset] = useState<SurfaceInset>(ZERO_INSET)

  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!enabled || !surface) return

    const update = () => {
      const next = measureSurfaceInset(surface)
      setInset((current) =>
        current.top === next.top
          && current.right === next.right
          && current.bottom === next.bottom
          ? current
          : next
      )
    }

    update()

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(surface)
    if (surface.firstElementChild) observer.observe(surface.firstElementChild)

    return () => observer.disconnect()
  }, [surfaceRef, enabled, content, wordWrap, lineNumbers, diff, innerClassName])

  return enabled ? inset : ZERO_INSET
}

function CodePlaceholder({
  text,
  className,
  noLoadingIndicator = false,
  hugParent = false,
  wordWrap = false,
  lineNumbers = false,
  innerClassName,
}: {
  text?: string
  className?: string
  noLoadingIndicator?: boolean
  hugParent?: boolean
  wordWrap?: boolean
  lineNumbers?: boolean
  innerClassName?: string
  innerStyle?: React.CSSProperties
}) {
  const heightClass = innerClassName
    ?.split(' ')
    .find((c) => /^(max-)?h-\d+$/.test(c))

  const heightValue = heightClass?.replace(/(h|max-h)-/, '')
  const heightProp = heightClass?.startsWith('max-h-') ? 'maxHeight' : 'height'

  return (
    <CodeContainer
      className={className}
      innerClassName={cn(
        !noLoadingIndicator && 'flex items-center justify-center p-8',
        innerClassName,
      )}
      innerStyle={heightValue
        ? {
          [heightProp]: `calc(var(--spacing) * ${heightValue})`,
        }
        : undefined}
      hugParent={hugParent}
      wordWrap={wordWrap}
      lineNumbers={lineNumbers}
      lineNumberValue={text}
    >
      {noLoadingIndicator ? <pre>{text}</pre> : <LoadingIndicator />}
    </CodeContainer>
  )
}
