// packages/ui/composables/useGradesStream.ts  — PR4 new optional composable
//
// WebSocket subscriber for the mihomo `/grades/ws` push channel
// (see API_CONTRACT.md §10). Falls back to polling if the upgrade fails
// or if the server doesn't implement the endpoint.
//
// Lifecycle:
//   subscribe(url) → opens WS, returns { close() }
//   on message     → dispatches to useGradesStore.patchFromEvent()
//
// Reconnect strategy:
//   1st disconnect → retry in 1s
//   2nd           → 2s
//   3rd           → 5s
//   4th           → 10s
//   5th           → give up, fall back to polling only
//
// Heartbeat:
//   Server sends `ping` every 30s. Client must respond `pong` within 30s.
//   If no ping for 60s → treat as disconnected, close + retry.

import type { Grade, ServiceProbeResult } from '~/types/grades'
import { onScopeDispose, ref } from 'vue'
import { useGradesStore } from '~/stores/grades'

export type WsEvent =
  | {
      type: 'grade.update'
      name: string
      service: string
      result: ServiceProbeResult
    }
  | { type: 'grade.bulk'; results: ServiceProbeResult[] }
  | {
      type: 'circuit.tripped'
      name: string
      tripped_until: string | null
      fail_streak: number
    }
  | { type: 'circuit.reset'; name: string }
  | { type: 'ping' }

interface UseGradesStreamOpts {
  /** Base URL of the mihomo API endpoint. e.g. "http://192.168.1.5:9090"
   *  ws URL is derived: `${base}/grades/ws` with http→https, https→wss, http→ws. */
  baseURL: string
  /** Bearer secret; passed as `?token=` query for browsers that don't allow
   *  custom headers on WebSocket. */
  secret?: string
  /** Disable WS entirely (e.g. mihomo < 1.x without /grades/ws). Falls back
   *  to polling only — call this when backend detection says no support. */
  enabled?: boolean
}

export function useGradesStream(opts: UseGradesStreamOpts) {
  const store = useGradesStore()
  const isOpen = ref(false)
  const isConnected = ref(false)
  let socket: WebSocket | null = null
  let reconnectAttempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let lastPingAt = 0
  let pingWatchdog: ReturnType<typeof setInterval> | null = null

  const MAX_RECONNECT_ATTEMPTS = 5
  const PING_TIMEOUT_MS = 60_000

  function wsURL(): string {
    const u = new URL(opts.baseURL)
    const proto = u.protocol === 'https:' ? 'wss:' : 'ws:'
    const token = opts.secret ? `?token=${encodeURIComponent(opts.secret)}` : ''
    return `${proto}//${u.host}/grades/ws${token}`
  }

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (pingWatchdog) {
      clearInterval(pingWatchdog)
      pingWatchdog = null
    }
  }

  function scheduleReconnect() {
    if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      // Give up. The store's polling timer is still running (30s interval),
      // so the user still sees fresh data — just not real-time.
      console.warn(
        '[grades/ws] gave up after',
        MAX_RECONNECT_ATTEMPTS,
        'reconnect attempts; falling back to polling',
      )
      return
    }
    const delays = [1000, 2000, 5000, 10000, 30000]
    const delay = delays[reconnectAttempt] ?? 30000
    reconnectAttempt++
    reconnectTimer = setTimeout(() => {
      connect()
    }, delay)
  }

  function handleEvent(evt: WsEvent) {
    switch (evt.type) {
      case 'grade.update':
        store.applySingleUpdate(evt.name, evt.service, evt.result)
        break
      case 'grade.bulk':
        store.applyBulkUpdate(evt.results)
        break
      case 'circuit.tripped':
        store.applyCircuitEvent(evt.name, {
          tripped_until: evt.tripped_until,
          fail_streak: evt.fail_streak,
        })
        break
      case 'circuit.reset':
        store.applyCircuitEvent(evt.name, {
          tripped_until: null,
          fail_streak: 0,
        })
        break
      case 'ping':
        lastPingAt = Date.now()
        socket?.send(JSON.stringify({ type: 'pong' }))
        break
    }
  }

  function connect() {
    if (!opts.enabled) return
    if (typeof WebSocket === 'undefined') return

    try {
      socket = new WebSocket(wsURL())
    } catch (err) {
      console.warn('[grades/ws] constructor failed', err)
      scheduleReconnect()
      return
    }

    socket.addEventListener('open', () => {
      isOpen.value = true
      isConnected.value = true
      reconnectAttempt = 0
      lastPingAt = Date.now()

      pingWatchdog = setInterval(() => {
        if (Date.now() - lastPingAt > PING_TIMEOUT_MS) {
          console.warn('[grades/ws] ping timeout, closing')
          socket?.close()
        }
      }, 10_000)
    })

    socket.addEventListener('message', (e) => {
      try {
        const evt = JSON.parse(e.data) as WsEvent
        handleEvent(evt)
      } catch (err) {
        console.warn('[grades/ws] malformed message', err)
      }
    })

    socket.addEventListener('close', () => {
      isOpen.value = false
      isConnected.value = false
      clearTimers()
      scheduleReconnect()
    })

    socket.addEventListener('error', (e) => {
      console.warn('[grades/ws] error', e)
      // close will fire after error; reconnect handled there
    })
  }

  function disconnect() {
    clearTimers()
    if (socket) {
      socket.close()
      socket = null
    }
    isOpen.value = false
    isConnected.value = false
  }

  onScopeDispose(disconnect)
  if (opts.enabled) connect()

  return {
    isOpen: readonly(isOpen),
    isConnected: readonly(isConnected),
    connect,
    disconnect,
  }
}

// ─── Tiny utility kept in this file so PR3 doesn't need to grow ────────────

export function gradeFromUpdate(update: ServiceProbeResult): Grade {
  // Convenience: when re-pivoting a bulk update, the caller already has
  // the typed result. This helper exists so tests can assert the
  // grade-stability contract.
  return update.grade
}
