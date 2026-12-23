import type { IconSvgElement } from '@hugeicons/react'
import { useEffect, useState } from 'react'

export type IconData = {
  name: string
  tags: string[]
  icon: IconSvgElement
}

type IconCatalog = {
  icons: IconData[]
  byName: ReadonlyMap<string, IconSvgElement>
}

let cachedCatalog: IconCatalog | undefined
let pendingCatalog: Promise<IconCatalog> | undefined

async function fetchIconCatalog(): Promise<IconCatalog> {
  const response = await fetch('/assets/misc/icons-data.json')
  if (!response.ok) throw new Error('Could not load the icon catalog')
  const icons: IconData[] = await response.json()
  cachedCatalog = { icons, byName: new Map(icons.map(({ name, icon }) => [name, icon])) }
  return cachedCatalog
}

/** Load the catalog once, when someone opens the picker or renders a custom icon. */
export function useIconCatalog(enabled: boolean) {
  const [catalog, setCatalog] = useState<IconCatalog | 'error' | undefined>(() =>
    cachedCatalog
  )

  useEffect(() => {
    if (!enabled) return
    pendingCatalog ??= fetchIconCatalog().catch((error) => {
      pendingCatalog = undefined
      throw error
    })

    let active = true
    pendingCatalog.then(
      (data) => {
        if (active) setCatalog(data)
      },
      () => {
        if (active) setCatalog('error')
      },
    )
    return () => {
      active = false
    }
  }, [enabled])

  return catalog
}
