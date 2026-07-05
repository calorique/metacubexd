<!--
  packages/ui/components/GradeMatrixCell.vue  — PR3 new cell component

  Renders one (proxy, service) cell in the matrix. Composition:
    <GradeBadge :grade="cell?.grade ?? '?'" />
    + latency tooltip on hover
    + click → emit('select', proxyName)

  Props:
    proxy  — proxy name (used for click + accessibility)
    service — service id (used for accessibility + tooltip service name)
    result — ServiceProbeResult | undefined (undefined = "?" placeholder)

  Visual rules:
    - result.alive_samples === 0 → "F" + red bg, no latency tooltip text
    - result.median_ms === 0 (failed probe) → show loss% instead of latency
    - undefined (no data yet) → "?" grey bg, tooltip "no data"
-->
<script setup lang="ts">
import type { ServiceProbeResult } from '~/types/grades'
import { IconBolt, IconCircleX } from '@tabler/icons-vue'
import { gradeColorClass } from '~/composables/useGrades'
import { formatTimeFromNow } from '~/utils'

interface Props {
  proxy: string
  service: string
  serviceName: string
  result?: ServiceProbeResult
  /** Highlight this cell when its proxy is selected. */
  selected?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  select: [proxy: string]
}>()

const { t, locale } = useI18n()

const grade = computed(() => props.result?.grade ?? '?')
const colorClass = computed(() => gradeColorClass(grade.value))

const tooltipLines = computed(() => {
  const r = props.result
  if (!r) {
    return [t('grades.empty.noServices')]
  }
  const lines: string[] = []
  if (r.alive_samples === 0) {
    lines.push(`${t('grades.columns.lossPct')}: ${r.loss_pct.toFixed(1)}%`)
  } else {
    lines.push(`${t('grades.columns.medianMs')}: ${r.median_ms} ms`)
    lines.push(`${t('grades.columns.p95Ms')}: ${r.p95_ms} ms`)
  }
  lines.push(`${t('grades.columns.lossPct')}: ${r.loss_pct.toFixed(1)}%`)
  lines.push(`${t('grades.columns.samples')}: ${r.alive_samples}/${r.samples}`)
  lines.push(
    `${t('grades.columns.lastChecked')}: ${formatTimeFromNow(r.last_checked, locale.value)}`,
  )
  return lines
})

function onClick() {
  emit('select', props.proxy)
}
</script>

<template>
  <button
    type="button"
    class="group/cell flex h-9 w-full min-w-[3.5rem] items-center justify-center gap-1 rounded-md border font-mono text-xs font-semibold transition-all duration-150 hover:scale-[1.04] hover:shadow-sm active:scale-100"
    :class="[
      colorClass,
      selected ? 'ring-2 ring-primary ring-offset-1 ring-offset-base-100' : '',
    ]"
    :title="tooltipLines.join('\n')"
    :aria-label="`${proxy} → ${serviceName}: ${tooltipLines.join(', ')}`"
    @click="onClick"
  >
    <span class="tracking-wide">{{ grade }}</span>
    <IconCircleX
      v-if="result && result.alive_samples === 0"
      :size="10"
      class="opacity-70"
    />
    <IconBolt
      v-else-if="result && result.median_ms > 0 && result.median_ms < 200"
      :size="10"
      class="opacity-70"
    />
  </button>
</template>
