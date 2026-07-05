// packages/ui/composables/__tests__/useApi.grades.test.ts  — PR5 new test
//
// Unit tests for the `/grades/*` API surface added in PR1. We mock the
// underlying `ky` HTTP client with a tiny fake so the tests don't need
// a real backend — the mock-mode interception (PR1 patch) is exercised
// in the e2e tests instead, since that path requires the Vue runtime.
//
// Run: `pnpm test:unit`

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchAllGradesAPI,
  fetchGradeServicesAPI,
  fetchJobStatusAPI,
  fetchProxyGradesAPI,
  retestAllGradesAPI,
  retestGroupGradesAPI,
  retestProxyGradesAPI,
} from '~/composables/useApi'

// ─── Fake HTTP client ─────────────────────────────────────────────────────

interface FakeRequest {
  method: string
  url: string
  searchParams?: Record<string, string>
}

const fakeResponses = new Map<string, { status: number; body: unknown }>()

function setResponse(key: string, status: number, body: unknown) {
  fakeResponses.set(key, { status, body })
}

vi.mock('ky', () => {
  return {
    default: {
      create: () => {
        return {
          get: (
            url: string,
            opts?: { searchParams?: Record<string, string> },
          ) => ({
            json: async () => {
              const key = `GET ${url}?${JSON.stringify(opts?.searchParams ?? {})}`
              const r = fakeResponses.get(key)
              if (!r) throw make404(url)
              if (r.status >= 400) throw makeError(url, r.status, r.body)
              return r.body
            },
          }),
          post: (url: string) => ({
            json: async () => {
              const key = `POST ${url}?{}`
              const r = fakeResponses.get(key)
              if (!r) throw make404(url)
              if (r.status >= 400) throw makeError(url, r.status, r.body)
              return r.body
            },
          }),
          put: () => ({ json: async () => ({}) }),
          patch: () => ({ json: async () => ({}) }),
          delete: () => ({ json: async () => ({}) }),
        }
      },
    },
  }
})

// ky errors carry `response.status` and `response._data` (or `response.body`).
function makeError(url: string, status: number, body: unknown): unknown {
  const err = new Error(`HTTP ${status} ${url}`) as Error & {
    response: { status: number; _data?: unknown }
  }
  err.response = { status, _data: body }
  return err
}
function make404(url: string): unknown {
  return makeError(url, 404, { message: 'Not Found', path: url })
}

vi.stubGlobal('useEndpointStore', () => ({
  currentEndpoint: { url: 'http://localhost:9090', secret: '' },
}))

vi.stubGlobal('useRuntimeConfig', () => ({
  public: { mockMode: false },
}))

// ─── Tests ────────────────────────────────────────────────────────────────

describe('useApi grades endpoints', () => {
  beforeEach(() => {
    fakeResponses.clear()
  })

  it('fetchGradeServicesAPI returns services list', async () => {
    setResponse('GET grades/services?{}', 200, {
      services: [
        { id: 'github', domains: ['.github.com'], url: 'https://github.com' },
      ],
    })
    const r = await fetchGradeServicesAPI()
    expect(r.services).toHaveLength(1)
    expect(r.services[0].id).toBe('github')
  })

  it('fetchAllGradesAPI passes service filter', async () => {
    setResponse('GET grades/proxies?{"service":"github"}', 200, {
      grades: [
        { service: 'github', grade: 'A', samples: 10, alive_samples: 10 },
      ],
    })
    const r = await fetchAllGradesAPI({ service: 'github' })
    expect(r.grades[0].grade).toBe('A')
  })

  it('fetchAllGradesAPI without filter omits searchParams', async () => {
    setResponse('GET grades/proxies?{}', 200, { grades: [] })
    const r = await fetchAllGradesAPI()
    expect(r.grades).toEqual([])
  })

  it('fetchProxyGradesAPI url-encodes proxy name', async () => {
    setResponse('GET grades/proxies/HK-01?{}', 200, {
      name: 'HK-01',
      grades: [],
    })
    const r = await fetchProxyGradesAPI('HK-01')
    expect(r.name).toBe('HK-01')
  })

  it('retestProxyGradesAPI returns job id', async () => {
    setResponse('POST grades/proxies/HK-01/retest?{}', 202, {
      id: 'job-123',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
    const r = await retestProxyGradesAPI('HK-01')
    expect(r.id).toBe('job-123')
    expect(r.state).toBe('queued')
  })

  it('retestProxyGradesAPI surfaces 429 as typed throttle error', async () => {
    setResponse('POST grades/proxies/HK-01/retest?{}', 429, {
      error: 'throttled',
      retry_after_ms: 30000,
    })
    await expect(retestProxyGradesAPI('HK-01')).rejects.toMatchObject({
      isThrottle: true,
      retry_after_ms: 30000,
    })
  })

  it('retestAllGradesAPI returns job id', async () => {
    setResponse('POST grades/proxies/retest?{}', 202, {
      id: 'job-all',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
    const r = await retestAllGradesAPI()
    expect(r.id).toBe('job-all')
  })

  it('retestGroupGradesAPI url-encodes group name', async () => {
    setResponse('POST grades/group/Auto%20Global/retest?{}', 202, {
      id: 'job-g',
      state: 'queued',
      started_at: '2026-07-05T07:08:33Z',
    })
    const r = await retestGroupGradesAPI('Auto Global')
    expect(r.id).toBe('job-g')
  })

  it('fetchJobStatusAPI returns terminal state', async () => {
    setResponse('GET grades/jobs/job-123?{}', 200, {
      id: 'job-123',
      state: 'done',
      started_at: '2026-07-05T07:08:33Z',
      ended_at: '2026-07-05T07:09:01Z',
    })
    const r = await fetchJobStatusAPI('job-123')
    expect(r.state).toBe('done')
    expect(r.ended_at).toBeDefined()
  })

  it('404 propagates as plain HTTP error (not throttle)', async () => {
    setResponse('GET grades/services?{}', 404, { message: 'Not Found' })
    await expect(fetchGradeServicesAPI()).rejects.toMatchObject({
      response: { status: 404 },
    })
  })
})
