import { RippleButton, type RippleButtonProps } from '@/components/ui'
import { SearchIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'

import { useChatSearch } from './chat-search-context'

export type SearchHistoryButtonProps = RippleButtonProps & {
  collapsed?: boolean
}

export function SearchHistoryButton({
  collapsed = false,
  onClick,
  ...props
}: SearchHistoryButtonProps) {
  const { open } = useChatSearch()

  return (
    <RippleButton
      aria-label={collapsed ? 'Search' : undefined}
      {...props}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) open()
      }}
      variant='stealth'
      size={!collapsed ? 'default' : 'icon'}
      className={cn(
        'text-muted-foreground rounded-full',
        !collapsed && 'h-11 w-full justify-center rounded-md font-bold',
      )}
    >
      <SearchIcon />
      {!collapsed && <span>Search</span>}
    </RippleButton>
  )
}
