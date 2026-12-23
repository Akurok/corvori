import { cn } from '@/lib/utils'

type FadingGradientProps = React.ComponentProps<'div'> & {
  side?: 'top' | 'bottom'
}

export function FadingGradient(
  { side = 'bottom', className, ...props }: FadingGradientProps,
) {
  return (
    <div
      {...props}
      className={cn(
        'from-background pointer-events-none absolute inset-x-0 h-8',
        side === 'top'
          ? 'bg-scrim-to-b top-0 rounded-t-xl'
          : 'bg-scrim-to-t bottom-0 rounded-b-xl',
        className,
      )}
      aria-hidden='true'
    />
  )
}
