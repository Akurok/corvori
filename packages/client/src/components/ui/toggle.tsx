import { cn } from '@/lib/utils'
import { mergeProps } from '@base-ui/react/merge-props'
import { Toggle as TogglePrimitive } from '@base-ui/react/toggle'
import { useReducedMotion } from 'framer-motion'
import { useState } from 'react'

import { RippleButton, type RippleButtonProps } from './ripple-button'

export const togglePressInset = 4

type ToggleProps = React.ComponentProps<typeof TogglePrimitive> & {
  size?: 'sm'
  restingWidth?: string
  pressedVariant?: 'primary' | 'surface'
}

export function Toggle({
  children,
  className,
  size,
  restingWidth,
  pressedVariant = 'primary',
  ...props
}: ToggleProps) {
  const reducedMotion = useReducedMotion()
  const [isActive, setActive] = useState(false)
  const padding = size === 'sm' ? 8 : 16
  // Size the content so the animated padding can expand the whole button.
  const minWidth = restingWidth && `calc(${restingWidth} - ${2 * padding}px)`

  return (
    <TogglePrimitive
      data-slot='toggle'
      render={(renderProps, { pressed }) => {
        const hPadding = padding + (isActive ? togglePressInset : 0)
        const restingRadius = size === 'sm' ? 16 : 20
        const borderRadius = pressed || isActive ? restingRadius - 8 : restingRadius

        return (
          <RippleButton
            data-toggle-padding={padding}
            variant='surface'
            rippleVariant={pressed ? pressedVariant : 'surface'}
            className={cn(
              "focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive inline-flex items-center justify-center gap-2 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-1 disabled:pointer-events-none disabled:opacity-50 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
              'active:bg-m3-surface-container',
              pressedVariant === 'surface'
                ? 'data-pressed:bg-m3-surface-container-highest'
                : 'data-pressed:bg-m3-primary data-pressed:text-m3-on-primary',
              size === 'sm' ? 'h-8 py-1 text-xs' : 'h-11 py-2',
              'rounded-[unset] px-[unset]',
              pressed ? 'transition-none' : 'transition-colors',
              className,
            )}
            style={{
              borderRadius,
              paddingLeft: hPadding,
              paddingRight: hPadding,
            }}
            animate={{
              borderRadius,
              paddingLeft: hPadding,
              paddingRight: hPadding,
            }}
            transition={reducedMotion
              ? { duration: 0 }
              : { type: 'spring', damping: 30, stiffness: 600 }}
            {...(renderProps as RippleButtonProps)}
          >
            <span
              data-toggle-content=''
              className='inline-flex items-center justify-center gap-2'
              style={{ minWidth }}
            >
              {children}
            </span>
          </RippleButton>
        )
      }}
      {...mergeProps(props, {
        onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
          if (event.isPrimary) setActive(true)
        },
        onPointerUp: () => setActive(false),
        onPointerCancel: () => setActive(false),
        onPointerLeave: () => setActive(false),
      })}
    />
  )
}
