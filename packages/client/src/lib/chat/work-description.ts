export type WorkDescription = {
  id: string
  messageId: string
  segmentIndex: number
  kind: 'exec' | 'shell'
  text: string
}

export type WorkDescriptionSource = {
  messageId: string
  firstSegment: number
}

type Playback = {
  observed: ReadonlySet<string>
  pending: readonly WorkDescription[]
  selected: WorkDescription | undefined
  selectedAt: number
}

export function startWorkDescriptions(
  descriptions: readonly WorkDescription[],
  now: number,
): Playback {
  return {
    observed: new Set(descriptions.map(({ id }) => id)),
    pending: [],
    selected: descriptions.at(-1),
    selectedAt: now,
  }
}

/** Adds new calls at the live end and advances at most one description. */
export function advanceWorkDescriptions(
  playback: Playback,
  descriptions: readonly WorkDescription[],
  source: WorkDescriptionSource,
  now: number,
): Playback {
  const next = enqueueDescriptions(playback, descriptions, source)
  if (workDescriptionDelay(next, now) !== 0) return next

  const index = nextDescriptionIndex(next.pending)
  return {
    ...next,
    pending: next.pending.slice(index + 1),
    selected: next.pending[index],
    selectedAt: now,
  }
}

/** Returns the remaining time before pending work can be shown. */
export function workDescriptionDelay(playback: Playback, now: number) {
  if (!playback.pending.length) return undefined
  if (!playback.selected) return 0
  const interval = playback.selected.kind === 'exec' ? 2000 : 1500
  return Math.max(0, playback.selectedAt + interval - now)
}

function enqueueDescriptions(
  playback: Playback,
  descriptions: readonly WorkDescription[],
  source: WorkDescriptionSource,
): Playback {
  const tail = descriptions.findIndex(({ id }) => id === playback.selected?.id)
  const boundary = playback.selected && tail === -1
    ? lastDescriptionIndex(descriptions, ({ id }) => playback.observed.has(id))
    : tail
  const upcoming = descriptions.slice(boundary + 1)
  const arrivals = upcoming.filter((description) =>
    description.messageId === source.messageId
    && description.segmentIndex >= source.firstSegment
    && !playback.observed.has(description.id)
  )
  if (!arrivals.length) return playback

  const observed = new Set(playback.observed)
  const candidates = new Map(
    [...playback.pending, ...arrivals].map((
      description,
    ) => [description.id, description]),
  )
  for (const { id } of arrivals) observed.add(id)
  const pending = mergePending(upcoming, candidates, playback.selected?.text)
  return { ...playback, observed, pending }
}

function mergePending(
  upcoming: readonly WorkDescription[],
  candidates: ReadonlyMap<string, WorkDescription>,
  previousText: string | undefined,
) {
  const pending: WorkDescription[] = []
  for (const { id } of upcoming) {
    const description = candidates.get(id)
    if (!description || description.text === previousText) continue
    pending.push(description)
    previousText = description.text
  }
  return pending
}

/** Prioritizes exec while keeping subsequent selections in transcript order. */
function nextDescriptionIndex(pending: readonly WorkDescription[]) {
  const catchingUp = pending.length >= 3
  const isExec = ({ kind }: WorkDescription) => kind === 'exec'
  const execIndex = catchingUp
    ? lastDescriptionIndex(pending, isExec)
    : pending.findIndex(isExec)
  if (execIndex >= 0) return execIndex
  return catchingUp ? pending.length - 2 : 0
}

function lastDescriptionIndex(
  descriptions: readonly WorkDescription[],
  matches: (description: WorkDescription) => boolean,
) {
  for (let index = descriptions.length - 1; index >= 0; index--) {
    if (matches(descriptions[index])) return index
  }
  return -1
}
