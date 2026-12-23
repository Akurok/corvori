export type SessionParticipant<
  UserId extends string = string,
  AgentId extends string = string,
  AvatarId extends string = string,
> = {
  id: UserId | AgentId
  kind: 'user' | 'agent'
  name: string
  avatarId?: AvatarId
}

export type SessionListItem<
  Session extends { _id: string } = { _id: string },
  UserId extends string = string,
  AgentId extends string = string,
  AvatarId extends string = string,
> = Session & {
  participants: SessionParticipant<UserId, AgentId, AvatarId>[]
  pinned?: boolean
  owned?: boolean
  folderId?: string
  folderName?: string
  folderPath?: string
  folderIcon?: string
  hidden?: boolean // the current user hid this session from their sidebar
}

/** A member as the participant list renders it. */
export type SessionMember<Membership, AvatarId extends string = string> = {
  membership: Membership
  browserAdmin?: boolean
  name: string
  avatarId?: AvatarId
}
