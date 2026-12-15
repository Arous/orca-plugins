import {
  closeSync,
  constants as fsConstants,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { JevUsageSummary } from './protocol'

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DEFAULT_JEV_MODEL = 'sionic-ai/jev-omni'
const DAY_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

export interface ReadLocalJevUsageOptions {
  periodDay: string
  periodMonth: string
  ledgerDir?: string
  catalogPaths?: string[]
  homeDir?: string
}

function zeroSummary(): JevUsageSummary {
  return {
    monthUsd: 0,
    todayUsd: 0,
    monthCalls: 0,
    todayCalls: 0,
    unpricedCalls: 0,
    source: 'none',
    status: 'zero',
  }
}

function unavailableSummary(
  partial: Partial<Pick<JevUsageSummary, 'monthCalls' | 'todayCalls' | 'unpricedCalls'>> = {},
): JevUsageSummary {
  return {
    monthUsd: null,
    todayUsd: null,
    monthCalls: partial.monthCalls ?? 0,
    todayCalls: partial.todayCalls ?? 0,
    unpricedCalls: partial.unpricedCalls ?? 0,
    source: 'local-ledger',
    status: 'unavailable',
  }
}

function expandHome(rawPath: string, home: string): string {
  if (rawPath === '~') return home
  if (rawPath.startsWith('~/')) return path.join(home, rawPath.slice(2))
  return rawPath
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function kstPeriodFromMs(tsMs: number): { day: string; month: string } {
  const date = new Date(tsMs + KST_OFFSET_MS)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return { day: `${year}-${month}-${day}`, month: `${year}-${month}` }
}

function isRelevantDayFile(fileDate: string, periodMonth: string): boolean {
  if (fileDate.startsWith(`${periodMonth}-`)) return true
  const [yearStr, monthStr] = periodMonth.split('-')
  const year = Number(yearStr)
  const monthIndex = Number(monthStr) - 1
  if (!Number.isInteger(year) || !Number.isInteger(monthIndex)) return false
  const prevMonthLastDay = new Date(Date.UTC(year, monthIndex, 0)).toISOString().slice(0, 10)
  const nextMonthFirstDay = new Date(Date.UTC(year, monthIndex + 1, 1)).toISOString().slice(0, 10)
  return fileDate === prevMonthLastDay || fileDate === nextMonthFirstDay
}

function readRegularUtf8NoFollow(
  filePath: string,
): { status: 'ok'; content: string } | { status: 'missing' } | { status: 'refused' } {
  let st
  try {
    st = lstatSync(filePath)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return { status: 'missing' }
    return { status: 'refused' }
  }
  if (st.isSymbolicLink() || !st.isFile()) return { status: 'refused' }

  let fd: number
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return { status: 'missing' }
    return { status: 'refused' }
  }
  try {
    return { status: 'ok', content: readFileSync(fd, 'utf8') }
  } catch {
    return { status: 'refused' }
  } finally {
    try {
      closeSync(fd)
    } catch {
      // Ignore close failures on read-only fd.
    }
  }
}

interface CatalogLookup {
  rates: Map<string, number | null>
}

function loadPricingCatalogs(catalogPaths: string[]): CatalogLookup {
  const rates = new Map<string, number | null>()
  for (const catalogPath of catalogPaths) {
    const res = readRegularUtf8NoFollow(catalogPath)
    if (res.status !== 'ok') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(res.content)
    } catch {
      continue
    }
    if (!isPlainObject(parsed) || !isPlainObject(parsed.models)) continue
    for (const [modelKey, entry] of Object.entries(parsed.models)) {
      if (!isPlainObject(entry) || rates.has(modelKey)) continue
      if (typeof entry.input === 'number' && Number.isFinite(entry.input) && entry.input >= 0) {
        rates.set(modelKey, entry.input)
      } else if (entry.input === null) {
        rates.set(modelKey, null)
      }
    }
  }
  return { rates }
}

function resolveInputRate(catalog: CatalogLookup, row: Record<string, unknown>): number | null {
  const candidates: string[] = []
  if (typeof row.resolvedModel === 'string' && row.resolvedModel.trim()) {
    candidates.push(row.resolvedModel.trim())
  }
  if (typeof row.model === 'string' && row.model.trim()) {
    const model = row.model.trim()
    candidates.push(model)
    if (!model.startsWith('opengateway/')) candidates.push(`opengateway/${model}`)
  }
  candidates.push(DEFAULT_JEV_MODEL, `opengateway/${DEFAULT_JEV_MODEL}`)

  for (const key of candidates) {
    if (!catalog.rates.has(key)) continue
    return catalog.rates.get(key) ?? null
  }
  return null
}

