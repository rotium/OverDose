import type { Component } from 'solid-js';
import { CORNER_PX } from '../profile/rulesChart';

/**
 * The corner icon that flips a chart between its rules and the simple view —
 * the profile picker's chart and the shot chart (live and review). Sits in the
 * chart's empty top-left corner (absolutely positioned; the parent must be a
 * positioned box). Layers icon: the rules are a layer over the chart.
 */
export const RulesToggle: Component<{
  rules: boolean;
  onChange: (rules: boolean) => void;
  testId: string;
}> = (p) => (
  <button
    type="button"
    class="profile-rules-chart__corner"
    style={{ width: `${CORNER_PX}px`, height: `${CORNER_PX}px` }}
    aria-label="Show rules"
    aria-pressed={p.rules}
    title={p.rules ? 'Hide rules' : 'Show rules'}
    data-testid={p.testId}
    onClick={() => p.onChange(!p.rules)}
  >
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
      <path d="M8 2 14.5 5.5 8 9 1.5 5.5Z" />
      <path d="M1.5 8.5 8 12 14.5 8.5" />
    </svg>
  </button>
);
