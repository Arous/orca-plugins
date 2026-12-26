import { assert, test } from 'orca/testing'
import {
  clampDisplayText,
  footerText,
  footerTooltip,
  formatJevFooter,
  formatJevTooltip,
  monthShare,
  STATUS_BAR_TEXT_MAX,
  STATUS_BAR_TOOLTIP_MAX
} from './presentation'
import type { JevUsageSummary, UsageSnapshot } from './protocol'

const shareOf = (monthUsd: number, balanceUsd: number) => monthShare({ monthUsd, balanceUsd })

test('share comes from raw amounts, not the two-decimal display pair', () => {
  const share = shareOf(0.004, 0.006)
  assert.equal(share?.percent, '40.00%')
  assert.equal(share?.gauge, '■■□□□')
})

test('two zero amounts have no share instead of a fabricated percent', () => {
  assert.equal(shareOf(0, 0), null)
})

test('negative adjustments have no share even when the balance covers them', () => {
  assert.equal(shareOf(40, -10), null)
  assert.equal(shareOf(-1, 10), null)
})

test('non-finite amounts have no share', () => {
  assert.equal(shareOf(Number.NaN, 10), null)
  assert.equal(shareOf(10, Number.POSITIVE_INFINITY), null)
})

test('an exhausted balance is a true 100 percent share', () => {
  const share = shareOf(40, 0)
  assert.equal(share?.ratio, 1)
  assert.equal(share?.gauge, '■■■■■')
  assert.equal(share?.percent, '100.00%')
})

test('almost 100 percent never draws a full gauge or claims 100 percent', () => {
  const share = shareOf(999.99, 0.01)
  assert.equal(share?.gauge, '■■■■□')
  assert.equal(share?.percent, '99.99%')
})

test('zero spend with a positive balance is an empty gauge at 0 percent', () => {
  const share = shareOf(0, 60)
  assert.equal(share?.ratio, 0)
  assert.equal(share?.gauge, '□□□□□')
  assert.equal(share?.percent, '0.00%')
  assert.equal(share?.compactPercent, '0.0%')
})

test('compactPercent uses 1 decimal place and clamps below 100% to 99.9%', () => {
  assert.equal(shareOf(40, 60)?.compactPercent, '40.0%')
  assert.equal(shareOf(40, 0)?.compactPercent, '100%')
  assert.equal(shareOf(999.99, 0.01)?.compactPercent, '99.9%')
})

test('formatJevFooter handles zero, sub-cent, normal, unpriced, and unavailable states', () => {
  const base: JevUsageSummary = {
    monthUsd: 0,
    todayUsd: 0,
    monthCalls: 0,
    todayCalls: 0,
    unpricedCalls: 0,
    source: 'local-ledger',
    status: 'ok'
  }
  assert.equal(formatJevFooter(undefined), 'Jev $0.00')
  assert.equal(formatJevFooter({ ...base, status: 'zero', source: 'none' }), 'Jev $0.00')
  assert.equal(formatJevFooter({ ...base, status: 'unpriced', monthUsd: null, unpricedCalls: 3 }), 'Jev 미확인(3)')
  assert.equal(formatJevFooter({ ...base, status: 'unavailable', monthUsd: null }), 'Jev —')
  assert.equal(formatJevFooter({ ...base, monthUsd: null }), 'Jev —')
  assert.equal(formatJevFooter({ ...base, monthUsd: 0.00004 }), 'Jev <$0.0001')
  assert.equal(formatJevFooter({ ...base, monthUsd: 0.0042 }), 'Jev $0.0042')
  assert.equal(formatJevFooter({ ...base, monthUsd: 1.25 }), 'Jev $1.25')
})

