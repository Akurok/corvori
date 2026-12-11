import { formatFullTimestamp, formatMessageTimestamp } from '@/lib/utils'
import { describe, expect, test } from 'bun:test'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('formatMessageTimestamp', () => {
  const now = new Date(2026, 11, 11, 11, 10, 0).getTime()

  test('formats same-day timestamps with AM/PM time and relative age', () => {
    const justNow = now - 20_000
    expect(formatMessageTimestamp(justNow, now)).toMatch(
      /^\d{1,2}:\d{2}\s[AP]M \(now\)$/i,
    )

    const minsAgo = now - 29 * MINUTE
    expect(formatMessageTimestamp(minsAgo, now)).toMatch(
      /^\d{1,2}:\d{2}\s[AP]M \(29m\)$/i,
    )

    const hoursAgo = now - 3 * HOUR
    expect(formatMessageTimestamp(hoursAgo, now)).toMatch(
      /^\d{1,2}:\d{2}\s[AP]M \(3h\)$/i,
    )
  })

  test('formats yesterday with relative hours or days', () => {
    const yesterdayEvening = new Date(2026, 11, 10, 17, 10, 0).getTime()
    expect(formatMessageTimestamp(yesterdayEvening, now)).toBe(
      'Yesterday (18h)',
    )

    const yesterdayMorning = new Date(2026, 11, 10, 9, 0, 0).getTime()
    expect(formatMessageTimestamp(yesterdayMorning, now)).toBe('Yesterday (1d)')
  })

  test('formats 2-6 day old timestamps with full date and relative days', () => {
    const threeDaysAgo = now - 3 * DAY
    const result = formatMessageTimestamp(threeDaysAgo, now)
    expect(result).toContain('2026')
    expect(result).toEndWith(' (3d)')
  })

  test('omits relative parenthetical after 7 days', () => {
    const older = new Date(2026, 10, 18, 9, 4, 0).getTime()
    const result = formatMessageTimestamp(older, now)
    expect(result).toContain('2026')
    expect(result).not.toContain('(')
  })

  test('formatFullTimestamp includes date and AM/PM time with seconds', () => {
    const sample = new Date(2026, 11, 11, 10, 41, 8).getTime()
    const full = formatFullTimestamp(sample)
    expect(full).toContain('2026')
    expect(full).toMatch(/41:08/)
    expect(full).toMatch(/[AP]M/i)
  })
})
