import {
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  type Component,
} from 'solid-js';
import {
  CHART_COLOR,
  HATCH_ALPHA,
  buildRulesChart,
  simpleOptions,
  type ChartItem,
  type RuleStep,
} from '../../../../profile/rulesChart';
import type { ProfileChartOptions } from '../../../../prefs';
import { RulesToggle } from '../../../RulesToggle';

/**
 * The profile picker's full-size chart: each step's target, plus every rule
 * that can end it (exit zones/lines, weight and volume), its limit, its
 * maximum time and the shot target. Layout lives in `profile/rulesChart.ts`;
 * this component renders its primitives.
 *
 * Drawn at the container's real pixel width (not scaled from a fixed
 * viewBox) so text stays at its real size and the layout can decide what
 * fits. Width comes from a ResizeObserver — event-driven, no polling.
 *
 * With `onRulesChange`, an icon in the chart's empty top-left corner (above
 * the axis numbers, left of the step names) flips between the rules and the
 * simple view; the layout keeps that corner free.
 */
export interface ProfileRulesChartProps {
  steps: RuleStep[];
  options: ProfileChartOptions;
  /** Show the rules (default) or the simple view. */
  rules?: boolean;
  /** When set, the corner icon is shown and flips `rules`. */
  onRulesChange?: (rules: boolean) => void;
  /** Test-id root. Default "profile-rules-chart". */
  testId?: string;
}

/** Width where there's no layout to measure (tests, a hidden container). */
const FALLBACK_WIDTH = 520;

/** jsdom lays nothing out, so no size would ever arrive there. */
const noLayout = (): boolean =>
  typeof ResizeObserver === 'undefined' ||
  (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent));

export const ProfileRulesChart: Component<ProfileRulesChartProps> = (p) => {
  let wrap: HTMLDivElement | undefined;
  // A 1 px strip across the box (taking no space): its width is the box's, and its
  // height never changes, so drawing the chart (which makes the box taller)
  // can't queue a second size report in the same frame (the browser's
  // "ResizeObserver loop" warning).
  let sizer: HTMLDivElement | undefined;
  // Unknown until the browser reports the box's size, so the chart is built
  // once, at its real width. The report comes after the browser's own layout
  // and before it paints, so nothing shows in between; asking for the width
  // while mounting would force an extra layout of the whole dialog, and
  // starting from a guess would build the chart twice.
  const [width, setWidth] = createSignal<number | null>(noLayout() ? FALLBACK_WIDTH : null);
  const uid = createUniqueId();
  const testId = (): string => p.testId ?? 'profile-rules-chart';

  onMount(() => {
    if (!sizer || noLayout()) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry?.contentRect.width ?? 0);
      setWidth(w > 0 ? w : (width() ?? FALLBACK_WIDTH));
    });
    ro.observe(sizer);
    onCleanup(() => ro.disconnect());
  });

  const chart = createMemo(() => {
    const w = width();
    if (w === null) return null;
    return buildRulesChart(
      p.steps,
      {
        ...(p.rules === false ? simpleOptions(p.options) : p.options),
        corner: !!p.onRulesChange,
      },
      w,
    );
  });

  const render = (it: ChartItem) => (
    <Switch>
      <Match when={it.kind === 'rect' && it}>
        {(r) => (
          <rect
            x={r().x}
            y={r().y}
            width={r().w}
            height={r().h}
            rx={r().role === 'header' ? 4 : undefined}
            fill={r().fill}
            fill-opacity={r().fillOpacity}
            stroke={r().stroke}
            data-role={r().role}
          />
        )}
      </Match>
      <Match when={it.kind === 'hatch' && it}>
        {(h) => (
          <rect
            x={h().x}
            y={h().y}
            width={h().w}
            height={h().h}
            fill={`url(#${uid}-hatch-${h().on})`}
            data-testid={`${testId()}-limit-hatch`}
          />
        )}
      </Match>
      <Match when={it.kind === 'line' && it}>
        {(l) => (
          <line
            x1={l().x1}
            y1={l().y1}
            x2={l().x2}
            y2={l().y2}
            stroke={l().stroke}
            stroke-width={l().width}
            stroke-dasharray={l().dash}
            opacity={l().opacity}
            data-testid={l().role ? `${testId()}-${l().role}-line` : undefined}
          />
        )}
      </Match>
      <Match when={it.kind === 'poly' && it}>
        {(pl) => (
          <polyline
            points={pl().points}
            fill="none"
            stroke={pl().stroke}
            stroke-width={pl().width}
            stroke-linejoin="round"
            stroke-linecap="round"
            opacity={pl().opacity}
            data-testid={`${testId()}-${pl().role}-run`}
          />
        )}
      </Match>
      <Match when={it.kind === 'text' && it}>
        {(t) => (
          <text
            x={t().x}
            y={t().y}
            font-size={String(t().size)}
            font-weight={t().weight === undefined ? undefined : String(t().weight)}
            font-style={t().italic ? 'italic' : undefined}
            fill={t().fill}
            opacity={t().opacity}
            text-anchor={t().anchor}
            class={t().halo ? 'profile-rules-chart__halo' : undefined}
            data-testid={`${testId()}-${t().role}`}
          >
            {t().text}
          </text>
        )}
      </Match>
    </Switch>
  );

  return (
    <div class="profile-rules-chart" ref={wrap}>
      <div class="profile-rules-chart__sizer" ref={sizer} aria-hidden="true" />
      <Show when={chart()}>
      <svg
        data-testid={testId()}
        width={chart()!.width}
        height={chart()!.height}
        viewBox={`0 0 ${chart()!.width} ${chart()!.height}`}
        role="img"
        aria-label="Profile steps, with the rules that end each step"
      >
        <defs>
          <For each={['pressure', 'flow'] as const}>
            {(k) => (
              <pattern
                id={`${uid}-hatch-${k}`}
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="6"
                  stroke={CHART_COLOR[k]}
                  stroke-width="1.5"
                  stroke-opacity={HATCH_ALPHA}
                />
              </pattern>
            )}
          </For>
        </defs>
        <For each={chart()!.items}>{render}</For>
      </svg>
      </Show>
      <Show when={p.onRulesChange}>
        {(onChange) => (
          <RulesToggle
            rules={p.rules !== false}
            onChange={(v) => onChange()(v)}
            testId={`${testId()}-rules-toggle`}
          />
        )}
      </Show>
    </div>
  );
};
