import { describe, expect, test } from 'bun:test'
import { allowedRequest, loopback, remoteOrigin } from '~/packages/desktop/src/policy'

describe('remote addresses', () => {
  test('allows private IPv4 literals and normalizes HTTPS', () => {
    for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1']) {
      const origin = 'http://' + host + ':4173'
      expect(remoteOrigin(origin + '/')).toBe(origin)
    }
    expect(remoteOrigin('https://Example.com:443')).toBe('https://example.com')
    expect(remoteOrigin('app.example.com')).toBe('https://app.example.com')
    expect(remoteOrigin('app.example.com:8443/')).toBe('https://app.example.com:8443')
  })
  test('rejects credentials, unusual numeric forms and insecure names', () => {
    for (const host of [
      '172.15.255.255',
      '172.32.0.1',
      '192.169.0.1',
      '192.168.0.1.test',
      'host.local',
      '127.0.0.1',
      '10.1',
      '0xa000001',
      '[::1]',
    ]) {
      expect(() => remoteOrigin('http://' + host)).toThrow()
    }
    for (const url of [
      '',
      '   ',
      'app.example.com/path',
      'https://x:y@example.test',
      'file:///home',
      'javascript:alert(1)',
      'https://example.test/?token=0',
      'https://example.test#x',
    ]) {
      expect(() => remoteOrigin(url)).toThrow()
    }
    expect(() => loopback(65536)).toThrow()
  })
  test('restricts redirects and LAN subrequests while supporting split HTTPS hosts', () => {
    const source = 'http://192.168.1.1:4173'
    expect(allowedRequest(source, source + '/app', true)).toBe(true)
    expect(allowedRequest(source, 'http://192.168.1.1:3211', true)).toBe(false)
    expect(allowedRequest(source, 'ws://192.168.1.1:3210/api', false)).toBe(true)
    expect(allowedRequest(source, 'http://192.168.1.2:3211', false)).toBe(false)
    expect(allowedRequest(source, 'ws://public.test', false)).toBe(false)
    expect(allowedRequest('https://public.test', source, false)).toBe(false)
    expect(allowedRequest('https://public.test', 'wss://db.test', false)).toBe(true)
  })
})
