<!--
  packages/ui/components/GradesView.vue  — PR3 top-level container

  Composes:
    - Toolbar: search, refresh, retest all, group dropdown, last-refresh
    - <GradesMatrix> with the (proxy × service) grid
    - <GradesDrawer> for the node detail side panel

  Owns the selected-proxy state. The page (pages/grades.vue) just
  renders this component and provides the empty state for backend
  not-supported.

  State lifted from the store:
    - searchFilter: local (component-local state)
    - selectedProxy: local (parent doesn't care which row is open)
    - everything else: useGradesStore()
-->
<script setup lang="ts">
import {
  IconChartBar,
  IconFilter,
  IconRefresh,
  IconSearch,
} from '@tabler/icons-vue'
import { toast } from 'vue-sonner'
import GradesDrawer from '~/components/GradesDrawer.vue'
import GradesMatrix from '~/components/GradesMatrix.vue'
import { useGrades } from '~/composables/useGrades'
import { formatTimeFromNow } from '~/utils'

const { t, locale } = useI18n()
const gradesStore = useGrades()

const searchFilter = ref('')
const selectedProxy = ref<string | null>(null)

// "Smart-select group" dropdown. v1 only shows "All nodes" — hooking
// this up to actual smart-select groups requires parsing the proxies
// store for `type === 'smart-select'`, which is part of the mihomo
// PR4 REST endpoint expansion. PR3 ships the dropdown UI with a single
// "all" option; a follow-up wires it.
const groupFilter = ref<string>('all')
const groupOptions = computed(() => [
  { value: 'all', label: t('grades.group.all') },
])

async function onRefresh() {
  await gradesStore.loadAll()
}

async function onRetestAll() {
  try {
    await gradesStore.retestAll()
    toast.success(`${t('grades.actions.retestAll')} ✓`)
  } catch (err) {
    if ((err as { isThrottle?: boolean }).isThrottle) {
      const seconds = Math.ceil(
        ((err as { retry_after_ms?: number }).retry_after_ms ?? 300_000) / 1000,
      )
      toast.warning(t('grades.actions.retestAllThrottled', { seconds }))
    } else {
      toast.error(
        t('grades.errors.retestFailed', {
          message: (err as Error).message ?? String(err),
        }),
      )
    }
  }
}

function onSelectProxy(proxy: string) {
  selectedProxy.value = proxy
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3">
    <!-- Toolbar -->
    <div
      class="animate-fade-slide-in flex shrink-0 flex-wrap items-center gap-3"
    >
      <IconChartBar :size="20" class="text-primary" />
      <h1 class="text-lg font-semibold tracking-tight">
        {{ t('grades.title') }}
      </h1>

      <!-- Group filter -->
      <div
        class="flex h-9 items-center gap-1.5 rounded-lg border border-base-content/10 bg-base-200/80 px-2 text-sm transition-colors hover:border-base-content/20"
      >
        <IconFilter :size="14" class="text-base-content/40" />
        <select
          v-model="groupFilter"
          class="cursor-pointer border-none bg-transparent text-sm font-medium outline-none"
        >
          <option
            v-for="opt in groupOptions"
            :key="opt.value"
            :value="opt.value"
          >
            {{ opt.label }}
          </option>
        </select>
      </div>

      <!-- Search -->
      <div
        class="ml-auto flex h-9 min-w-40 flex-1 items-center gap-2 rounded-lg border border-base-content/10 bg-base-200/80 px-3 transition-all focus-within:border-primary/40 focus-within:shadow-[0_0_0_3px] focus-within:shadow-primary/10 sm:max-w-64"
      >
        <IconSearch :size="16" class="shrink-0 opacity-50" />
        <input
          v-model="searchFilter"
          class="w-full bg-transparent text-sm outline-none placeholder:opacity-50"
          type="search"
          :placeholder="t('grades.filterPlaceholder')"
        />
      </div>

      <!-- Refresh -->
      <button
        type="button"
        class="press-tactile flex h-9 w-9 items-center justify-center rounded-lg border border-base-content/10 bg-base-200/80 text-base-content/60 transition-all hover:border-primary/30 hover:bg-primary/10 hover:text-primary disabled:opacity-50"
        :disabled="gradesStore.isLoading"
        :title="t('grades.actions.refresh')"
        @click="onRefresh"
      >
        <IconRefresh
          :size="16"
          :class="{ 'animate-spin': gradesStore.isLoading }"
        />
      </button>

      <!-- Retest all -->
      <button
        type="button"
        class="press-tactile flex h-9 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 text-sm font-medium text-primary transition-all hover:bg-primary/15 disabled:opacity-50"
        :disabled="gradesStore.activeJobs.size > 0"
        :title="t('grades.actions.retestAll')"
        @click="onRetestAll"
      >
        <IconRefresh
          :size="14"
          :class="{ 'animate-spin': gradesStore.activeJobs.size > 0 }"
        />
        {{ t('grades.actions.retestAll') }}
      </button>
    </div>

    <!-- Footer / status line -->
    <div
      class="flex shrink-0 items-center justify-between px-1 text-xs text-base-content/45"
    >
      <span>
        {{ t('grades.footer.polling', { seconds: 30 }) }}
      </span>
      <span v-if="gradesStore.lastLoadedAt">
        {{
          t('grades.footer.lastRefresh', {
            time: formatTimeFromNow(
              gradesStore.lastLoadedAt.toISOString(),
              locale,
            ),
          })
        }}
      </span>
    </div>

    <!-- Matrix + drawer -->
    <GradesMatrix
      v-model:search-filter="searchFilter"
      :selected-proxy="selectedProxy"
      @select-proxy="onSelectProxy"
    />

    <GradesDrawer :proxy="selectedProxy" @close="selectedProxy = null" />
  </div>
</template>

<style scoped>
@keyframes fade-slide-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.animate-fade-slide-in {
  animation: fade-slide-in 0.4s ease-out backwards;
}
</style>
