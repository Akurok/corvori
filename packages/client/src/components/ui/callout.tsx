import { cn } from '@/lib/utils'
import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

export const calloutVariants = cva('min-w-0 space-y-1 border-l-2 py-0.5 pl-3', {
  variants: {
    tone: {
      neutral: 'border-m3-outline/50',
      primary: 'border-m3-primary/60',
      secondary: 'border-m3-secondary/60',
      tertiary: 'border-m3-tertiary/60',
      warning: 'border-warning/75',
      error: 'border-m3-error/70',
    },
  },
  defaultVariants: {
    tone: 'neutral',
  },
})

export const calloutLabelVariants = cva(
  "flex items-center gap-1.5 text-xs font-medium [&_svg:not([class*='size-'])]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      tone: {
        neutral: 'text-m3-on-surface-variant',
        primary: 'text-m3-primary',
        secondary: 'text-m3-secondary',
        tertiary: 'text-m3-tertiary',
        warning: 'text-warning',
        error: 'text-m3-error',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
)

export type CalloutTone = NonNullable<VariantProps<typeof calloutVariants>['tone']>

export type CalloutProps = React.ComponentProps<'section'> & {
  tone?: CalloutTone
  icon?: React.ReactNode
  label?: React.ReactNode
  bodyClassName?: string
}

/** Left-accented section with an optional icon and label. */
export function Callout({
  tone = 'neutral',
  icon,
  label,
  className,
  bodyClassName,
  children,
  ...props
}: CalloutProps) {
  return (
    <section
      data-slot='callout'
      data-tone={tone}
      className={cn(calloutVariants({ tone }), className)}
      {...props}
    >
      {(icon || label) && (
        <div className={calloutLabelVariants({ tone })}>
          {icon}
          {label && <span className='min-w-0 truncate'>{label}</span>}
        </div>
      )}
      <div className={cn('min-w-0', bodyClassName)}>{children}</div>
    </section>
  )
}
