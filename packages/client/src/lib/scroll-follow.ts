import { followDelta, ScrollFrameLoop } from './scroll-animation'
import { preserveLayoutPosition } from './scroll-layout'
import type { ScrollTarget } from './scroll-target'

type FollowOptions = {
  target(): ScrollTarget | null
  running(): boolean
  conditional(): boolean
  settleCondition(): boolean
  canIdle(): boolean
  release(): void
  immediate(): boolean
  rate: number
  speed: number
}

/** Runs follow animation while the scroll policy retains ownership. */
export class FollowAnimation {
  private loop = new ScrollFrameLoop()
  private lastTime = 0
  private layoutPosition: ReturnType<typeof preserveLayoutPosition> | null = null // prettier-ignore

  constructor(private options: FollowOptions) {}

  start() {
    this.lastTime = 0
    this.loop.start(this.tick)
  }

  /** Resumes the parked frame loop when content or viewport geometry changes. */
  wake() {
    if (this.loop.active || !this.options.running()) return
    const target = this.options.target()
    if (!target) return
    if (!this.options.conditional()) {
      const bottom = Math.max(
        0,
        target.getScrollHeight() - target.getClientHeight(),
      )
      if (bottom - target.getScrollTop() <= 0.5) return
    }
    this.lastTime = 0
    this.loop.start(this.tick)
  }

  cancel() {
    this.layoutPosition?.cancel()
    this.loop.cancel()
  }

  /** Keeps a clamped tail aligned while a shrink is remeasured. */
  syncLayout(heightShrank = false) {
    if (this.layoutPosition) {
      this.layoutPosition.restore()
      return
    }
    const target = this.options.target()
    if (!target || !heightShrank) return

    const distance = target.getScrollHeight()
      - target.getClientHeight()
      - target.getScrollTop()
    if (distance > 1) return

    this.holdBottomThroughLayout()
  }

  /** Pins the tail through a layout transition while follow retains ownership. */
  holdBottomThroughLayout(pending?: () => boolean) {
    const target = this.options.target()
    if (!target) return

    this.layoutPosition?.cancel()
    this.layoutPosition = preserveLayoutPosition(target, {
      anchor: 'bottom',
      pending,
      done: () => {
        this.layoutPosition = null
        this.wake()
      },
    })
    return this.layoutPosition.cancel
  }

  private idle() {
    if (!this.options.conditional() && !this.options.canIdle()) {
      this.options.release()
      return
    }
    this.lastTime = 0
  }

  private tick = () => {
    const target = this.options.target()
    if (!target || !this.options.running()) {
      this.options.release()
      return
    }
    const bottom = Math.max(
      0,
      target.getScrollHeight() - target.getClientHeight(),
    )
    const current = target.getScrollTop()
    const distance = bottom - current
    if (distance <= 0) {
      if (this.options.settleCondition()) return
      this.idle()
      return
    }
    this.advance(target, current, distance)
    if (this.options.settleCondition()) return
    if (target.getScrollTop() >= bottom - 0.5) {
      target.setScrollTop(bottom)
      this.idle()
      return
    }
    this.loop.next()
  }

  private advance(target: ScrollTarget, current: number, distance: number) {
    const now = performance.now()
    const dt = Math.min(this.lastTime ? now - this.lastTime : 16, 50)
    this.lastTime = now
    const delta = followDelta(
      distance,
      target.getClientHeight(),
      dt,
      this.options.rate,
      this.options.speed,
      this.options.immediate() || document.visibilityState === 'hidden',
    )
    target.setScrollTop(current + delta)
  }
}
