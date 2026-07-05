import type {
  BackendVersion,
  Config,
  Proxy,
  ProxyProvider,
  ReleaseInfo,
  Rule,
  RuleProvider,
} from '~/types'
import ky from 'ky'
import { compareVersions, isSingBoxVersion } from '~/utils'
import { useControlApi } from './useControlApi'
import { useControlInfo } from './useControlInfo'
import { useMockData } from './useMockData'

// Mock mode support
export function useMockMode() {
  const config = useRuntimeConfig()

  return config.public.mockMode === true
}

interface MockHistory {
  time: string
  delay: number
}
interface MockProxyShape {
  name?: string
  all?: string[]
  history?: MockHistory[]
}
interface MockProviderShape {
  proxies?: MockProxyShape[]
}

const MOCK_HISTORY_CAP = 10

function pickJitteredDelay(previous: number | undefined): number {
  if (!previous || previous <= 0) {
    // No prior datapoint: 90% chance of a "successful" test in the 40-300ms range
    return Math.random() < 0.9 ? Math.round(40 + Math.random() * 260) : 0
  }
  // ±20% jitter around the previous value, never below 1ms
  const variance = previous * 0.2
  return Math.round(
    Math.max(1, previous - variance) + Math.random() * variance * 2,
  )
}

function appendMockHistory(proxy: MockProxyShape, delay: number) {
  const entry: MockHistory = { time: new Date().toISOString(), delay }
  proxy.history = [...(proxy.history ?? []), entry].slice(-MOCK_HISTORY_CAP)
}

function simulateProxyDelay(
  proxies: Record<string, MockProxyShape>,
  proxyName: string,
): { delay: number } {
  const proxy = proxies[proxyName]
  if (!proxy) return { delay: 0 }
  const previous = proxy.history?.at(-1)?.delay
  const delay = pickJitteredDelay(previous)
  appendMockHistory(proxy, delay)
  return { delay }
}

function simulateGroupDelay(
  proxies: Record<string, MockProxyShape>,
  groupName: string,
): Record<string, number> {
  const group = proxies[groupName]
  if (!group?.all) return {}
  const results: Record<string, number> = {}
  for (const child of group.all) {
    results[child] = simulateProxyDelay(proxies, child).delay
  }
  return results
}

function simulateProviderHealthCheck(
  providers: Record<string, MockProviderShape>,
  proxies: Record<string, MockProxyShape>,
  providerName: string,
): Record<string, number> {
  const provider = providers[providerName]
  if (!provider?.proxies) return {}
  const results: Record<string, number> = {}
  for (const node of provider.proxies) {
    if (!node.name) continue
    const previous =
      proxies[node.name]?.history?.at(-1)?.delay ?? node.history?.at(-1)?.delay
    const delay = pickJitteredDelay(previous)
    results[node.name] = delay
    // Keep both the provider's copy and the top-level proxy in sync so a
    // subsequent fetchProxies reflects the new history.
    appendMockHistory(node, delay)
    if (proxies[node.name]) appendMockHistory(proxies[node.name]!, delay)
  }
  return results
}

