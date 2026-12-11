type FileToolLabelProps = {
  action: string
  path?: string
}

export function FileToolLabel({ action, path }: FileToolLabelProps) {
  return (
    <span className='flex min-w-0 items-baseline gap-x-1'>
      <span className='shrink-0'>
        {action}
        {path?.startsWith('agent://') && ' personal file'}
      </span>
      <span className='text-muted-foreground min-w-0 truncate font-mono' title={path}>
        {path ?? '…'}
      </span>
    </span>
  )
}
