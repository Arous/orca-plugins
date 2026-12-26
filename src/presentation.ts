import type { JevUsageSummary, UsageSnapshot } from './protocol'

const GAUGE_CELLS = 5
const FILLED = '■'
const EMPTY = '□'

export const STATUS_BAR_TEXT_MAX = 64
export const STATUS_BAR_TOOLTIP_MAX = 256

export function clampDisplayText(value: string, max: number): string {
  if (max <= 0) return ''
  if (value.length <= max) return value
  if (max === 1) return '…'
  return `${value.slice(0, max - 1).trimEnd()}…`
}

const usd2 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})
const usd4 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 4
})
const usdDetail = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6
})
const percent = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})
const compactPercent = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
})
const stamp = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})

export type MonthShare = { ratio: number; gauge: string; percent: string; compactPercent: string }

export function formatUsd2(value: number): string {
  return Number.isFinite(value) ? usd2.format(value) : '—'
}

export function formatUsdDetail(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value !== 0 && Math.abs(value) < 0.000001) return `${value < 0 ? '-' : ''}<$0.000001`
  return usdDetail.format(value)
}

export function formatJevFooter(jev?: JevUsageSummary | null): string {
  if (!jev || jev.status === 'zero') return 'Jev $0.00'
  if (jev.status === 'unpriced') return `Jev 미확인(${jev.unpricedCalls})`
  if (jev.status === 'unavailable' || jev.monthUsd == null || !Number.isFinite(jev.monthUsd)) return 'Jev —'
  if (jev.monthUsd !== 0 && Math.abs(jev.monthUsd) < 0.0001) {
    return `Jev ${jev.monthUsd < 0 ? '-' : ''}<$0.0001`
  }
  if (jev.monthUsd !== 0 && Math.abs(jev.monthUsd) < 0.01) {
    return `Jev ${usd4.format(jev.monthUsd)}`
  }
  return `Jev ${formatUsd2(jev.monthUsd)}`
}

export function formatJevAmount(jev?: JevUsageSummary | null): string {
  if (!jev || jev.status === 'zero') return '$0.00'
  if (jev.status === 'unpriced') return `미확인 (${jev.unpricedCalls}건)`
  if (jev.status === 'unavailable' || jev.monthUsd == null || !Number.isFinite(jev.monthUsd)) return '—'
  return formatUsdDetail(jev.monthUsd)
}

function jevSourceLabel(source: JevUsageSummary['source']): string {
  if (source === 'opengateway') return 'OpenGateway 집계'
  if (source === 'local-ledger') return '로컬 원장'
  return '로컬 원장 없음'
}

function jevStatusLabel(jev: JevUsageSummary): string {
  if (jev.status === 'ok') return '정상'
  if (jev.status === 'zero') return '사용 없음'
  if (jev.status === 'unpriced') return `단가 미확인 ${jev.unpricedCalls}건`
  return '조회 불가'
}

export function formatJevTooltip(jev?: JevUsageSummary | null): string {
  if (!jev || jev.status === 'zero') return '사용 없음 ($0.00)'
  if (jev.status === 'unpriced') return `미확인(${jev.unpricedCalls}건)`
  if (jev.status === 'unavailable' || jev.monthUsd == null || !Number.isFinite(jev.monthUsd)) return '조회 불가'
  const todayText = jev.todayUsd != null && Number.isFinite(jev.todayUsd) ? formatUsdDetail(jev.todayUsd) : '—'
  return `월 ${formatUsdDetail(jev.monthUsd)} / 오늘 ${todayText} (${jev.monthCalls}/${jev.todayCalls}회)`
}

export function formatJevSummary(jev?: JevUsageSummary | null): string {
  if (!jev || jev.status === 'zero') {
    return '이번 달 $0.00 / 오늘 $0.00 · 호출 이번 달 0회 / 오늘 0회 · 로컬 원장 없음 · 사용 없음'
  }
  const monthText =
    jev.status === 'unpriced'
      ? `미확인(${jev.unpricedCalls}건)`
      : jev.status === 'unavailable' || jev.monthUsd == null
        ? '확인 불가'
        : formatUsdDetail(jev.monthUsd)
  const todayText =
    jev.todayUsd != null && Number.isFinite(jev.todayUsd)
      ? formatUsdDetail(jev.todayUsd)
      : jev.status === 'unpriced'
        ? '미확인'
        : '확인 불가'
  return `이번 달 ${monthText} / 오늘 ${todayText} · 호출 이번 달 ${jev.monthCalls}회 / 오늘 ${jev.todayCalls}회 · ${jevSourceLabel(jev.source)} · ${jevStatusLabel(jev)}`
}

// Month spend divided by month spend plus the current balance. It is not budget or top-up utilization,
// so any operand or denominator outside the defined range yields no share instead of 0% or 100%.
export function monthShare(snapshot: Pick<UsageSnapshot, 'monthUsd' | 'balanceUsd'>): MonthShare | null {
  const { monthUsd, balanceUsd } = snapshot
  if (!Number.isFinite(monthUsd) || !Number.isFinite(balanceUsd)) return null
  if (monthUsd < 0 || balanceUsd < 0) return null
  const total = monthUsd + balanceUsd
  if (!Number.isFinite(total) || total <= 0) return null
  const ratio = monthUsd / total
  if (!(ratio >= 0 && ratio <= 1)) return null
  return {
    ratio,
    gauge: gaugeOf(ratio),
    percent: percentOf(ratio),
    compactPercent: compactPercentOf(ratio)
  }
}

export function footerText(snapshot: UsageSnapshot): string {
  const share = monthShare(snapshot)
  return clampDisplayText(
    `OG ${formatUsd2(snapshot.monthUsd)} / ${formatUsd2(snapshot.balanceUsd)} (${share ? share.compactPercent : '—'}) · ${formatJevFooter(snapshot.jev)}`,
    STATUS_BAR_TEXT_MAX
  )
}

export function footerTooltip(snapshot: UsageSnapshot): string {
  const share = monthShare(snapshot)
  const updated = Number.isFinite(snapshot.updatedAt)
    ? `${stamp.format(new Date(snapshot.updatedAt))} KST`
    : '—'
  return clampDisplayText([
    `OpenGateway · ${snapshot.periodMonth.trim() || '—'} (KST)`,
    `이번 달 ${formatUsd2(snapshot.monthUsd)} / 잔액 ${formatUsd2(snapshot.balanceUsd)} · 비중 ${share ? share.percent : '계산 불가'}`,
    `오늘 (${snapshot.periodDay.trim() || '—'}) ${formatUsdDetail(snapshot.todayUsd)}`,
    `Jev-Omni · ${formatJevTooltip(snapshot.jev)}`,
    `업데이트 ${updated} · 5분 자동 갱신`
  ].join('\n'), STATUS_BAR_TOOLTIP_MAX)
}

function gaugeOf(ratio: number): string {
  const filled = ratio >= 1
    ? GAUGE_CELLS
    : Math.min(GAUGE_CELLS - 1, Math.round(ratio * GAUGE_CELLS))
  return FILLED.repeat(filled) + EMPTY.repeat(GAUGE_CELLS - filled)
}

function percentOf(ratio: number): string {
  // Clamp just below 100 so rounding cannot claim a full share before the balance is truly exhausted.
  const value = ratio >= 1 ? 100 : Math.min(99.99, Math.round(ratio * 10000) / 100)
  return `${percent.format(value)}%`
}

function compactPercentOf(ratio: number): string {
  if (ratio >= 1) return '100%'
  const value = Math.min(99.9, Math.round(ratio * 1000) / 10)
  return `${compactPercent.format(value)}%`
}
