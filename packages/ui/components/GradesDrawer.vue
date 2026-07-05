<!--
  packages/ui/components/GradesDrawer.vue  — PR3 right-side drawer

  Slides in from the right when a proxy is selected (cell click or row
  click). Shows:
    - Header: proxy name + worst-grade badge + circuit-breaker status
    - Service list: every probed service with a row of
        [GradeBadge] [latency ms] [loss%] [last_checked time ago]
    - Footer: "Retest this node" button (with throttle countdown)

  Uses the existing daisyUI drawer pattern (see Sidebar.vue) — visible
  on desktop (always-on side panel) and togglable via a button on mobile.
  On mobile, the drawer is a slide-over modal via the existing <Modal>
  component for consistency.
-->
<script setup lang="ts">
import type { GradeService, ServiceProbeResult } from '~/types/grades'
import {
  IconBolt,
  IconClock,
  IconRefresh,
  IconShield,
  IconX,
} from '@tabler/icons-vue'
import { toast } from 'vue-sonner'
import GradeBadge from '~/components/GradeBadge.vue'
import { useGrades } from '~/composables/useGrades'
import { formatTimeFromNow } from '~/utils'

interface Props {
  proxy: string | null
}

const props = defineProps<Props>()
const emit = defineEmits<{ close: [] }>()

const { t, locale } = useI18n()
const gradesStore = useGrades()

const isOpen = computed(() => props.proxy !== null)

// Drawer's per-service result list. Re-derives whenever the proxy
// changes or the store updates (matrix is a ref).
const services = computed<GradeService[]>(() => gradesStore.services)
const results = computed<ServiceProbeResult[]>(() =>
  props.proxy ? gradesStore.servicesForProxy(props.proxy) : [],
)

const worstGrade = computed(() =>
  props.proxy ? gradesStore.worstGradeOf(props.proxy) : '?',
)

// Circuit breaker state — currently sourced from the proxy store's
// `getNode()` accessor. PR1's API contract doesn't expose this from
// /grades; PR3 piggybacks on the existing /proxies endpoint via
// the proxies store. If unavailable (older backend), fields render
// as "—".
const circuitTripped = computed(() => {
  // PR4: prefer the WebSocket-fed circuitState map. If absent (no WS,
  // pre-PR6 backend), fall back to the proxiesStore.alive proxy node
  // signal so the banner still appears for clearly-dead proxies.
  const ws = gradesStore.circuitState.get(props.proxy ?? '')
  if (ws) {
    if (!ws.tripped_until) return false
    return new Date(ws.tripped_until).getTime() > Date.now()
  }
  const proxiesStore = useProxiesStore()
  const node = proxiesStore.getNode(props.proxy ?? '')
  return !!(node && node.alive === false)
})

const failStreak = computed(
  () => gradesStore.circuitState.get(props.proxy ?? '')?.fail_streak ?? 0,
)

// Retest button state with countdown
const retestCooldown = ref(0)
let retestTimer: ReturnType<typeof setInterval> | null = null

async function onRetest() {
  if (!props.proxy) return
  try {
    await gradesStore.retestOne(props.proxy)
    toast.success(`${t('grades.actions.retestOne')} ✓`)
  } catch (err) {
    if ((err as { isThrottle?: boolean }).isThrottle) {
      const seconds = Math.ceil(
        ((err as { retry_after_ms?: number }).retry_after_ms ?? 30000) / 1000,
      )
      retestCooldown.value = seconds
      if (retestTimer) clearInterval(retestTimer)
      retestTimer = setInterval(() => {
        retestCooldown.value--
        if (retestCooldown.value <= 0 && retestTimer) {
          clearInterval(retestTimer)
          retestTimer = null
        }
      }, 1000)
      toast.warning(t('grades.actions.retestOneThrottled', { seconds }))
    } else {
      toast.error(
        t('grades.errors.retestFailed', {
          message: (err as Error).message ?? String(err),
        }),
      )
    }
  }
}

onBeforeUnmount(() => {
  if (retestTimer) clearInterval(retestTimer)
})

function close() {
  emit('close')
}

