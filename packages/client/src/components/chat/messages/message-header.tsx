import { MemoryRecall } from './memory-recall'
import type { MemoryExcerpt } from '@cv/convex/validators/memories'
import { Avatar } from '@/components/ui'
import { useLightbox } from '@/components/ui/lightbox'
import { useAvatarUrls } from '@/hooks/chat'
import type { MessageRole, UIAvatar } from '@/lib/chat'
import { cn } from '@/lib/utils'
import type { Id } from '@cv/convex/_generated/dataModel'
import { BotIcon, CogIcon, UserIcon } from 'lucide-react'
import { useCallback } from 'react'

export type MessageSender = { name: string; avatarId?: Id<'avatars'> }

export type MessageHeaderProps = {
  sender: MessageSender
  role: MessageRole
  avatarRef?: React.Ref<HTMLDivElement>
  labelRef?: React.Ref<HTMLDivElement>
  recalledMemories?: MemoryExcerpt[]
  /** Content rendered inline after the name. */
  extra?: React.ReactNode
  /** Pulls the avatar into the row's left gutter if there's space. */
  gutter?: boolean
}

const GUTTER_AVATAR = [
  'chat-message-gutter-avatar',
  'size-[var(--avatar-size,40px)]',
  'ml-[calc((var(--message-gutter,0px)+var(--gutter-pull,0px))*-1)]',
  'mr-(--gutter-pull,0px)',
  'mb-[calc(var(--message-gutter,0px)*var(--avatar-lift,0)*-1)]',
  'translate-y-[calc(var(--message-gutter,0px)*var(--avatar-drop,0))]',
  'transition-[width,height,scale,border-color,background-color,box-shadow]',
  'motion-reduce:transition-none',
].join(' ')

export function MessageHeader({
  sender,
  role,
  avatarRef,
  labelRef,
  extra,
  recalledMemories,
  gutter,
}: MessageHeaderProps) {
  const displayName = role === 'system' ? 'System' : sender.name
  const avatarUrls = useAvatarUrls(
    role === 'system' ? undefined : sender.avatarId,
  )

  const name = (
    <span
      title={displayName}
      className="text-foreground/70 text-md min-w-0 truncate font-semibold tracking-wide"
    >
      {displayName}
    </span>
  )

  return (
    <div
      data-slot="message-header"
      className="flex min-w-0 items-center justify-start gap-4"
    >
      <AvatarWithLightbox
        ref={avatarRef}
        thumbnail={avatarUrls.thumbnail ?? avatarUrls.original}
        original={avatarUrls.original}
        alt={displayName}
        size="md"
        fallbackIcon={<RoleIcon role={role} />}
        className={gutter ? GUTTER_AVATAR : undefined}
      />
      {extra || recalledMemories?.length ? (
        <div ref={labelRef} className="flex min-w-0 items-baseline gap-x-2">
          {name}
          {extra}
          {!!recalledMemories?.length && <MemoryRecall records={recalledMemories} />}
        </div>
      ) : (
        name
      )}
    </div>
  )
}

function RoleIcon({ role }: { role: MessageRole }) {
  const Icon =
    role === 'user' ? UserIcon : role === 'system' ? CogIcon : BotIcon
  return <Icon />
}

function AvatarWithLightbox({
  ref,
  thumbnail,
  original,
  alt,
  size = 'md',
  fallbackIcon,
  className,
}: UIAvatar & {
  ref?: React.Ref<HTMLDivElement>
  alt?: string
  size?: 'sm' | 'md' | 'lg'
  fallbackIcon?: React.ReactNode
  className?: string
}) {
  const lightbox = useLightbox()
  const handleClick = useCallback(() => {
    if (original && lightbox) lightbox.open(original, alt)
  }, [original, alt, lightbox])

  return (
    <Avatar
      ref={ref}
      src={thumbnail}
      alt={alt}
      size={size}
      fallbackIcon={fallbackIcon}
      onClick={original ? handleClick : undefined}
      className={cn(original && 'cursor-pointer', className)}
    />
  )
}
