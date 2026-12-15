import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readLocalJevUsage } from './jev-ledger'

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

test('missing ledger directory (ENOENT) returns clean zero summary', () => {
  const homeDir = makeTempDir('jev-enoent-')
  try {
    const res = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      homeDir,
    })
    assert.deepEqual(res, {
      monthUsd: 0,
      todayUsd: 0,
      monthCalls: 0,
      todayCalls: 0,
      unpricedCalls: 0,
      source: 'none',
      status: 'zero',
    })
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
})

test('sums rawCostUsd and catalog input rates across KST day and month boundaries', () => {
  const root = makeTempDir('jev-sum-')
  try {
    const ledgerDir = path.join(root, 'ledger')
    const decisionsDir = path.join(ledgerDir, 'jev-decisions')
    mkdirSync(decisionsDir, { recursive: true })

    const primaryCatalog = path.join(root, 'missing-catalog.json')
    const fallbackCatalog = path.join(root, 'pricing-catalog.json')
    writeFileSync(
      fallbackCatalog,
      JSON.stringify({
        schemaVersion: 1,
        models: {
          'sionic-ai/jev-omni': { input: 0.2 },
        },
      }),
    )

    // 2026-11-30T15:00:00.000Z === 2026-12-01 00:00:00 KST (belongs to 2026-12)
    // 2026-11-30T14:59:59.000Z === 2026-11-30 23:59:59 KST (excluded: 2026-11)
    writeFileSync(
      path.join(decisionsDir, '2026-11-30.jsonl'),
      [
        JSON.stringify({ eventId: 'nov-1', tsMs: Date.parse('2026-11-30T14:59:59.000Z'), ok: true, rawCostUsd: 9.99 }),
        JSON.stringify({ eventId: 'dec-1', tsMs: Date.parse('2026-11-30T15:00:00.000Z'), ok: true, rawCostUsd: 0.004 }),
        // Duplicate eventId should not be double-counted
        JSON.stringify({ eventId: 'dec-1', tsMs: Date.parse('2026-11-30T15:00:00.000Z'), ok: true, rawCostUsd: 0.004 }),
      ].join('\n') + '\n',
    )

    // 2026-12-15T15:00:00.000Z === 2026-12-16 00:00:00 KST (today: 2026-12-16)
    writeFileSync(
      path.join(decisionsDir, '2026-12-16.jsonl'),
      [
        JSON.stringify({
          eventId: 'dec-today-1',
          tsMs: Date.parse('2026-12-15T15:00:00.000Z'),
          ok: true,
          model: 'sionic-ai/jev-omni',
          inputTok: 5_000,
          rawCostUsd: null,
        }),
        JSON.stringify({
          eventId: 'dec-today-fail',
          tsMs: Date.parse('2026-12-16T01:00:00.000Z'),
          ok: false,
          inputTok: null,
          rawCostUsd: null,
        }),
      ].join('\n') + '\n',
    )

    const res = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      ledgerDir,
      catalogPaths: [primaryCatalog, fallbackCatalog],
    })

    // dec-today-1 estimated cost: 0.2 * 5000 / 1_000_000 = 0.001
    assert.equal(res.status, 'ok')
    assert.equal(res.source, 'local-ledger')
    assert.equal(res.monthCalls, 2)
    assert.equal(res.todayCalls, 1)
    assert.equal(res.unpricedCalls, 0)
    assert.ok(Math.abs((res.monthUsd ?? 0) - 0.005) < 1e-12)
    assert.ok(Math.abs((res.todayUsd ?? 0) - 0.001) < 1e-12)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('unpriced calls (no rawCostUsd and null/missing catalog input) never fake $0.00', () => {
  const root = makeTempDir('jev-unpriced-')
  try {
    const homeDir = path.join(root, 'home')
    const decisionsDir = path.join(homeDir, '.orca', 'state', 'usage-ledger', 'jev-decisions')
    const catalogPath = path.join(homeDir, '.orca', 'bots', 'usage-cost-reporter', 'usage-ledger', 'pricing-catalog.json')
    mkdirSync(decisionsDir, { recursive: true })
    mkdirSync(path.dirname(catalogPath), { recursive: true })
    writeFileSync(
      catalogPath,
      JSON.stringify({
        models: {
          'sionic-ai/jev-omni': { input: null, priceStatus: 'unverified_pending_probe' },
        },
      }),
    )
    writeFileSync(
      path.join(decisionsDir, '2026-12-16.jsonl'),
      [
        JSON.stringify({ eventId: 'e1', tsMs: Date.parse('2026-12-16T03:00:00.000Z'), ok: true, inputTok: 1200, rawCostUsd: null }),
        JSON.stringify({ eventId: 'e2', tsMs: Date.parse('2026-12-15T03:00:00.000Z'), ok: true, rawCostUsd: 0.02 }),
      ].join('\n') + '\n',
    )

    const res = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      homeDir,
    })
    assert.deepEqual(res, {
      monthUsd: null,
      todayUsd: null,
      monthCalls: 2,
      todayCalls: 1,
      unpricedCalls: 1,
      source: 'local-ledger',
      status: 'unpriced',
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refuses symlinked jev-decisions files, directories, and pricing catalogs', () => {
  const root = makeTempDir('jev-symlink-')
  try {
    const decoyJsonl = path.join(root, 'decoy.jsonl')
    writeFileSync(
      decoyJsonl,
      JSON.stringify({ eventId: 's1', tsMs: Date.parse('2026-12-16T02:00:00.000Z'), ok: true, rawCostUsd: 5.0 }) + '\n',
    )

    // 1. Symlinked .jsonl file
    const ledgerFileSym = path.join(root, 'ledger-file-sym')
    mkdirSync(path.join(ledgerFileSym, 'jev-decisions'), { recursive: true })
    symlinkSync(decoyJsonl, path.join(ledgerFileSym, 'jev-decisions', '2026-12-16.jsonl'))
    const fileRes = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      ledgerDir: ledgerFileSym,
    })
    assert.equal(fileRes.status, 'unavailable')
    assert.equal(fileRes.monthUsd, null)

    // 2. Symlinked jev-decisions directory
    const targetDir = path.join(root, 'real-decisions')
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(
      path.join(targetDir, '2026-12-16.jsonl'),
      JSON.stringify({ eventId: 's2', tsMs: Date.parse('2026-12-16T02:00:00.000Z'), ok: true, rawCostUsd: 2.0 }) + '\n',
    )
    const ledgerDirSym = path.join(root, 'ledger-dir-sym')
    mkdirSync(ledgerDirSym, { recursive: true })
    symlinkSync(targetDir, path.join(ledgerDirSym, 'jev-decisions'), 'dir')
    const dirRes = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      ledgerDir: ledgerDirSym,
    })
    assert.equal(dirRes.status, 'unavailable')
    assert.equal(dirRes.monthUsd, null)

    // 3. Symlinked pricing-catalog.json is never followed
    const realCat = path.join(root, 'real-cat.json')
    writeFileSync(realCat, JSON.stringify({ models: { 'sionic-ai/jev-omni': { input: 0.5 } } }))
    const symCat = path.join(root, 'sym-cat.json')
    symlinkSync(realCat, symCat)
    const ledgerValid = path.join(root, 'ledger-valid')
    mkdirSync(path.join(ledgerValid, 'jev-decisions'), { recursive: true })
    writeFileSync(
      path.join(ledgerValid, 'jev-decisions', '2026-12-16.jsonl'),
      JSON.stringify({ eventId: 's3', tsMs: Date.parse('2026-12-16T02:00:00.000Z'), ok: true, inputTok: 1000, rawCostUsd: null }) + '\n',
    )
    const catRes = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      ledgerDir: ledgerValid,
      catalogPaths: [symCat],
    })
    assert.equal(catRes.status, 'unpriced')
    assert.equal(catRes.unpricedCalls, 1)
    assert.equal(catRes.monthUsd, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('corrupt JSONL returns unavailable instead of faking $0.00', () => {
  const root = makeTempDir('jev-corrupt-')
  try {
    const ledgerDir = path.join(root, 'ledger')
    mkdirSync(path.join(ledgerDir, 'jev-decisions'), { recursive: true })
    writeFileSync(path.join(ledgerDir, 'jev-decisions', '2026-12-16.jsonl'), '{"broken": \n')
    const res = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
      ledgerDir,
    })
    assert.equal(res.status, 'unavailable')
    assert.equal(res.monthUsd, null)
    assert.equal(res.todayUsd, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reads ORCA_USAGE_LEDGER_DIR when ledgerDir and homeDir are omitted', () => {
  const root = makeTempDir('jev-env-')
  const prev = process.env.ORCA_USAGE_LEDGER_DIR
  try {
    const decisionsDir = path.join(root, 'jev-decisions')
    mkdirSync(decisionsDir, { recursive: true })
    writeFileSync(
      path.join(decisionsDir, '2026-12-16.jsonl'),
      JSON.stringify({ eventId: 'env-1', tsMs: Date.parse('2026-12-16T04:00:00.000Z'), ok: true, rawCostUsd: 0.15 }) + '\n',
    )
    process.env.ORCA_USAGE_LEDGER_DIR = root
    const res = readLocalJevUsage({
      periodDay: '2026-12-16',
      periodMonth: '2026-12',
    })
    assert.equal(res.status, 'ok')
    assert.equal(res.source, 'local-ledger')
    assert.ok(Math.abs((res.monthUsd ?? 0) - 0.15) < 1e-12)
    assert.ok(Math.abs((res.todayUsd ?? 0) - 0.15) < 1e-12)
  } finally {
    if (prev === undefined) delete process.env.ORCA_USAGE_LEDGER_DIR
    else process.env.ORCA_USAGE_LEDGER_DIR = prev
    rmSync(root, { recursive: true, force: true })
  }
})