// Mock data resolver
function getMockData(url: string): unknown {
  // Lazy import to avoid bundling mock data in production
  const config = useRuntimeConfig()
  const mockData = config.public.mockMode === true ? useMockData() : null

  if (!mockData) return {}

  // Remove leading slash if present
  const path = url.startsWith('/') ? url.slice(1) : url

  // Map API endpoints to mock data
  if (path === 'version') return mockData.mockVersion
  if (path === 'configs') return mockData.mockConfig
  if (path === 'proxies') return { proxies: mockData.mockProxies }
  if (path === 'providers/proxies')
    return { providers: mockData.mockProxyProviders }
  // Convert rules array to object for API compatibility
  if (path === 'rules') {
    const rulesObj: Record<string, (typeof mockData.mockRules)[0]> = {}
    mockData.mockRules.forEach((rule, idx) => {
      rulesObj[String(idx)] = rule
    })

    return { rules: rulesObj }
  }
  if (path === 'providers/rules')
    return { providers: mockData.mockRuleProviders }
  if (path === 'rules/disable') return {}
  if (path === 'connections')
    return {
      connections: mockData.mockConnections,
      downloadTotal: 850000000,
      uploadTotal: 125000000,
    }
  if (path === 'group') return { groups: {} }

  // Latency-test endpoints — must be matched before the generic `proxies/` catch-all
  if (path.startsWith('proxies/') && path.endsWith('/delay')) {
    const proxyName = decodeURIComponent(
      path.slice('proxies/'.length, -'/delay'.length),
    )
    return simulateProxyDelay(
      mockData.mockProxies as Record<string, MockProxyShape>,
      proxyName,
    )
  }
  if (path.startsWith('group/') && path.endsWith('/delay')) {
    const groupName = decodeURIComponent(
      path.slice('group/'.length, -'/delay'.length),
    )
    return simulateGroupDelay(
      mockData.mockProxies as Record<string, MockProxyShape>,
      groupName,
    )
  }
  if (path.startsWith('providers/proxies/') && path.endsWith('/healthcheck')) {
    const middle = path.slice(
      'providers/proxies/'.length,
      -'/healthcheck'.length,
    )
    // Two shapes share this prefix: `{provider}/healthcheck` triggers the whole
    // provider (returns a name->delay map), while `{provider}/{node}/healthcheck`
    // tests a single node (returns { delay }, like the per-node delay endpoint).
    const segments = middle.split('/')
    if (segments.length === 2) {
      return simulateProxyDelay(
        mockData.mockProxies as Record<string, MockProxyShape>,
        decodeURIComponent(segments[1]!),
      )
    }
    return simulateProviderHealthCheck(
      mockData.mockProxyProviders as Record<string, MockProviderShape>,
      mockData.mockProxies as Record<string, MockProxyShape>,
      decodeURIComponent(middle),
    )
  }

  // Handle dynamic proxy endpoints
  if (path.startsWith('proxies/')) {
    const proxyName = decodeURIComponent(path.replace('proxies/', ''))

    return (mockData.mockProxies as Record<string, unknown>)[proxyName] || {}
  }

  if (path.startsWith('providers/proxies/')) {
    const providerName = decodeURIComponent(
      path.replace('providers/proxies/', ''),
    )

    return (
      (mockData.mockProxyProviders as Record<string, unknown>)[providerName] ||
      {}
    )
  }

  // ── Grades: PR1 mock patch ─────────────────────────────────────────
  if (path === 'grades/services') {
    return {
      services: [
        {
          id: 'github',
          url: 'https://github.com',
          domains: [
            '.github.com',
            '.githubusercontent.com',
            '.githubassets.com',
          ],
        },
        {
          id: 'google',
          url: 'https://www.google.com/generate_204',
          domains: ['.google.com', '.youtube.com', '.googlevideo.com'],
        },
        {
          id: 'openai',
          url: 'https://chat.openai.com',
          domains: ['.openai.com', '.chatgpt.com'],
        },
        {
          id: 'youtube',
          url: 'https://www.youtube.com/oembed',
          domains: ['.youtube.com', '.ytimg.com'],
        },
        {
          id: 'twitter',
          url: 'https://api.twitter.com/1.1/account/verify_credentials.json',
          domains: ['.twitter.com', '.x.com', '.twimg.com'],
        },
        {
          id: 'apple',
          url: 'https://www.apple.com/library/safari/readiness-test',
          domains: ['.apple.com', '.icloud.com'],
        },
      ],
    }
  }
  if (path.startsWith('grades/proxies/') && path.endsWith('/retest')) {
    return {
      id: `mock-${Math.random().toString(36).slice(2, 10)}`,
      state: 'queued',
      started_at: new Date().toISOString(),
    }
  }
  if (path === 'grades/proxies/retest') {
    return {
      id: `mock-${Math.random().toString(36).slice(2, 10)}`,
      state: 'queued',
      started_at: new Date().toISOString(),
    }
  }
  if (path.startsWith('grades/group/') && path.endsWith('/retest')) {
    return {
      id: `mock-${Math.random().toString(36).slice(2, 10)}`,
      state: 'queued',
      started_at: new Date().toISOString(),
    }
  }
  if (path.startsWith('grades/jobs/')) {
    return {
      id: path.slice('grades/jobs/'.length),
      state: 'done',
      started_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
    }
  }
  if (path.startsWith('grades/proxies/') && !path.endsWith('/retest')) {
    const name = decodeURIComponent(path.slice('grades/proxies/'.length))
    return { name, grades: _mockGradesForProxy(name) }
  }
  if (path === 'grades/proxies') {
    return { grades: _mockGradesForAll() }
  }

  return {}
}

