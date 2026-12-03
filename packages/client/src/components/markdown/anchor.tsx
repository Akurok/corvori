import { scrollToId } from '@/lib/utils'
import { useLocation } from 'wouter'

import { T } from '../ui'

export function MarkdownAnchor({
  href,
  ...props
}: {
  href: string
} & React.HTMLAttributes<HTMLAnchorElement>) {
  const [, navigate] = useLocation()
  return (
    <T.a
      href={href}
      {...props}
      onClick={(e) => {
        e.preventDefault()
        const id = decodeURIComponent(href.slice(1))
        if (id && scrollToId(id, true)) {
          navigate(location.pathname + location.search + href)
        }
        props.onClick?.(e)
      }}
    />
  )
}
