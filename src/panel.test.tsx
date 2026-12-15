import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { UsageState } from './protocol'

const readyState: UsageState = {
  status: 'ready',
  message: '조회 완료 · USD · Asia/Seoul 기준',
  checkedAt: Date.parse('2026-12-16T03:00:00.000Z'),
  refreshing: false,
  canConnect: false,
  confirmationKey: null,
  connected: true,
  snapshot: {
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
}

test('panel renders Jev-Omni 사용 비용 section below 이번 달 사용 비중', async () => {
  const host = mockHost({
    requests: {
      'usage.get': readyState
    }
  })
  const view = await mount(panel, { host })
  try {
    const serialized = JSON.stringify(view.tree())
    assert.ok(serialized.includes('이번 달 사용 비중'))
    assert.ok(serialized.includes('Jev-Omni 사용 비용'))
    assert.ok(serialized.includes('$0.0042'))
    assert.ok(serialized.includes('12회'))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('panel shows unpriced Jev calls without faking $0.00', async () => {
  const host = mockHost({
    requests: {
      'usage.get': {
        ...readyState,
        snapshot: {
          ...readyState.snapshot!,
          jev: {
            monthUsd: null,
            todayUsd: null,
            monthCalls: 2,
            todayCalls: 1,
            unpricedCalls: 2,
            source: 'local-ledger',
            status: 'unpriced'
          }
        }
      }
    }
  })
  const view = await mount(panel, { host })
  try {
    const serialized = JSON.stringify(view.tree())
    assert.ok(serialized.includes('Jev-Omni 사용 비용'))
    assert.ok(serialized.includes('미확인 (2건)'))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})