const _MOCK_GRADE_SERVICES: {
  id: string
  url: string
  domains: string[]
  base: Record<string, number>
}[] = [
  {
    id: 'github',
    url: 'https://github.com',
    domains: ['.github.com', '.githubusercontent.com', '.githubassets.com'],
    base: { 'HK-01': 80, 'US-01': 180, 'JP-01': 120, 'SG-01': 90 },
  },
  {
    id: 'google',
    url: 'https://www.google.com/generate_204',
    domains: ['.google.com', '.youtube.com', '.googlevideo.com'],
    base: { 'HK-01': 60, 'US-01': 220, 'JP-01': 90, 'SG-01': 70 },
  },
  {
    id: 'openai',
    url: 'https://chat.openai.com',
    domains: ['.openai.com', '.chatgpt.com'],
    base: { 'HK-01': 250, 'US-01': 90, 'JP-01': 300, 'SG-01': 200 },
  },
  {
    id: 'youtube',
    url: 'https://www.youtube.com/oembed',
    domains: ['.youtube.com', '.ytimg.com'],
    base: { 'HK-01': 70, 'US-01': 200, 'JP-01': 110, 'SG-01': 85 },
  },
  {
    id: 'twitter',
    url: 'https://api.twitter.com/1.1/account/verify_credentials.json',
    domains: ['.twitter.com', '.x.com', '.twimg.com'],
    base: { 'HK-01': 400, 'US-01': 150, 'JP-01': 500, 'SG-01': 380 },
  },
  {
    id: 'apple',
    url: 'https://www.apple.com/library/safari/readiness-test',
    domains: ['.apple.com', '.icloud.com'],
    base: { 'HK-01': 50, 'US-01': 240, 'JP-01': 80, 'SG-01': 60 },
  },
]
const _MOCK_GRADE_PROXIES = ['HK-01', 'US-01', 'JP-01', 'SG-01']

function _mockGradeStats(
  samples: number,
  alive: number,
): {
  loss_pct: number
  median_ms: number
  p95_ms: number
  stdev_ms: number
  grade: 'A' | 'B' | 'C' | 'D' | 'F' | '?'
} {
  if (samples === 0)
    return { loss_pct: 0, median_ms: 0, p95_ms: 0, stdev_ms: 0, grade: '?' }
  if (alive === 0)
    return { loss_pct: 100, median_ms: 0, p95_ms: 0, stdev_ms: 0, grade: 'F' }
  const loss = ((samples - alive) / samples) * 100
  const median = Math.round(50 + Math.random() * 200)
  const p95 = Math.round(median * (1.4 + Math.random() * 0.6))
  const stdev = Math.round(median * 0.15)
  let grade: 'A' | 'B' | 'C' | 'D' | 'F' | '?' = 'C'
  if (loss >= 50) grade = 'F'
  else if (loss >= 20) grade = 'D'
  else if (loss < 5 && median < 200) grade = 'A'
  else if (loss < 10 && median < 350) grade = 'B'
  return {
    loss_pct: loss,
    median_ms: median,
    p95_ms: p95,
    stdev_ms: stdev,
    grade,
  }
}

function _mockSampleDelay(
  spec: (typeof _MOCK_GRADE_SERVICES)[number],
  proxy: string,
): number {
  const base = spec.base[proxy] ?? 200
  const jitter = base * 0.3
  return Math.max(1, Math.round(base - jitter + Math.random() * jitter * 2))
}

