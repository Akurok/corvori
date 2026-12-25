import { MarkdownVariants } from '@/components/markdown/variants'
import { attachmentUrlTransform } from '@/lib/markdown/attachment-link'
import type { Components } from 'react-markdown'
import Markdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

const interactiveComponents: Components = {
  a: MarkdownVariants.default.a,
  img: ({ alt }) => alt,
  pre: ({ children }) => <pre className='whitespace-pre-wrap'>{children}</pre>,
}

const staticComponents: Components = {
  ...interactiveComponents,
  a: ({ children }) => <span className='underline'>{children}</span>,
}

type NotificationMarkdownProps = {
  children: string
  interactive?: boolean
}

/** Keeps Markdown legible within a small, line-clamped preview. */
export function NotificationMarkdown({
  children,
  interactive = true,
}: NotificationMarkdownProps) {
  return (
    <div
      className={interactive
        ? '[&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_a]:relative [&_a]:z-2 [&_ol]:ms-4 [&_ol]:list-decimal [&_ul]:ms-4 [&_ul]:list-disc'
        : '[&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_ol]:ms-4 [&_ol]:list-decimal [&_ul]:ms-4 [&_ul]:list-disc'}
    >
      <Markdown
        components={interactive ? interactiveComponents : staticComponents}
        disallowedElements={['hr', 'section', 'sup']}
        remarkPlugins={[remarkGfm, remarkBreaks]}
        skipHtml
        urlTransform={attachmentUrlTransform}
      >
        {children}
      </Markdown>
    </div>
  )
}