// Keyboard: Esc closes
useEventListener(window, 'keydown', (e) => {
  if (e.key === 'Escape' && isOpen.value) close()
})
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition-opacity duration-200"
      leave-active-class="transition-opacity duration-150"
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
    >
      <div
        v-if="isOpen"
        class="fixed inset-0 z-[80] flex justify-end bg-[color-mix(in_oklab,var(--color-base-content)_30%,transparent)] backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        @click.self="close"
      >
        <Transition
          enter-active-class="transition-transform duration-250 ease-out"
          leave-active-class="transition-transform duration-200 ease-in"
          enter-from-class="translate-x-full"
          leave-to-class="translate-x-full"
          appear
        >
          <aside
            v-if="isOpen"
            class="flex h-full w-full max-w-md flex-col border-l border-base-content/10 bg-base-100 shadow-2xl"
            @click.stop
          >
            <!-- Header -->
            <header
              class="flex shrink-0 items-center justify-between gap-3 border-b border-base-content/10 px-5 py-4"
            >
              <div class="flex min-w-0 flex-1 items-center gap-3">
                <h2 class="truncate text-lg font-semibold tracking-tight">
                  {{ t('grades.drawer.title', { name: proxy }) }}
                </h2>
                <GradeBadge :grade="worstGrade" />
              </div>
              <button
                type="button"
                class="press-tactile flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-base-content/10 bg-transparent text-base-content/60 transition-colors hover:bg-base-content/5 hover:text-base-content"
                :title="t('close')"
                @click="close"
              >
                <IconX :size="16" />
              </button>
            </header>

            <!-- Circuit breaker banner -->
            <div
              v-if="circuitTripped"
              class="flex shrink-0 items-start gap-2 border-b border-warning/20 bg-warning/10 px-5 py-3 text-xs text-warning"
            >
              <IconShield :size="14" class="mt-0.5 shrink-0" />
              <div class="flex flex-col gap-0.5">
                <span class="font-semibold">
                  {{ t('grades.drawer.circuit.tripped') }}
                </span>
                <span class="opacity-80">
                  {{
                    t('grades.drawer.circuit.streak', { n: failStreak || '?' })
                  }}
                </span>
              </div>
            </div>

            <!-- Scrollable service list -->
            <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div
                v-if="results.length === 0"
                class="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-base-content/45"
              >
                <span class="text-sm">{{ t('grades.drawer.noData') }}</span>
              </div>

              <ul v-else class="flex flex-col gap-2">
                <li
                  v-for="r in results"
                  :key="r.service"
                  class="flex items-center gap-3 rounded-lg border border-base-content/8 bg-base-200/40 px-3 py-2.5 transition-colors hover:bg-base-200/70"
                >
                  <GradeBadge :grade="r.grade" />
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-medium">
                      {{
                        services.find((s) => s.id === r.service)?.id ??
                        r.service
                      }}
                    </span>
                    <span
                      class="flex items-center gap-2 text-xs text-base-content/55"
                    >
                      <span
                        v-if="r.alive_samples > 0"
                        class="inline-flex items-center gap-0.5"
                      >
                        <IconBolt :size="11" />
                        {{ t('grades.drawer.latency', { ms: r.median_ms }) }}
                      </span>
                      <span v-if="r.alive_samples === 0"> loss 100% </span>
                      <span>·</span>
                      <span>p95 {{ r.p95_ms }} ms</span>
                      <span>·</span>
                      <span>loss {{ r.loss_pct.toFixed(1) }}%</span>
                    </span>
                  </div>
                  <span
                    class="inline-flex items-center gap-0.5 text-xs text-base-content/40"
                    :title="r.last_checked"
                  >
                    <IconClock :size="11" />
                    {{ formatTimeFromNow(r.last_checked, locale) }}
                  </span>
                </li>
              </ul>
            </div>

            <!-- Footer: retest button -->
            <footer
              class="flex shrink-0 items-center justify-end gap-2 border-t border-base-content/10 bg-base-200/30 px-5 py-3"
            >
              <button
                type="button"
                class="press-tactile flex h-9 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-4 text-sm font-medium text-primary transition-colors hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="retestCooldown > 0"
                @click="onRetest"
              >
                <IconRefresh
                  :size="14"
                  :class="gradesStore.activeJobs.size > 0 ? 'animate-spin' : ''"
                />
                <span v-if="retestCooldown > 0"> {{ retestCooldown }}s </span>
                <span v-else>{{ t('grades.actions.retestOne') }}</span>
              </button>
            </footer>
          </aside>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>
