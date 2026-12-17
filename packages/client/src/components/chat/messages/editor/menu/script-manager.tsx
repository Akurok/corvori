import { useScriptManagerView } from '@/hooks/chat/script-manager'
import { lazy, Suspense, useState } from 'react'

const ScriptManagerDialog = lazy(() =>
  import('./script-manager-dialog').then((mod) => ({
    default: mod.ScriptManagerDialog,
  }))
)

export function ScriptManager() {
  const view = useScriptManagerView()
  const [mounted, setMounted] = useState(view.active)

  if (view.active && !mounted) setMounted(true)
  if (!mounted) return null

  return (
    <Suspense fallback={null}>
      <ScriptManagerDialog />
    </Suspense>
  )
}