export function readLocalJevUsage(options: ReadLocalJevUsageOptions): JevUsageSummary {
  if (!/^\d{4}-\d{2}$/.test(options.periodMonth) || !/^\d{4}-\d{2}-\d{2}$/.test(options.periodDay)) {
    return unavailableSummary()
  }

  const home = options.homeDir ?? homedir()
  const rawLedgerDir =
    options.ledgerDir?.trim() ||
    (options.homeDir === undefined ? process.env.ORCA_USAGE_LEDGER_DIR?.trim() : undefined)
  const ledgerDir = rawLedgerDir
    ? expandHome(rawLedgerDir, home)
    : path.join(home, '.orca', 'state', 'usage-ledger')
  const decisionsDir = path.join(ledgerDir, 'jev-decisions')

  try {
    const ledgerStat = lstatSync(ledgerDir)
    if (ledgerStat.isSymbolicLink() || !ledgerStat.isDirectory()) {
      return unavailableSummary()
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return zeroSummary()
    return unavailableSummary()
  }

  try {
    const decisionsStat = lstatSync(decisionsDir)
    if (decisionsStat.isSymbolicLink() || !decisionsStat.isDirectory()) {
      return unavailableSummary()
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return zeroSummary()
    return unavailableSummary()
  }

  let entries
  try {
    entries = readdirSync(decisionsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return zeroSummary()
    return unavailableSummary()
  }

  const defaultCatalogPaths = [
    path.join(home, '.orca', 'bots', 'usage-cost-reporter', 'usage-ledger', 'pricing-catalog.json'),
    path.join(home, 'Work', 'git', 'orca-bots', 'shared', 'usage-ledger', 'pricing-catalog.json'),
  ]
  const catalogPaths = (options.catalogPaths ?? defaultCatalogPaths).map((item) => expandHome(item, home))
  const catalog = loadPricingCatalogs(catalogPaths)

  const seenEventIds = new Set<string>()
  let monthCalls = 0
  let todayCalls = 0
  let unpricedCalls = 0
  let todayUnpricedCalls = 0
  let monthSum = 0
  let todaySum = 0
  let malformedLines = 0

  for (const entry of entries) {
    if (!entry.name.endsWith('.jsonl')) continue
    const dayMatch = DAY_FILE_PATTERN.exec(entry.name)
    if (dayMatch && !isRelevantDayFile(dayMatch[1], options.periodMonth)) continue

    const filePath = path.join(decisionsDir, entry.name)
    const fileRes = readRegularUtf8NoFollow(filePath)
    if (fileRes.status === 'missing') continue
    if (fileRes.status === 'refused') return unavailableSummary()

    for (const rawLine of fileRes.content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue

      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        malformedLines += 1
        continue
      }
      if (!isPlainObject(parsed)) {
        malformedLines += 1
        continue
      }

      if (typeof parsed.eventId === 'string' && parsed.eventId.length > 0) {
        if (seenEventIds.has(parsed.eventId)) continue
        seenEventIds.add(parsed.eventId)
      }

      let period: { day: string; month: string } | null = null
      if (typeof parsed.tsMs === 'number' && Number.isFinite(parsed.tsMs)) {
        period = kstPeriodFromMs(parsed.tsMs)
      } else if (typeof parsed.ts === 'string' && Number.isFinite(Date.parse(parsed.ts))) {
        period = kstPeriodFromMs(Date.parse(parsed.ts))
      } else if (dayMatch) {
        period = { day: dayMatch[1], month: dayMatch[1].slice(0, 7) }
      }
      if (!period) {
        malformedLines += 1
        continue
      }
      if (period.month !== options.periodMonth) continue

      const rawCostUsd =
        typeof parsed.rawCostUsd === 'number' && Number.isFinite(parsed.rawCostUsd) ? parsed.rawCostUsd : null
      const inputTok =
        typeof parsed.inputTok === 'number' && Number.isFinite(parsed.inputTok) && parsed.inputTok >= 0
          ? parsed.inputTok
          : null

      if (parsed.ok === false && !(rawCostUsd !== null && rawCostUsd > 0) && !(inputTok !== null && inputTok > 0)) {
        continue
      }

      monthCalls += 1
      const isToday = period.day === options.periodDay
      if (isToday) todayCalls += 1

      if (rawCostUsd !== null && rawCostUsd > 0) {
        monthSum += rawCostUsd
        if (isToday) todaySum += rawCostUsd
        continue
      }

      const inputRate = resolveInputRate(catalog, parsed)
      if (inputRate !== null && inputTok !== null) {
        const estimatedUsd = (inputRate * inputTok) / 1_000_000
        monthSum += estimatedUsd
        if (isToday) todaySum += estimatedUsd
      } else {
        unpricedCalls += 1
        if (isToday) todayUnpricedCalls += 1
      }
    }
  }

  if (malformedLines > 0) {
    return unavailableSummary({ monthCalls, todayCalls, unpricedCalls })
  }
  if (monthCalls === 0) {
    return zeroSummary()
  }
  if (unpricedCalls > 0) {
    return {
      monthUsd: null,
      todayUsd: todayUnpricedCalls > 0 ? null : todaySum,
      monthCalls,
      todayCalls,
      unpricedCalls,
      source: 'local-ledger',
      status: 'unpriced',
    }
  }

  return {
    monthUsd: monthSum,
    todayUsd: todaySum,
    monthCalls,
    todayCalls,
    unpricedCalls: 0,
    source: 'local-ledger',
    status: 'ok',
  }
}
