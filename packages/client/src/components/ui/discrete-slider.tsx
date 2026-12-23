import { cn } from '@/lib/utils'
import { Slider } from '@base-ui/react/slider'
import { useId } from 'react'

type Side = 'before' | 'after'
type Stop<Value> = { value: Value; label: string; valueText: string }
type Endpoint<Value> = { label: string; value: Value }

type DiscreteRangeSliderProps<Value> = {
  stops: readonly Stop<Value>[]
  before: Endpoint<Value>
  after: Endpoint<Value>
  onValueChange: (side: Side, value: Value) => void
  onValueCommitted?: (side: Side, value: Value) => void
}

/** Puts two independently snapped sliders on a shared track with a fixed center. */
export function DiscreteRangeSlider<Value>({
  stops,
  before,
  after,
  onValueChange,
  onValueCommitted,
}: DiscreteRangeSliderProps<Value>) {
  if (stops.length < 2) return null
  const outer = stops.at(-1)?.label
  return (
    <div className='flex flex-col gap-1'>
      <div className='relative grid grid-cols-2' data-slot='discrete-range-slider'>
        <div
          aria-hidden='true'
          className='bg-m3-surface-container-highest pointer-events-none absolute inset-x-2 bottom-3 h-1 rounded-full'
        />
        <div
          aria-hidden='true'
          className='bg-m3-outline pointer-events-none absolute bottom-1 left-1/2 z-10 h-5 w-px'
        />
        <SliderHalf
          side='before'
          stops={[...stops].reverse()}
          endpoint={before}
          onValueChange={onValueChange}
          onValueCommitted={onValueCommitted}
        />
        <SliderHalf
          side='after'
          stops={stops}
          endpoint={after}
          onValueChange={onValueChange}
          onValueCommitted={onValueCommitted}
        />
      </div>
      <div
        aria-hidden='true'
        className='text-muted-foreground grid grid-cols-3 text-xs'
      >
        <span>{outer}</span>
        <span className='text-center'>{stops[0].label}</span>
        <span className='text-right'>{outer}</span>
      </div>
    </div>
  )
}

type SliderHalfProps<Value> =
  & Pick<DiscreteRangeSliderProps<Value>, 'stops' | 'onValueChange' | 'onValueCommitted'>
  & { side: Side; endpoint: Endpoint<Value> }

function SliderHalf<Value>(
  { side, stops, endpoint, onValueChange, onValueCommitted }: SliderHalfProps<Value>,
) {
  const labelId = useId()
  const before = side === 'before'
  const last = stops.length - 1
  const home = before ? last : 0
  const found = stops.findIndex((stop) => stop.value === endpoint.value)
  const index = found < 0 ? home : found
  const fill = index === home
    ? '0'
    : `calc(${100 * Math.abs(index - home) / last}% + 0.5rem)`
  return (
    <Slider.Root
      min={0}
      max={last}
      step={1}
      largeStep={1}
      value={index}
      onValueChange={(next) => onValueChange(side, stops[next].value)}
      onValueCommitted={(next) => onValueCommitted?.(side, stops[next].value)}
      className={cn(
        'relative row-span-3 grid min-w-0 grid-rows-subgrid text-sm leading-tight',
        !before && 'text-right',
      )}
    >
      <span id={labelId} className='px-0.5'>{endpoint.label}</span>
      <span
        aria-hidden='true'
        className='text-muted-foreground px-0.5 whitespace-nowrap tabular-nums'
      >
        {stops[index].valueText}
      </span>
      <Slider.Control className='flex h-7 touch-none items-center px-2'>
        <Slider.Track
          data-slot='discrete-slider-track'
          data-side={side}
          className='relative h-1 w-full'
        >
          <div
            aria-hidden='true'
            className={cn('bg-m3-primary absolute h-full rounded-full',
              before ? '-right-2' : '-left-2')}
            style={{ width: fill }}
          />
          <div
            aria-hidden='true'
            className='absolute inset-0 flex items-center justify-between'
          >
            {stops.map((stop) => (
              <span key={stop.label} className='bg-m3-outline size-0.5 rounded-full' />
            ))}
          </div>
          <Slider.Thumb
            aria-labelledby={labelId}
            getAriaValueText={(_, next) => stops[next].valueText}
            className='border-m3-primary bg-popover focus-visible:outline-ring size-3.5 rounded-full border-2 focus-visible:outline-2 focus-visible:outline-offset-2'
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  )
}
