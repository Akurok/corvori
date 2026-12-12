import { DiscreteRangeSlider } from '@/components/ui/discrete-slider'
import { LabeledCheckbox } from '@/components/ui/labeled-checkbox'
import { REWORD_CONTEXT_STOPS, type RewordContext } from '@cv/core/reword'

const CONTEXT_STOPS = REWORD_CONTEXT_STOPS.map((value) => {
  const label = value === 'full' ? 'Full' : value === 0 ? '0' : `${value / 1024}k`
  return { value, label, valueText: value === 'full' ? label : `${label} tokens` }
})

type RewordContextControlsProps = {
  document?: boolean
  context: RewordContext
  update: (patch: Partial<RewordContext>, commit?: boolean) => void
}

export function RewordContextControls(
  { context, update, document }: RewordContextControlsProps,
) {
  return (
    <fieldset className='min-w-0 space-y-1'>
      <legend className='text-sm font-medium'>Context</legend>
      {!document && (
        <LabeledCheckbox
          size='sm'
          checked={context.includeFullMessage}
          onCheckedChange={(includeFullMessage) => update({ includeFullMessage })}
        >
          Include the full message
        </LabeledCheckbox>
      )}
      <DiscreteRangeSlider
        stops={CONTEXT_STOPS}
        before={{
          label: document ? 'Before selection' : 'Earlier messages',
          value: context.before,
        }}
        after={{
          label: document ? 'After selection' : 'Later messages',
          value: context.after,
        }}
        onValueChange={(side, value) => update({ [side]: value }, false)}
        onValueCommitted={(side, value) => update({ [side]: value })}
      />
    </fieldset>
  )
}
