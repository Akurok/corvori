import { RippleButton } from '@/components/ui/ripple-button'
import { ArrowDownFromLineIcon } from '@/components/ui/icons'

export function LoadFullOutput({
  onLoad,
  loading,
  loaded = false,
}: {
  onLoad: () => void
  loading: boolean
  loaded?: boolean
}) {
  const idleLabel = loaded ? 'Full output loaded' : 'Load full output'

  return (
    <RippleButton
      variant="input"
      size="sm"
      className="text-muted-foreground ml-auto text-xs"
      disabled={loading || loaded}
      onClick={onLoad}
    >
      <ArrowDownFromLineIcon /> {loading ? 'Loading…' : idleLabel}
    </RippleButton>
  )
}
