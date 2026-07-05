<!--
  packages/ui/components/GradeBadge.vue  — PR3 new shared component

  Tiny chip displaying a single Grade letter with semantic color.
  Reused by:
    - GradeMatrixCell (as the cell content)
    - GradesDrawer    (as the header summary + per-service badge)
    - ProxyNodeCard   (when extended with a "show grade" toggle in PR5+)

  Why a separate component:
    The colour mapping lives in composables/useGrades.ts and must be
    consistent everywhere. By centralising the markup + tooltip here,
    a change to e.g. "D should be orange not warning" is a one-file diff.
-->
<script setup lang="ts">
import type { Grade } from '~/types/grades'
import { gradeColorClass, gradeTooltip } from '~/composables/useGrades'

interface Props {
  grade: Grade
  /** Show only the letter; otherwise letter + tiny dot indicating "fresh"
   *  (<60s old). Default false to keep the matrix tight. */
  compact?: boolean
}

const props = withDefaults(defineProps<Props>(), { compact: false })

const { t } = useI18n()

const tooltip = computed(() => gradeTooltip(props.grade, t))
</script>

<template>
  <span
    class="inline-flex items-center justify-center rounded-md border px-1.5 py-0.5 font-mono text-xs font-semibold tracking-wide"
    :class="[gradeColorClass(grade)]"
    :title="tooltip"
    :aria-label="tooltip"
  >
    {{ grade }}
  </span>
</template>