test('footerText and footerTooltip format concise status bar and Jev-Omni summary', () => {
  const snapshot: UsageSnapshot = {
    balanceUsd: 60,
    todayUsd: 5,
    monthUsd: 40,
    updatedAt: Date.parse('2026-12-16T03:00:00.000Z'),
    periodDay: '2026-12-16',
    periodMonth: '2026-12',
    jev: {
      monthUsd: 0.0042,
      todayUsd: 0.0012,
      monthCalls: 12,
      todayCalls: 3,
      unpricedCalls: 0,
      source: 'local-ledger',
      status: 'ok'
    }
  }
  assert.equal(footerText(snapshot), 'OG $40.00 / $60.00 (40.0%) · Jev $0.0042')
  assert.ok(footerText(snapshot).length <= STATUS_BAR_TEXT_MAX)
  const tip = footerTooltip(snapshot)
  assert.ok(tip.length <= STATUS_BAR_TOOLTIP_MAX)
  assert.equal(tip.split('\n').length, 5)
  assert.match(tip, /Jev-Omni/)
  assert.match(tip, /\$0\.0042/)
  assert.match(tip, /\$0\.0012/)
  assert.match(tip, /\(12\/3회\)/)

  assert.equal(
    footerText({ ...snapshot, monthUsd: 0, balanceUsd: 0, jev: undefined }),
    'OG $0.00 / $0.00 (—) · Jev $0.00'
  )
})

test('clampDisplayText enforces bounds safely', () => {
  assert.equal(clampDisplayText('hello', 0), '')
  assert.equal(clampDisplayText('hello', -3), '')
  assert.equal(clampDisplayText('hello', 5), 'hello')
  assert.equal(clampDisplayText('hello', 1), '…')
  assert.equal(clampDisplayText('hello world', 7), 'hello …'.replace(' …', '…'))
  assert.equal(clampDisplayText('abcd efgh', 6), 'abcd…')
})

test('formatJevTooltip and display limits hold across all Jev states and extreme inputs', () => {
  const baseSnapshot: UsageSnapshot = {
    balanceUsd: 123456.78,
    todayUsd: 98765.432198,
    monthUsd: 654321.99,
    updatedAt: Date.parse('2026-12-16T03:00:00.000Z'),
    periodDay: '2026-12-16-extended-synthetic-label-'.repeat(4),
    periodMonth: '2026-12-extended-synthetic-month-'.repeat(4)
  }
  const jevStates: (JevUsageSummary | undefined)[] = [
    undefined,
    { monthUsd: 0, todayUsd: 0, monthCalls: 0, todayCalls: 0, unpricedCalls: 0, source: 'none', status: 'zero' },
    { monthUsd: null, todayUsd: null, monthCalls: 3, todayCalls: 1, unpricedCalls: 3, source: 'local-ledger', status: 'unpriced' },
    { monthUsd: null, todayUsd: null, monthCalls: 0, todayCalls: 0, unpricedCalls: 0, source: 'local-ledger', status: 'unavailable' },
    { monthUsd: 0.000042, todayUsd: 0.000001, monthCalls: 999999, todayCalls: 12345, unpricedCalls: 0, source: 'opengateway', status: 'ok' },
    { monthUsd: 123456.789123, todayUsd: 98765.4321, monthCalls: 500000, todayCalls: 5000, unpricedCalls: 0, source: 'opengateway', status: 'ok' }
  ]

  assert.equal(formatJevTooltip(undefined), '사용 없음 ($0.00)')
  assert.equal(formatJevTooltip(jevStates[1]), '사용 없음 ($0.00)')
  assert.equal(formatJevTooltip(jevStates[2]), '미확인(3건)')
  assert.equal(formatJevTooltip(jevStates[3]), '조회 불가')
  assert.equal(formatJevTooltip(jevStates[4]), '월 $0.000042 / 오늘 $0.000001 (999999/12345회)')

  for (const jev of jevStates) {
    const normal = {
      balanceUsd: 60,
      todayUsd: 5,
      monthUsd: 40,
      updatedAt: baseSnapshot.updatedAt,
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      jev
    }
    assert.ok(footerText(normal).length <= 64, `text exceeded 64: ${footerText(normal)}`)
    assert.ok(footerTooltip(normal).length <= 256, `tooltip exceeded 256: ${footerTooltip(normal)}`)

    const extreme = { ...baseSnapshot, jev }
    assert.ok(footerText(extreme).length <= 64, `extreme text exceeded 64: ${footerText(extreme)}`)
    assert.ok(footerTooltip(extreme).length <= 256, `extreme tooltip exceeded 256: ${footerTooltip(extreme)}`)
  }
})
