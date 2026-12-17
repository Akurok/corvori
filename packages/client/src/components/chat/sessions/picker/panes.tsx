import { motion, useReducedMotion } from 'framer-motion'
import { useState } from 'react'

type PickerPanesProps = {
  compact: boolean
  showModels: boolean
  agents: React.ReactNode
  models: React.ReactNode
}

const paneClass = 'flex min-h-0 min-w-0 flex-col gap-2 p-2.5'

export function PickerPanes({ compact, showModels, agents, models }: PickerPanesProps) {
  const reduceMotion = useReducedMotion()
  const hideAgents = compact && showModels
  const hideModels = compact && !showModels
  const [modelsMounted, setModelsMounted] = useState(!hideModels)
  if (!hideModels && !modelsMounted) setModelsMounted(true)

  return (
    <div className='min-h-0 flex-1 overflow-clip'>
      <motion.div
        className='flex h-full min-w-0'
        initial={false}
        animate={{ x: hideAgents ? '-100%' : '0%' }}
        transition={{ duration: reduceMotion || !compact ? 0 : 0.22, ease: 'easeOut' }}
      >
        <section
          aria-label='Agents'
          inert={hideAgents}
          aria-hidden={hideAgents || undefined}
          className={`${paneClass} ${compact ? 'w-full shrink-0' : 'basis-[44%]'}`}
        >
          {agents}
        </section>
        <section
          aria-label='Models'
          inert={hideModels}
          aria-hidden={hideModels || undefined}
          className={`${paneClass} ${
            compact ? 'w-full shrink-0' : 'border-border flex-1 border-l'
          }`}
        >
          {modelsMounted ? models : null}
        </section>
      </motion.div>
    </div>
  )
}