function _mockGradesForAll(): unknown[] {
  const out: unknown[] = []
  const now = new Date().toISOString()
  for (const spec of _MOCK_GRADE_SERVICES) {
    for (const proxy of _MOCK_GRADE_PROXIES) {
      const samples = 10 + Math.floor(Math.random() * 20)
      const alive = Math.floor(samples * (0.7 + Math.random() * 0.3))
      out.push({
        proxy,
        service: spec.id,
        url: spec.url,
        samples,
        alive_samples: alive,
        ..._mockGradeStats(samples, alive),
        last_delay_ms: _mockSampleDelay(spec, proxy),
        last_checked: now,
      })
    }
  }
  return out
}

function _mockGradesForProxy(proxyName: string): unknown[] {
  const out: unknown[] = []
  const now = new Date().toISOString()
  for (const spec of _MOCK_GRADE_SERVICES) {
    const samples = 10 + Math.floor(Math.random() * 20)
    const alive = Math.floor(samples * (0.7 + Math.random() * 0.3))
    out.push({
      proxy: proxyName,
      service: spec.id,
      url: spec.url,
      samples,
      alive_samples: alive,
      ..._mockGradeStats(samples, alive),
      last_delay_ms: _mockSampleDelay(spec, proxyName),
      last_checked: now,
    })
  }
  return out
}

export function useRequest() {
  const endpointStore = useEndpointStore()
  const endpoint = endpointStore.currentEndpoint

  if (useMockMode()) {
    // In mock mode, return a mock handler
    const mockHandler = async <T>(url: string): Promise<T> => {
      return getMockData(url) as T
    }

    return {
      get: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      post: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      put: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      patch: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      delete: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
    }
  }

  if (!endpoint) {
    return ky.create({})
  }

  const headers = new Headers()

  if (endpoint.secret) {
    headers.set('Authorization', `Bearer ${endpoint.secret}`)
  }

  return ky.create({
    prefix: endpoint.url,
    headers,
    timeout: 5000,
  })
}

export function useGithubAPI() {
  const headers = new Headers()

  if (import.meta.env.VITE_APP_GH_TOKEN) {
    headers.set('Authorization', `Bearer ${import.meta.env.VITE_APP_GH_TOKEN}`)
  }

  return ky.create({
    prefix: 'https://api.github.com',
    headers,
  })
}

// API Functions
export type EndpointCheckError =
  'mixed_content' | 'auth_error' | 'network_error' | null

export function checkEndpointAPI(
  url: string,
  secret: string,
): Promise<EndpointCheckError> {
  return ky
    .get(url.endsWith('/') ? `${url}version` : `${url}/version`, {
      headers: secret ? { Authorization: `Bearer ${secret}` } : {},
      timeout: 5000,
    })
    .then(() => null)
    .catch((err) => {
      console.error(err)

      // A rejected secret (Mihomo answers /version with 401) is an auth
      // problem, not a reachability one — surface it distinctly so the fix
      // is "check the secret", not "check the URL / is the kernel running".
      const status = err?.response?.status
      if (status === 401 || status === 403) {
        return 'auth_error'
      }

      if (
        typeof window !== 'undefined' &&
        window.location.protocol === 'https:' &&
        url.startsWith('http://')
      ) {
        return 'mixed_content'
      }

      return 'network_error'
    })
}

export function closeAllConnectionsAPI() {
  const request = useRequest()

  return request.delete('connections')
}

export function closeSingleConnectionAPI(id: string) {
  const request = useRequest()

  return request.delete(`connections/${id}`)
}

export function fetchBackendConfigAPI() {
  const request = useRequest()

  return request.get('configs').json<Config>()
}

export async function updateBackendConfigAPI(
  key: keyof Config,
  value: Partial<Config[keyof Config]>,
) {
  const request = useRequest()
  await request.patch('configs', { json: { [key]: value } }).json<Config>()
}

