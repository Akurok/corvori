import { browserUrl, localTarget } from '@cv/core/browser'
import type { Page, Request } from 'playwright'

export class BlockedAddress extends Error {}

function failureReason(error: unknown) {
  if (error instanceof BlockedAddress) return 'This address or port is restricted.'
  const code = (error as NodeJS.ErrnoException)?.code
  const message = String(error)
  if (code === 'ECONNREFUSED' || message.includes('ERR_CONNECTION_REFUSED')) {
    return 'Connection refused.'
  }
  if (
    code === 'ENOTFOUND' || code === 'EAI_AGAIN'
    || message.includes('ERR_NAME_NOT_RESOLVED')
  ) {
    return 'The hostname could not be resolved.'
  }
  if (
    code === 'ETIMEDOUT' || message.includes('ERR_TIMED_OUT')
    || message.includes('TimeoutError')
  ) {
    return 'The connection timed out.'
  }
  if (/ERR_(CERT_|SSL_)/.test(message)) {
    return 'The secure connection failed. Check HTTPS and the certificate.'
  }
  if (code === 'ECONNRESET' || /ERR_(EMPTY_RESPONSE|CONNECTION_RESET)/.test(message)) {
    return 'The server closed the connection without a response.'
  }
  return 'The page could not be reached.'
}

/** Match proxy failures to the main document and keep raw errors out of shared state. */
export class Navigation {
  settled: Promise<unknown> = Promise.resolve()
  private request?: Request
  private proxyError?: unknown
  failure?: { url: string; message: string }

  constructor(private changed: () => void) {}

  watch(page: Page) {
    page.on('request', request => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return
      this.request = request
      this.proxyError = undefined
    })
    page.on('requestfailed', request => {
      if (request !== this.request) return
      const reason = request.failure()?.errorText
      if (reason === 'net::ERR_ABORTED' || reason === 'net::ERR_BLOCKED_BY_CLIENT') return
      // Chromium commits its error document after rejecting the navigation.
      this.settled = page.waitForEvent('framenavigated', {
        predicate: frame => frame === page.mainFrame(),
        timeout: 1500,
      }).catch(() => {})
      this.fail(request.url(), reason)
    })
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame() || !browserUrl(frame.url())) return
      this.request = undefined
      this.proxyError = undefined
      this.failure = undefined
    })
  }

  record = (url: URL, error: unknown) => {
    if (!this.request) return
    const target = browserUrl(this.request.url())
    if (target?.origin !== url.origin) return
    if (url.protocol === 'https:' || target.href === url.href) this.proxyError = error
  }

  fail(address: string, error: unknown) {
    const url = browserUrl(address)
    if (!url) return
    const cause = this.proxyError ?? error
    const hint = localTarget(url) && !(cause instanceof BlockedAddress)
      ? ' Check that the dev server is running and listening on this port.'
      : ''
    this.failure = {
      url: url.href,
      message: url.origin + ' — ' + failureReason(cause) + hint,
    }
    this.changed()
  }
}
