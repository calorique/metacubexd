<!--
  packages/ui/components/GradesMatrix.vue  — PR3 matrix component

  Renders the (proxy × service) grid:
    - rows:    every proxy the store knows about (filtered by search)
    - columns: every service the backend probes (frozen order)
    - cells:   <GradeMatrixCell> for each (proxy, service)

  Sort behaviour (click column header):
    - first click:  sort rows by that service's grade (A → F → ?)
    - second click: sort by grade descending (F → A)
    - third click:  restore original (proxy name ascending) order

  Virtualised rendering via @tanstack/vue-virtual (already in
  package.json as @tanstack/vue-virtual). With 500 proxies × 24
  services = 12k DOM nodes if naive; virtual scrolling caps the
  rendered window at ~50 rows × all columns.
-->
<script setup lang="ts">
import {
  IconArrowsSort,
  IconSortAscending,
  IconSortDescending,
} from '@tabler/icons-vue'
import { useVirtualizer } from '@tanstack/vue-virtual'
import GradeBadge from '~/components/GradeBadge.vue'
import GradeMatrixCell from '~/components/GradeMatrixCell.vue'
import { gradeSortKey, useGrades } from '~/composables/useGrades'

interface Props {
  selectedProxy?: string | null
}

const props = withDefaults(defineProps<Props>(), { selectedProxy: null })

const emit = defineEmits<{
  selectProxy: [proxy: string]
}>()

const { t } = useI18n()
const gradesStore = useGrades()

// ─── Filter ────────────────────────────────────────────────────────────────
const searchFilter = defineModel<string>('searchFilter', { default: '' })

const filteredProxies = computed(() => {
  const needle = searchFilter.value.trim().toLowerCase()
  if (!needle) return gradesStore.proxyNames
  return gradesStore.proxyNames.filter((p) => p.toLowerCase().includes(needle))
})

// ─── Sort state ───────────────────────────────────────────────────────────
type SortDir = 'none' | 'asc' | 'desc'
const sortBy = ref<{ service: string; dir: SortDir }>({
  service: '',
  dir: 'none',
})

function cycleSort(service: string) {
  if (sortBy.value.service !== service) {
    sortBy.value = { service, dir: 'asc' }
    return
  }
  sortBy.value = {
    service,
    dir:
      sortBy.value.dir === 'asc'
        ? 'desc'
        : sortBy.value.dir === 'desc'
          ? 'none'
          : 'asc',
  }
}

const sortedProxies = computed(() => {
  if (sortBy.value.dir === 'none' || !sortBy.value.service) {
    return filteredProxies.value
  }
  const factor = sortBy.value.dir === 'asc' ? 1 : -1
  return [...filteredProxies.value].sort((a, b) => {
    const cellA = gradesStore.cellOf(a, sortBy.value.service)
    const cellB = gradesStore.cellOf(b, sortBy.value.service)
    const ga = cellA ? gradeSortKey(cellA.grade) : 999
    const gb = cellB ? gradeSortKey(cellB.grade) : 999
    if (ga !== gb) return (ga - gb) * factor
    // tiebreak by median (better first when asc)
    const ma = cellA?.median_ms ?? Number.MAX_SAFE_INTEGER
    const mb = cellB?.median_ms ?? Number.MAX_SAFE_INTEGER
    return (ma - mb) * factor
  })
})

function sortIcon(dir: SortDir) {
  if (dir === 'asc') return IconSortAscending
  if (dir === 'desc') return IconSortDescending
  return IconArrowsSort
}

// ─── Virtual scroll ───────────────────────────────────────────────────────
const scrollEl = ref<HTMLElement | null>(null)

const rowVirtualizerOptions = computed(() => ({
  count: sortedProxies.value.length,
  getScrollElement: () => scrollEl.value,
  estimateSize: () => 44,
  overscan: 8,
}))
const rowVirtualizer = useVirtualizer(rowVirtualizerOptions)

const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems())
const totalSize = computed(() => rowVirtualizer.value.getTotalSize())

// ─── Header sticky offset ─────────────────────────────────────────────────
const STICKY_HEADER_PX = 40

function onCellClick(proxy: string) {
  emit('selectProxy', proxy)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- Column headers (sticky) -->
    <div
      class="flex shrink-0 items-stretch border-b border-base-content/10 bg-base-200/60 text-xs font-semibold tracking-wide text-base-content/60 uppercase backdrop-blur-sm"
      :style="{ height: `${STICKY_HEADER_PX}px` }"
    >
      <!-- Proxy name column header -->
      <div
        class="sticky left-0 z-10 flex w-44 shrink-0 items-center px-3 backdrop-blur-sm"
      >
        {{ t('grades.columns.node') }}
      </div>
      <!-- One column per service -->
      <div
        v-for="service in gradesStore.services"
        :key="service.id"
        class="flex w-20 shrink-0 cursor-pointer items-center justify-center gap-1 border-l border-base-content/5 px-1 transition-colors hover:bg-base-content/5"
        :class="sortBy.service === service.id ? 'bg-base-content/8' : ''"
        :title="service.url"
        @click="cycleSort(service.id)"
      >
        <span class="truncate">{{ service.id }}</span>
        <component
          :is="sortIcon(sortBy.service === service.id ? sortBy.dir : 'none')"
          :size="12"
          :class="
            sortBy.service === service.id
              ? 'text-primary'
              : 'text-base-content/30'
          "
        />
      </div>
    </div>

    <!-- Virtual scrolling area -->
    <div
      ref="scrollEl"
      class="min-h-0 flex-1 overflow-auto"
      :style="{ contain: 'strict' }"
    >
      <div
        v-if="sortedProxies.length === 0"
        class="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-base-content/45"
      >
        <span class="text-sm">{{ t('grades.empty.noProxies') }}</span>
      </div>

      <div v-else :style="{ height: `${totalSize}px`, position: 'relative' }">
        <div
          v-for="vRow in virtualRows"
          :key="String(vRow.key)"
          class="absolute top-0 left-0 flex w-full items-stretch border-b border-base-content/5"
          :style="{
            height: `${vRow.size}px`,
            transform: `translateY(${vRow.start}px)`,
          }"
        >
          <!-- Proxy name cell (sticky-left) -->
          <button
            type="button"
            class="sticky left-0 z-5 flex w-44 shrink-0 cursor-pointer items-center gap-2 px-3 text-left text-sm font-medium transition-colors hover:bg-base-content/5"
            :class="
              selectedProxy === sortedProxies[vRow.index]
                ? 'bg-primary/8 text-primary'
                : ''
            "
            @click="emit('selectProxy', sortedProxies[vRow.index]!)"
          >
            <span class="truncate">{{ sortedProxies[vRow.index] }}</span>
            <GradeBadge
              v-if="
                gradesStore.worstGradeOf(sortedProxies[vRow.index]!) !== '?'
              "
              :grade="gradesStore.worstGradeOf(sortedProxies[vRow.index]!)"
            />
          </button>
          <!-- One cell per service -->
          <div
            v-for="service in gradesStore.services"
            :key="service.id"
            class="flex w-20 shrink-0 items-center justify-center border-l border-base-content/5 p-1"
          >
            <GradeMatrixCell
              :proxy="sortedProxies[vRow.index]!"
              :service="service.id"
              :service-name="service.id"
              :result="
                gradesStore.cellOf(sortedProxies[vRow.index]!, service.id)
              "
              :selected="selectedProxy === sortedProxies[vRow.index]"
              @select="onCellClick"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
