// packages/ui/stores/__tests__/grades.spec.ts
//
// Unit tests for the Pinia store. We create a fresh Pinia instance per
// test and stub out the API module so the store is fully exercised
// against an in-memory fake backend.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { onScopeDispose } from 'vue'

vi.stubGlobal('onScopeDispose', onScopeDispose)

// ─── Fixtures ─────────────────────────────────────────────────────────────

const fakeServices = [
  { id: 'github', url: 'https://github.com', domains: ['.github.com'] },
  { id: 'openai', url: 'https://chat.openai.com', domains: ['.openai.com'] },
]

function fakeResult(
  proxy: string,
  service: string,
  grade: 'A' | 'B' | 'C' | 'D' | 'F' | '?',
) {
  return {
    proxy,
    service,
    url: `https://${service}.test`,
    samples: 10,
    alive_samples: grade === 'F' ? 0 : 9,
    loss_pct: grade === 'F' ? 100 : grade === 'A' ? 0 : 10,
    median_ms: grade === 'F' ? 0 : grade === 'A' ? 80 : 300,
    p95_ms: grade === 'F' ? 0 : grade === 'A' ? 150 : 500,
    stdev_ms: grade === 'F' ? 0 : 25,
    last_delay_ms: grade === 'F' ? 0 : grade === 'A' ? 75 : 280,
    grade,
    last_checked: '2026-07-05T07:08:33Z',
  }
}

const fakeRows = [
  fakeResult('HK-01', 'github', 'A'),
  fakeResult('HK-01', 'openai', 'C'),
  fakeResult('US-01', 'github', 'B'),
  fakeResult('US-01', 'openai', 'A'),
]

// ─── API stub via vi.hoisted to be referenceable inside vi.mock factory ──
//
// vi.mock factories are hoisted above top-level variables, so we cannot
// reference `fakeRows` directly. vi.hoisted runs at hoist time and gives
// us a mutable shared holder that the mock factory and the tests can
// both reach.

const apiMock = vi.hoisted(() => ({
  fetchGradeServicesAPI: vi.fn(async () => ({ services: fakeServices })),
  fetchAllGradesAPI: vi.fn(async () => ({ grades: fakeRows })),
  fetchProxyGradesAPI: vi.fn(async () => ({ name: 'HK-01', grades: [] })),
  fetchJobStatusAPI: vi.fn(async () => ({
    id: 'job-1',
    state: 'done' as const,
    started_at: '2026-07-05T07:08:33Z',
    ended_at: '2026-07-05T07:09:01Z',
  })),
  retestProxyGradesAPI: vi.fn(async () => ({
    id: 'job-1',
    state: 'queued' as const,
    started_at: '2026-07-05T07:08:33Z',
  })),
  retestAllGradesAPI: vi.fn(async () => ({
    id: 'job-all',
    state: 'queued' as const,
    started_at: '2026-07-05T07:08:33Z',
  })),
  retestGroupGradesAPI: vi.fn(async () => ({
    id: 'job-g',
    state: 'queued' as const,
    started_at: '2026-07-05T07:08:33Z',
  })),
}))

vi.mock('~/composables/useApi', () => apiMock)

vi.stubGlobal('useEndpointStore', () => ({
  currentEndpoint: { url: 'http://localhost:9090', secret: '' },
}))

// ─── Tests ────────────────────────────────────────────────────────────────

describe('useGradesStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    // restore defaults after clearAllMocks zeroes call counts
    apiMock.fetchGradeServicesAPI.mockResolvedValue({ services: fakeServices })
    apiMock.fetchAllGradesAPI.mockResolvedValue({ grades: fakeRows })
    apiMock.fetchProxyGradesAPI.mockResolvedValue({
      name: 'HK-01',
      grades: [],
    })
    apiMock.fetchJobStatusAPI.mockResolvedValue({
      id: 'job-1',
      state: 'done',
      started_at: '2026-07-05T07:08:33Z',
      ended_at: '2026-07-05T07:09:01Z',
    })
    apiMock.retestProxyGradesAPI.mockResolvedValue({
      id: 'job-1',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
    apiMock.retestAllGradesAPI.mockResolvedValue({
      id: 'job-all',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
    apiMock.retestGroupGradesAPI.mockResolvedValue({
      id: 'job-g',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
  })

  it('mount() detects backend and loads initial matrix', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    expect(store.backendSupported).toBe(true)
    expect(store.services).toHaveLength(2)
    expect(store.proxyNames).toEqual(['HK-01', 'US-01'])
    expect(store.cellOf('HK-01', 'github')?.grade).toBe('A')
    expect(store.cellOf('US-01', 'openai')?.grade).toBe('A')
  })

  it('mount() sets backendSupported=false on 404', async () => {
    apiMock.fetchGradeServicesAPI.mockRejectedValueOnce({
      response: { status: 404 },
    })
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    expect(store.backendSupported).toBe(false)
    expect(store.services).toEqual([])
  })

  it('worstGradeOf returns the worst grade across services', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    // HK-01: github=A, openai=C → worst = C
    expect(store.worstGradeOf('HK-01')).toBe('C')
    // US-01: github=B, openai=A → worst = B
    expect(store.worstGradeOf('US-01')).toBe('B')
  })

  it('worstGradeOf returns "?" for an unknown proxy', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    expect(store.worstGradeOf('nope')).toBe('?')
  })

  it('servicesForProxy returns one entry per probed service', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    const r = store.servicesForProxy('HK-01')
    expect(r.map((x) => x.service).sort()).toEqual(['github', 'openai'])
  })

  it('retestOne calls API and stores job id in activeJobs', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    const job = await store.retestOne('HK-01')
    expect(job.id).toBe('job-1')
    expect(apiMock.retestProxyGradesAPI).toHaveBeenCalledTimes(1)
    // pollJobUntilDone fires asynchronously; clear it to avoid leaks
    store.stopPolling()
    store.activeJobs.clear()
  })

  it('retestOne short-circuits on client throttle (no API call)', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    // First call goes through
    await store.retestOne('HK-01')
    store.activeJobs.clear()
    // Second call within 30s should reject with throttle
    await expect(store.retestOne('HK-01')).rejects.toMatchObject({
      isThrottle: true,
    })
    expect(apiMock.retestProxyGradesAPI).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('retestAll short-circuits on client throttle within 5min', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    await store.retestAll()
    store.activeJobs.clear()
    await expect(store.retestAll()).rejects.toMatchObject({
      isThrottle: true,
    })
    expect(apiMock.retestAllGradesAPI).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('applySingleUpdate replaces exactly one cell immutably', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    const oldRef = store.matrix
    store.applySingleUpdate(
      'HK-01',
      'github',
      fakeResult('HK-01', 'github', 'F'),
    )
    expect(store.matrix).not.toBe(oldRef) // reference changed → reactive
    expect(store.cellOf('HK-01', 'github')?.grade).toBe('F')
    // other cells unchanged
    expect(store.cellOf('US-01', 'github')?.grade).toBe('B')
  })

  it('applyBulkUpdate pivots and replaces full matrix', async () => {
    const { useGradesStore } = await import('~/stores/grades')
    const store = useGradesStore()
    await store.mount()
    store.applyBulkUpdate([
      fakeResult('JP-01', 'github', 'A'),
      fakeResult('JP-01', 'openai', 'A'),
    ])
    expect(store.proxyNames).toContain('JP-01')
    expect(store.cellOf('JP-01', 'github')?.grade).toBe('A')
    // The old HK-01 / US-01 entries are gone (bulk = full replace).
    expect(store.cellOf('HK-01', 'github')).toBeUndefined()
  })
})
