import { expect, test } from 'bun:test'
import { applyDesktopUpdate } from '~/packages/desktop/src/update-flow'

function scenario(cancel?: 'prompt' | 'busy', failure?: 'download' | 'backup') {
  const calls: string[] = []
  let working = false
  const run = () => applyDesktopUpdate({
    async confirm() {
      calls.push('prompt')
      return cancel !== 'prompt'
    },
    async download() {
      calls.push('download')
      if (failure === 'download') throw new Error(failure)
      working = true
      return () => {
        calls.push('install')
      }
    },
    async prepare() {
      if (working) calls.push('busy')
      if (cancel === 'busy') return false
      calls.push('stop', 'backup')
      if (failure === 'backup') throw new Error(failure)
      return true
    },
    beforeInstall() {},
  })
  return { calls, run }
}

test('Later does not download and work starting during a download can cancel restart', async () => {
  const later = scenario('prompt')
  await later.run()
  expect(later.calls).toEqual(['prompt'])
  const busy = scenario('busy')
  await busy.run()
  expect(busy.calls).toEqual(['prompt', 'download', 'busy'])
})

test('verified updates install only after shutdown and a successful backup', async () => {
  for (const failure of ['download', 'backup'] as const) {
    const failed = scenario(undefined, failure)
    await expect(failed.run()).rejects.toThrow(failure)
    expect(failed.calls).not.toContain('install')
  }
  const retry = scenario()
  await retry.run()
  expect(retry.calls).toEqual(['prompt', 'download', 'busy', 'stop', 'backup', 'install'])
})
