import type { BrowserGrant } from '@cv/core/browser'
import type { EngineEvent, Run } from '@cv/core/browser-engine'
import type { WebSocket } from 'ws'

export type Viewer = BrowserGrant & {
  socket: WebSocket
  highDensity: boolean
  native?: string
  selected?: string
  hidden?: boolean
}

type Frame = {
  jpeg: Buffer
  x: number
  y: number
  width: number
  height: number
}

const idleMs = 400
const maxPixels = 8_388_608

/** Share one capture across viewers without changing the page's CSS viewport. */
export class BrowserStream {
  private live?: Run
  private latest?: Frame
  private still?: { png: Buffer; highDensity: boolean }
  private timer?: ReturnType<typeof setTimeout>
  private capturing = false

  constructor(private viewers: Set<Viewer>) {}

  frame(event: Extract<EngineEvent, { kind: 'frame' }>, width: number, height: number) {
    if (!this.live || width !== event.width || height !== event.height) return
    const { x, y, data } = event
    const jpeg = Buffer.from(data, 'base64')
    const previous = this.latest
    if (previous?.x === x && previous.y === y && previous.jpeg.equals(jpeg)) return
    this.latest = { jpeg, x, y, width, height }
    this.still = undefined
    this.broadcast(jpeg)
    this.schedule()
  }

  start(live: Run) {
    if (this.live === live) return
    this.live = live
    void live({ kind: 'cast', enabled: true }).catch(() => {
      if (this.live === live) this.live = undefined
    })
  }

  stop() {
    this.clear()
    void this.live?.({ kind: 'cast', enabled: false }).catch(() => {})
    this.live = undefined
  }

  clear() {
    clearTimeout(this.timer)
    this.latest = undefined
    this.still = undefined
  }

  replay(viewer: Viewer) {
    const frame = this.still?.png ?? this.latest?.jpeg
    if (frame) viewer.socket.send(frame)
    this.refreshDisplay()
  }

  private get highDensity() {
    return Array.from(this.viewers).some(viewer => viewer.highDensity)
  }

  refreshDisplay() {
    if (this.still && !this.still.highDensity && this.highDensity) this.schedule()
  }

  private broadcast(data: Buffer) {
    for (const { socket } of this.viewers) {
      if (socket.bufferedAmount < 512_000) socket.send(data)
    }
  }

  private schedule() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.capture(), idleMs)
  }

  private async capture() {
    const live = this.live
    const frame = this.latest
    if (!live || !frame) return
    if (this.capturing) return this.schedule()
    const { x, y, width, height } = frame
    const retina = this.highDensity
    const scale = retina ? Math.min(2, Math.sqrt(maxPixels / (width * height))) : 1
    this.capturing = true
    try {
      const result = await live({ kind: 'still', x, y, scale })
      const data = result?.image
      if (!data || this.latest !== frame || this.live !== live) return
      this.still = { png: Buffer.from(data, 'base64'), highDensity: retina }
      this.broadcast(this.still.png)
      this.refreshDisplay()
    } catch {
      // The last JPEG remains usable if Chromium can't capture the still.
    } finally {
      this.capturing = false
    }
  }
}