export async function fetchBackendVersionAPI() {
  const request = useRequest()
  const { version } = await request.get('version').json<BackendVersion>()

  return version
}

export function fetchProxyProvidersAPI() {
  const request = useRequest()

  return request
    .get('providers/proxies')
    .json<{ providers: Record<string, ProxyProvider> }>()
}

export function fetchProxiesAPI() {
  const request = useRequest()

  return request.get('proxies').json<{ proxies: Record<string, Proxy> }>()
}

export function updateProxyProviderAPI(providerName: string) {
  const request = useRequest()

  return request.put(`providers/proxies/${encodeURIComponent(providerName)}`)
}

export function proxyProviderHealthCheckAPI(providerName: string) {
  const request = useRequest()

  // Mihomo returns 204 No Content — this only triggers an async health check.
  return request.get(
    `providers/proxies/${encodeURIComponent(providerName)}/healthcheck`,
    {
      timeout: 20 * 1000,
    },
  )
}

export function selectProxyInGroupAPI(groupName: string, proxyName: string) {
  const request = useRequest()

  return request.put(`proxies/${encodeURIComponent(groupName)}`, {
    body: JSON.stringify({ name: proxyName }),
  })
}

export function unfixProxyInGroupAPI(groupName: string) {
  const request = useRequest()

  // Clears a manual pin on an automatic group (url-test/fallback/load-balance),
  // restoring automatic selection. Mihomo returns 400 for Selector groups,
  // which have no "fixed" concept — callers should only offer this on groups
  // that report a non-empty `fixed`.
  return request.delete(`proxies/${encodeURIComponent(groupName)}`)
}

export function proxyLatencyTestAPI(
  proxyName: string,
  provider: string,
  url: string,
  timeout: number,
) {
  const request = useRequest()

  // A provider node may not be present in the global /proxies map (or its name
  // may collide with another provider's node), so when the provider is known we
  // hit the provider-scoped health-check endpoint to test that exact node.
  // Both endpoints share mihomo's getProxyDelay handler and return { delay }.
  const path = provider
    ? `providers/proxies/${encodeURIComponent(provider)}/${encodeURIComponent(proxyName)}/healthcheck`
    : `proxies/${encodeURIComponent(proxyName)}/delay`

  return request
    .get(path, {
      searchParams: { url, timeout },
      // `timeout` is the backend's per-node budget; the client round trip adds
      // network overhead on top. ky's default 5s timeout equals the default
      // backend timeout, so a slow-but-valid node was aborted client-side
      // before the kernel answered and always showed as failed (#2041). Give
      // the client comfortable headroom over the backend budget.
      timeout: Math.max(20_000, timeout + 10_000),
    })
    .json<{ delay: number }>()
}

export function proxyGroupLatencyTestAPI(
  groupName: string,
  url: string,
  timeout: number,
) {
  const request = useRequest()

  // The backend's `timeout` is per-node; the group test fans out to every
  // member, so the overall round trip easily exceeds ky's 5s default. Scale
  // the client timeout generously, floored at 30s, plus 10s of headroom.
  return request
    .get(`group/${encodeURIComponent(groupName)}/delay`, {
      searchParams: { url, timeout },
      timeout: Math.max(30_000, timeout * 2 + 10_000),
    })
    .json<Record<string, number>>()
}

// ─── Grades: PR1 addendum ────────────────────────────────────────────────
//
// Added for the `/grades/*` matrix page. Mirrors the existing latency-test
// patterns: bearer auth via useRequest(), generous client timeouts for
// fan-out endpoints, and 429 throttle surfaced as a typed error.

interface ThrottleError {
  isThrottle: true
  retry_after_ms: number
  label: string
}

async function postRetest(
  path: string,
  opts: { label: string },
): Promise<{
  id: string
  state: 'queued' | 'running' | 'done' | 'error'
  started_at: string
  ended_at?: string
  error?: string
}> {
  const request = useRequest()
  try {
    return await request.post(path, { timeout: 10_000 }).json<{
      id: string
      state: 'queued' | 'running' | 'done' | 'error'
      started_at: string
      ended_at?: string
      error?: string
    }>()
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status
    if (status === 429) {
      const throttle: ThrottleError = {
        isThrottle: true,
        retry_after_ms: 30_000,
        label: opts.label,
      }
      throw throttle
    }
    throw err
  }
}

