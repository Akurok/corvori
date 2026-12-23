import type { BrowserGrant } from '@cv/core/browser'
import type { WebSocket } from 'ws'
import type { LivePage } from './page'

export type Viewer = BrowserGrant & { socket: WebSocket; highDensity: boolean }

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
  private live?: LivePage
  private latest?: Frame
  private still?: { png: Buffer; highDensity: boolean }
  private timer?: ReturnType<typeof setTimeout>
  private capturing = false

  constructor(private viewers: Set<Viewer>) {}

  bind(live: LivePage) {
    const { cdp, page } = live
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (this.live !== live || live.navigation.failure) return
      const { deviceWidth: width, deviceHeight: height } = metadata
      const viewport = page.viewportSize()
      // Chromium can echo a temporary, scaled frame during PNG capture.
      if (viewport?.width !== width || viewport.height !== height) return
      const jpeg = Buffer.from(data, 'base64')
      const { scrollOffsetX: x, scrollOffsetY: y } = metadata
      const previous = this.latest
      if (previous?.x === x && previous.y === y && previous.jpeg.equals(jpeg)) return
      this.latest = { jpeg, x, y, width, height }
      this.still = undefined
      this.broadcast(jpeg)
      this.schedule()
    })
  }

  start(live: LivePage) {
    this.live = live
    return live.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92 })
  }

  stop() {
    this.clear()
    void this.live?.cdp.send('Page.stopScreencast').catch(() => {})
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
    if (!live || !frame || live.navigation.failure) return
    if (this.capturing) return this.schedule()
    const { x, y, width, height } = frame
    const retina = this.highDensity
    const scale = retina ? Math.min(2, Math.sqrt(maxPixels / (width * height))) : 1
    this.capturing = true
    try {
      const { data } = await live.cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x, y, width, height, scale },
      })
      if (this.latest !== frame || live.navigation.failure) return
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
