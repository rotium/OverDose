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
  CORNER_PX,
  buildRulesChart,
  simpleOptions,
  type ChartItem,
  type RuleStep,
  type ShotTargets,
} from '../../../../profile/rulesChart';
import type { ProfileChartOptions } from '../../../../prefs';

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
  targets: ShotTargets;
  options: ProfileChartOptions;
  /** Show the rules (default) or the simple view. */
  rules?: boolean;
  /** When set, the corner icon is shown and flips `rules`. */
  onRulesChange?: (rules: boolean) => void;
  /** Test-id root. Default "profile-rules-chart". */
  testId?: string;
}

/** Width used before the first measurement (and in tests, which have no layout). */
const FALLBACK_WIDTH = 520;

export const ProfileRulesChart: Component<ProfileRulesChartProps> = (p) => {
  let wrap: HTMLDivElement | undefined;
  const [width, setWidth] = createSignal(FALLBACK_WIDTH);
  const uid = createUniqueId();
  const testId = (): string => p.testId ?? 'profile-rules-chart';

  onMount(() => {
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const w = wrap!.clientWidth;
      if (w > 0) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    onCleanup(() => ro.disconnect());
  });

  const chart = createMemo(() =>
    buildRulesChart(
      p.steps,
      p.targets,
      {
        ...(p.rules === false ? simpleOptions(p.options) : p.options),
        corner: !!p.onRulesChange,
      },
      width(),
    ),
  );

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
      <svg
        data-testid={testId()}
        width={chart().width}
        height={chart().height}
        viewBox={`0 0 ${chart().width} ${chart().height}`}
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
                  stroke-opacity="0.5"
                />
              </pattern>
            )}
          </For>
        </defs>
        <For each={chart().items}>{render}</For>
      </svg>
      <Show when={p.onRulesChange}>
        {(onChange) => (
          <button
            type="button"
            class="profile-rules-chart__corner"
            style={{ width: `${CORNER_PX}px`, height: `${CORNER_PX}px` }}
            aria-label="Show rules"
            aria-pressed={p.rules !== false}
            title={p.rules === false ? 'Show rules' : 'Hide rules'}
            data-testid={`${testId()}-rules-toggle`}
            onClick={() => onChange()(p.rules === false)}
          >
            {/* Layers: the rules are a layer over the chart. */}
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 2 14.5 5.5 8 9 1.5 5.5Z" />
              <path d="M1.5 8.5 8 12 14.5 8.5" />
            </svg>
          </button>
        )}
      </Show>
    </div>
  );
};