export function fetchGradeServicesAPI() {
  const request = useRequest()
  return request
    .get('grades/services')
    .json<{ services: { id: string; domains: string[]; url: string }[] }>()
}

export function fetchAllGradesAPI(opts: { service?: string } = {}) {
  const request = useRequest()
  const searchParams: Record<string, string> = {}
  if (opts.service) searchParams.service = opts.service
  return request
    .get('grades/proxies', { searchParams })
    .json<{ grades: import('~/types/grades').ServiceProbeResult[] }>()
}

export function fetchProxyGradesAPI(proxyName: string) {
  const request = useRequest()
  return request.get(`grades/proxies/${encodeURIComponent(proxyName)}`).json<{
    name: string
    grades: import('~/types/grades').ServiceProbeResult[]
  }>()
}

export function retestProxyGradesAPI(proxyName: string) {
  return postRetest(`grades/proxies/${encodeURIComponent(proxyName)}/retest`, {
    label: proxyName,
  })
}

export function retestAllGradesAPI() {
  return postRetest('grades/proxies/retest', { label: 'all' })
}

export function retestGroupGradesAPI(groupName: string) {
  return postRetest(`grades/group/${encodeURIComponent(groupName)}/retest`, {
    label: groupName,
  })
}

export function fetchJobStatusAPI(jobId: string) {
  const request = useRequest()
  return request
    .get(`grades/jobs/${encodeURIComponent(jobId)}`)
    .json<import('~/types/grades').JobStatus>()
}

export function fetchRulesAPI() {
  const request = useRequest()

  return request.get('rules').json<{ rules: Record<string, Rule> }>()
}

export function fetchRuleProvidersAPI() {
  const request = useRequest()

  return request
    .get('providers/rules')
    .json<{ providers: Record<string, RuleProvider> }>()
}

export function updateRuleProviderAPI(providerName: string) {
  const request = useRequest()

  return request.put(`providers/rules/${encodeURIComponent(providerName)}`)
}

export function toggleRuleDisabledAPI(index: number, disabled: boolean) {
  const request = useRequest()

  return request.patch('rules/disable', {
    json: { [index]: disabled },
  })
}

