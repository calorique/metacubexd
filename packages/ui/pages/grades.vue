<!--
  packages/ui/pages/grades.vue  — PR2 placeholder page.

  This file is intentionally minimal so PR2 is small and reviewable.
  PR3 replaces the body with the real matrix component tree:
    <GradesView :services="..." :matrix="..." />
  See pr3-components-and-drawer/pages/grades.vue for the final shape.

  Keeping the placeholder visible during PR2 review gives reviewers
  something to navigate to (`/#/grades`) so they can verify the route
  works, the Sidebar entry points to it, and the store loads.
-->
<script setup lang="ts">
import { IconChartBar } from '@tabler/icons-vue'
import { useGrades } from '~/composables/useGrades'
import { formatTimeFromNow } from '~/utils'

const { t, locale } = useI18n()
useHead({ title: computed(() => t('grades.title')) })

const gradesStore = useGrades()

onMounted(() => gradesStore.mount())
onBeforeUnmount(() => gradesStore.unmount())

// window focus refresh — keeps the matrix fresh when the user comes
// back from another tab. The store also runs a 30s polling timer;
// the focus refresh just gives an immediate "already up to date" feel.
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
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3">
    <div
      class="animate-fade-slide-in flex shrink-0 flex-wrap items-center gap-3"
    >
      <IconChartBar :size="20" class="text-primary" />
      <h1 class="text-lg font-semibold tracking-tight">
        {{ t('grades.title') }}
      </h1>
      <p class="text-sm text-base-content/55">
        {{ t('grades.description') }}
      </p>
    </div>

    <!-- Backend support detection: PR3 will replace this with the matrix. -->
    <div
      v-if="!gradesStore.backendSupported"
      class="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-base-content/55"
    >
      <span class="text-base font-medium">{{
        t('grades.empty.noBackend')
      }}</span>
      <span class="text-xs">{{ t('grades.empty.updateHint') }}</span>
    </div>

    <!-- Loading skeleton (first paint, before services load). -->
    <div
      v-else-if="gradesStore.isLoading && gradesStore.proxyNames.length === 0"
      class="flex flex-col gap-3 p-1"
    >
      <div
        v-for="i in 6"
        :key="i"
        class="h-12 animate-pulse rounded-xl bg-base-content/5"
      />
    </div>

    <!-- Placeholder matrix area — PR3 fills this with <GradesView />. -->
    <div
      v-else
      class="flex flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-dashed border-base-content/15 bg-base-200/30 p-6 text-center text-sm text-base-content/55"
    >
      <span>
        PR2 placeholder — services:
        <code class="rounded bg-base-content/10 px-1.5 py-0.5">
          {{ gradesStore.services.length }}
        </code>
        · proxies:
        <code class="rounded bg-base-content/10 px-1.5 py-0.5">
          {{ gradesStore.proxyNames.length }}
        </code>
        · last refresh:
        <code class="rounded bg-base-content/10 px-1.5 py-0.5">
          {{
            gradesStore.lastLoadedAt
              ? formatTimeFromNow(
                  gradesStore.lastLoadedAt.toISOString(),
                  locale,
                )
              : '—'
          }}
        </code>
      </span>
      <span class="text-xs">
        PR3 will replace this placeholder with the live matrix component.
      </span>
    </div>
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
