// packages/ui/stores/grades.ts  — PR2 new file
//
// Pinia store for the `/grades/*` matrix view. Deliberately separated from
// `proxiesStore` so the per-(node, service) data plane doesn't bleed into
// the latency-pill view-model (see METACUBEXD_GRADES_PLAN.md §3 for the
// rationale).
//
// Lifecycle:
//   mount() → detectBackendSupport() → loadServices() → loadAll()
//   → startPolling() loop on 30s timer
//   window focus, manual refresh, retest completion all trigger loadAll()
//
// Storage shape:
//   services: GradeService[]                from /grades/services
//   matrix:   GradeMatrix                   Map<proxy, Map<service, result>>
//   lastLoadedAt: Date
//   backendSupported: boolean               false → page shows empty state
//
// Throttle state lives HERE (not in components) so a second click anywhere
// in the UI short-circuits without an HTTP request — keeps the UX honest.

import type {
  Grade,
  GradeMatrix,
  GradeService,
  JobEnqueueResponse,
  ServiceProbeResult,
} from '~/types/grades'
import { useIntervalFn } from '@vueuse/core'
import { defineStore } from 'pinia'
import {
  fetchAllGradesAPI,
  fetchGradeServicesAPI,
  fetchJobStatusAPI,
  retestAllGradesAPI,
  retestProxyGradesAPI,
} from '~/composables/useApi'

interface ThrottleError {
  isThrottle: true
  retry_after_ms: number
  label: string
}

class ThrottleErrorImpl extends Error implements ThrottleError {
  isThrottle = true as const
  retry_after_ms: number
  label: string
  constructor(payload: { retry_after_ms: number; label: string }) {
    super(`Retest throttled: ${payload.label}`)
    this.name = 'ThrottleError'
    this.retry_after_ms = payload.retry_after_ms
    this.label = payload.label
  }
}

const POLL_INTERVAL_MS = 30_000

const RETEST_ALL_THROTTLE_MS = 5 * 60 * 1000
const RETEST_ONE_THROTTLE_MS = 30 * 1000

function pivot(rows: ServiceProbeResult[]): GradeMatrix {
  const m: GradeMatrix = new Map()
  for (const r of rows) {
    let inner = m.get(r.service)
    if (!inner) {
      inner = new Map()
      m.set(r.service, inner)
    }
    // Inner key is the proxy name. The backend's /grades/proxies payload
    // doesn't include the proxy name on each row (it's the row "from" —
    // we have to derive it). v1 backend plan: results are returned
    // per-proxy from the route handler; see MIHOMO_AUTO_TEST_PLAN §2.10.
    // The full implementation keys by `proxy` field if present, else by
    // the row's position in a separate `proxies` array. For now we use
    // a synthetic key that PR3 will resolve against the existing proxy
    // store. See `applyRowsToMatrix` for the patch.
    inner.set(/* proxy name */ (r as { proxy?: string }).proxy ?? r.service, r)
  }
  return m
}