// Config Actions with loading states
export function useConfigActions() {
  const reloadingConfigFile = ref(false)
  const updatingGEODatabases = ref(false)
  const flushingFakeIPData = ref(false)
  const flushingDNSCache = ref(false)
  const upgradingBackend = ref(false)
  const upgradingUI = ref(false)
  const restartingBackend = ref(false)

  const reloadConfigFileAPI = async () => {
    const request = useRequest()
    reloadingConfigFile.value = true
    try {
      await request.put('configs', {
        searchParams: { force: true },
        json: { path: '', payload: '' },
      })
      return true
    } catch {
      return false
    } finally {
      reloadingConfigFile.value = false
    }
  }

  const fetchingRemoteConfig = ref(false)
  const fetchRemoteConfigAPI = async (url: string) => {
    fetchingRemoteConfig.value = true
    try {
      if (useControlInfo().hasFeature('profiles')) {
        // Server/desktop: import the URL as a persisted remote profile and
        // activate it. The agent fetches it (correct UA + subscription-userinfo),
        // writes the active config, and restarts the kernel — so the fetched
        // config survives a restart, unlike PUT /configs which only loads it into
        // the running kernel and is lost on the next restart (#2070). This also
        // works on a fresh server with no profile yet, and surfaces the import in
        // the Profiles page for later refresh/management.
        const api = useControlApi()
        const meta = await api.importProfile(url)
        await api.activateProfile(meta.id)
        return
      }
      // Plain remote mihomo backend (no agent): hot-load into the running kernel.
      const response = await ky.get(url)
      const payload = await response.text()
      await useRequest().put('configs', {
        searchParams: { force: true },
        json: { path: '', payload },
      })
    } catch (error) {
      console.error('Failed to fetch remote config:', error)
      throw error
    } finally {
      fetchingRemoteConfig.value = false
    }
  }

  const flushFakeIPDataAPI = async () => {
    const request = useRequest()
    flushingFakeIPData.value = true
    try {
      await request.post('cache/fakeip/flush')
    } catch {
      /* empty */
    } finally {
      flushingFakeIPData.value = false
    }
  }

  const flushDNSCacheAPI = async () => {
    const request = useRequest()
    flushingDNSCache.value = true
    try {
      await request.post('cache/dns/flush')
    } catch {
      /* empty */
    } finally {
      flushingDNSCache.value = false
    }
  }

  const updateGEODatabasesAPI = async () => {
    const request = useRequest()
    updatingGEODatabases.value = true
    try {
      await request.post('configs/geo')
    } catch {
      /* empty */
    } finally {
      updatingGEODatabases.value = false
    }
  }

  const upgradeBackendAPI = async () => {
    const request = useRequest()
    upgradingBackend.value = true
    try {
      await request.post('upgrade')
    } catch {
      /* empty */
    } finally {
      upgradingBackend.value = false
    }
  }

  const upgradeUIAPI = async () => {
    const request = useRequest()
    upgradingUI.value = true
    try {
      await request.post('upgrade/ui')
    } catch {
      /* empty */
    } finally {
      upgradingUI.value = false
    }
  }

  const restartBackendAPI = async () => {
    const request = useRequest()
    restartingBackend.value = true
    try {
      await request.post('restart')
      return true
    } catch {
      return false
    } finally {
      restartingBackend.value = false
    }
  }

  return {
    reloadingConfigFile,
    updatingGEODatabases,
    flushingFakeIPData,
    flushingDNSCache,
    upgradingBackend,
    upgradingUI,
    restartingBackend,
    fetchingRemoteConfig,
    reloadConfigFileAPI,
    flushFakeIPDataAPI,
    flushDNSCacheAPI,
    updateGEODatabasesAPI,
    upgradeBackendAPI,
    upgradeUIAPI,
    restartBackendAPI,
    fetchRemoteConfigAPI,
  }
}

// Release API
const METACUBEX_MIHOMO_REPOSITORY_URL = 'repos/MetaCubeX/mihomo'
const VERNESONG_MIHOMO_REPOSITORY_URL = 'repos/vernesong/mihomo'
const BACKEND_VERSION_RE = /\b(alpha|beta|meta)-?(\S+)/i
const VERNESONG_MIHOMO_RE = /-smart-/i

type BackendReleaseChannel = 'alpha' | 'beta' | 'meta' | 'stable'

function resolveBackendReleaseTarget(currentVersion: string): {
  channel: BackendReleaseChannel
  repositoryURL: string
  versionSuffix: string
} {
  const match = BACKEND_VERSION_RE.exec(currentVersion)
  const channel = match?.[1]?.toLowerCase() as BackendReleaseChannel | undefined

  return {
    channel: channel ?? 'stable',
    repositoryURL: VERNESONG_MIHOMO_RE.test(currentVersion)
      ? VERNESONG_MIHOMO_REPOSITORY_URL
      : METACUBEX_MIHOMO_REPOSITORY_URL,
    versionSuffix: match?.[2] ?? '',
  }
}

function isStableRelease(release: ReleaseAPIResponse) {
  const tagName = release.tag_name.toLowerCase()

  return !tagName.includes('alpha') && !tagName.includes('prerelease')
}

function isAlphaRelease(release: ReleaseAPIResponse) {
  const tagName = release.tag_name.toLowerCase()

  return tagName.includes('alpha') || tagName.includes('prerelease')
}

interface ReleaseAPIResponse {
  tag_name: string
  body: string
  assets: { name: string }[]
  published_at: string
}

