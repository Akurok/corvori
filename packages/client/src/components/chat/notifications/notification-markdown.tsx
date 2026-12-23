import { MarkdownVariants } from '@/components/markdown/variants'
import { attachmentUrlTransform } from '@/lib/markdown/attachment-link'
import type { Components } from 'react-markdown'
import Markdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

const components: Components = {
  a: MarkdownVariants.default.a,
  img: ({ alt }) => alt,
  pre: ({ children }) => <pre className='whitespace-pre-wrap'>{children}</pre>,
}

/** Keeps Markdown legible within a small, line-clamped preview. */
export function NotificationMarkdown({ children }: { children: string }) {
  return (
    <div className='[&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_a]:relative [&_a]:z-2 [&_ol]:ms-4 [&_ol]:list-decimal [&_ul]:ms-4 [&_ul]:list-disc'>
      <Markdown
        components={components}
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
