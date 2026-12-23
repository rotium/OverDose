/**
 * Single source of truth for the five solid traces' colours and the
 * per-trace transforms used to land them on the chart's unitless 0–12
 * Y axis. Consumed by both `LiveShotChart` (during a brew) and
 * `ShotMiniChart` (frozen-shot review), so any palette tweak lands in
 * one place and never drifts between the two views.
 *
 * Transforms match the DE1 convention of "compressed Y axis": pressure
 * and flow render at their raw numeric values (≈ 0–10), while weight and
 * mix temp are divided by 10 so 36 g shows as 3.6 and 92 °C shows as 9.2.
 * Real units live in the readouts/legend, not on the axis.
 */

export const TRACE_COLOR = {
  // Pressure green / flow blue mirror the DE1 group head controller's ring,
  // which shows live pressure and flow during a shot as green and blue LEDs.
  pressure: '#22c55e', // green
  flow: '#3b82f6', // blue
  weightFlow: '#a855f7', // purple
  weight: '#f59e0b', // amber
  mixTemperature: '#ef4444', // red
} as const;

export type TraceColorKey = keyof typeof TRACE_COLOR;

export const TRACE_TRANSFORM = {
  pressure: (n: number) => n,
  flow: (n: number) => n,
  weightFlow: (n: number) => n,
  weight: (n: number) => n / 10,
  mixTemperature: (n: number) => n / 10,
} as const;

/**
 * A pressure/flow target the step actually controls; `undefined` when it
 * doesn't. The DE1 reports 0 for the value a step leaves alone (a flow step
 * sends targetPressure 0, a pressure step targetFlow 0), which would draw a
 * dashed target on the floor. So 0 counts as "not controlled" when the other
 * target is above 0. Both 0 (a step that really holds 0) stays 0.
 */
export const controlledTarget = (
  own: number | undefined,
  other: number | undefined,
): number | undefined => (own === 0 && other != null && other > 0 ? undefined : own);