export async function frontendReleaseAPI(currentVersion: string) {
  const githubAPI = useGithubAPI()
  const { tag_name, body } = await githubAPI
    .get(`repos/MetaCubeX/metacubexd/releases/latest`)
    .json<ReleaseAPIResponse>()

  return {
    isUpdateAvailable: compareVersions(tag_name, currentVersion) > 0,
    changelog: body,
  }
}

export async function backendReleaseAPI(currentVersion: string) {
  // sing-box serves the clash API but isn't mihomo; checking its version
  // against the mihomo release feed would always report a bogus "update
  // available". Skip the check entirely for sing-box (#1870).
  if (isSingBoxVersion(currentVersion)) return { isUpdateAvailable: false }

  const githubAPI = useGithubAPI()
  const { channel, repositoryURL, versionSuffix } =
    resolveBackendReleaseTarget(currentVersion)

  const releaseByAssets = async (url: string, versionSuffix: string) => {
    const { assets, body } = await githubAPI
      .get(`${repositoryURL}/${url}`)
      .json<ReleaseAPIResponse>()

    const alreadyLatest = assets.some(({ name }) =>
      name.includes(versionSuffix),
    )

    return {
      isUpdateAvailable: !alreadyLatest,
      changelog: body,
    }
  }

  if (channel !== 'stable') {
    if (channel === 'meta')
      return await releaseByAssets('releases/latest', versionSuffix)

    if (channel === 'alpha')
      return await releaseByAssets(
        'releases/tags/Prerelease-Alpha',
        versionSuffix,
      )

    return { isUpdateAvailable: false }
  }

  // Stable version (e.g. "v1.19.9") - compare using semver
  const { tag_name, body } = await githubAPI
    .get(`${repositoryURL}/releases/latest`)
    .json<ReleaseAPIResponse>()

  return {
    isUpdateAvailable: compareVersions(tag_name, currentVersion) > 0,
    changelog: body,
  }
}

export async function fetchFrontendReleasesAPI(
  currentVersion: string,
  count: number = 10,
): Promise<ReleaseInfo[]> {
  const githubAPI = useGithubAPI()
  const releases = await githubAPI
    .get(`repos/MetaCubeX/metacubexd/releases`, {
      searchParams: { per_page: count },
    })
    .json<ReleaseAPIResponse[]>()

  return releases.map((release) => ({
    version: release.tag_name,
    changelog: release.body,
    publishedAt: release.published_at,
    isCurrent: release.tag_name === currentVersion,
  }))
}

export async function fetchBackendReleasesAPI(
  currentVersion: string,
  count: number = 10,
): Promise<ReleaseInfo[]> {
  const githubAPI = useGithubAPI()
  const { channel, repositoryURL, versionSuffix } =
    resolveBackendReleaseTarget(currentVersion)

  if (channel === 'stable') {
    // Stable version (e.g. "v1.19.9") - fetch stable releases
    let releases = await githubAPI
      .get(`${repositoryURL}/releases`, {
        searchParams: { per_page: count },
      })
      .json<ReleaseAPIResponse[]>()
    releases = releases.filter(isStableRelease)

    return releases.map((release) => ({
      version: release.tag_name,
      changelog: release.body,
      publishedAt: release.published_at,
      isCurrent: release.tag_name === currentVersion,
    }))
  }

  let releases: ReleaseAPIResponse[] = []

  if (channel === 'meta') {
    releases = await githubAPI
      .get(`${repositoryURL}/releases`, { searchParams: { per_page: count } })
      .json<ReleaseAPIResponse[]>()
    releases = releases.filter(isStableRelease)
  } else if (channel === 'alpha') {
    releases = await githubAPI
      .get(`${repositoryURL}/releases`, {
        searchParams: { per_page: count * 2 },
      })
      .json<ReleaseAPIResponse[]>()
    releases = releases.filter(isAlphaRelease).slice(0, count)
  }

  return releases.map((release) => ({
    version: release.tag_name,
    changelog: release.body,
    publishedAt: release.published_at,
    isCurrent:
      release.assets?.some(({ name }) => name.includes(versionSuffix)) ?? false,
  }))
}
