<!--
  packages/ui/pages/grades.vue  — PR3 final version

  Replaces the PR2 placeholder with the full matrix + drawer view.

  - Backend not supported → empty state with upgrade hint
  - Loading → skeleton
  - Loaded → <GradesView /> with toolbar, matrix, drawer
-->
<script setup lang="ts">
import { IconChartBar } from '@tabler/icons-vue'
import { useGrades } from '~/composables/useGrades'

const { t, locale } = useI18n()
useHead({ title: computed(() => t('grades.title')) })

const gradesStore = useGrades()

onMounted(() => gradesStore.mount())
onBeforeUnmount(() => gradesStore.unmount())

// Window focus refresh — gives the matrix an immediate "fresh" feel
// when the user comes back from another tab. Throttled to 5s so a
// sequence of focus events doesn't hammer the backend.
watch(
  useWindowFocus(),
  useThrottleFn(
    (focused) => {
      if (focused) gradesStore.loadAll()
    },
    5000,
    true,
    true,
  ),
)

// Surface store-level errors via toast (the store keeps the matrix
// populated with stale data, so the page never goes blank — we just
// inform the user).
watch(
  () => gradesStore.error,
  (err) => {
    if (err) {
      // Lazy import to keep the page chunk small.
      import('vue-sonner').then(({ toast }) => {
        toast.error(t('grades.errors.loadFailed', { message: err }))
      })
    }
  },
)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- Backend support detection -->
    <div
      v-if="!gradesStore.backendSupported"
      class="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-base-content/55"
    >
      <IconChartBar :size="32" class="text-base-content/30" />
      <span class="text-base font-medium">
        {{ t('grades.empty.noBackend') }}
      </span>
      <span class="max-w-sm text-xs">{{ t('grades.empty.updateHint') }}</span>
    </div>

    <!-- Loading skeleton (first paint, before matrix arrives) -->
    <div
      v-else-if="gradesStore.isLoading && gradesStore.proxyNames.length === 0"
      class="flex flex-col gap-3 p-1"
    >
      <div class="flex items-center gap-3">
        <IconChartBar :size="20" class="text-primary" />
        <h1 class="text-lg font-semibold tracking-tight">
          {{ t('grades.title') }}
        </h1>
      </div>
      <div
        v-for="i in 6"
        :key="i"
        class="h-12 animate-pulse rounded-xl bg-base-content/5"
      />
    </div>

    <!-- No services detected -->
    <div
      v-else-if="gradesStore.services.length === 0"
      class="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-base-content/55"
    >
      <IconChartBar :size="32" class="text-base-content/30" />
      <span class="text-sm">{{ t('grades.empty.noServices') }}</span>
    </div>

    <!-- Main matrix + drawer view -->
    <GradesView v-else />

    <!-- Suppress unused import warnings -->
    <span class="hidden">{{ locale }}</span>
  </div>
</template>
