import type { RippleButtonProps } from '@/components/ui'
import { RippleButton, useOptionalSidebar } from '@/components/ui'
import { SquarePenIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type { MouseEvent } from 'react'

export type SessionOptionsProps = Omit<RippleButtonProps, 'variant' | 'size'> & {
  collapsed?: boolean
}

export function NewSessionButton({
  collapsed,
  onClick,
  className,
  ...props
}: SessionOptionsProps) {
  const sidebar = useOptionalSidebar()

  function handleClick(ev: MouseEvent<HTMLButtonElement>) {
    onClick?.(ev)
    sidebar?.close()
  }

  return (
    <RippleButton
      variant={collapsed ? 'stealth' : 'outline'}
      size={collapsed ? 'icon' : 'sm'}
      onClick={handleClick}
      className={cn(
        collapsed
          ? 'text-muted-foreground'
          : 'h-11 w-full justify-center font-bold',
        className,
      )}
      {...props}
    >
      <SquarePenIcon />
      {!collapsed && 'New Session'}
    </RippleButton>
  )
}