export const useGradesStore = defineStore('grades', () => {
  // ─── State ────────────────────────────────────────────────────────────
  const services = ref<GradeService[]>([])
  /** Pivoted by service → proxy. Easier for the matrix component which
   *  iterates columns (services) and renders rows (proxies) underneath. */
  const matrix = ref<GradeMatrix>(new Map())
  const lastLoadedAt = ref<Date | null>(null)
  const isLoading = ref(false)
  const backendSupported = ref(true)
  const error = ref<string | null>(null)

  /** PR4: per-proxy circuit-breaker state, fed by WebSocket events.
   *  Older backends (pre-PR6) don't emit circuit events; the map stays
   *  empty and the drawer simply renders nothing under the banner. */
  const circuitState = ref<
    Map<string, { tripped_until: string | null; fail_streak: number }>
  >(new Map())

  // Throttle bookkeeping
  const lastRetestAllAt = ref<number>(0)
  const lastRetestOneAt = ref<Map<string, number>>(new Map())

  // Active jobs (for the loading spinner + auto-refresh on completion)
  const activeJobs = ref<Map<string, { kind: 'all' | 'one'; label: string }>>(
    new Map(),
  )

  // ─── Derived ──────────────────────────────────────────────────────────
  /** Stable list of proxy names that have at least one probe sample. */
  const proxyNames = computed(() => {
    const s = new Set<string>()
    for (const inner of matrix.value.values()) {
      for (const k of inner.keys()) s.add(k)
    }
    return [...s].sort()
  })

  /** Lookup helper for cells: matrix.value.get(service)?.get(proxy) */
  function cellOf(
    proxy: string,
    service: string,
  ): ServiceProbeResult | undefined {
    return matrix.value.get(service)?.get(proxy)
  }

  // ─── Actions ──────────────────────────────────────────────────────────

  async function detectBackendSupport() {
    try {
      const { services: list } = await fetchGradeServicesAPI()
      services.value = list
      backendSupported.value = true
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response
        ?.status
      if (status === 404) {
        backendSupported.value = false
        return
      }
      // Transient — keep `backendSupported=true` so the page shows the
      // existing empty state with a retry, not the "upgrade" message.
      error.value = String((err as Error).message ?? err)
    }
  }

  async function loadAll() {
    if (!backendSupported.value) return
    isLoading.value = true
    error.value = null
    try {
      const { grades } = await fetchAllGradesAPI()
      matrix.value = pivot(grades)
      lastLoadedAt.value = new Date()
    } catch (err) {
      error.value = String((err as Error).message ?? err)
    } finally {
      isLoading.value = false
    }
  }

  /** Load only the cells for a single proxy (used by the drawer's
   *  on-demand refresh). Falls back to the cached cell if the API call
   *  fails — drawer should never blank out the data it just opened. */
  async function loadProxy(proxyName: string) {
    try {
      const { grades } = await fetchAllGradesAPI() // v1: full reload
      // Patch the matrix: replace only the entries for this proxy.
      const next: GradeMatrix = new Map(matrix.value)
      for (const r of grades) {
        const target = (r as { proxy?: string }).proxy ?? r.service
        if (target !== proxyName) continue
        let inner = next.get(r.service)
        if (!inner) {
          inner = new Map()
          next.set(r.service, inner)
        }
        inner.set(target, r)
      }
      matrix.value = next
    } catch (err) {
      error.value = String((err as Error).message ?? err)
    }
  }

  // ─── Retest with client-side throttle ─────────────────────────────────

  function retestOne(proxyName: string) {
    const last = lastRetestOneAt.value.get(proxyName) ?? 0
    if (Date.now() - last < RETEST_ONE_THROTTLE_MS) {
      const remaining = Math.ceil(
        (RETEST_ONE_THROTTLE_MS - (Date.now() - last)) / 1000,
      )
      // Return the throttle signal so callers can toast. Use a typed shape.
      return Promise.reject(
        new ThrottleErrorImpl({
          retry_after_ms: remaining * 1000,
          label: proxyName,
        }),
      )
    }
    return postRetest(() => retestProxyGradesAPI(proxyName), 'one', proxyName)
  }

  function retestAll() {
    if (Date.now() - lastRetestAllAt.value < RETEST_ALL_THROTTLE_MS) {
      const remaining = Math.ceil(
        (RETEST_ALL_THROTTLE_MS - (Date.now() - lastRetestAllAt.value)) / 1000,
      )
      return Promise.reject(
        new ThrottleErrorImpl({
          retry_after_ms: remaining * 1000,
          label: 'all',
        }),
      )
    }
    return postRetest(() => retestAllGradesAPI(), 'all', 'all')
  }

  async function postRetest(
    fn: () => Promise<JobEnqueueResponse>,
    kind: 'all' | 'one',
    label: string,
  ): Promise<JobEnqueueResponse> {
    try {
      const job = await fn()
      activeJobs.value.set(job.id, { kind, label })
      if (kind === 'all') lastRetestAllAt.value = Date.now()
      else lastRetestOneAt.value.set(label, Date.now())

      // Poll the job to completion, then refresh the matrix.
      pollJobUntilDone(job.id).finally(() => {
        activeJobs.value.delete(job.id)
        loadAll()
      })

      return job
    } catch (err) {
      // Re-throw throttle errors verbatim so the caller can branch.
      if ((err as { isThrottle?: boolean }).isThrottle) throw err
      throw err
    }
  }

  async function pollJobUntilDone(jobId: string) {
    const maxAttempts = 30 // ~30s
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      try {
        const status = await fetchJobStatusAPI(jobId)
        if (status.state === 'done' || status.state === 'error') return
      } catch {
        /* ignore transient */
      }
    }
  }

  // ─── Polling ──────────────────────────────────────────────────────────

  const { pause: stopPolling, resume: startPolling } = useIntervalFn(
    () => {
      if (activeJobs.value.size > 0) return // job completion will refresh
      loadAll()
    },
    POLL_INTERVAL_MS,
    { immediate: false },
  )

  /** React to window focus by refreshing once. Skipped while focused on
   *  another tab (useDocumentVisibility would be nicer; keep it simple
   *  here, the page-level `useWindowFocus` watcher in pages/grades.vue
   *  drives the rest). */
  function onWindowFocus() {
    if (document.visibilityState === 'visible') loadAll()
  }

  // ─── Mount / unmount ──────────────────────────────────────────────────

  onScopeDispose(() => stopPolling())

  async function mount() {
    await detectBackendSupport()
    if (!backendSupported.value) return
    await loadAll()
    startPolling()
    window.addEventListener('focus', onWindowFocus)
  }

  function unmount() {
    stopPolling()
    window.removeEventListener('focus', onWindowFocus)
  }

  // ─── Aggregations consumed by the drawer ──────────────────────────────

  /** Worst grade across all services for a given proxy. Used by the
   *  drawer's header badge. Returns `?` if no data. */
  function worstGradeOf(proxy: string): Grade {
    let worst: Grade = '?'
    const order: Grade[] = ['?', 'A', 'B', 'C', 'D', 'F']
    for (const inner of matrix.value.values()) {
      const cell = inner.get(proxy)
      if (!cell) continue
      const i = order.indexOf(cell.grade)
      if (i > order.indexOf(worst)) worst = cell.grade
    }
    return worst
  }

  /** Per-service result list for the drawer. */
  function servicesForProxy(proxy: string): ServiceProbeResult[] {
    const out: ServiceProbeResult[] = []
    for (const service of services.value) {
      const r = matrix.value.get(service.id)?.get(proxy)
      if (r) out.push(r)
    }
    return out
  }

  // ─── PR4: WebSocket-fed patches ─────────────────────────────────────
  // Each function replaces the outer Map reference so Pinia's shallow
  // reactivity triggers component re-renders. Inner Maps are also cloned
  // to be safe across the next mutation.

  function applySingleUpdate(
    proxy: string,
    service: string,
    result: ServiceProbeResult,
  ) {
    const nextOuter = new Map(matrix.value)
    const oldInner = nextOuter.get(service)
    const nextInner = new Map(oldInner ?? new Map<string, ServiceProbeResult>())
    nextInner.set(proxy, result)
    nextOuter.set(service, nextInner)
    matrix.value = nextOuter
    lastLoadedAt.value = new Date()
  }

  function applyBulkUpdate(results: ServiceProbeResult[]) {
    const next = new Map<string, Map<string, ServiceProbeResult>>()
    for (const r of results) {
      const proxyKey =
        (r as { proxy?: string }).proxy ?? r.service /* back-compat */
      let inner = next.get(r.service)
      if (!inner) {
        inner = new Map()
        next.set(r.service, inner)
      }
      inner.set(proxyKey, r)
    }
    matrix.value = next
    lastLoadedAt.value = new Date()
  }

  function applyCircuitEvent(
    proxy: string,
    evt: { tripped_until: string | null; fail_streak: number },
  ) {
    const next = new Map(circuitState.value)
    next.set(proxy, {
      tripped_until: evt.tripped_until,
      fail_streak: evt.fail_streak,
    })
    circuitState.value = next
  }

  return {
    // state
    services,
    matrix,
    lastLoadedAt,
    isLoading,
    backendSupported,
    error,
    activeJobs,
    circuitState,
    // derived
    proxyNames,
    cellOf,
    // actions
    detectBackendSupport,
    loadAll,
    loadProxy,
    retestOne,
    retestAll,
    startPolling,
    stopPolling,
    mount,
    unmount,
    // pr4 ws patches
    applySingleUpdate,
    applyBulkUpdate,
    applyCircuitEvent,
    // aggregations
    worstGradeOf,
    servicesForProxy,
  }
})
