import { ConfirmDialog } from '@/components/ui'

type Props = {
  open: boolean
  fullscreen: boolean
  onChoose: (embed: boolean) => void
  onDismiss: () => void
}

export function AttachmentEmbeddingDialog({
  open,
  fullscreen,
  onChoose,
  onDismiss,
}: Props) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => !open && onDismiss()}
      onConfirm={() => onChoose(true)}
      onCancel={() => onChoose(false)}
      confirmText='Embed'
      cancelText='Keep local'
      title='Embed attachments?'
      layer={fullscreen ? 52 : undefined}
      description={
        <p>
          Embed eligible files in the message, or keep them as local references?
          <br />
          (Only embed if your model supports those modalities)
        </p>
      }
    />
  )
}
