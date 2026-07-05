// packages/ui/types/grades.ts
//
// PR1 — new file. Defines the wire types for the mihomo `/grades/*` API
// (see /Users/lambert/Workspace/clashed/metacubexd-grades-pr/API_CONTRACT.md).
// Pure type module: zero runtime cost, no imports. Consumed by
// composables/useApi.ts (PR1), stores/grades.ts (PR2), and pages/grades.vue
// (PR2/PR3).

/**
 * One (proxy, service) sample point: stable Grade + latency statistics.
 * Mirrors mihomo `constant.Grade` and the JSON shape documented in
 * `API_CONTRACT.md` §2. `?` covers the "not enough samples yet" case
 * (samples < 3) — distinguished from `F` (probed but consistently dead).
 */
export type Grade = 'A' | 'B' | 'C' | 'D' | 'F' | '?'

/** Built-in probe service: which test URL + which domains it stands in for. */
export interface GradeService {
  /** Stable id, lowercase ASCII, no spaces. Matches the `builtin:` keyword
   *  in the mihomo `smart-select` config (e.g. "github", "openai"). */
  id: string
  /** Bare-apex domains (no leading dot). The DOMAIN-SUFFIX list a dashboard
   *  would inject as routing rules. */
  domains: string[]
  /** Probe URL used by mihomo's HealthCheck. */
  url: string
}

/** Per-(proxy, service) aggregate. */
export interface ServiceProbeResult {
  service: string
  url: string
  samples: number
  alive_samples: number
  /** 0.0–100.0, one decimal place sufficient. */
  loss_pct: number
  /** Milliseconds. 0 means "no successful samples in the window". */
  median_ms: number
  p95_ms: number
  stdev_ms: number
  last_delay_ms: number
  grade: Grade
  /** ISO8601 UTC, e.g. "2026-07-05T07:08:33Z". */
  last_checked: string
}

/** Job status for the asynchronous retest endpoints. */
export type JobState = 'queued' | 'running' | 'done' | 'error'

export interface JobStatus {
  id: string
  state: JobState
  started_at: string
  ended_at?: string
  error?: string
}

/** 429 throttle body (consumed uniformly by all retest endpoints). */
export interface ThrottleError {
  error: 'throttled'
  /** Milliseconds the client should wait before retrying. */
  retry_after_ms: number
}

/**
 * Endpoint responses — wrappers as documented in API_CONTRACT.md §5.
 * Every endpoint returns its payload inside a single-key object so future
 * fields can be added without breaking existing clients.
 */
export interface GradeServicesResponse {
  services: GradeService[]
}

export interface GradeProxiesResponse {
  grades: ServiceProbeResult[]
}

export interface GradeProxyResponse {
  name: string
  grades: ServiceProbeResult[]
}

export type JobEnqueueResponse = JobStatus

// ─── Internal view-model types (consumed by the matrix UI) ────────────────

/**
 * Pivot of `ServiceProbeResult[]` into a (proxy × service) lookup for O(1)
 * cell access in the matrix component. Computed in `stores/grades.ts`.
 *
 * Outer key: proxy name. Inner key: service id. Missing entries mean
 * "not yet measured" — render with `?` placeholder.
 */
export type GradeMatrix = Map<string, Map<string, ServiceProbeResult>>

/** Circuit breaker state lifted from the mihomo `Proxy` interface.
 *  Surfaced in the drawer when present; undefined when the backend is old
 *  (pre-PR6 circuit breaker). PR1 doesn't fetch this directly — it piggy-
 *  backs on the existing `/proxies` response. */
export interface CircuitBreakerState {
  tripped_until: string | null
  fail_streak: number
}
