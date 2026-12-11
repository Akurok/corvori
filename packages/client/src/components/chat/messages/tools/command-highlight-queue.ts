import { getCachedHighlight, highlight } from '@/lib/shiki/highlighter'

type CommandHighlight = {
  element: HTMLElement
  command: string
  show: (html: string) => void
  visible: boolean
}

const commands = new Map<Element, CommandHighlight>()
const pending = new Set<CommandHighlight>()
let observer: IntersectionObserver | undefined
let frame = 0
let current: CommandHighlight | undefined

/** Watches command labels in the window-virtualized transcript. */
export function observeCommandHighlight(
  element: HTMLElement,
  command: string,
  show: CommandHighlight['show'],
) {
  observer ??= new IntersectionObserver(updateVisibility, {
    threshold: Number.EPSILON,
  })
  const entry = { element, command, show, visible: false }
  commands.set(element, entry)
  observer.observe(element)
  return () => remove(entry)
}

function updateVisibility(entries: IntersectionObserverEntry[]) {
  for (const { target, intersectionRatio } of entries) {
    const entry = commands.get(target)
    if (!entry) continue
    entry.visible = intersectionRatio > 0
    if (!entry.visible) pending.delete(entry)
    else if (entry !== current) pending.add(entry)
  }
  schedule()
}

function remove(entry: CommandHighlight) {
  if (commands.get(entry.element) !== entry) return
  observer?.unobserve(entry.element)
  commands.delete(entry.element)
  pending.delete(entry)
}

function schedule() {
  if (!frame && !current && pending.size) {
    // Give each label a frame to paint, including cache hits.
    frame = requestAnimationFrame(runNext)
  }
}

function runNext() {
  frame = 0
  const entry = pending.values().next().value
  if (!entry) return

  pending.delete(entry)
  current = entry
  const cached = getCachedHighlight(entry.command, 'shell')
  if (cached !== null) {
    finish(entry, cached)
    return
  }

  // Keep the worker queue clear of commands that may scroll away.
  void highlight(entry.command, 'shell').then(
    (html) => requestAnimationFrame(() => finish(entry, html)),
    () => finish(entry, null),
  )
}

function finish(entry: CommandHighlight, html: string | null) {
  current = undefined
  if (
    commands.get(entry.element) === entry && (entry.visible || html === null)
  ) {
    remove(entry)
    if (html !== null) entry.show(html)
  }
  schedule()
}
