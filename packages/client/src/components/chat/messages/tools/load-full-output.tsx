import { ArrowDownFromLineIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import type { useToolOutput } from '@/hooks/chat/tool-output'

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

export function StoredSearchStatus({
  loadError,
  loadFull,
  loadingFull,
}: ReturnType<typeof useToolOutput>) {
  if (loadError) {
    return (
      <div className='text-xs'>
        <p role='alert' className='text-destructive'>{loadError}</p>
        <LoadFullOutput onLoad={loadFull} loading={loadingFull} />
      </div>
    )
  }
  return (
    <p role='status' className='text-muted-foreground text-xs'>
      Loading search results…
    </p>
  )
}
