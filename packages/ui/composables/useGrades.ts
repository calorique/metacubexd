// packages/ui/composables/useGrades.ts  — PR2 new file
//
// Thin façade over `useGradesStore`. Exists to:
//   1. Give component authors a stable hook name (`useGrades()`) that
//      doesn't depend on Pinia's internal symbol.
//   2. Provide a place to add cross-cutting concerns later (e.g. PR4's
//      WebSocket subscriber) without touching every component.
//   3. Make the matrix testable from outside Vue (a plain function call
//      that returns the store).

import type { Grade } from '~/types/grades'
import { useGradesStore } from '~/stores/grades'

export function useGrades() {
  return useGradesStore()
}

/** Pure helper exported separately so PR5 can unit-test it without
 *  spinning up Pinia. Maps a Grade letter to the daisyUI semantic colour
 *  used by the badge background. Centralised here so the same letter
 *  always renders the same colour across components. */
export function gradeColorClass(grade: Grade): string {
  switch (grade) {
    case 'A':
      return 'bg-success/15 text-success border-success/30'
    case 'B':
      return 'bg-primary/15 text-primary border-primary/30'
    case 'C':
      return 'bg-warning/15 text-warning border-warning/30'
    case 'D':
      return 'bg-orange-500/15 text-orange-500 border-orange-500/30'
    case 'F':
      return 'bg-error/15 text-error border-error/30'
    case '?':
    default:
      return 'bg-base-content/10 text-base-content/50 border-base-content/15'
  }
}

/** Sort key for the matrix column header click. Lower is better. */
export function gradeSortKey(grade: Grade): number {
  switch (grade) {
    case 'A':
      return 0
    case 'B':
      return 1
    case 'C':
      return 2
    case 'D':
      return 3
    case 'F':
      return 4
    case '?':
    default:
      return 5
  }
}

/** Human-friendly description of a grade for tooltips. */
export function gradeTooltip(grade: Grade, t: (k: string) => string): string {
  return t(`grades.legend.${grade}`)
}
