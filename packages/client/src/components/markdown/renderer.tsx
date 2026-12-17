import type { MathMode } from '@/lib/chat'
import { attachmentUrlTransform } from '@/lib/markdown/attachment-link'
import { rehypeBlockSpacing } from '@/lib/markdown/block-spacing'
import { separateQuoteLines } from '@/lib/markdown/blockquote'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import { type MarkdownComponents, remarkCodeMeta, remarkGroup, remarkHighlightQuotes, remarkLiteralHtml, remarkMention, remarkMeta, remarkPreserveIndent, remarkPromoteDisplayMath, remarkSplitImages } from '@/lib/markdown/remark'
import { sanitizeSchema } from '@/lib/markdown/sanitize'
import { cn } from '@/lib/utils'
import { dedent } from '@cv/core/utils/strings'
import type React from 'react'
import { useMemo } from 'react'
import Markdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkToc from 'remark-toc'

import { Surface } from '../ui'
import { MarkdownGroup } from './group'
import { MarkdownMeta } from './meta'
import { H2AnchorHash, MarkdownVariants } from './variants'

type MarkdownProps = Parameters<typeof Markdown>[0]
type RemarkPlugin = NonNullable<MarkdownProps['remarkPlugins']>[number]
type RehypePlugin = NonNullable<MarkdownProps['rehypePlugins']>[number]

const REMARK_PRESERVE_INDENT_SOFT: RemarkPlugin = [
  remarkPreserveIndent,
  { softBreaks: true },
]
const REMARK_PRESERVE_INDENT_HARD: RemarkPlugin = [
  remarkPreserveIndent,
  { softBreaks: false },
]
const REMARK_MATH_DOUBLE: RemarkPlugin = [
  remarkMath,
  { singleDollarTextMath: false },
]
const BASE_REHYPE_PLUGINS: RehypePlugin[] = [
  rehypeRaw,
  [rehypeSanitize, sanitizeSchema],
  rehypeSlug,
  rehypeBlockSpacing,
]

export type MarkdownRendererProps = MarkdownProps & {
  components?: MarkdownComponents
  enableBreaks?: boolean
  enableGroups?: boolean // enable code/media grouping
  enableMeta?: boolean // enable metadata parsing like theme color extraction
  mathMode?: MathMode
  enableAnchorHashes?: boolean
  remarkPlugins?: MarkdownProps['remarkPlugins']
  rehypePlugins?: MarkdownProps['rehypePlugins']
}

export type MarkdownSurfaceProps =
  & Omit<MarkdownRendererProps, 'children'>
  & Pick<React.ComponentProps<typeof Surface>, 'ref' | 'children' | 'className'>
  & {
    content?: string
  }

export function MarkdownRenderer({
  components,
  enableBreaks,
  enableGroups,
  enableMeta,
  mathMode,
  enableAnchorHashes,
  remarkPlugins: extraRemarkPlugins,
  rehypePlugins: extraRehypePlugins,
  urlTransform = attachmentUrlTransform,
  children,
  ...props
}: MarkdownRendererProps) {
  const mathEnabled = !!mathMode && mathMode !== 'off'
  const content = useMemo(() => {
    const markdown = mathEnabled && children
      ? normalizeMathDelimiters(children)
      : children
    return markdown ? separateQuoteLines(markdown) : markdown
  }, [children, mathEnabled])

  const remarkPlugins = useMemo(() => {
    const mathPlugin: RemarkPlugin = mathMode === 'double'
      ? REMARK_MATH_DOUBLE
      : remarkMath
    const plugins: RemarkPlugin[] = [
      enableBreaks ? REMARK_PRESERVE_INDENT_SOFT : REMARK_PRESERVE_INDENT_HARD, // runs first
      remarkLiteralHtml as RemarkPlugin,
      remarkToc,
      remarkSplitImages,
      remarkCodeMeta,
      remarkMention, // order matters
      remarkHighlightQuotes,
      ...(mathEnabled ? [mathPlugin, remarkPromoteDisplayMath] : []),
      ...(enableBreaks ? [remarkBreaks] : []),
      remarkGfm,
    ]
    if (enableGroups) plugins.push(remarkGroup)
    if (enableMeta) plugins.push(remarkMeta)
    // Extra plugins appended last so they see the fully-processed AST
    if (extraRemarkPlugins?.length) {
      plugins.push(...extraRemarkPlugins)
    }
    return plugins
  }, [
    enableBreaks,
    enableGroups,
    enableMeta,
    mathEnabled,
    mathMode,
    extraRemarkPlugins,
  ])

  const rehypePlugins = useMemo(
    () =>
      extraRehypePlugins?.length
        ? [...BASE_REHYPE_PLUGINS, ...extraRehypePlugins]
        : BASE_REHYPE_PLUGINS,
    [extraRehypePlugins],
  )

  const mergedComponents = useMemo(() => {
    if (!enableGroups && !enableMeta && !enableAnchorHashes && !components) {
      return MarkdownVariants.default
    }
    const resolved: MarkdownComponents = { ...MarkdownVariants.default }
    if (enableGroups) resolved['md-group'] = MarkdownGroup
    if (enableMeta) resolved['md-meta'] = MarkdownMeta
    if (enableAnchorHashes) resolved.h2 = H2AnchorHash
    return components ? { ...resolved, ...components } : resolved
  }, [enableGroups, enableMeta, enableAnchorHashes, components])

  return (
    <Markdown
      components={mergedComponents}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      urlTransform={urlTransform}
      {...props}
    >
      {content}
    </Markdown>
  )
}

export function MarkdownSurface({
  content,
  children,
  className,
  ...props
}: MarkdownSurfaceProps) {
  return (
    <Surface className={cn('size-full p-5 wrap-anywhere', className)}>
      {children}
      <MarkdownRenderer {...props}>{content}</MarkdownRenderer>
    </Surface>
  )
}

export function MarkdownSnippet(props: MarkdownRendererProps) {
  return <MarkdownRenderer components={MarkdownVariants.slim} {...props} />
}

export function md(
  strings: TemplateStringsArray | string,
  ...values: unknown[]
): React.ReactElement {
  return <MarkdownSnippet>{dedent(strings, ...values)}</MarkdownSnippet>
}
